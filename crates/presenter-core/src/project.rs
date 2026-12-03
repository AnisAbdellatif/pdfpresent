use crate::{
    PdfDocument,
    notes::{self, Notes},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const MAX_PDF: u64 = 512 * 1024 * 1024;
const MAX_JSON: u64 = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Manifest {
    pub version: u32,
    pub title: String,
    pub notes: Notes,
    pub slide_targets: BTreeMap<u32, u32>,
}

impl Manifest {
    fn validate(&self, pages: u32) -> Result<(), String> {
        if self.version != 1 {
            return Err("Unsupported project version".into());
        }
        if self.title.is_empty()
            || self.title.len() > 1024
            || self.title.contains(['/', '\\', '\0'])
            || matches!(self.title.as_str(), "." | "..")
        {
            return Err("Project title must be a PDF basename".into());
        }
        notes::validate(&self.notes, pages)?;
        for (&page, &seconds) in &self.slide_targets {
            if !(1..=pages).contains(&page) {
                return Err("Slide target page is outside the document".into());
            }
            if !(1..=86_400).contains(&seconds) {
                return Err("Slide target must be 1–86400 seconds".into());
            }
        }
        Ok(())
    }
}

pub struct Project {
    pub(crate) document: PdfDocument,
    pub(crate) source: PathBuf,
    pub(crate) manifest: Manifest,
}

impl Project {
    pub fn open(path: &Path) -> Result<Self, String> {
        let source = path
            .canonicalize()
            .map_err(|e| format!("Cannot open project: {e}"))?;
        let file = File::open(&source).map_err(|e| format!("Cannot read project: {e}"))?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() {
            return Err("Project must be a regular file".into());
        }
        if file.metadata().map_err(|e| e.to_string())?.len() > MAX_PDF + MAX_JSON + 1024 * 1024 {
            return Err("Project archive exceeds size limit".into());
        }
        let mut directory = file.try_clone().map_err(|e| e.to_string())?;
        let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid project ZIP: {e}"))?;
        validate_directory(&mut directory, archive.central_directory_start())?;
        if archive.len() != 2 {
            return Err("Project must contain only deck.pdf and project.json".into());
        }
        let mut names = std::collections::BTreeSet::new();
        for index in 0..archive.len() {
            let entry = archive.by_index(index).map_err(|e| e.to_string())?;
            if !matches!(entry.name(), "deck.pdf" | "project.json")
                || entry.is_dir()
                || !names.insert(entry.name().to_owned())
            {
                return Err("Unexpected or duplicate project entry".into());
            }
        }
        let mut json = Vec::new();
        copy_bounded(
            archive.by_name("project.json").map_err(|e| e.to_string())?,
            &mut json,
            MAX_JSON,
        )?;
        let manifest: Manifest =
            serde_json::from_slice(&json).map_err(|e| format!("Invalid project manifest: {e}"))?;
        let mut temp = tempfile::NamedTempFile::new()
            .map_err(|e| format!("Cannot create private PDF: {e}"))?;
        copy_bounded(
            archive.by_name("deck.pdf").map_err(|e| e.to_string())?,
            &mut temp,
            MAX_PDF,
        )?;
        temp.flush().map_err(|e| e.to_string())?;
        let document = PdfDocument::from_temporary(temp, manifest.title.clone())?;
        manifest.validate(document.pages())?;
        Ok(Self {
            document,
            source,
            manifest,
        })
    }
}

// ZIP indexes by name and silently collapses duplicates, so inspect the two raw headers too.
fn validate_directory(file: &mut File, start: u64) -> Result<(), String> {
    use std::io::{Seek, SeekFrom};
    let mut validate = || -> io::Result<()> {
        file.seek(SeekFrom::Start(start))?;
        let mut names = std::collections::BTreeSet::new();
        for _ in 0..2 {
            let mut header = [0; 46];
            file.read_exact(&mut header)?;
            if &header[..4] != b"PK\x01\x02" {
                return Err(io::Error::other("Expected central directory entry"));
            }
            let length = |offset| u16::from_le_bytes([header[offset], header[offset + 1]]) as usize;
            let mut name = vec![0; length(28)];
            file.read_exact(&mut name)?;
            if !matches!(name.as_slice(), b"deck.pdf" | b"project.json") || !names.insert(name) {
                return Err(io::Error::other("Unexpected or duplicate project entry"));
            }
            file.seek(SeekFrom::Current((length(30) + length(32)) as i64))?;
        }
        let mut signature = [0; 4];
        file.read_exact(&mut signature)?;
        if !matches!(&signature, b"PK\x05\x06" | b"PK\x06\x06") {
            return Err(io::Error::other("Unexpected extra project entry"));
        }
        Ok(())
    };
    validate().map_err(|e| format!("Invalid project directory: {e}"))
}

fn copy_bounded(reader: impl Read, writer: &mut impl Write, limit: u64) -> Result<(), String> {
    let copied = io::copy(&mut reader.take(limit + 1), writer)
        .map_err(|e| format!("Cannot copy project entry: {e}"))?;
    if copied > limit {
        return Err("Project entry exceeds size limit".into());
    }
    Ok(())
}

pub(crate) fn save(
    path: &Path,
    document: &PdfDocument,
    notes: Notes,
    slide_targets: BTreeMap<u32, u32>,
) -> Result<PathBuf, String> {
    if path
        .extension()
        .is_none_or(|extension| !extension.eq_ignore_ascii_case("pdfpresent"))
    {
        return Err("Project destination must end in .pdfpresent".into());
    }
    if path
        .canonicalize()
        .is_ok_and(|path| path == document.path())
    {
        return Err("Cannot replace the source PDF with a project".into());
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let destination = parent
        .canonicalize()
        .map_err(|e| format!("Cannot locate project destination: {e}"))?
        .join(
            path.file_name()
                .ok_or("Project destination has no filename")?,
        );
    let manifest = Manifest {
        version: 1,
        title: document.title().replace(['/', '\\'], "_"),
        notes,
        slide_targets,
    };
    manifest.validate(document.pages())?;
    let json = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    if json.len() as u64 > MAX_JSON {
        return Err("Project manifest exceeds size limit".into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(destination.parent().unwrap())
        .map_err(|e| format!("Cannot create project temporary file: {e}"))?;
    {
        let mut zip = ZipWriter::new(temp.as_file_mut());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file("deck.pdf", options)
            .map_err(|e| e.to_string())?;
        let pdf = document.reader()?;
        copy_bounded(pdf, &mut zip, MAX_PDF)?;
        zip.start_file("project.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&json).map_err(|e| e.to_string())?;
        zip.finish()
            .map_err(|e| format!("Cannot finish project ZIP: {e}"))?;
    }
    temp.flush()
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| format!("Cannot flush project: {e}"))?;
    temp.persist(&destination)
        .map_err(|e| format!("Cannot replace project: {}", e.error))?;
    Ok(destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Intent, Session};
    use std::time::Instant;

    fn archive(path: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in entries {
            zip.start_file(
                *name,
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn bounds_and_manifest_validation() {
        assert!(copy_bounded(&b"12345"[..], &mut Vec::new(), 4).is_err());
        let mut bytes = Vec::new();
        copy_bounded(&b"1234"[..], &mut bytes, 4).unwrap();
        assert_eq!(bytes, b"1234");
        let mut manifest = Manifest {
            version: 1,
            title: "deck.pdf".into(),
            notes: Notes::new(),
            slide_targets: BTreeMap::new(),
        };
        manifest.validate(2).unwrap();
        for title in ["", "../deck.pdf", "a\\deck.pdf", "\0", ".."] {
            manifest.title = title.into();
            assert!(manifest.validate(2).is_err());
        }
        manifest.title = "deck.pdf".into();
        manifest.version = 2;
        assert!(manifest.validate(2).is_err());
        manifest.version = 1;
        for (page, seconds) in [(0, 1), (3, 1), (1, 0), (1, 86_401)] {
            manifest.slide_targets = BTreeMap::from([(page, seconds)]);
            assert!(manifest.validate(2).is_err());
        }
        manifest.slide_targets.clear();
        manifest.notes.insert(1, "x".repeat(32 * 1024 + 1));
        assert!(manifest.validate(2).is_err());
    }

    #[test]
    fn malformed_archives_preserve_current_session_and_files() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("deck.pdf");
        std::fs::write(&pdf, b"fixture").unwrap();
        let now = Instant::now();
        let mut session = Session::default();
        session
            .open(PdfDocument::fixture(pdf.clone(), 2), now)
            .unwrap();
        let id = session.presenter(now).deck_id.unwrap();
        session.apply(Intent::Next, now).unwrap();
        let path = dir.path().join("bad.pdfpresent");
        let json = br#"{"version":1,"title":"deck.pdf","notes":{},"slide_targets":{}}"#;
        for entries in [
            vec![("../deck.pdf", &b"pdf"[..]), ("project.json", &json[..])],
            vec![("deck.pdf/", &b"pdf"[..]), ("project.json", &json[..])],
            vec![("deck.pdf", &b"pdf"[..])],
            vec![
                ("deck.pdf", &b"pdf"[..]),
                ("project.json", &json[..]),
                ("extra", &b""[..]),
            ],
            vec![
                ("deck.pdf", &b"pdf"[..]),
                ("project.json", &b"invalid JSON"[..]),
            ],
            vec![
                ("deck.pdf", &b"invalid PDF"[..]),
                ("project.json", &json[..]),
            ],
        ] {
            archive(&path, &entries);
            assert!(
                Project::open(&path)
                    .and_then(|p| session.open_project(p, now))
                    .is_err()
            );
            assert_eq!(session.presenter(now).deck_id, Some(id));
            assert_eq!(session.presenter(now).page, Some(2));
        }
        // Rewrite equal-length names to create a duplicate that ZipWriter itself refuses to write.
        archive(
            &path,
            &[
                ("deck.pdf", b"pdf"),
                ("project.json", json),
                ("fake.pdf", b"pdf"),
            ],
        );
        let mut bytes = std::fs::read(&path).unwrap();
        for offset in (0..=bytes.len() - 8).rev() {
            if &bytes[offset..offset + 8] == b"fake.pdf" {
                bytes[offset..offset + 8].copy_from_slice(b"deck.pdf");
            }
        }
        assert_eq!(
            ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap().len(),
            2
        );
        std::fs::write(&path, bytes).unwrap();
        assert!(Project::open(&path).is_err());
        assert!(session.save_project(id, &pdf, BTreeMap::new()).is_err());
        assert_eq!(std::fs::read(&pdf).unwrap(), b"fixture");
        std::fs::write(&path, b"keep me").unwrap();
        assert!(
            session
                .save_project(id, &path, BTreeMap::from([(3, "bad".into())]))
                .is_err()
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"keep me");
    }

    #[test]
    fn plain_pdf_export_retains_sidecar_notes_and_drafts() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("deck.pdf");
        std::fs::write(&pdf, b"fixture").unwrap();
        let now = Instant::now();
        let mut session = Session::default();
        session
            .open(PdfDocument::fixture(pdf.clone(), 2), now)
            .unwrap();
        let id = session.presenter(now).deck_id.unwrap();
        session.save_note(id, 1, "saved".into()).unwrap();
        session
            .apply(
                Intent::SetSlideTarget {
                    deck_id: id,
                    page: 1,
                    seconds: Some(45),
                },
                now,
            )
            .unwrap();
        assert!(session.presenter(now).project_dirty);
        let path = dir.path().join("deck.pdfpresent");
        session
            .save_project(id, &path, BTreeMap::from([(1, "draft".into())]))
            .unwrap();
        assert!(!session.presenter(now).project_dirty);
        assert!(!session.presenter(now).is_project);
        assert_eq!(session.presenter(now).note, "saved");
        assert_eq!(session.source_path(), Some(pdf.as_path()));
        session.save_note(id, 2, "second".into()).unwrap();
        assert_eq!(notes::load(&pdf, 2).unwrap().get(&1).unwrap(), "saved");
        let mut zip = ZipArchive::new(File::open(path).unwrap()).unwrap();
        assert_eq!(
            zip.by_name("deck.pdf").unwrap().compression(),
            CompressionMethod::Stored
        );
        let manifest: Manifest =
            serde_json::from_reader(zip.by_name("project.json").unwrap()).unwrap();
        assert_eq!(manifest.notes.get(&1).unwrap(), "draft");
        assert_eq!(manifest.slide_targets.get(&1), Some(&45));
    }

    #[test]
    fn round_trip_without_original_and_clone_keeps_private_pdf_alive() {
        let Some(library) = std::env::var_os("PDFIUM_TEST_LIBRARY") else {
            return;
        };
        crate::init_pdfium(Path::new(&library)).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("Original 日本語.pdf");
        let original = include_bytes!("../tests/fixtures/two-pages.pdf");
        std::fs::write(&pdf, original).unwrap();
        let now = Instant::now();
        let mut session = Session::default();
        session.open(PdfDocument::open(&pdf).unwrap(), now).unwrap();
        let id = session.presenter(now).deck_id.unwrap();
        session
            .apply(
                Intent::SetSlideTarget {
                    deck_id: id,
                    page: 2,
                    seconds: Some(86_400),
                },
                now,
            )
            .unwrap();
        let path = dir.path().join("portable.pdfpresent");
        session
            .save_project(id, &path, BTreeMap::from([(2, "speaker notes".into())]))
            .unwrap();
        std::fs::remove_file(&pdf).unwrap();
        session
            .open_project(Project::open(&path).unwrap(), now)
            .unwrap();
        let id = session.presenter(now).deck_id.unwrap();
        assert!(session.presenter(now).is_project);
        assert!(!session.presenter(now).project_dirty);
        assert_eq!(
            session.presenter(now).title.as_deref(),
            Some("Original 日本語.pdf")
        );
        assert_eq!(
            session.source_path(),
            Some(path.canonicalize().unwrap().as_path())
        );
        session.apply(Intent::Next, now).unwrap();
        assert_eq!(session.presenter(now).note, "speaker notes");
        assert_eq!(session.presenter(now).slide_target_seconds, Some(86_400));
        session.save_note(id, 2, "speaker notes".into()).unwrap();
        assert!(!session.presenter(now).project_dirty);
        session.import_notes(id, 1, "imported").unwrap();
        assert!(session.presenter(now).project_dirty);
        let clone = session.document(id).unwrap();
        let temporary = clone.path().to_owned();
        assert_eq!(std::fs::read(&temporary).unwrap(), original);
        assert!(!PathBuf::from(format!("{}.presenter.json", temporary.display())).exists());
        let saved = dir.path().join("saved.pdfpresent");
        session
            .save_project(id, &saved, BTreeMap::from([(2, "committed draft".into())]))
            .unwrap();
        assert_eq!(session.presenter(now).page, Some(2));
        assert_eq!(session.presenter(now).deck_id, Some(id));
        assert_eq!(session.presenter(now).note, "committed draft");
        assert!(!session.presenter(now).project_dirty);
        assert_eq!(
            session.source_path(),
            Some(saved.canonicalize().unwrap().as_path())
        );
        drop(session);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(saved).unwrap();
        assert!(clone.render_png(1).unwrap().starts_with(b"\x89PNG"));
        assert!(temporary.exists());
        drop(clone);
        assert!(!temporary.exists());
    }

    #[test]
    fn save_refuses_a_source_pdf_changed_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("deck.pdf");
        std::fs::write(&pdf, b"fixture").unwrap();
        let document = PdfDocument::fixture(pdf.clone(), 1);
        std::fs::write(&pdf, b"different fixture").unwrap();
        let path = dir.path().join("deck.pdfpresent");
        assert_eq!(
            save(&path, &document, Notes::new(), BTreeMap::new()).unwrap_err(),
            "The PDF changed on disk. Reopen it to continue."
        );
        assert!(!path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn backslash_title_is_saved_as_a_valid_basename() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("back\\slash.pdf");
        std::fs::write(&pdf, b"fixture").unwrap();
        let path = dir.path().join("deck.pdfpresent");
        save(
            &path,
            &PdfDocument::fixture(pdf, 1),
            Notes::new(),
            BTreeMap::new(),
        )
        .unwrap();
        let mut zip = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let manifest: Manifest =
            serde_json::from_reader(zip.by_name("project.json").unwrap()).unwrap();
        assert_eq!(manifest.title, "back_slash.pdf");
    }
}
