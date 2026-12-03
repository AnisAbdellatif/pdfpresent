use pdfium_render::prelude::{PdfColor, PdfRenderConfig, Pdfium};
use std::{
    fs::File,
    io::Cursor,
    path::{Path, PathBuf},
    sync::Mutex,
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

#[derive(Clone, Debug)]
pub struct PdfDocument {
    path: PathBuf,
    pages: u32,
}

impl PdfDocument {
    pub fn open(path: &Path) -> Result<Self, String> {
        let path = path
            .canonicalize()
            .map_err(|e| format!("Cannot open PDF: {e}"))?;
        let reader = open_reader(&path)?;
        let renderer = PDFIUM.lock().map_err(|_| "PDF renderer lock is poisoned")?;
        let (_, pdfium) = renderer.as_ref().ok_or("PDF renderer is not initialized")?;
        let document = pdfium
            .load_pdf_from_reader(reader, None)
            .map_err(|e| format!("Cannot read PDF: {e}"))?;
        let pages = u32::try_from(document.pages().len())
            .ok()
            .filter(|&pages| pages > 0)
            .ok_or("PDF has no pages")?;
        Ok(Self { path, pages })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn pages(&self) -> u32 {
        self.pages
    }

    pub fn render_png(&self, page: u32) -> Result<Vec<u8>, String> {
        if !(1..=self.pages).contains(&page) {
            return Err("Page is outside the document".into());
        }
        let index = (page - 1)
            .try_into()
            .map_err(|_| "Page is outside the document")?;
        let reader = open_reader(&self.path)?;
        let renderer = PDFIUM.lock().map_err(|_| "PDF renderer lock is poisoned")?;
        let (_, pdfium) = renderer.as_ref().ok_or("PDF renderer is not initialized")?;
        let document = pdfium
            .load_pdf_from_reader(reader, None)
            .map_err(|e| format!("Cannot read PDF: {e}"))?;
        let page = document
            .pages()
            .get(index)
            .map_err(|e| format!("Cannot load PDF page: {e}"))?;
        let (width, height) = render_size(page.width().value, page.height().value)?;
        let bitmap = page
            .render_with_config(
                &PdfRenderConfig::new()
                    .set_target_size(width, height)
                    .set_clear_color(PdfColor::WHITE),
            )
            .map_err(|e| format!("Cannot render PDF page: {e}"))?;
        let mut png = Cursor::new(Vec::new());
        image::write_buffer_with_format(
            &mut png,
            &bitmap.as_rgba_bytes(),
            bitmap.width() as u32,
            bitmap.height() as u32,
            image::ColorType::Rgba8,
            image::ImageFormat::Png,
        )
        .map_err(|e| format!("Cannot encode PDF page as PNG: {e}"))?;
        Ok(png.into_inner())
    }

    #[cfg(test)]
    pub(crate) fn fixture(path: PathBuf, pages: u32) -> Self {
        Self { path, pages }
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

fn render_size(width: f32, height: f32) -> Result<(i32, i32), String> {
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err("PDF page has invalid dimensions".into());
    }
    let scale = 1920.0 / f64::from(width.max(height));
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
            assert_eq!(render_size(width, height).unwrap(), expected);
        }
        for invalid in [0.0, -1.0, f32::NAN, f32::INFINITY] {
            assert!(render_size(invalid, 100.0).is_err());
            assert!(render_size(100.0, invalid).is_err());
        }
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
}
