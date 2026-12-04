# Development

## Requirements
Use current stable Rust and Python 3. Use Node.js 22+ for the Tauri CLI and frontend tests. Build installers on the OS and architecture they target.

- **Linux:** On Debian 13 or Ubuntu 24.04, install `build-essential pkg-config libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf libglib2.0-bin`. AppImage packaging may also need FUSE 2 (`libfuse2` on Debian or `libfuse2t64` on Ubuntu 24.04).
- **Windows x64:** Install Visual Studio Build Tools with **Desktop development with C++** (including a Windows SDK), Rust’s MSVC toolchain, and Microsoft Edge WebView2 Runtime. MSI packaging needs the Windows **VBScript** optional feature if disabled.
- **macOS (Apple Silicon or Intel):** Install Xcode Command Line Tools (`xcode-select --install`) and use native Rust, Python and Node builds for the target architecture.

## Build and run
From the repository root, stage PDFium for your OS and architecture, then run:

```sh
python3 -I scripts/fetch_pdfium.py  # Windows: py -3 -I scripts/fetch_pdfium.py
cargo run --locked --features desktop -- ./slides.pdf
```
When switching architectures or updating the PDFium pin, remove the old `src-tauri/pdfium/` directory before restaging. The script will not overwrite a different staged library.

Pass a PDF or `.pdfpresent` project path, or omit it and use **Open**. Quote paths containing spaces. For a filename starting with `-`, pass `--` before the path (e.g. `cargo run --features desktop -- -- "-deck.pdf"`).

For hot reload while editing, see [AGENTS.md](../AGENTS.md#running-the-app).

## Build installers
After staging PDFium, run:

```sh
npm exec --yes --package=@tauri-apps/cli@2.11.4 -- tauri build --features desktop -- --locked
```
Bundles are written to the Cargo target directory under `release/bundle`: **DEB/RPM/AppImage** on Linux, **MSI/NSIS** on Windows, **APP/DMG** on macOS. PDFium and its license are included. GitHub Actions checks and builds installers on all three platforms; `v*` tags trigger release builds. macOS builds from `dev` and `v*` tags are Developer ID signed and notarized (see [releasing.md](releasing.md)); other macOS builds, Windows and Linux builds are unsigned, so Windows SmartScreen may warn.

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

## Local desktop E2E
Stage PDFium with `python3 -I scripts/fetch_pdfium.py` (Windows: `py -3 -I scripts/fetch_pdfium.py`) before testing. In a graphical desktop session, run from the repo root:

```sh
node scripts/e2e/run.mjs          # full suite: navigation, shortcuts, audience window, notes, timer, layouts
node scripts/e2e/run.mjs --smoke  # real presenter/audience slide-change smoke
```
On Linux, install the build dependencies above plus `xvfb xauth dbus-daemon` (`dbus-daemon` supplies `dbus-run-session` on Ubuntu 24.04). For headless smoke or the full suite, prefix either command with `dbus-run-session -- xvfb-run -a -s '-screen 0 1920x1080x24'`. A window manager is not required for the smoke; add one only if a specific display/window failure demonstrates the need. These virtual-display checks do not validate physical displays, clickers, or real presentation hardware.

The managed runner builds and starts a fresh `e2e` instance on a temporary copy of `crates/presenter-core/tests/fixtures/two-pages.pdf`, clicks the real presenter UI, checks both windows, then stops the app. The full suite saves UI screenshots to `e2e-screenshots/` (set `E2E_SCREENSHOTS` for another directory); failed smoke capture writes `e2e-failure.png`. To drive an instance yourself, start it with `PDFPRESENT_E2E=1 cargo run --locked --features e2e -- <deck.pdf>` (PowerShell: set `$env:PDFPRESENT_E2E = '1'` first) and run `node --test scripts/e2e/suite.test.mjs` or `node scripts/e2e-smoke.mjs` in a second terminal; restart the instance before rerunning, and note the suite writes a notes sidecar beside the deck it is given.

Agents can use the same test or send [WebDriver commands](https://www.w3.org/TR/webdriver/) from the same host/session to `http://127.0.0.1:4445` for a manually started dev instance (window handles: `presenter`, `audience`). Managed runs choose a free loopback port; set `TAURI_WEBDRIVER_PORT` in both terminals only to override it explicitly. In a VM, run both commands inside the guest; never forward the listener.

The listener requires a debug build, the non-default `e2e` feature, and `PDFPRESENT_E2E=1`. It is unauthenticated: use a trusted local machine or VM and test decks only, and close the test instance when done. Release builds never start it.

## Website
The project page (<https://anisabdellatif.github.io/pdfpresent/>) is `site/`. It is published to the `gh-pages` branch, next to the updater feeds and Linux repositories, by `.github/workflows/pages.yml` on pushes to `main` that touch `site/`, and by every release.
