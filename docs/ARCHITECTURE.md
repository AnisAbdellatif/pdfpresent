# PDFPresent — architecture

## Scope and dependencies

- `crates/presenter-core`: local PDF inspection/rasterization via PDFium, notes files, presentation state and timing. No Tauri, window types, or platform-specific paths. Offline: no PDF bytes, notes, or timings leave the machine.
- `src-tauri`: `pdfpresent` binary, command authorization and mapping, native dialog, windows/monitors, updates, CLI. The opt-in `desktop` feature builds Tauri v2. Without it, `--check <file.pdf>` exercises the same PDF and session path without a display or WebKit. Desktop uses only local bundled assets; no shell plugin or broad file/asset access.
- `ui`: static HTML/CSS/ES modules, no frontend build chain. Reacts to state, requests images on demand, sends intents, and formats the numbers and local wall clock. The presenter stores validated widget layout preferences in versioned localStorage, independent of the deck and audience. Does not advance slides, determine timer state, read files, or store notes.

Layout contributors: `ui/layout-presets.js` defines ordered node placement for the built-in Standard and Notes focus presets; `ui/presenter-layouts.css` controls their visual geometry. The Custom layout places widgets on a 12 x 8 grid (`ui/layout.js` validates and stores the cells plus named saved layouts in localStorage; `ui/layout-editor.js` handles drag, resize, add/remove and the saved list), and reuses the Standard widget styling in `ui/presenter-layouts.css`.

## Core contract

```rust
// pdf.rs
#[derive(Clone, Debug)]
pub struct PdfDocument { /* canonical path and validated positive page count */ }
impl PdfDocument {
    pub fn open(path: &Path) -> Result<Self, String>;
    pub fn path(&self) -> &Path;
    pub fn pages(&self) -> u32;
    pub fn render_png(&self, page: u32) -> Result<Vec<u8>, String>;
}

// session.rs; notes.rs remains internal
#[derive(Default)] pub struct Session { /* deck, navigation, output, notes, timer */ }
#[derive(Clone, Copy, Deserialize)] // #[serde(tag = "type", rename_all = "snake_case")]
pub enum Intent {
    Next, Previous, Back, Jump { page: u32 }, ToggleBlank, ToggleFreeze,
    ToggleTimer, ResetTimer, SetTarget { seconds: u32 },
    SetNotesFont { pixels: u32 },
}
impl Session {
    pub fn open(&mut self, document: PdfDocument, now: Instant) -> Result<(), String>;
    pub fn apply(&mut self, intent: Intent, now: Instant) -> Result<(), String>;
    pub fn save_note(&mut self, deck_id: u32, page: u32, text: String) -> Result<(), String>;
    pub fn presenter(&self, now: Instant) -> PresenterState;
    pub fn audience(&self) -> AudienceState;
    pub fn document(&self, deck_id: u32) -> Result<PdfDocument, String>;
}
```

Root exports `init_pdfium`, `PdfDocument`, `Session`, `Intent`, `PresenterState`, `AudienceState`. State structs implement `Clone, Debug, Serialize`; snake_case, public fields, as described below. `now: Instant` supports deterministic tests. Page numbers are 1-based. Next/previous clamp, jump validates, and back exchanges current and last visited. Start/pause/resume via `ToggleTimer`. `SetTimerAutoStart` optionally starts elapsed on the first real forward move (including a forward jump). Reset clears elapsed and slide time and leaves the timer stopped, ready for manual start or the next forward move if enabled. Slide elapsed counts active time spent on the current slide since arrival, reset at navigation. Session settings survive opening another deck but not restart. Defaults: target 20 minutes, font 20 px; allow 60–86,400 sec and 12–48 px. `remaining_seconds` is signed; `time_status` is `normal`, `low` (remaining <= 60 s but >= 0), or `over`. Freeze captures the public page while private navigation continues. The independent Black and Freeze shortcuts can coexist (black takes precedence); the toolbar's `SetOutputMode` instead applies Live, Frozen, or Black atomically. Opening another deck preserves black, clears freeze/history/timing, starts on page 1, and assigns a new deck ID. Failed deck or notes open leaves prior state intact.

The host initializes PDFium from an absolute path in bundled resources or the local build. The app does not search `PATH` or download code at runtime. Core opens only regular files and uses Rust file I/O, so paths are not passed through a shell or converted to UTF-8. Page rendering checks bounds and outputs aspect-preserving PNGs, capped at 1920 pixels on the longest side. Probe page 1 before committing a deck. Run inspection and rendering off the UI thread and outside the session lock; stale renders must not replace a newer image.

`notes.rs` reads/writes `<original filename>.presenter.json` alongside the PDF. JSON object maps page numbers to strings, missing file is empty. Limit notes to 32 KiB per page and sidecar to 4 MiB; only read regular sidecar files; existing malformed or oversized sidecar is reported, not overwritten. Before saving, reject completed external edits rather than overwriting them. Save via same-directory temp + atomic persist; only update in-memory note after success. Concurrent writers are not supported. No changes to the PDF. The editor explicitly saves by deck/page to avoid targeting another slide or document after navigation. A plain-text note is never interpreted as HTML.

