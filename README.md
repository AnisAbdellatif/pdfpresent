<p align="center">
  <img src="docs/icon.svg" width="96" alt="PDFPresent icon">
</p>

<h1 align="center">PDFPresent</h1>

<p align="center">
  <b>Present any PDF like a pro.</b><br>
  Your audience sees the slides. You see the next slide, your notes and a timer.
</p>

<p align="center">
  <a href="https://github.com/AnisAbdellatif/pdfpresent/releases/latest"><b>Download</b></a> ·
  <a href="https://anisabdellatif.github.io/pdfpresent/">Website</a> ·
  <a href="#how-to-use-it">How to use it</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a>
</p>

<p align="center">
  <img src="docs/screenshots/notes-focus.png" width="800" alt="The presenter console with the current slide, the next slide, speaker notes and timers">
</p>

## Why PDFPresent?

- 🖥️ **Two screens, two views.** The projector shows the slide full screen. Your laptop shows a private console.
- 📝 **Speaker notes.** Write notes for each slide, or import them from a text or Markdown file.
- ⏱️ **Timers that warn you.** See the time left for the talk and for each slide. Colors turn yellow, then red.
- 🎛️ **Clickers work.** Any clicker that sends arrow or Page Up/Down keys works out of the box.
- 📦 **One file to carry.** Save the PDF, notes and timings together in a single `.pdfpresent` file.
- 🔒 **Works offline.** No account, no internet connection, nothing to install besides the app.

Runs on **Windows**, **macOS** and **Linux**.

## Download

Get the installer for your system from the [latest release](https://github.com/AnisAbdellatif/pdfpresent/releases/latest):

| System | File to download |
| --- | --- |
| Windows | `.exe` (or `.msi`) |
| macOS (Apple Silicon or Intel) | `.dmg` |
| Linux | `.AppImage`, `.deb` or `.rpm`, or use the repositories below |

The app tells you when a new version is available.

> **Windows:** the installer is not signed yet, so SmartScreen may warn you. Click **More info → Run anyway**.

<details>
<summary><b>Linux: install from a repository (updates with your system)</b></summary>

Debian / Ubuntu:

```sh
sudo install -d /etc/apt/keyrings
sudo curl -fsSL https://anisabdellatif.github.io/pdfpresent/pdfpresent.asc -o /etc/apt/keyrings/pdfpresent.asc
echo 'deb [signed-by=/etc/apt/keyrings/pdfpresent.asc] https://anisabdellatif.github.io/pdfpresent/apt/stable ./' | sudo tee /etc/apt/sources.list.d/pdfpresent.list
sudo apt update && sudo apt install pdf-present
```

Fedora / openSUSE: save this as `/etc/yum.repos.d/pdfpresent.repo`, then run `sudo dnf install pdf-present`.

```ini
[pdfpresent]
name=PDFPresent
baseurl=https://anisabdellatif.github.io/pdfpresent/rpm/stable
enabled=1
gpgcheck=0
repo_gpgcheck=1
gpgkey=https://anisabdellatif.github.io/pdfpresent/pdfpresent.asc
```

Updates then arrive with `apt upgrade` or `dnf upgrade`. For pre-releases, replace `stable` with `beta`. The AppImage updates itself instead.

</details>

## How to use it

1. **Open your PDF.** Use **Menu → Open PDF** (`Ctrl+O`, or `Cmd+O` on Mac), or right-click a PDF and choose **Open With → PDFPresent**.
2. **Connect the projector.** In **Display**, keep **Auto**: the slides open full screen on the other screen. With one screen, they open in a window.
3. **Check before going live** (optional). Choose **Show black on this display**, make sure the black window is on the projector, then choose **Show live**.
4. **Present.** Press `→` or `Space` to go forward and `←` to go back (or use your clicker). Your notes and the next slide follow along.
5. **Start the timer** in **Timer settings**, or let it start on your first slide change.

That's it. Everything else is optional.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `→` `Space` `Page Down` | Next slide |
| `←` `Page Up` | Previous slide |
| `Home` / `End` | First / last slide |
| `B` | Black screen for the audience |
| `F` | Freeze the audience screen |
| `Ctrl+O` / `Cmd+O` | Open a PDF |
| `Ctrl+S` / `Cmd+S` | Save project |

You can add your own keys (for example, a spare clicker button) in **Menu → Layout and shortcuts… → Keyboard shortcuts**.

## Tips

<details>
<summary><b>Speaker notes</b></summary>

- Type notes in the notes box and click the **Save notes** button. They are stored next to your PDF in a small file (`slides.pdf.presenter.json`). Your PDF is never changed.
- **Import notes…** reads a `.txt` or `.md` file. To fill several slides at once, start each part with a heading such as `## Slide 3` or `### Slide 3: Results`.
- Notes shrink to fit the box. Change the size, or turn **Auto-fit text** off, in the notes **Text** menu.

</details>

<details>
<summary><b>Timers and slide targets</b></summary>

- Set the length of your talk in **Timer settings**. The timer turns **yellow** when 25% of the time is left and **red** when you run over. You can change that percentage.
- Set a **Slide target** (in seconds) to pace a single slide.
- To set targets for many slides at once, use **Import slide targets…** with a JSON file such as `{"1": 45, "3": 90}` (slide number → seconds).

</details>

<details>
<summary><b>Save everything in one file</b></summary>

**Menu → Save Project…** creates one `.pdfpresent` file with the PDF, all notes and slide targets. Open it on any computer, even without the original PDF.

⚠️ Sharing a project file also shares your speaker notes.

</details>

<details>
<summary><b>Change the layout</b></summary>

In **Menu → Layout and shortcuts…** pick:

- **Standard:** big current slide, next slide and notes.
- **Notes focus:** notes take most of the screen.
- **Custom:** show, hide, reorder and resize each panel.

</details>

<details>
<summary><b>Navigation and the audience screen</b></summary>

- **Go to** jumps to the first or last slide, shows an **Overview** of all slides, or lists the PDF's bookmarks.
- Type a number in the **Slide** box and press Enter to jump to it.
- **Display** shows or hides the audience window, toggles full screen and swaps screens.
- The screen stays awake while the audience window is shown.

</details>

<details>
<summary><b>Troubleshooting</b></summary>

- **Slides open on the wrong screen (Linux, Wayland):** your desktop may decide where windows go. Check where the black window landed before going live, or use an X11 session.
- **"Keep-awake unavailable":** turn off screen sleep in your system settings before presenting.
- **Password-protected PDFs** are not supported. Remove the password first.

</details>

## For developers

Build from source, run the tests and package installers: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
Design notes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Feature inventory: [FEATURES.md](FEATURES.md) · Releases: [docs/releasing.md](docs/releasing.md).

## License

[MIT](LICENSE)
