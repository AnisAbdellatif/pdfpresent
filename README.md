# pdf-presenter-next

A modern PDF presenter: audience view plus presenter console (current/next slide, notes, timer).

Linux proof of concept. Open a local PDF, show the audience window, and navigate from the presenter console. The audience sees only the live slide; the console shows the current/next slide, notes, wall clock, and talk and slide timers.

## Run on Debian 13

Use a current stable Rust toolchain. Install Poppler and the Tauri desktop dependencies:

```sh
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libxdo-dev poppler-utils
cargo run --features desktop -- ./slides.pdf
```

Omit the PDF path to use the **Open PDF** picker. Select **Show audience** to open the second window. With two detected monitors it opens fullscreen on the other monitor; on one monitor it opens windowed. The console can toggle fullscreen, swap monitors when available, and black out or freeze the output.

Use the arrow keys, Page Up/Down, or a clicker that sends those keys. Home/End jump to the first/last page; `B` blacks out the audience, and `F` freezes it. The timer starts on the first forward move and can be paused or reset. Save notes explicitly per slide before closing the presenter. Notes go in a JSON sidecar (`slides.pdf.presenter.json`) beside the PDF, not into the PDF. If another program changes that file, reopen the PDF before editing again.

Use **Layout** in the presenter console to show or hide the current slide, next slide, notes and timing panels, move them up or down, change their width and height, or reset to the default layout. The layout is stored on this device (browser local storage) and applies to every deck; if the preference cannot be written, changes still apply until the console closes.

## Test without a desktop

```sh
cargo build --locked
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked -p presenter-core -- --ignored # real Poppler render
cargo run --locked -- --check ./slides.pdf
node --test ui/tests/*.test.mjs # Node.js 22+
```

`--check` loads the deck and notes and renders page 1 using Poppler; it does not open a window. The desktop varies with the window manager; only Linux is in scope for the POC. Password-protected PDFs are not supported.

See the [architecture and deferred features](docs/ARCHITECTURE.md) and [upstream feature inventory](FEATURES.md).

## License

[MIT](LICENSE)
