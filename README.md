# pdfpresent

Present a local PDF with an audience window and a private console for the current/next slide, notes, clock, and timers. No network connection or Poppler installation needed to present.

## Build and run

Use current stable Rust and Python 3. Use Node.js 22+ for the Tauri CLI and frontend tests. Build installers on the OS and architecture they target.

- **Linux:** On Debian 13 or Ubuntu 24.04, install `build-essential pkg-config libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf libglib2.0-bin`. AppImage packaging may also need FUSE 2 (`libfuse2` on Debian or `libfuse2t64` on Ubuntu 24.04).
- **Windows x64:** Install Visual Studio Build Tools with **Desktop development with C++** (including a Windows SDK), Rust’s MSVC toolchain, and Microsoft Edge WebView2 Runtime. MSI packaging needs the Windows **VBScript** optional feature if disabled.
- **macOS (Apple Silicon or Intel):** Install Xcode Command Line Tools (`xcode-select --install`) and use native Rust, Python and Node builds for the target architecture.

From the repository root, stage PDFium for your OS and architecture, then run:

```sh
python3 -I scripts/fetch_pdfium.py  # Windows: py -3 -I scripts/fetch_pdfium.py
cargo run --locked --features desktop -- ./slides.pdf
```

When switching architectures or updating the PDFium pin, remove the old `src-tauri/pdfium/` directory before restaging. The script will not overwrite a different staged library.

Pass a PDF or `.pdfpresent` project path, or omit it and use **Open** (`Ctrl+O` on Windows/Linux, `Cmd+O` on macOS). Installed apps can also open a PDF through the file manager’s **Open With** menu. Quote paths containing spaces. For a filename starting with `-`, pass `--` before the path (e.g. `cargo run --features desktop -- -- "-deck.pdf"`).

**Save Project…** creates a single `.pdfpresent` file containing the PDF, all speaker notes (including drafts), and slide timing targets. Open it like a PDF, even on a machine without the original. When editing an opened project, use **Save Project…** again to persist changes. Saving a project from a plain PDF does not change that PDF’s notes sidecar. Live timer state and device preferences are not included. **Sharing a project shares the speaker notes.**

**Show audience** opens fullscreen on the other display when available, or windowed on a single display. Use the console to toggle audience fullscreen, swap displays, black out, or freeze the output. On Linux, compositors may restrict window placement; use an X11 session for automatic placement if it does not work on Wayland.

Use arrow keys, Page Up/Down, or a clicker that sends those keys. Home/End jump to the first/last page; `B` blacks out the audience, and `F` freezes it. Start, pause, or reset the timer in **Timing**. It starts manually by default; enable **Start timer on first forward slide change** to start automatically for this app session. For plain PDFs, save notes explicitly per slide to the sidecar, or include all drafts in a project. Use **Layout → Keyboard shortcuts** to remap navigation, outline and overview, timer start/pause/resume and reset, audience show/hide, fullscreen and display swap, black screen, freeze, Open, and Save Project. The extra presentation controls are unassigned by default. File shortcuts use Cmd on macOS and Ctrl on Windows/Linux. Settings apply on this device; stock clicker keys stay active. Set a **Slide target** (seconds) to see pacing for the current slide; use **Save Project…** to keep targets between sessions. **Outline** lists the PDF's bookmarks for jumping, and the console shows the page's PDF label when it has one. Notes go in a JSON sidecar (`slides.pdf.presenter.json`) beside the PDF, not into the PDF. If another program changes that file, reopen the PDF before editing again.

Use **Layout** to choose **Standard**, **Notes focus**, or **Custom**. Standard shows audience output, slide position, and time left above the controls. Notes focus gives notes most of the window and lets you pin audience controls or open them from the status button. The four timing readouts sit below the slide previews; open **Timing** in the top bar for timer controls and slide targets. Custom lets you show, hide, reorder, and resize the four widgets. Layout and placement are stored on this device and apply to every deck.

**Import notes…** accepts UTF-8 `.txt` and `.md` files. Without headings, the whole file goes to the slide you started the import from. For multiple slides, mark each section with a numbered Markdown heading, such as `## Slide 3` or `### Slide 3: Results`. An optional document title above the first slide heading is ignored. The presenter shows only the current slide’s notes. Markdown is shown as plain text. Save unsaved drafts before importing. Import updates the notes sidecar for a plain PDF; for an opened project, use **Save Project…** to persist the imported notes.

**Import slide targets…** accepts a JSON object such as `{"1": 45, "3": 90}`. Keys are physical slide numbers starting at 1 (not PDF labels); values are whole seconds from 1 to 86400. Both imports replace entries for listed slides after confirmation and leave other slides alone. Imported targets reset when you open a PDF, just like manually set targets.

In **Timing**, set separate warning percentages for the talk and each slide’s time budget. **Elapsed** and **Current slide** show green before the warning, yellow when the selected percentage remains (25% by default), and red after the target is exceeded. Slides without a target stay neutral. Warning percentages are saved on this device.

Turn on **Auto-fit notes** beside **Text size** to resize the current slide’s notes as the text or available space changes. Auto-fit keeps the field within the available space and chooses the largest whole-pixel font that fits without scrolling, up to your **Max font** setting (48 px by default). If notes overflow even at 1 px, turn Auto-fit off to read the clipped text. Turn it off to return to manual sizing.

## Build installers

After staging PDFium, run:

```sh
npm exec --yes --package=@tauri-apps/cli@2.11.4 -- tauri build --features desktop -- --locked
```

Bundles are written to the Cargo target directory under `release/bundle`: **DEB/AppImage** on Linux, **MSI/NSIS** on Windows, **APP/DMG** on macOS. PDFium and its license are included. GitHub Actions checks and builds installers on all three platforms; `v*` tags trigger release builds. macOS builds from `dev` and `v*` tags are Developer ID signed and notarized (see `docs/releasing.md`); other macOS builds, Windows and Linux builds are unsigned, so Windows SmartScreen may warn.

## Verify

```sh
cargo build --locked --features desktop
cargo test --locked --features desktop
cargo clippy --locked --all-targets --features desktop -- -D warnings
cargo fmt --all -- --check
cargo run --locked -- --check ./slides.pdf
node --test ui/tests/*.test.mjs
```

`--check` loads the deck and notes and renders page 1 without a window. Password-protected PDFs are not supported. The app does not prevent display sleep; adjust system settings before presenting if needed.

See the [architecture and deferred features](docs/ARCHITECTURE.md) and [upstream feature inventory](FEATURES.md).

[MIT](LICENSE)
