use crate::{
    PdfDocument, Project,
    notes::{self, Notes},
    project,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputMode {
    Live,
    Frozen,
    Black,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Intent {
    Next,
    Previous,
    Back,
    Jump {
        page: u32,
    },
    ToggleBlank,
    ToggleFreeze,
    SetOutputMode {
        mode: OutputMode,
    },
    ToggleTimer,
    ResetTimer,
    SetTimerAutoStart {
        enabled: bool,
    },
    SetTarget {
        seconds: u32,
    },
    SetSlideTarget {
        deck_id: u32,
        page: u32,
        seconds: Option<u32>,
    },
    SetNotesFont {
        pixels: u32,
    },
}

#[derive(Clone, Debug, Serialize)]
pub struct PresenterState {
    pub deck_id: Option<u32>,
    pub title: Option<String>,
    pub project_dirty: bool,
    pub is_project: bool,
    pub page: Option<u32>,
    pub next_page: Option<u32>,
    pub audience_page: Option<u32>,
    pub page_count: u32,
    pub can_go_back: bool,
    pub blank: bool,
    pub frozen: bool,
    pub note: String,
    pub notes_font_px: u32,
    pub elapsed_seconds: u64,
    pub remaining_seconds: i64,
    pub slide_seconds: u64,
    pub slide_target_seconds: Option<u32>,
    pub slide_target_remaining_seconds: Option<i64>,
    pub target_seconds: u32,
    pub timer_running: bool,
    pub timer_paused: bool,
    pub timer_auto_start: bool,
    pub time_status: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct AudienceState {
    pub deck_id: Option<u32>,
    pub page: Option<u32>,
    pub blank: bool,
}

/// A project save captured from a session, written outside the session lock.
pub struct ProjectSave {
    deck_id: u32,
    document: PdfDocument,
    notes: Notes,
    slide_targets: BTreeMap<u32, u32>,
    base_notes: Notes,
}

impl ProjectSave {
    pub fn write(&self, path: &Path) -> Result<PathBuf, String> {
        project::save(
            path,
            &self.document,
            self.notes.clone(),
            self.slide_targets.clone(),
        )
    }
}

#[derive(Default)]
pub struct Session {
    document: Option<PdfDocument>,
    source_path: Option<PathBuf>,
    is_project: bool,
    project_dirty: bool,
    deck_id: u32,
    page: u32,
    previous: Option<u32>,
    blank: bool,
    frozen_page: Option<u32>,
    notes: Notes,
    settings: Settings,
    timer: Timer,
    slide_targets: BTreeMap<u32, u32>,
}

struct Settings {
    target: u32,
    notes_font: u32,
    timer_auto_start: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            target: 1200,
            notes_font: 20,
            timer_auto_start: false,
        }
    }
}

struct Timer {
    elapsed: Duration,
    slide: Duration,
    since: Option<Instant>,
    armed: bool,
}
impl Default for Timer {
    fn default() -> Self {
        Self {
            elapsed: Duration::ZERO,
            slide: Duration::ZERO,
            since: None,
            armed: true,
        }
    }
}
impl Timer {
    fn active(&self, now: Instant) -> Duration {
        self.since
            .and_then(|since| now.checked_duration_since(since))
            .unwrap_or_default()
    }
    fn accrue(&mut self, now: Instant) {
        let active = self.active(now);
        self.elapsed = self.elapsed.saturating_add(active);
        self.slide = self.slide.saturating_add(active);
        if self.since.is_some() {
            self.since = Some(now);
        }
    }
}

impl Session {
    pub fn open(&mut self, document: PdfDocument, _now: Instant) -> Result<(), String> {
        let notes = notes::load(document.path(), document.pages())?;
        let deck_id = self.deck_id.checked_add(1).ok_or("Deck ID limit reached")?;
        self.source_path = Some(document.path().to_owned());
        self.is_project = false;
        self.project_dirty = false;
        self.document = Some(document);
        self.deck_id = deck_id;
        self.page = 1;
        self.previous = None;
        self.frozen_page = None;
        self.notes = notes;
        self.slide_targets.clear();
        self.timer = Timer::default();
        Ok(())
    }

    pub fn open_project(&mut self, project: Project, _now: Instant) -> Result<(), String> {
        let deck_id = self.deck_id.checked_add(1).ok_or("Deck ID limit reached")?;
        self.document = Some(project.document);
        self.source_path = Some(project.source);
        self.is_project = true;
        self.project_dirty = false;
        self.deck_id = deck_id;
        self.page = 1;
        self.previous = None;
        self.frozen_page = None;
        self.notes = project.manifest.notes;
        self.slide_targets = project.manifest.slide_targets;
        self.timer = Timer::default();
        Ok(())
    }

    /// Back to the empty state; the new deck ID invalidates anything rendered for the old deck.
    pub fn close(&mut self) -> Result<(), String> {
        let deck_id = self.deck_id.checked_add(1).ok_or("Deck ID limit reached")?;
        *self = Self {
            deck_id,
            ..Self::default()
        };
        Ok(())
    }

    pub fn source_path(&self) -> Option<&Path> {
        self.source_path.as_deref()
    }

    /// Plain-PDF exports leave notes and sidecars unchanged: hosts must retain their drafts.
    /// Project saves commit drafts in memory, so hosts may clear those included drafts.
    pub fn save_project(
        &mut self,
        deck_id: u32,
        path: &Path,
        drafts: BTreeMap<u32, String>,
    ) -> Result<(), String> {
        let save = self.project_snapshot(deck_id, drafts)?;
        let source = save.write(path)?;
        self.finish_project_save(save, source);
        Ok(())
    }

    /// Captures what a project save writes, so hosts can write it without holding the session.
    pub fn project_snapshot(
        &self,
        deck_id: u32,
        drafts: BTreeMap<u32, String>,
    ) -> Result<ProjectSave, String> {
        let document = self.document(deck_id)?;
        let mut notes = self.notes.clone();
        // Empty drafts remove the note, matching save_notes.
        for (page, text) in drafts {
            if text.trim().is_empty() {
                notes.remove(&page);
            } else {
                notes.insert(page, text);
            }
        }
        Ok(ProjectSave {
            deck_id,
            document,
            notes,
            slide_targets: self.slide_targets.clone(),
            base_notes: self.notes.clone(),
        })
    }

    /// Commits a written snapshot; edits made while it was being written win and stay dirty.
    pub fn finish_project_save(&mut self, save: ProjectSave, source: PathBuf) {
        if self.document.is_none() || self.deck_id != save.deck_id {
            return;
        }
        if self.is_project {
            let mut notes = save.notes.clone();
            for page in self.notes.keys().chain(save.base_notes.keys()) {
                if self.notes.get(page) != save.base_notes.get(page) {
                    match self.notes.get(page) {
                        Some(text) => notes.insert(*page, text.clone()),
                        None => notes.remove(page),
                    };
                }
            }
            self.notes = notes;
            self.source_path = Some(source);
        }
        self.project_dirty = (self.is_project && self.notes != save.notes)
            || self.slide_targets != save.slide_targets;
    }

    pub fn apply(&mut self, intent: Intent, now: Instant) -> Result<(), String> {
        match intent {
            Intent::Next | Intent::Previous | Intent::Back | Intent::Jump { .. } => {
                let pages = self.document.as_ref().ok_or("No PDF is open")?.pages();
                let page = match intent {
                    Intent::Next => self.page.saturating_add(1).min(pages),
                    Intent::Previous => self.page.saturating_sub(1).max(1),
                    Intent::Back => self.previous.unwrap_or(self.page),
                    Intent::Jump { page } => page,
                    _ => unreachable!(),
                };
                if !(1..=pages).contains(&page) {
                    return Err("Page is outside the document".into());
                }
                if page != self.page {
                    self.timer.accrue(now);
                    self.timer.slide = Duration::ZERO;
                    if self.settings.timer_auto_start && page > self.page && self.timer.armed {
                        self.timer.since = Some(now);
                        self.timer.armed = false;
                    }
                    self.previous = Some(self.page);
                    self.page = page;
                }
            }
            Intent::ToggleBlank => self.blank = !self.blank,
            Intent::SetOutputMode { mode } => match mode {
                OutputMode::Live => {
                    self.blank = false;
                    self.frozen_page = None;
                }
                OutputMode::Black => {
                    self.blank = true;
                    self.frozen_page = None;
                }
                OutputMode::Frozen => {
                    self.document.as_ref().ok_or("No PDF is open")?;
                    self.blank = false;
                    self.frozen_page.get_or_insert(self.page);
                }
            },
            Intent::ToggleFreeze => {
                self.document.as_ref().ok_or("No PDF is open")?;
                self.frozen_page = if self.frozen_page.is_some() {
                    None
                } else {
                    Some(self.page)
                };
            }
            Intent::ToggleTimer => {
                self.timer.accrue(now);
                self.timer.since = if self.timer.since.is_some() {
                    None
                } else {
                    Some(now)
                };
                self.timer.armed = false;
            }
            Intent::ResetTimer => self.timer = Timer::default(),
            Intent::SetTimerAutoStart { enabled } => self.settings.timer_auto_start = enabled,
            Intent::SetTarget { seconds } => {
                if !(60..=86_400).contains(&seconds) {
                    return Err("Target must be 60–86400 seconds".into());
                }
                self.settings.target = seconds;
            }
            Intent::SetSlideTarget {
                deck_id,
                page,
                seconds,
            } => {
                self.set_slide_targets(deck_id, &[(page, seconds)])?;
            }
            Intent::SetNotesFont { pixels } => {
                if !(12..=48).contains(&pixels) {
                    return Err("Notes font must be 12–48 pixels".into());
                }
                self.settings.notes_font = pixels;
            }
        }
        Ok(())
    }

    fn set_slide_targets(
        &mut self,
        deck_id: u32,
        targets: &[(u32, Option<u32>)],
    ) -> Result<(), String> {
        let pages = self.document(deck_id)?.pages();
        for &(page, seconds) in targets {
            if !(1..=pages).contains(&page) {
                return Err("Page is outside the document".into());
            }
            if seconds.is_some_and(|seconds| !(1..=86_400).contains(&seconds)) {
                return Err("Slide target must be 1–86400 seconds".into());
            }
        }
        for &(page, seconds) in targets {
            if let Some(seconds) = seconds {
                self.project_dirty |= self.slide_targets.insert(page, seconds) != Some(seconds);
            } else {
                self.project_dirty |= self.slide_targets.remove(&page).is_some();
            }
        }
        Ok(())
    }

    pub fn import_slide_targets(&mut self, deck_id: u32, text: &str) -> Result<(), String> {
        let targets: BTreeMap<u32, u32> = serde_json::from_str(text).map_err(|error| {
            format!("Expected a JSON object mapping slide numbers to seconds: {error}")
        })?;
        if targets.is_empty() {
            return Err("The file contains no slide targets".into());
        }
        self.set_slide_targets(
            deck_id,
            &targets
                .into_iter()
                .map(|(page, seconds)| (page, Some(seconds)))
                .collect::<Vec<_>>(),
        )
    }

    pub fn save_note(&mut self, deck_id: u32, page: u32, text: String) -> Result<(), String> {
        self.save_notes(deck_id, [(page, text)])
    }

    pub fn import_notes(&mut self, deck_id: u32, page: u32, text: &str) -> Result<(), String> {
        self.save_notes(deck_id, notes::parse_import(text, page)?)
    }

    fn save_notes(
        &mut self,
        deck_id: u32,
        updates: impl IntoIterator<Item = (u32, String)>,
    ) -> Result<(), String> {
        let document = self.document(deck_id)?;
        let mut notes = self.notes.clone();
        for (page, text) in updates {
            if !(1..=document.pages()).contains(&page) {
                return Err("Notes contain a page outside the document".into());
            }
            if text.trim().is_empty() {
                notes.remove(&page);
            } else {
                notes.insert(page, text);
            }
        }
        if notes == self.notes {
            return Ok(());
        }
        if self.is_project {
            notes::validate(&notes, document.pages())?;
            self.project_dirty |= notes != self.notes;
        } else {
            notes::save(document.path(), document.pages(), &self.notes, &notes)?;
        }
        self.notes = notes;
        Ok(())
    }

    pub fn presenter(&self, now: Instant) -> PresenterState {
        let elapsed_seconds = self
            .timer
            .elapsed
            .saturating_add(self.timer.active(now))
            .as_secs();
        let remaining_seconds =
            i64::from(self.settings.target) - elapsed_seconds.min(i64::MAX as u64) as i64;
        let slide_seconds = self
            .timer
            .slide
            .saturating_add(self.timer.active(now))
            .as_secs();
        let slide_target_seconds = self
            .document
            .as_ref()
            .and_then(|_| self.slide_targets.get(&self.page).copied());
        PresenterState {
            deck_id: self.document.as_ref().map(|_| self.deck_id),
            title: self
                .document
                .as_ref()
                .map(|document| document.title().to_owned()),
            project_dirty: self.project_dirty,
            is_project: self.is_project,
            page: self.document.as_ref().map(|_| self.page),
            next_page: self
                .document
                .as_ref()
                .and_then(|document| (self.page < document.pages()).then(|| self.page + 1)),
            audience_page: self.audience().page,
            page_count: self.document.as_ref().map_or(0, PdfDocument::pages),
            can_go_back: self.previous.is_some(),
            blank: self.blank,
            frozen: self.frozen_page.is_some(),
            note: self.notes.get(&self.page).cloned().unwrap_or_default(),
            notes_font_px: self.settings.notes_font,
            elapsed_seconds,
            remaining_seconds,
            slide_seconds,
            slide_target_seconds,
            slide_target_remaining_seconds: slide_target_seconds
                .map(|target| i64::from(target) - (slide_seconds.min(i64::MAX as u64) as i64)),
            target_seconds: self.settings.target,
            timer_running: self.timer.since.is_some(),
            timer_paused: !self.timer.armed && self.timer.since.is_none(),
            timer_auto_start: self.settings.timer_auto_start,
            time_status: if remaining_seconds < 0 {
                "over"
            } else if remaining_seconds <= 60 {
                "low"
            } else {
                "normal"
            }
            .into(),
        }
    }

    pub fn audience(&self) -> AudienceState {
        AudienceState {
            deck_id: self.document.as_ref().map(|_| self.deck_id),
            page: self
                .document
                .as_ref()
                .filter(|_| !self.blank)
                .map(|_| self.frozen_page.unwrap_or(self.page)),
            blank: self.blank,
        }
    }

    pub fn document(&self, deck_id: u32) -> Result<PdfDocument, String> {
        self.document
            .as_ref()
            .filter(|_| self.deck_id == deck_id)
            .cloned()
            .ok_or_else(|| "No matching PDF is open".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn document(dir: &Path, name: &str) -> PdfDocument {
        let path = dir.join(name);
        std::fs::write(
            &path,
            b"test fixture; renderer is not used in session tests",
        )
        .unwrap();
        PdfDocument::fixture(path, 3)
    }
    use std::path::Path;

    #[test]
    fn imports_merge_only_after_full_validation() {
        let now = Instant::now();
        let dir = tempfile::tempdir().unwrap();
        let deck = document(dir.path(), "deck.pdf");
        let mut session = Session::default();
        session.open(deck.clone(), now).unwrap();
        let id = session.presenter(now).deck_id.unwrap();
        session.import_notes(id, 2, "Current slide only").unwrap();
        session
            .import_notes(id, 2, "# Speaker notes\r\n\r\n### Slide 1: Introduction\r\nFirst\r\n\r\n### Slide 3 — Wrap-up\r\n**Third**")
            .unwrap();
        for (page, expected) in [(1, "First"), (2, "Current slide only"), (3, "**Third**")] {
            session.apply(Intent::Jump { page }, now).unwrap();
            assert_eq!(session.presenter(now).note, expected);
        }
        for invalid in [
            "## Slide 1\nReplacement\n## Slide 4\nInvalid",
            "## Slide 1\nA\n## Slide 1\nB",
            "   ",
        ] {
            assert!(session.import_notes(id, 1, invalid).is_err());
        }
        assert_eq!(
            notes::load(deck.path(), 3).unwrap(),
            Notes::from([
                (1, "First".into()),
                (2, "Current slide only".into()),
                (3, "**Third**".into())
            ])
        );
        session
            .import_slide_targets(id, r#"{"1":45,"3":90}"#)
            .unwrap();
        for invalid in [
            r#"{"1":60,"4":90}"#,
            r#"{"1":60,"2":0}"#,
            r#"{"1":60,"2":null}"#,
            "{}",
        ] {
            assert!(session.import_slide_targets(id, invalid).is_err());
        }
        assert_eq!(session.slide_targets, BTreeMap::from([(1, 45), (3, 90)]));
        session.import_slide_targets(id, r#"{"1":30}"#).unwrap();
        assert_eq!(session.slide_targets, BTreeMap::from([(1, 30), (3, 90)]));
        session.open(deck, now).unwrap();
        assert!(session.import_notes(id, 1, "Stale deck").is_err());
        assert!(session.import_slide_targets(id, r#"{"1":5}"#).is_err());
        assert_eq!(session.presenter(now).slide_target_seconds, None);
        assert_eq!(session.presenter(now).note, "First");
    }

    #[test]
    fn defaults_navigation_history_and_output() {
        let now = Instant::now();
        let mut session = Session::default();
        let state = session.presenter(now);
        assert_eq!(
            (state.deck_id, state.page, state.page_count),
            (None, None, 0)
        );
        assert_eq!((state.target_seconds, state.notes_font_px), (1200, 20));
        assert_eq!(state.time_status, "normal");
        assert!(!state.timer_running);
        assert!(!state.timer_paused);
        assert_eq!(state.audience_page, None);
        assert!(session.apply(Intent::Next, now).is_err());
        let dir = tempfile::tempdir().unwrap();
        session.open(document(dir.path(), "deck.pdf"), now).unwrap();
        assert_eq!(session.presenter(now).next_page, Some(2));
        session.apply(Intent::Previous, now).unwrap();
        session.apply(Intent::Back, now).unwrap();
        assert!(!session.presenter(now).timer_running);
        assert!(!session.presenter(now).can_go_back);
        session.apply(Intent::ToggleFreeze, now).unwrap();
        session.apply(Intent::Next, now).unwrap();
        let state = session.presenter(now);
        assert_eq!((state.page, state.audience_page), (Some(2), Some(1)));
        assert!(state.can_go_back);
        assert_eq!(session.audience().page, Some(1));
        session.apply(Intent::ToggleBlank, now).unwrap();
        assert_eq!(session.presenter(now).audience_page, None);
        assert_eq!(session.audience().page, None);
        session.apply(Intent::Jump { page: 3 }, now).unwrap();
        session.apply(Intent::Next, now).unwrap();
        assert_eq!(session.presenter(now).next_page, None);
        session.apply(Intent::Back, now).unwrap();
        assert_eq!(session.presenter(now).page, Some(2));
        session.apply(Intent::Back, now).unwrap();
        assert_eq!(session.presenter(now).page, Some(3));
        session.apply(Intent::ToggleBlank, now).unwrap();
        assert_eq!(session.audience().page, Some(1));
        session.apply(Intent::ToggleFreeze, now).unwrap();
        assert_eq!(session.audience().page, Some(3));
        for page in [0, 4, u32::MAX] {
            assert!(session.apply(Intent::Jump { page }, now).is_err());
        }
        assert_eq!(session.presenter(now).page, Some(3));
        let audience = serde_json::to_value(session.audience()).unwrap();
        assert_eq!(audience.as_object().unwrap().len(), 3);
        let intent: Intent = serde_json::from_str(r#"{"type":"jump","page":1}"#).unwrap();
        session.apply(intent, now).unwrap();
        assert_eq!(session.presenter(now).page, Some(1));
    }

    #[test]
    fn output_mode_is_atomic_and_freeze_preserves_its_page() {
        let now = Instant::now();
        let mut session = Session::default();
        let set = |mode| Intent::SetOutputMode { mode };
        let frozen: Intent =
            serde_json::from_str(r#"{"type":"set_output_mode","mode":"frozen"}"#).unwrap();
        assert_eq!(session.apply(frozen, now).unwrap_err(), "No PDF is open");
        assert!(!session.presenter(now).blank);
        assert!(!session.presenter(now).frozen);
        session.apply(set(OutputMode::Black), now).unwrap();
        assert!(session.presenter(now).blank);
        assert_eq!(session.audience().page, None);
        assert!(session.apply(set(OutputMode::Frozen), now).is_err());
        assert!(session.presenter(now).blank);
        session.apply(set(OutputMode::Live), now).unwrap();

        let dir = tempfile::tempdir().unwrap();
        session.open(document(dir.path(), "deck.pdf"), now).unwrap();
        session.apply(set(OutputMode::Frozen), now).unwrap();
        assert_eq!(session.audience().page, Some(1));
        session.apply(Intent::Next, now).unwrap();
        session.apply(set(OutputMode::Frozen), now).unwrap();
        assert_eq!(session.audience().page, Some(1));
        session.apply(Intent::ToggleBlank, now).unwrap();
        assert_eq!(session.audience().page, None);
        session.apply(set(OutputMode::Live), now).unwrap();
        let state = session.presenter(now);
        assert_eq!(
            (state.page, state.audience_page, state.blank, state.frozen),
            (Some(2), Some(2), false, false)
        );
        session.apply(set(OutputMode::Frozen), now).unwrap();
        assert_eq!(session.audience().page, Some(2));
        session.apply(set(OutputMode::Black), now).unwrap();
        assert!(session.presenter(now).blank);
        assert!(!session.presenter(now).frozen);
        session.apply(Intent::ToggleBlank, now).unwrap();
        assert_eq!(session.audience().page, Some(2));
        assert_eq!(serde_json::to_value(OutputMode::Black).unwrap(), "black");
    }

    #[test]
    fn zero_elapsed_manual_pause_is_distinct_from_armed() {
        let now = Instant::now();
        let mut session = Session::default();
        session.apply(Intent::ToggleTimer, now).unwrap();
        assert!(!session.presenter(now).timer_paused);
        session.apply(Intent::ToggleTimer, now).unwrap();
        let paused = session.presenter(now);
        assert_eq!(paused.elapsed_seconds, 0);
        assert!(paused.timer_paused);
        assert!(!paused.timer_running);
        session.apply(Intent::ResetTimer, now).unwrap();
        assert!(!session.presenter(now).timer_paused);
    }

    #[test]
    fn timer_pause_navigation_reset_and_overrun() {
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        let now = Instant::now();
        let at = |seconds| now + Duration::from_secs(seconds);
        session.open(document(dir.path(), "deck.pdf"), now).unwrap();
        session
            .apply(Intent::SetTarget { seconds: 120 }, now)
            .unwrap();
        session.apply(Intent::Next, at(1)).unwrap();
        session.apply(Intent::Jump { page: 3 }, at(2)).unwrap();
        assert_eq!(session.presenter(at(9)).elapsed_seconds, 0);
        assert!(!session.presenter(at(9)).timer_running);
        session.apply(Intent::ToggleTimer, at(10)).unwrap();
        assert_eq!(session.presenter(at(20)).elapsed_seconds, 10);
        assert_eq!(session.presenter(at(20)).slide_seconds, 10);
        session.apply(Intent::ToggleTimer, at(30)).unwrap();
        session.apply(Intent::Previous, at(40)).unwrap();
        assert_eq!(session.presenter(at(50)).elapsed_seconds, 20);
        assert_eq!(session.presenter(at(50)).slide_seconds, 0);
        session.apply(Intent::Next, at(55)).unwrap();
        assert!(!session.presenter(at(55)).timer_running);
        session.apply(Intent::ToggleTimer, at(60)).unwrap();
        let low = session.presenter(at(100));
        assert_eq!(
            (
                low.elapsed_seconds,
                low.slide_seconds,
                low.remaining_seconds
            ),
            (60, 40, 60)
        );
        assert_eq!(low.time_status, "low");
        assert_eq!(session.presenter(at(160)).remaining_seconds, 0);
        assert_eq!(session.presenter(at(161)).time_status, "over");
        session.apply(Intent::ResetTimer, at(170)).unwrap();
        let reset = session.presenter(at(190));
        assert_eq!((reset.elapsed_seconds, reset.slide_seconds), (0, 0));
        assert!(!reset.timer_running);
        session.apply(Intent::Previous, at(200)).unwrap();
        assert!(!session.presenter(at(200)).timer_running);
        session.apply(Intent::Next, at(210)).unwrap();
        assert_eq!(session.presenter(at(215)).elapsed_seconds, 0);
    }

    #[test]
    fn notes_explicit_targets_and_failed_open_are_transactional() {
        let dir = tempfile::tempdir().unwrap();
        let now = Instant::now();
        let mut session = Session::default();
        let first = document(dir.path(), "first.pdf");
        session.open(first.clone(), now).unwrap();
        let first_id = session.presenter(now).deck_id.unwrap();
        let sidecar = dir.path().join("first.pdf.presenter.json");
        assert!(!sidecar.exists());
        session.apply(Intent::Next, now).unwrap();
        session
            .save_note(first_id, 1, "note for previous page".into())
            .unwrap();
        assert!(session.presenter(now).note.is_empty());
        session.apply(Intent::Previous, now).unwrap();
        assert_eq!(session.presenter(now).note, "note for previous page");
        assert!(session.save_note(first_id, 0, "bad".into()).is_err());
        assert!(session.save_note(first_id, 4, "bad".into()).is_err());
        assert!(
            session
                .save_note(first_id, 1, "x".repeat(32 * 1024 + 1))
                .is_err()
        );
        assert_eq!(session.presenter(now).note, "note for previous page");
        std::fs::write(&sidecar, "broken JSON").unwrap();
        assert!(
            session
                .save_note(first_id, 1, "replacement".into())
                .is_err()
        );
        assert_eq!(session.presenter(now).note, "note for previous page");
        assert!(session.open(first, now).is_err());
        assert_eq!(session.presenter(now).deck_id, Some(first_id));
        assert_eq!(std::fs::read_to_string(&sidecar).unwrap(), "broken JSON");
        std::fs::remove_file(&sidecar).unwrap();
        std::fs::create_dir(&sidecar).unwrap();
        assert!(
            session
                .save_note(first_id, 1, "replacement".into())
                .is_err()
        );
        assert_eq!(session.presenter(now).note, "note for previous page");
        let second = document(dir.path(), "second.pdf");
        session.open(second.clone(), now).unwrap();
        let second_id = session.presenter(now).deck_id.unwrap();
        assert_ne!(first_id, second_id);
        assert!(session.save_note(first_id, 1, "stale".into()).is_err());
        assert!(session.document(first_id).is_err());
        session.save_note(second_id, 2, "persisted".into()).unwrap();
        session.open(second, now).unwrap();
        session.apply(Intent::Next, now).unwrap();
        assert_eq!(session.presenter(now).note, "persisted");
    }

    #[test]
    fn slide_targets_validate_explicit_deck_page_and_seconds() {
        let now = Instant::now();
        let mut session = Session::default();
        let set = |deck_id, page, seconds| Intent::SetSlideTarget {
            deck_id,
            page,
            seconds,
        };
        assert_eq!(
            session.apply(set(1, 1, Some(1)), now).unwrap_err(),
            "No matching PDF is open"
        );
        assert!(session.slide_targets.is_empty());
        let dir = tempfile::tempdir().unwrap();
        session.open(document(dir.path(), "deck.pdf"), now).unwrap();
        let deck_id = session.presenter(now).deck_id.unwrap();
        session.apply(set(deck_id, 1, Some(1)), now).unwrap();
        session.apply(set(deck_id, 2, Some(86_400)), now).unwrap();
        for (intent, error) in [
            (set(deck_id + 1, 1, None), "No matching PDF is open"),
            (set(deck_id, 0, Some(1)), "Page is outside the document"),
            (set(deck_id, 4, Some(1)), "Page is outside the document"),
            (
                set(deck_id, 1, Some(0)),
                "Slide target must be 1–86400 seconds",
            ),
            (
                set(deck_id, 2, Some(86_401)),
                "Slide target must be 1–86400 seconds",
            ),
        ] {
            assert_eq!(session.apply(intent, now).unwrap_err(), error);
            assert_eq!(session.slide_targets, BTreeMap::from([(1, 1), (2, 86_400)]));
        }
        for json in [
            serde_json::json!({"type":"set_slide_target", "deck_id":deck_id, "page":1, "seconds":45}),
            serde_json::json!({"type":"set_slide_target", "deck_id":deck_id, "page":1, "seconds":null}),
            serde_json::json!({"type":"set_slide_target", "deck_id":deck_id, "page":2}),
        ] {
            let expected = json["seconds"].as_u64().map(|seconds| seconds as u32);
            let page = json["page"].as_u64().unwrap() as u32;
            let intent = serde_json::from_value(json).unwrap();
            session.apply(intent, now).unwrap();
            assert_eq!(session.slide_targets.get(&page).copied(), expected);
        }
        let state = serde_json::to_value(session.presenter(now)).unwrap();
        assert_eq!(
            state.get("slide_target_seconds"),
            Some(&serde_json::Value::Null)
        );
        assert_eq!(
            state.get("slide_target_remaining_seconds"),
            Some(&serde_json::Value::Null)
        );
        assert_eq!(
            serde_json::to_value(session.audience()).unwrap(),
            serde_json::json!({"deck_id":deck_id, "page":1, "blank":false})
        );
    }

    #[test]
    fn slide_target_tracks_active_visit_and_resets_only_on_successful_open() {
        let dir = tempfile::tempdir().unwrap();
        let deck = document(dir.path(), "deck.pdf");
        let now = Instant::now();
        let at = |seconds| now + Duration::from_secs(seconds);
        let mut session = Session::default();
        session.open(deck.clone(), now).unwrap();
        let deck_id = session.presenter(now).deck_id.unwrap();
        session
            .apply(
                Intent::SetSlideTarget {
                    deck_id,
                    page: 2,
                    seconds: Some(5),
                },
                now,
            )
            .unwrap();
        session
            .apply(Intent::SetTimerAutoStart { enabled: true }, at(9))
            .unwrap();
        assert!(!session.presenter(at(9)).timer_running);
        session.apply(Intent::Next, at(10)).unwrap();
        assert!(session.presenter(at(10)).timer_running);
        for (second, remaining) in [(14, 1), (15, 0), (16, -1)] {
            assert_eq!(
                session.presenter(at(second)).slide_target_remaining_seconds,
                Some(remaining)
            );
        }
        session.apply(Intent::ToggleBlank, at(16)).unwrap();
        session.apply(Intent::ToggleFreeze, at(16)).unwrap();
        session.apply(Intent::ToggleTimer, at(16)).unwrap();
        let paused = session.presenter(at(20));
        assert_eq!(paused.slide_target_seconds, Some(5));
        assert_eq!(paused.slide_target_remaining_seconds, Some(-1));
        session.apply(Intent::ToggleTimer, at(21)).unwrap();
        session.apply(Intent::Previous, at(22)).unwrap();
        assert_eq!(
            session.presenter(at(23)).slide_target_remaining_seconds,
            None
        );
        session.apply(Intent::Next, at(24)).unwrap();
        let revisit = session.presenter(at(26));
        assert_eq!((revisit.elapsed_seconds, revisit.slide_seconds), (11, 2));
        assert_eq!(revisit.slide_target_remaining_seconds, Some(3));
        session.apply(Intent::ResetTimer, at(27)).unwrap();
        assert_eq!(
            session.presenter(at(28)).slide_target_remaining_seconds,
            Some(5)
        );

        let sidecar = dir.path().join("deck.pdf.presenter.json");
        assert!(!sidecar.exists());
        std::fs::write(&sidecar, "broken JSON").unwrap();
        assert!(session.open(deck.clone(), at(29)).is_err());
        assert_eq!(session.presenter(at(29)).slide_target_seconds, Some(5));
        std::fs::remove_file(sidecar).unwrap();
        session.open(deck, at(30)).unwrap();
        session.apply(Intent::Next, at(31)).unwrap();
        let reopened = session.presenter(at(31));
        assert!(reopened.timer_auto_start);
        assert!(reopened.timer_running);
        assert_eq!(reopened.page, Some(2));
        assert_eq!(reopened.slide_target_seconds, None);
        assert_eq!(reopened.slide_target_remaining_seconds, None);
    }

    #[test]
    fn new_deck_preserves_settings_and_black_only() {
        let dir = tempfile::tempdir().unwrap();
        let now = Instant::now();
        let mut session = Session::default();
        session
            .open(document(dir.path(), "first.pdf"), now)
            .unwrap();
        session
            .apply(Intent::SetTarget { seconds: 60 }, now)
            .unwrap();
        session
            .apply(Intent::SetTarget { seconds: 86_400 }, now)
            .unwrap();
        session
            .apply(Intent::SetTarget { seconds: 3600 }, now)
            .unwrap();
        session
            .apply(Intent::SetNotesFont { pixels: 12 }, now)
            .unwrap();
        session
            .apply(Intent::SetNotesFont { pixels: 48 }, now)
            .unwrap();
        for seconds in [0, 59, 86_401, u32::MAX] {
            assert!(session.apply(Intent::SetTarget { seconds }, now).is_err());
        }
        for pixels in [0, 11, 49, u32::MAX] {
            assert!(session.apply(Intent::SetNotesFont { pixels }, now).is_err());
        }
        session.apply(Intent::Next, now).unwrap();
        session.apply(Intent::ToggleFreeze, now).unwrap();
        session.apply(Intent::ToggleBlank, now).unwrap();
        session
            .open(
                document(dir.path(), "second.pdf"),
                now + Duration::from_secs(10),
            )
            .unwrap();
        let state = session.presenter(now + Duration::from_secs(20));
        assert_eq!(
            (state.page, state.target_seconds, state.notes_font_px),
            (Some(1), 3600, 48)
        );
        assert_eq!(state.elapsed_seconds, 0);
        assert!(!state.timer_running);
        assert!(!state.frozen);
        assert!(state.blank);
        session.apply(Intent::Back, now).unwrap();
        assert_eq!(session.presenter(now).page, Some(1));
        session.apply(Intent::ToggleBlank, now).unwrap();
        assert_eq!(session.audience().page, Some(1));
    }

    #[test]
    fn edits_during_project_write_win_and_stay_dirty() {
        let now = Instant::now();
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        session.open(document(dir.path(), "deck.pdf"), now).unwrap();
        let id = session.presenter(now).deck_id.unwrap();
        // Project decks need PDFium to open; flip the flag to exercise project semantics.
        session.is_project = true;
        session.save_note(id, 1, "one".into()).unwrap();
        session.save_note(id, 2, "two".into()).unwrap();
        let save = session
            .project_snapshot(id, BTreeMap::from([(3, "draft".into())]))
            .unwrap();
        session.save_note(id, 1, "edited".into()).unwrap();
        session.save_note(id, 2, String::new()).unwrap();
        let path = dir.path().join("deck.pdfpresent");
        let source = save.write(&path).unwrap();
        session.finish_project_save(save, source.clone());
        assert_eq!(
            session.notes,
            Notes::from([(1, "edited".into()), (3, "draft".into())])
        );
        assert_eq!(session.source_path(), Some(source.as_path()));
        assert!(session.presenter(now).project_dirty);

        let save = session.project_snapshot(id, BTreeMap::new()).unwrap();
        let source = save.write(&path).unwrap();
        session.finish_project_save(save, source);
        assert!(!session.presenter(now).project_dirty);
    }

    #[test]
    fn empty_note_removes_entry_without_creating_sidecar() {
        let now = Instant::now();
        let dir = tempfile::tempdir().unwrap();
        let mut session = Session::default();
        session.open(document(dir.path(), "deck.pdf"), now).unwrap();
        let id = session.presenter(now).deck_id.unwrap();
        let sidecar = dir.path().join("deck.pdf.presenter.json");
        session.save_note(id, 1, "  \n".into()).unwrap();
        assert!(!sidecar.exists());
        assert!(session.save_note(id, 4, String::new()).is_err());
        session.save_note(id, 1, "keep".into()).unwrap();
        session.save_note(id, 2, "drop".into()).unwrap();
        session.save_note(id, 2, " ".into()).unwrap();
        assert_eq!(
            std::fs::read_to_string(&sidecar).unwrap(),
            r#"{"1":"keep"}"#
        );

        session.is_project = true;
        session.save_note(id, 3, String::new()).unwrap();
        assert!(!session.presenter(now).project_dirty);
        session.save_note(id, 1, String::new()).unwrap();
        assert!(session.notes.is_empty());
        assert!(session.presenter(now).project_dirty);
    }
}