Portable `.pdfpresent` projects store the original PDF and versioned, page-numbered notes and timing targets in a ZIP. Project opens validate the contents before replacing the deck; PDFium reads a private temporary copy retained by the document. Project saves replace the destination atomically. Edits to project decks stay in memory until **Save Project…**, and exporting a plain PDF deck leaves its sidecar untouched.

## Desktop IPC

Tauri window labels: `presenter` (initial visible window, `index.html`), `audience` (created hidden on startup, `audience.html`). The host places audience on a monitor distinct from presenter when available, fullscreen without opening a macOS Space; on one display it shows a window. Display fitting uses physical pixels; macOS placement converts to points using the target screen’s scale. Focus presenter after show; toolbar actions hide/show, toggle audience fullscreen, and swap the two monitors (error on one monitor). Closing audience hides it; closing presenter exits after checking for unsaved changes. Use the local Tauri global API with minimal per-window capabilities (`core:event:allow-listen`, `core:event:allow-unlisten`); authorize commands by invoking window label. Never broadcast presenter state.

- `get_state()` → audience or presenter state by caller label. `presentation-changed` carries no state, targeted to both labels; each fetches its own latest state. UI coalesces overlapping refreshes, polls presenter state each second for timer updates, and refreshes audience only on event/startup.
- `open_pdf()` → `null` on success or cancel; the native picker accepts PDF and project files. `save_project({deckId,drafts})` → `true` on save, `false` on cancel. The presenter handles `presentation-close-requested` and invokes `exit_presenter()` only after checking for unsaved changes. `dispatch({intent})` and `save_note({deckId,page,text})` → `null`. These commands are presenter-only.
- `render_slide({deckId,page})` → raw PNG (`tauri::ipc::Response`, frontend gets `ArrayBuffer` or typed bytes). Presenter may request any valid page in current deck. Audience may request only its currently visible page, never when black. UI keeps the previous image during same-deck navigation until the new PNG decodes, revokes replaced or stale Blob URLs, and clears immediately on black or deck change. Do not fetch a black frame.
- `audience_window` is presenter-only. It can show/hide, toggle fullscreen, swap displays, or show black on a selected display. Explicit targets are resolved against current native monitors rather than saved display indexes. Auto retains the default placement. Report actual placement; Wayland can override it. Before showing an already black window, wait for the audience WebView to acknowledge that it cleared its prior image. That acknowledgement is audience-only and does not change the audience state schema.
- Errors reject the invoke promise with a human-readable string. No document path is accepted from a webview. A positional path or macOS file-open event uses the host’s open path; when a deck is already open, macOS file-open asks before replacing it. `--check <file.pdf>` prints filename, page count, and PNG byte length; nonzero exit on failure.

Presenter JSON: `{deck_id: number|null, title: string|null, page: number|null, next_page: number|null, page_count: number, blank: boolean, frozen: boolean, note: string, notes_font_px: number, elapsed_seconds: number, remaining_seconds: number, slide_seconds: number, target_seconds: number, timer_running: boolean, time_status: string}`. Audience JSON: `{deck_id: number|null, page: number|null, blank: boolean}`; page is null if black/no deck. No title, presenter page, notes, or timing in audience IPC.

The desktop host requests display-idle inhibition while the audience window is visible and not minimized, independent of talk timing or output mode. The platform guard releases on hide, minimize, or exit. Acquisition failure is non-fatal and reported only to the presenter. On Linux, availability depends on the desktop session's D-Bus services.

## Feature map and build order

1. Core + PDF (`crates/presenter-core`): PDF, bounded navigation, back, black/freeze, elapsed/remaining/per-slide, plain-text editable notes, in-session duration/notes size. Test with deterministic clock and a tiny generated PDF fixture.
2. Presenter/audience UI (`ui`), independently against a mocked bridge: current/next images, slide counter/jump, local clock, notes, timer controls/color, visible output indicators, keyboard/clicker (`Left`/`PageUp`, `Right`/`PageDown`/`Space`, `Home`/`End`, `B` black, `F` freeze), numeric jump and lightweight thumbnail overview (render one bounded batch on demand). Use plain semantic controls and visible focus; do not capture keys while typing or tabbing. Console is arranged like a two-channel preview monitor: slate-blue `#182636`, panel `#23394D`, text `#F4F7FA`, preview cue `#8EDBE5`, warning `#FFC477`; current preview dominates, next and timer to its right, notes directly below. Accent state cues always have matching text. Use system sans and tabular digits, no remote fonts or entrance animations. Audience is slide-only on pure black.
3. Desktop (`src-tauri`): wire IPC, native picker, audience fullscreen/monitor swap, file associations and check CLI. CI builds the workspace and native installers on Linux, Windows and macOS. Interactive checks (including placement, DPI, and display swapping) need real desktops in addition to headless builds.

Deferred: Beamer split notes, separate notes PDF, annotation and pdfpc imports, other saved app preferences, themes, overlay grouping and end markers, zoom/laser/drawing, media, remotes, transitions, rehearsal/recording/captions, live reload, multiple decks, and instance sync. These do not block opening, presenting, and timing a local PDF.

Post-POC additions: `SetSlideTarget` stores per-slide timing targets in the session only (never in the notes file). Page numbers stay physical; PDF outline and page labels are presenter-only commands and are never sent to the audience. Key bindings live in the console UI (`ui/shortcuts.js`).
