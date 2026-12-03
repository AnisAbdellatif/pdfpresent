# Agent notes

## Running the app
To see a change running, use hot reload, not `cargo run`:

```sh
cd src-tauri && cargo tauri dev --features desktop
```

- Needs `tauri-cli` v2: `cargo install tauri-cli --version "^2" --locked`.
- `--features desktop` is required; without it the binary only prints usage and exits.
- `ui/` edits reload the window; changes in `src-tauri/` or `crates/presenter-core/` rebuild and restart the app.
- Run it in the background and stop it when done: `pkill -f "cargo tauri"; pkill -x pdfpresent`.

## Driving the desktop app for E2E tests

Stage PDFium as described in the [development guide](docs/DEVELOPMENT.md#local-desktop-e2e). For stateful regression, run `node scripts/e2e/run.mjs [--smoke]` from the repo root: it starts a fresh instance with a temporary fixture. Do not run the full suite against a persistent dev instance.

For a persistent Linux edit/inspect loop, copy `crates/presenter-core/tests/fixtures/two-pages.pdf` into a temporary directory first (the app can write a notes sidecar); use an isolated Linux XDG profile and a virtual display. From the repo root, for example:

```sh
fixture_dir=$(mktemp -d)
cp crates/presenter-core/tests/fixtures/two-pages.pdf "$fixture_dir/deck.pdf"
mkdir -p "$fixture_dir/config" "$fixture_dir/data" "$fixture_dir/cache"
cd src-tauri
PDFPRESENT_E2E=1 XDG_CONFIG_HOME="$fixture_dir/config" XDG_DATA_HOME="$fixture_dir/data" XDG_CACHE_HOME="$fixture_dir/cache" \
  dbus-run-session -- xvfb-run -a -s '-screen 0 1920x1080x24' cargo tauri dev --features e2e -- -- "$fixture_dir/deck.pdf"
```

Tauri CLI's first `--` separates runner arguments; its second `--` sends the fixture path to the app. UI edits hot reload; Rust edits rebuild and restart. In another terminal on the same host/session, drive the visible UI with WebDriver on `http://127.0.0.1:4445` (handles: `presenter`, `audience`); `node scripts/e2e-smoke.mjs` checks both windows. Keep this listener local: it is unauthenticated, so use test decks, never forward it, and stop the process you started. Remove the temporary directory after the process stops. See [Local desktop E2E](docs/DEVELOPMENT.md#local-desktop-e2e) for headless suite commands, screenshots and overrides.
