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
