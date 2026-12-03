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

In **Display**, choose **Auto** or a specific audience display. **Auto** opens fullscreen on the other display when available, or windowed on one display. With the audience window hidden, choose **Show black on this display**, check the output, then choose **Show live** to reveal the current slide. The selection is not saved across app restarts. On Wayland, the compositor may override the requested display; check where the black window landed before going live. Use an X11 session if you need exact placement.

The top bar also has **Previous**/**Next**, the **Slide** field (type a number and press Enter or click away; invalid numbers reset to the current slide), **Go to** (first or last slide, **Overview**, PDF outline), **Black screen**/**Freeze slide**, **Display** (show, fullscreen, or swap the audience window), **Timer settings**, and **Menu** (**Open PDF**, **Import notes…**, **Layout and shortcuts…**).

Use arrow keys, Page Up/Down, or a clicker that sends those keys. Home/End jump to the first/last page; `B` blacks out the audience, and `F` freezes it. Start, pause, or reset the timer in **Timer settings** (in Notes focus, that button shows the live timer instead). It starts manually by default; enable **Start timer on first forward slide change** to start automatically for this app session. For plain PDFs, save notes explicitly per slide to the sidecar, or include all drafts in a project. Use **Menu → Layout and shortcuts… → Keyboard shortcuts** to assign a key or combination (such as `Ctrl+Shift+N` or a clicker button) to navigation, outline and overview, timer start/pause/resume and reset, audience show/hide, fullscreen and display swap, black screen, freeze, Open, and Save Project: press **Edit**, then the keys; Esc cancels and Backspace clears. The extra presentation controls are unassigned by default; Open and Save Project default to Cmd+O/S on macOS and Ctrl+O/S on Windows/Linux. Settings apply on this device; the stock clicker keys stay active and cannot be reassigned. Set a **Slide target** (seconds) to see pacing for the current slide; use **Save Project…** to keep targets between sessions. **Go to → PDF outline…** lists the PDF's bookmarks for jumping, and the console shows the page's PDF label when it has one. Notes go in a JSON sidecar (`slides.pdf.presenter.json`) beside the PDF, not into the PDF. If another program changes that file, reopen the PDF before editing again.

Use **Menu → Layout and shortcuts…** to choose **Standard**, **Notes focus**, or **Custom**. Standard shows audience output, slide position, time left and current-slide timing across the top, with a large current slide beside the next slide and notes. Notes focus gives notes most of the window and lets you pin audience controls or open them from the status button. Custom lets you show, hide, reorder, and resize the four widgets. Layout and placement are stored on this device and apply to every deck.

**Import notes…** accepts UTF-8 `.txt` and `.md` files. Without headings, the whole file goes to the slide you started the import from. For multiple slides, mark each section with a numbered Markdown heading, such as `## Slide 3` or `### Slide 3: Results`. An optional document title above the first slide heading is ignored. The presenter shows only the current slide’s notes. Markdown is shown as plain text. Save unsaved drafts before importing. Import updates the notes sidecar for a plain PDF; for an opened project, use **Save Project…** to persist the imported notes.

**Import slide targets…** accepts a JSON object such as `{"1": 45, "3": 90}`. Keys are physical slide numbers starting at 1 (not PDF labels); values are whole seconds from 1 to 86400. Both imports replace entries for listed slides after confirmation and leave other slides alone. Imported targets reset when you open a PDF, just like manually set targets.

In **Timer settings**, set separate warning percentages for the talk and each slide’s time budget. **Elapsed** and **Current slide** show green before the warning, yellow when the selected percentage remains (25% by default), and red after the target is exceeded. Slides without a target stay neutral. Warning percentages are saved on this device.

The presenter workspace fits the window in every preset. Short windows use a two-column Custom grid; your saved widths return when the window is taller. **Auto-fit notes** is on by default and shrinks slide notes to fit, up to your **Max font** setting (48 px by default). Find notes sizing in the same dialog. For very long notes, turn Auto-fit off to edit or scroll within the notes field without moving the workspace.

