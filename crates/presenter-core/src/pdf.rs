use std::{
    path::{Path, PathBuf},
    process::Command,
};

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
        if !path.is_file() {
            return Err("PDF must be a regular file".into());
        }
        let output = Command::new("pdfinfo")
            .env("LC_ALL", "C")
            .arg(&path)
            .output()
            .map_err(|e| format!("Cannot run pdfinfo (install Poppler): {e}"))?;
        if !output.status.success() {
            return Err(format!(
                "pdfinfo failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        let text = std::str::from_utf8(&output.stdout).map_err(|_| "Invalid pdfinfo output")?;
        Ok(Self {
            path,
            pages: parse_pages(text)?,
        })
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
        let page = page.to_string();
        let output = Command::new("pdftoppm")
            .args([
                "-f",
                &page,
                "-l",
                &page,
                "-singlefile",
                "-scale-to",
                "1920",
                "-png",
            ])
            .arg(&self.path)
            .output()
            .map_err(|e| format!("Cannot run pdftoppm (install Poppler): {e}"))?;
        if !output.status.success() {
            return Err(format!(
                "pdftoppm failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        if !output.stdout.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("Renderer did not return a PNG".into());
        }
        Ok(output.stdout)
    }

    #[cfg(test)]
    pub(crate) fn fixture(path: PathBuf, pages: u32) -> Self {
        Self { path, pages }
    }
}

fn parse_pages(text: &str) -> Result<u32, String> {
    let mut fields = text.lines().filter_map(|line| line.strip_prefix("Pages:"));
    let pages = fields
        .next()
        .and_then(|value| value.trim().parse::<u32>().ok())
        .filter(|&value| value > 0)
        .ok_or("pdfinfo returned no valid page count")?;
    if fields.next().is_some() {
        return Err("pdfinfo returned duplicate page counts".into());
    }
    Ok(pages)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_metadata_and_paths() {
        assert_eq!(parse_pages("Title: example\nPages:  2\n").unwrap(), 2);
        for invalid in [
            "",
            "Pages: 0",
            "Pages: -1",
            "Pages: 2.5",
            "Pages: 4294967296",
            "Pages: 1\nPages: 2",
        ] {
            assert!(parse_pages(invalid).is_err(), "{invalid}");
        }
        let dir = tempfile::tempdir().unwrap();
        assert!(PdfDocument::open(dir.path()).is_err());
        assert!(PdfDocument::open(&dir.path().join("missing.pdf")).is_err());
        let document = PdfDocument::fixture(dir.path().join("missing.pdf"), 2);
        assert!(document.render_png(0).is_err());
        assert!(document.render_png(3).is_err());
    }

    #[test]
    #[ignore = "requires Poppler pdfinfo and pdftoppm on PATH"]
    fn generated_two_page_pdf_renders() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("-deck with spaces.pdf");
        std::fs::write(&path, include_bytes!("../tests/fixtures/two-pages.pdf")).unwrap();
        let document = PdfDocument::open(&path).unwrap();
        assert_eq!(document.pages(), 2);
        assert_eq!(document.path(), path.canonicalize().unwrap());
        for page in 1..=2 {
            assert!(
                document
                    .render_png(page)
                    .unwrap()
                    .starts_with(b"\x89PNG\r\n\x1a\n")
            );
        }
        let mut session = crate::Session::default();
        session.open(document, std::time::Instant::now()).unwrap();
        assert_eq!(session.audience().page, Some(1));
    }
}
