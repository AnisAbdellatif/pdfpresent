use image::{
    ExtendedColorType, ImageEncoder,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use pdfium_render::prelude::{PdfBookmark, PdfColor, PdfRenderConfig, Pdfium};
use std::{
    collections::HashMap,
    fs::File,
    io::Cursor,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

// Keep document, page, and bitmap destruction inside the same lock as their creation.
static PDFIUM: Mutex<Option<(PathBuf, Pdfium)>> = Mutex::new(None);

/// Initializes the process-wide renderer from an explicit absolute library path.
/// Repeating the same path succeeds; failures leave initialization retryable.
pub fn init_pdfium(library: &Path) -> Result<(), String> {
    if !library.is_absolute() {
        return Err("PDFium library path must be absolute".into());
    }
    let library = library
        .canonicalize()
        .map_err(|e| format!("Cannot locate PDFium library: {e}"))?;
    if !library.is_file() {
        return Err("PDFium library must be a regular file".into());
    }
    let mut renderer = PDFIUM.lock().map_err(|_| "PDF renderer lock is poisoned")?;
    if let Some((loaded, _)) = renderer.as_ref() {
        return if loaded == &library {
            Ok(())
        } else {
            Err("PDFium is already initialized from another library".into())
        };
    }
    let bindings = Pdfium::bind_to_library(&library)
        .map_err(|e| format!("Cannot load PDFium library: {e}"))?;
    *renderer = Some((library, Pdfium::new(bindings)));
    Ok(())
}

#[derive(Debug, serde::Serialize)]
pub struct OutlineEntry {
    pub title: String,
    pub page: Option<u32>,
    pub depth: u8,
}

#[derive(Debug, serde::Serialize)]
pub struct PdfOutline {
    pub entries: Vec<OutlineEntry>,
    pub truncated: bool,
}

#[derive(Clone, Debug)]
pub struct PdfDocument {
    path: PathBuf,
    pages: u32,
    title: String,
    // Length and mtime at open; temporary (project) copies are private and skip the check.
    stamp: Option<(u64, Option<SystemTime>)>,
    _temporary: Option<Arc<tempfile::NamedTempFile>>,
}

impl PdfDocument {
    pub fn open(path: &Path) -> Result<Self, String> {
        let path = path
            .canonicalize()
            .map_err(|e| format!("Cannot open PDF: {e}"))?;
        let reader = open_reader(&path)?;
        let stamp = Some(stamp(&reader)?);
        let renderer = PDFIUM.lock().map_err(|_| "PDF renderer lock is poisoned")?;
        let (_, pdfium) = renderer.as_ref().ok_or("PDF renderer is not initialized")?;
        let document = pdfium
            .load_pdf_from_reader(reader, None)
            .map_err(|e| format!("Cannot read PDF: {e}"))?;
        let pages = u32::try_from(document.pages().len())
            .ok()
            .filter(|&pages| pages > 0)
            .ok_or("PDF has no pages")?;
        let title = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Ok(Self {
            path,
            pages,
            title,
            stamp,
            _temporary: None,
        })
    }

    pub(crate) fn from_temporary(
        file: tempfile::NamedTempFile,
        title: String,
    ) -> Result<Self, String> {
        let mut document = Self::open(file.path())?;
        document._temporary = Some(Arc::new(file));
        document.stamp = None;
        document.title = title;
        document.render_png(1)?;
        Ok(document)
    }

    pub fn title(&self) -> &str {
        &self.title
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn pages(&self) -> u32 {
        self.pages
    }

    /// Opens the PDF, refusing a plain PDF whose file changed since it was opened.
    pub(crate) fn reader(&self) -> Result<File, String> {
        let reader = open_reader(&self.path)?;
        if self.stamp.is_some() && self.stamp != Some(stamp(&reader)?) {
            return Err("The PDF changed on disk. Reopen it to continue.".into());
        }
        Ok(reader)
    }

    pub fn render_png(&self, page: u32) -> Result<Vec<u8>, String> {
        self.render_png_sized(page, FULL_RENDER_SIDE)
    }

    /// Renders with the longest page side scaled to `max_side` pixels.
    pub fn render_png_sized(&self, page: u32, max_side: u32) -> Result<Vec<u8>, String> {
        if !(16..=FULL_RENDER_SIDE).contains(&max_side) {
            return Err("Render size is out of range".into());
        }
        if !(1..=self.pages).contains(&page) {
            return Err("Page is outside the document".into());
        }
        let index = (page - 1)
            .try_into()
            .map_err(|_| "Page is outside the document")?;
        let reader = self.reader()?;
        let renderer = PDFIUM.lock().map_err(|_| "PDF renderer lock is poisoned")?;
        let (_, pdfium) = renderer.as_ref().ok_or("PDF renderer is not initialized")?;
        let document = pdfium
            .load_pdf_from_reader(reader, None)
            .map_err(|e| format!("Cannot read PDF: {e}"))?;
        let page = document
            .pages()
            .get(index)
            .map_err(|e| format!("Cannot load PDF page: {e}"))?;
        let (width, height) = render_size(page.width().value, page.height().value, max_side)?;
        let bitmap = page
            .render_with_config(
                &PdfRenderConfig::new()
                    .set_target_size(width, height)
                    .set_clear_color(PdfColor::WHITE),
            )
            .map_err(|e| format!("Cannot render PDF page: {e}"))?;
        let mut png = Cursor::new(Vec::new());
        // Up filter: measured ~20% faster encode and ~3x faster decode than Adaptive, PNGs ~40% larger (local IPC only).
        PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Up)
            .write_image(
                &bitmap.as_rgba_bytes(),
                bitmap.width() as u32,
                bitmap.height() as u32,
                ExtendedColorType::Rgba8,
            )
            .map_err(|e| format!("Cannot encode PDF page as PNG: {e}"))?;
        Ok(png.into_inner())
    }

    pub fn outline(&self) -> Result<PdfOutline, String> {
        let reader = self.reader()?;
        let renderer = PDFIUM.lock().map_err(|_| "PDF renderer lock is poisoned")?;
        let (_, pdfium) = renderer.as_ref().ok_or("PDF renderer is not initialized")?;
        let document = pdfium
            .load_pdf_from_reader(reader, None)
            .map_err(|e| format!("Cannot read PDF: {e}"))?;
        let pages = self
            .pages
            .min(u32::try_from(document.pages().len()).unwrap_or(0));
        let mut depths: HashMap<PdfBookmark<'_>, u8> = HashMap::new();
        let mut outline = PdfOutline {
            entries: Vec::new(),
            truncated: false,
        };
        // shortcut: outline visits at most 256 bookmarks; add paging if larger outlines need full navigation.
        for (i, bookmark) in document.bookmarks().iter().take(257).enumerate() {
            if i == 256 {
                outline.truncated = true;
                break;
            }
            let depth = bookmark
                .parent()
                .and_then(|parent| depths.get(&parent))
                .map_or(0, |depth| depth.saturating_add(1).min(6));
            depths.insert(bookmark.clone(), depth);

            let index = if let Some(action) = bookmark.action() {
                let Some(local) = action.as_local_destination_action() else {
                    continue;
                };
                Some(local.destination().and_then(|dest| dest.page_index()))
            } else {
                bookmark.destination().map(|dest| dest.page_index())
            };
            let page = if let Some(index) = index {
                let Some(page) = index
                    .ok()
                    .and_then(|index| u32::try_from(index).ok())
                    .and_then(|index| index.checked_add(1))
                    .filter(|&page| page <= pages)
                else {
                    continue;
                };
                Some(page)
            } else {
                None
            };
            let mut title: String = bookmark
                .title()
                .unwrap_or_default()
                .trim()
                .chars()
                .take(120)
                .collect();
            if title.is_empty() {
                let Some(page) = page else { continue };
                title = format!("Slide {page}");
            }
            outline.entries.push(OutlineEntry { title, page, depth });
        }
        Ok(outline)
    }

    pub fn page_label(&self, page: u32) -> Result<Option<String>, String> {
        if !(1..=self.pages).contains(&page) {
            return Err("Page is outside the document".into());
        }
        let index = (page - 1)
            .try_into()
            .map_err(|_| "Page is outside the document")?;
        let reader = self.reader()?;
        let renderer = PDFIUM.lock().map_err(|_| "PDF renderer lock is poisoned")?;
        let (_, pdfium) = renderer.as_ref().ok_or("PDF renderer is not initialized")?;
        let document = pdfium
            .load_pdf_from_reader(reader, None)
            .map_err(|e| format!("Cannot read PDF: {e}"))?;
        let pdf_page = document
            .pages()
            .get(index)
            .map_err(|e| format!("Cannot load PDF page: {e}"))?;
        Ok(pdf_page
            .label()
            .map(str::trim)
            .filter(|label| !label.is_empty() && *label != page.to_string())
            .map(|label| label.chars().take(120).collect()))
    }

    #[cfg(test)]
    pub(crate) fn fixture(path: PathBuf, pages: u32) -> Self {
        let title = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let stamp = File::open(&path).ok().and_then(|file| stamp(&file).ok());
        Self {
            path,
            pages,
            title,
            stamp,
            _temporary: None,
        }
    }
}

fn open_reader(path: &Path) -> Result<File, String> {
    if !path.is_file() {
        return Err("PDF must be a regular file".into());
    }
    let reader = File::open(path).map_err(|e| format!("Cannot open PDF: {e}"))?;
    if !reader
        .metadata()
        .map_err(|e| format!("Cannot inspect PDF: {e}"))?
        .is_file()
    {
        return Err("PDF must be a regular file".into());
    }
    Ok(reader)
}

fn stamp(file: &File) -> Result<(u64, Option<SystemTime>), String> {
    let metadata = file
        .metadata()
        .map_err(|e| format!("Cannot inspect PDF: {e}"))?;
    Ok((metadata.len(), metadata.modified().ok()))
}

const FULL_RENDER_SIDE: u32 = 1920;

fn render_size(width: f32, height: f32, max_side: u32) -> Result<(i32, i32), String> {
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err("PDF page has invalid dimensions".into());
    }
    let scale = f64::from(max_side) / f64::from(width.max(height));
    Ok((
        (f64::from(width) * scale).round().max(1.0) as i32,
        (f64::from(height) * scale).round().max(1.0) as i32,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_paths_and_page_bounds() {
        assert!(init_pdfium(Path::new("libpdfium.so")).is_err());
        let dir = tempfile::tempdir().unwrap();
        assert!(init_pdfium(dir.path()).is_err());
        assert!(PdfDocument::open(dir.path()).is_err());
        assert!(PdfDocument::open(&dir.path().join("missing.pdf")).is_err());
        let document = PdfDocument::fixture(dir.path().join("missing.pdf"), 2);
        assert!(document.render_png(0).is_err());
        assert!(document.render_png(3).is_err());
    }

    #[test]
    fn scales_without_rotating_or_distorting_pages() {
        for (width, height, expected) in [
            (100.0, 200.0, (960, 1920)),
            (200.0, 100.0, (1920, 960)),
            (1600.0, 900.0, (1920, 1080)),
            (6000.0, 8000.0, (1440, 1920)),
            (1.0, 1.0, (1920, 1920)),
            (1.0, 1_000_000.0, (1, 1920)),
        ] {
            assert_eq!(render_size(width, height, 1920).unwrap(), expected);
        }
        for invalid in [0.0, -1.0, f32::NAN, f32::INFINITY] {
            assert!(render_size(invalid, 100.0, 1920).is_err());
            assert!(render_size(100.0, invalid, 1920).is_err());
        }
        assert_eq!(render_size(1600.0, 900.0, 480).unwrap(), (480, 270));
    }

    #[test]
    fn reads_only_local_outline_and_custom_labels() {
        let Some(library) = std::env::var_os("PDFIUM_TEST_LIBRARY") else {
            return;
        };
        init_pdfium(Path::new(&library)).unwrap();
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let plain = PdfDocument::open(&fixtures.join("two-pages.pdf")).unwrap();
        let outline = plain.outline().unwrap();
        assert!(outline.entries.is_empty() && !outline.truncated);
        assert_eq!(plain.page_label(1).unwrap(), None);
        assert_eq!(plain.page_label(2).unwrap(), None);

        let deck = PdfDocument::open(&fixtures.join("navigation.pdf")).unwrap();
        let outline = deck.outline().unwrap();
        assert!(!outline.truncated);
        let rows: Vec<_> = outline
            .entries
            .iter()
            .map(|row| (row.title.as_str(), row.page, row.depth))
            .collect();
        assert_eq!(
            rows,
            [
                ("Part", None, 0),
                ("Intro", Some(1), 1),
                ("Recap", Some(2), 0)
            ]
        );
        assert_eq!(deck.page_label(1).unwrap().as_deref(), Some("i"));
        assert_eq!(deck.page_label(2).unwrap().as_deref(), Some("A-3"));
        assert!(deck.page_label(0).is_err());
        assert!(deck.page_label(3).is_err());
    }

    #[test]
    fn outline_caps_visited_bookmarks() {
        use std::fmt::Write as _;

        let Some(library) = std::env::var_os("PDFIUM_TEST_LIBRARY") else {
            return;
        };
        init_pdfium(Path::new(&library)).unwrap();
        let (base, _) = include_str!("../tests/fixtures/two-pages.pdf")
            .split_once("\nxref\n")
            .unwrap();
        let mut pdf = base.replace(
            "/Type /Catalog /Pages 2 0 R",
            "/Type /Catalog /Pages 2 0 R /Outlines 7 0 R",
        );
        pdf.push_str(
            "\n7 0 obj\n<< /Type /Outlines /First 8 0 R /Last 264 0 R /Count 257 >>\nendobj\n",
        );
        for id in 8..=264 {
            write!(
                pdf,
                "{id} 0 obj\n<< /Title (Bookmark {id}) /Parent 7 0 R /Dest [3 0 R /Fit]"
            )
            .unwrap();
            if id > 8 {
                write!(pdf, " /Prev {} 0 R", id - 1).unwrap();
            }
            if id < 264 {
                write!(pdf, " /Next {} 0 R", id + 1).unwrap();
            }
            pdf.push_str(" >>\nendobj\n");
        }
        let xref = pdf.len();
        let offsets: Vec<_> = pdf
            .match_indices(" 0 obj\n")
            .map(|(index, _)| pdf[..index].rfind('\n').unwrap() + 1)
            .collect();
        assert_eq!(offsets.len(), 264);
        pdf.push_str("xref\n0 265\n0000000000 65535 f \n");
        for offset in offsets {
            writeln!(pdf, "{offset:010} 00000 n ").unwrap();
        }
        write!(
            pdf,
            "trailer\n<< /Size 265 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
        )
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large-outline.pdf");
        std::fs::write(&path, pdf).unwrap();
        let outline = PdfDocument::open(&path).unwrap().outline().unwrap();
        assert!(outline.truncated);
        assert_eq!(outline.entries.len(), 256);
        assert_eq!(outline.entries.last().unwrap().title, "Bookmark 263");
    }

    #[test]
    fn generated_two_page_pdf_renders() {
        let Some(library) = std::env::var_os("PDFIUM_TEST_LIBRARY") else {
            return;
        };
        let library = Path::new(&library);
        let dir = tempfile::tempdir().unwrap();
        let invalid = dir.path().join("invalid-library");
        std::fs::write(&invalid, b"not a library or a PDF").unwrap();
        assert!(init_pdfium(&invalid).is_err());
        init_pdfium(library).unwrap();
        init_pdfium(library).unwrap();
        assert!(PdfDocument::open(&invalid).is_err());
        let path = dir.path().join("-deck with spaces 日本語.pdf");
        std::fs::write(&path, include_bytes!("../tests/fixtures/two-pages.pdf")).unwrap();
        let document = PdfDocument::open(&path).unwrap();
        assert_eq!(document.pages(), 2);
        assert_eq!(document.path(), path.canonicalize().unwrap());
        assert!(init_pdfium(&path).is_err());
        for page in 1..=2 {
            let png = document.render_png(page).unwrap();
            assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
            let image = image::load_from_memory_with_format(&png, image::ImageFormat::Png).unwrap();
            assert_eq!(image.width().max(image.height()), 1920);
        }
        let thumb = image::load_from_memory_with_format(
            &document.render_png_sized(1, 480).unwrap(),
            image::ImageFormat::Png,
        )
        .unwrap();
        assert_eq!(thumb.width().max(thumb.height()), 480);
        for side in [0, 15, 1921] {
            assert!(document.render_png_sized(1, side).is_err());
        }
        let mut session = crate::Session::default();
        session.open(document, std::time::Instant::now()).unwrap();
        assert_eq!(session.audience().page, Some(1));

        let sizes_path = dir.path().join("page-sizes.pdf");
        {
            use pdfium_render::prelude::{PdfPagePaperSize, PdfPageRenderRotation, PdfPoints};
            let renderer = PDFIUM.lock().unwrap();
            let (_, pdfium) = renderer.as_ref().unwrap();
            let mut document = pdfium.create_new_pdf().unwrap();
            for (width, height, rotation) in [
                (100.0, 200.0, PdfPageRenderRotation::None),
                (160.0, 90.0, PdfPageRenderRotation::None),
                (100.0, 200.0, PdfPageRenderRotation::Degrees90),
            ] {
                document
                    .pages_mut()
                    .create_page_at_end(PdfPagePaperSize::new_custom(
                        PdfPoints::new(width),
                        PdfPoints::new(height),
                    ))
                    .unwrap()
                    .set_rotation(rotation);
            }
            document.save_to_file(&sizes_path).unwrap();
        }
        let sizes = PdfDocument::open(&sizes_path).unwrap();
        for (page, expected) in [(1, (960, 1920)), (2, (1920, 1080)), (3, (1920, 960))] {
            let image = image::load_from_memory_with_format(
                &sizes.render_png(page).unwrap(),
                image::ImageFormat::Png,
            )
            .unwrap()
            .into_rgba8();
            assert_eq!(image.dimensions(), expected);
            assert!(image.pixels().all(|pixel| pixel.0 == [255; 4]));
        }
    }

    #[test]
    fn refuses_a_plain_pdf_changed_on_disk() {
        let Some(library) = std::env::var_os("PDFIUM_TEST_LIBRARY") else {
            return;
        };
        init_pdfium(Path::new(&library)).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("deck.pdf");
        std::fs::write(&path, include_bytes!("../tests/fixtures/two-pages.pdf")).unwrap();
        let document = PdfDocument::open(&path).unwrap();
        assert!(document.render_png_sized(1, 64).is_ok());
        std::fs::write(&path, include_bytes!("../tests/fixtures/navigation.pdf")).unwrap();
        let changed = "The PDF changed on disk. Reopen it to continue.";
        assert_eq!(document.render_png(1).unwrap_err(), changed);
        assert_eq!(document.outline().unwrap_err(), changed);
        assert_eq!(document.page_label(1).unwrap_err(), changed);
        assert_eq!(
            crate::project::save(
                &dir.path().join("deck.pdfpresent"),
                &document,
                Default::default(),
                Default::default(),
            )
            .unwrap_err(),
            changed
        );
        assert!(PdfDocument::open(&path).unwrap().render_png(1).is_ok());
    }
}
