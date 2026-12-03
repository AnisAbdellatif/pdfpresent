use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub(crate) type Notes = BTreeMap<u32, String>;
const MAX_NOTE: usize = 32 * 1024;
const MAX_FILE: usize = 4 * 1024 * 1024;

fn sidecar(pdf: &Path) -> PathBuf {
    let mut name = pdf.as_os_str().to_os_string();
    name.push(".presenter.json");
    PathBuf::from(name)
}

pub(crate) fn validate(notes: &Notes, pages: u32) -> Result<(), String> {
    for (&page, text) in notes {
        if !(1..=pages).contains(&page) {
            return Err("Notes contain a page outside the document".into());
        }
        if text.len() > MAX_NOTE {
            return Err("Note exceeds 32 KiB".into());
        }
    }
    if serde_json::to_vec(notes).map_err(|e| e.to_string())?.len() > MAX_FILE {
        return Err("Notes exceed 4 MiB".into());
    }
    Ok(())
}

pub(crate) fn parse_import(text: &str, current_page: u32) -> Result<Notes, String> {
    let mut notes = Notes::new();
    let mut page = None;
    let mut body = Vec::new();
    let mut finish = |page, body: &mut Vec<&str>| -> Result<(), String> {
        let note = body.join("\n");
        body.clear();
        if note.trim().is_empty() {
            return Err(format!("Notes for slide {page} are empty"));
        }
        if notes.insert(page, note.trim_matches('\n').into()).is_some() {
            return Err(format!("Notes repeat slide {page}"));
        }
        Ok(())
    };
    for line in text.lines() {
        let heading = line.trim_start_matches('#');
        let level = line.len() - heading.len();
        if (1..=6).contains(&level)
            && let Some((word, number)) = heading.trim_start().split_at_checked(5)
            && word.eq_ignore_ascii_case("slide")
            && number.starts_with(char::is_whitespace)
        {
            let next = number
                .split(|c: char| c == ':' || c.is_whitespace())
                .find(|part| !part.is_empty())
                .and_then(|part| part.parse::<u32>().ok())
                .ok_or("Use a heading like ## Slide 3: Title")?;
            if let Some(page) = page {
                finish(page, &mut body)?;
            } else {
                body.clear();
            }
            page = Some(next);
        } else {
            body.push(line);
        }
    }
    finish(page.unwrap_or(current_page), &mut body)?;
    Ok(notes)
}

pub(crate) fn load(pdf: &Path, pages: u32) -> Result<Notes, String> {
    let path = sidecar(pdf);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Notes::new()),
        Err(error) => return Err(format!("Cannot inspect notes: {error}")),
    };
    if !metadata.is_file() {
        return Err("Notes sidecar must be a regular file".into());
    }
    let file = File::open(path).map_err(|e| format!("Cannot read notes: {e}"))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("Cannot inspect notes: {e}"))?;
    if !metadata.is_file() || metadata.len() > MAX_FILE as u64 {
        return Err("Notes sidecar must be a regular file no larger than 4 MiB".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Cannot read notes: {e}"))?;
    if bytes.len() > MAX_FILE {
        return Err("Notes sidecar exceeds 4 MiB".into());
    }
    let notes = serde_json::from_slice(&bytes).map_err(|e| format!("Invalid notes JSON: {e}"))?;
    validate(&notes, pages)?;
    Ok(notes)
}

pub(crate) fn save(pdf: &Path, pages: u32, previous: &Notes, notes: &Notes) -> Result<(), String> {
    validate(notes, pages)?;
    let bytes = serde_json::to_vec(notes).map_err(|e| format!("Cannot encode notes: {e}"))?;
    if bytes.len() > MAX_FILE {
        return Err("Notes sidecar exceeds 4 MiB".into());
    }
    // shortcut: detect completed external edits; add file locking if simultaneous writers are supported.
    if &load(pdf, pages)? != previous {
        return Err("Notes changed on disk; reopen the PDF before saving".into());
    }
    let path = sidecar(pdf);
    let mut temp =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Notes path has no parent")?)
            .map_err(|e| format!("Cannot create notes temporary file: {e}"))?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| format!("Cannot write notes: {e}"))?;
    temp.persist(&path)
        .map_err(|e| format!("Cannot replace notes: {}", e.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_and_invalid_sidecars_are_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("deck.pdf");
        assert!(load(&pdf, 2).unwrap().is_empty());
        assert!(!sidecar(&pdf).exists());
        let mut notes = Notes::from([(1, "plain <script> text".into())]);
        save(&pdf, 2, &Notes::new(), &notes).unwrap();
        let previous = load(&pdf, 2).unwrap();
        assert_eq!(previous, notes);
        notes.insert(1, "a".repeat(MAX_NOTE));
        assert!(save(&pdf, 2, &Notes::new(), &notes).is_err());
        assert_eq!(load(&pdf, 2).unwrap(), previous);
        save(&pdf, 2, &previous, &notes).unwrap();
        assert_eq!(load(&pdf, 2).unwrap(), notes);
        let previous = notes.clone();
        notes.insert(2, "a".repeat(MAX_NOTE + 1));
        assert!(save(&pdf, 2, &previous, &notes).is_err());
        assert_eq!(load(&pdf, 2).unwrap().len(), 1);
        for invalid in ["{", "[]", "{\"0\":\"bad\"}", "{\"3\":\"bad\"}", "{\"1\":7}"] {
            fs::write(sidecar(&pdf), invalid).unwrap();
            assert!(load(&pdf, 2).is_err(), "{invalid}");
            assert!(save(&pdf, 2, &Notes::new(), &Notes::new()).is_err());
            assert_eq!(fs::read_to_string(sidecar(&pdf)).unwrap(), invalid);
        }
        let file = File::create(sidecar(&pdf)).unwrap();
        file.set_len(MAX_FILE as u64 + 1).unwrap();
        assert!(load(&pdf, 2).is_err());
        fs::remove_file(sidecar(&pdf)).unwrap();
        fs::create_dir(sidecar(&pdf)).unwrap();
        assert!(load(&pdf, 2).is_err());
    }

    #[test]
    fn serialized_size_is_bounded_even_with_escaping() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("deck.pdf");
        let notes = (1..=22).map(|page| (page, "\0".repeat(MAX_NOTE))).collect();
        assert!(save(&pdf, 22, &Notes::new(), &notes).is_err());
        assert!(!sidecar(&pdf).exists());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_sidecar_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("deck.pdf");
        let target = dir.path().join("target.json");
        fs::write(&target, "{}").unwrap();
        std::os::unix::fs::symlink(&target, sidecar(&pdf)).unwrap();
        assert!(load(&pdf, 1).is_err());
        assert!(save(&pdf, 1, &Notes::new(), &Notes::new()).is_err());
        assert_eq!(fs::read_to_string(target).unwrap(), "{}");
    }

    #[test]
    fn headings_accept_markdown_variants() {
        let notes = parse_import(
            "## slide 2\nTwo\n##Slide 3\nSlides 3\nSlide 3\n#### SLIDE 4: x\nFour",
            1,
        )
        .unwrap();
        assert_eq!(
            notes,
            Notes::from([
                (2, "Two".into()),
                (3, "Slides 3\nSlide 3".into()),
                (4, "Four".into()),
            ])
        );
    }
}
