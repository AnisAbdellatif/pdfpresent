# Feature aggregate: pdfpc, BeamerPresenter, pympress

Basis for a possible modern PDF presenter. Compiled from memory of the three
projects (not re-verified against current docs). Legend: **P** = pdfpc,
**B** = BeamerPresenter, **Y** = pympress. A mark means "has it, as far as I
recall". Verify before relying on a row.

## 1. Core (table stakes)

| Feature | P | B | Y |
|---|---|---|---|
| Dual-screen: audience view + presenter console | x | x | x |
| Current slide, next slide preview | x | x | x |
| Speaker notes shown in console | x | x | x |
| Elapsed / remaining timer | x | x | x |
| Clock (wall time) | x | x | x |
| Slide counter, jump to slide | x | x | x |
| Keyboard navigation, clicker (USB HID) support | x | x | x |
| Freeze / blank / black audience screen | x | x | x |
| Swap screens (audience <-> console) | x | x | x |
| Fullscreen audience window | x | x | x |

## 2. Notes

- Beamer `\note` / "show notes on second screen" (side-by-side pages) (P, B, Y).
- Separate notes PDF (B).
- Plain-text or annotation-based notes (B, Y).
- pdfpc sidecar file with notes, end slide, per-slide durations, overlays
  (`.pdfpc`) (P). Typst Touying / Polylux export this format.
- Editable notes in the console (P).
- Adjustable notes font size (P, Y).

## 3. Timing

- Target talk duration; timer colour change as time runs low (P, Y).
- Per-slide time marks / pace guidance (P).
- Timer start on first slide advance, manual reset (P, Y).
- Per-page timing widget (B).

## 4. Annotation and pointer

- Laser pointer (P, B, Y).
- Highlighter and pen drawing on slides (P, B).
- Text annotations, eraser, saved annotations that reload (B).
- Zoom into a region (B, Y).
- Tablet / stylus pressure support (B).

## 5. Media

- Embedded video and audio playback (P, B, Y).
- Beamer `media9` / `multimedia` support (B).
- Optional external player backends such as VLC or GStreamer (Y).
- Webcam as a video source (B).

## 6. Navigation and overview

- Slide overview grid, thumbnails (P, B, Y).
- Table of contents / PDF outline (B, Y).
- Page labels (Y).
- Jump history, go back to previous slide (P).
- "End slide" marker so the timer or overview knows the talk's end (P).
- Beamer overlays handled as sub-slides, with optional skipping (P).

## 7. Configuration and layout

- Declarative layout config (JSON) defining which widgets appear and where (B).
- Customizable key bindings (B, Y, partly P).
- Config file, GUI preferences dialog (P, Y).
- Selectable monitors for audience and console (P, B, Y).
- Themes / colours for the console (P, Y).

## 8. Remote and integration

- Web-based remote control from a phone (Y).
- Scriptable / extensible via Python (Y).
- Command-line options for screens, notes mode, duration (P, B, Y).
- Slide transitions in audience view (B; Impressive does this too).

## 9. Packaging and platforms

| | P | B | Y |
|---|---|---|---|
| Linux | x | x | x |
| macOS | partial (brew, manual) | source build only (no prebuilt) | pip / brew, GTK needed |
| Windows | partial | prebuilt via Qt | installer |
| Toolkit | GTK 3 / Vala | Qt / C++ | GTK 3 / Python |

Known pain points: pdfpc and pympress need GTK on macOS and Windows.
BeamerPresenter needs a Qt build with config files installed to its prefix
(running the raw build binary fails with "Could not read GUI config").

## 10. Nice-to-haves seen elsewhere (gaps to consider)

- Native Typst notes without a metadata sidecar.
- Rehearsal mode with recorded per-slide timings and a post-talk report.
- Audio / screen recording tied to slide timestamps.
- Audience-facing live captions or a QR link to the slides.
- Phone as remote plus notes viewer (not just a clicker).
- Single-binary installs for macOS, Windows and Linux.
- Live reload when the PDF is rebuilt, keeping the current page
  (essential in an edit-compile-rehearse loop).
- Multi-document decks (appendix PDF jumpable on demand for Q&A).
- Accessibility: high-contrast console, large-type mode.
- Sync of two instances (laptop + backup laptop).

## 11. Open questions before building

- Which differentiator justifies a new tool over contributing upstream?
- Which input format is first-class: Beamer, Typst, plain PDF?
- Cross-platform toolkit: Qt, GTK, Tauri/web, or native per OS?