## Install on Linux
Replace `stable` with `beta` for pre-releases. Debian/Ubuntu:
```sh
sudo install -d /etc/apt/keyrings
sudo curl -fsSL https://anisabdellatif.github.io/pdfpresent/pdfpresent.asc -o /etc/apt/keyrings/pdfpresent.asc
echo 'deb [signed-by=/etc/apt/keyrings/pdfpresent.asc] https://anisabdellatif.github.io/pdfpresent/apt/stable ./' | sudo tee /etc/apt/sources.list.d/pdfpresent.list
sudo apt update && sudo apt install pdf-present
```
Fedora/openSUSE (`/etc/yum.repos.d/pdfpresent.repo`):
```ini
[pdfpresent]
name=PDFPresent
baseurl=https://anisabdellatif.github.io/pdfpresent/rpm/stable
enabled=1
gpgcheck=0
repo_gpgcheck=1
gpgkey=https://anisabdellatif.github.io/pdfpresent/pdfpresent.asc
```
then `sudo dnf install pdf-present`. Updates arrive with `apt upgrade` / `dnf upgrade`. The AppImage from the release page updates itself instead.

## Build installers

After staging PDFium, run:

```sh
npm exec --yes --package=@tauri-apps/cli@2.11.4 -- tauri build --features desktop -- --locked
```

Bundles are written to the Cargo target directory under `release/bundle`: **DEB/RPM/AppImage** on Linux, **MSI/NSIS** on Windows, **APP/DMG** on macOS. PDFium and its license are included. GitHub Actions checks and builds installers on all three platforms; `v*` tags trigger release builds. macOS builds from `dev` and `v*` tags are Developer ID signed and notarized (see `docs/releasing.md`); other macOS builds, Windows and Linux builds are unsigned, so Windows SmartScreen may warn.

## Verify

```sh
cargo build --locked --features desktop
cargo test --locked --features desktop
cargo clippy --locked --all-targets --features desktop -- -D warnings
cargo fmt --all -- --check
cargo run --locked -- --check ./slides.pdf
node --test ui/tests/*.test.mjs
```

`--check` loads the deck and notes and renders page 1 without a window. Password-protected PDFs are not supported.

PDFPresent requests that the display stay awake while the audience window is shown and not minimized, including while it shows black. Hiding or minimizing the window releases the request. Linux needs a supported desktop session inhibitor. If the presenter reports that keep-awake is unavailable, adjust your system settings before presenting.

### Local desktop E2E

Stage PDFium with `python3 -I scripts/fetch_pdfium.py` (Windows: `py -3 -I scripts/fetch_pdfium.py`) before testing. In a graphical desktop session, run from the repo root:

```sh
node scripts/e2e/run.mjs          # full suite: navigation, shortcuts, audience window, notes, timer, layouts
node scripts/e2e/run.mjs --smoke  # real presenter/audience slide-change smoke
```

On Linux, install the build dependencies above plus `xvfb xauth dbus-daemon` (`dbus-daemon` supplies `dbus-run-session` on Ubuntu 24.04). For headless smoke or the full suite, prefix either command with `dbus-run-session -- xvfb-run -a -s '-screen 0 1920x1080x24'`. A window manager is not required for the smoke; add one only if a specific display/window failure demonstrates the need. These virtual-display checks do not validate physical displays, clickers, or real presentation hardware.

The managed runner builds and starts a fresh `e2e` instance on a temporary copy of `crates/presenter-core/tests/fixtures/two-pages.pdf`, clicks the real presenter UI, checks both windows, then stops the app. The full suite saves UI screenshots to `e2e-screenshots/` (set `E2E_SCREENSHOTS` for another directory); failed smoke capture writes `e2e-failure.png`. To drive an instance yourself, start it with `PDFPRESENT_E2E=1 cargo run --locked --features e2e -- <deck.pdf>` (PowerShell: set `$env:PDFPRESENT_E2E = '1'` first) and run `node --test scripts/e2e/suite.test.mjs` or `node scripts/e2e-smoke.mjs` in a second terminal; restart the instance before rerunning, and note the suite writes a notes sidecar beside the deck it is given.

Agents can use the same test or send [WebDriver commands](https://www.w3.org/TR/webdriver/) from the same host/session to `http://127.0.0.1:4445` for a manually started dev instance (window handles: `presenter`, `audience`). Managed runs choose a free loopback port; set `TAURI_WEBDRIVER_PORT` in both terminals only to override it explicitly. In a VM, run both commands inside the guest; never forward the listener.

The listener requires a debug build, the non-default `e2e` feature, and `PDFPRESENT_E2E=1`. It is unauthenticated: use a trusted local machine or VM and test decks only, and close the test instance when done. Release builds never start it.

See the [architecture and deferred features](docs/ARCHITECTURE.md) and [upstream feature inventory](FEATURES.md).

[MIT](LICENSE)
