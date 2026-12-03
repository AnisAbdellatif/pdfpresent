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

For automation, use a fresh debug instance instead of hot reload. Stage PDFium as described in the README, then run from the repo root:

```sh
PDFPRESENT_E2E=1 cargo run --locked --features e2e -- crates/presenter-core/tests/fixtures/two-pages.pdf
```

Once the window opens, run `node scripts/e2e-smoke.mjs` in another terminal. It verifies slide changes in both windows and saves `e2e-failure.png` when it can capture a failure. Restart the test instance before rerunning. For the full suite (and screenshots in `e2e-screenshots/`) run `node scripts/e2e/run.mjs` instead; it starts and stops its own instance on a temp copy of the deck.

For exploratory tests, send WebDriver commands to `http://127.0.0.1:4445` (window handles: `presenter`, `audience`). Drive the visible UI and assert rendered state. Use test decks only, never forward the unauthenticated listener, and stop only the test process you started. In a VM, run both commands in the guest’s graphical session. See [Local desktop E2E](README.md#local-desktop-e2e) for PowerShell and port overrides.
