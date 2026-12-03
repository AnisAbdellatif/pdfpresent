// Release desktop builds are GUI apps on Windows; CLI modes attach to the launching console instead.
#![cfg_attr(
    all(windows, not(debug_assertions), feature = "desktop"),
    windows_subsystem = "windows"
)]

use std::{env, ffi::OsString, path::PathBuf, process::ExitCode, time::Instant};

use presenter_core::{PdfDocument, Session, init_pdfium};

#[cfg(feature = "desktop")]
mod desktop;

const USAGE: &str = "Usage: pdfpresent [[--] FILE.pdf|FILE.pdfpresent]\n       pdfpresent --check FILE.pdf\n       pdfpresent --help\n\nDesktop mode requires a build with --features desktop.";

#[cfg(target_os = "linux")]
const PDFIUM_LIBRARY: &str = "libpdfium.so";
#[cfg(target_os = "macos")]
const PDFIUM_LIBRARY: &str = "libpdfium.dylib";
#[cfg(target_os = "windows")]
const PDFIUM_LIBRARY: &str = "pdfium.dll";

#[cfg(feature = "desktop")]
fn desktop_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn initialize_renderer(resource_dir: Option<PathBuf>) -> Result<(), String> {
    let exe = env::current_exe().map_err(|error| format!("Cannot locate executable: {error}"))?;
    let directories = [
        resource_dir.as_deref(),
        exe.parent(),
        #[cfg(debug_assertions)]
        Some(std::path::Path::new(env!("CARGO_MANIFEST_DIR"))),
    ];
    for directory in directories.into_iter().flatten() {
        let library = directory.join("pdfium").join(PDFIUM_LIBRARY);
        if library.is_file() {
            return init_pdfium(&library);
        }
    }
    Err(format!(
        "Missing {PDFIUM_LIBRARY}. Reinstall the app or run scripts/fetch_pdfium.py before building from source."
    ))
}

#[cfg(feature = "desktop")]
fn initialize_desktop_renderer(context: &tauri::Context<tauri::Wry>) -> Result<(), String> {
    initialize_renderer(
        tauri::utils::platform::resource_dir(context.package_info(), &Default::default()).ok(),
    )
}

#[derive(Debug, PartialEq)]
enum Mode {
    Desktop(Option<PathBuf>),
    Check(PathBuf),
    Help,
}

fn parse_args(args: impl IntoIterator<Item = OsString>) -> Result<Mode, String> {
    let args: Vec<_> = args.into_iter().collect();
    match args.as_slice() {
        [] => Ok(Mode::Desktop(None)),
        [arg] if arg == "--help" || arg == "-h" => Ok(Mode::Help),
        [flag, path] if flag == "--check" && !path.is_empty() => {
            Ok(Mode::Check(PathBuf::from(path)))
        }
        [flag, path] if flag == "--" && !path.is_empty() => {
            Ok(Mode::Desktop(Some(PathBuf::from(path))))
        }
        [path] if !path.is_empty() && !path.as_encoded_bytes().starts_with(b"-") => {
            Ok(Mode::Desktop(Some(PathBuf::from(path))))
        }
        _ => Err(format!(
            "Unexpected arguments or missing file path.\n{USAGE}"
        )),
    }
}

fn run(mode: Mode) -> Result<(), String> {
    match mode {
        Mode::Help => println!("{USAGE}"),
        Mode::Check(path) => {
            #[cfg(feature = "desktop")]
            initialize_desktop_renderer(&desktop_context())?;
            #[cfg(not(feature = "desktop"))]
            initialize_renderer(None)?;
            let document = PdfDocument::open(&path)?;
            let png = document.render_png(1)?;
            let pages = document.pages();
            let mut session = Session::default();
            session.open(document, Instant::now())?;
            println!(
                "{}: {pages} pages, first-page PNG {} bytes",
                path.display(),
                png.len()
            );
        }
        Mode::Desktop(path) => {
            #[cfg(feature = "desktop")]
            {
                let context = desktop_context();
                initialize_desktop_renderer(&context)?;
                desktop::run(path, context)?;
            }
            #[cfg(not(feature = "desktop"))]
            {
                let _ = path;
                return Err(format!("Desktop support is not enabled.\n{USAGE}"));
            }
        }
    }
    Ok(())
}

/// Lets a GUI-subsystem Windows build print to the console it was started from, if any.
fn attach_console() {
    #[cfg(all(windows, feature = "desktop"))]
    {
        use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
        // SAFETY: no pointers; failing (no parent console, or already attached) is harmless.
        unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
    }
}

fn main() -> ExitCode {
    let mode = parse_args(std::env::args_os().skip(1));
    if !matches!(mode, Ok(Mode::Desktop(_))) {
        attach_console();
    }
    match mode.and_then(run) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            attach_console();
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Mode, String> {
        parse_args(args.iter().map(OsString::from))
    }

    #[test]
    fn accepts_supported_modes() {
        assert_eq!(parse(&[]), Ok(Mode::Desktop(None)));
        assert_eq!(
            parse(&["deck.pdf"]),
            Ok(Mode::Desktop(Some("deck.pdf".into())))
        );
        assert_eq!(
            parse(&["--check", "a b.pdf"]),
            Ok(Mode::Check("a b.pdf".into()))
        );
        assert_eq!(parse(&["--help"]), Ok(Mode::Help));
        assert_eq!(parse(&["-h"]), Ok(Mode::Help));
    }

    #[test]
    fn accepts_paths_verbatim_after_separator() {
        let path = OsString::from("-résumé with spaces.pdf");
        assert_eq!(
            parse_args([OsString::from("--"), path.clone()]),
            Ok(Mode::Desktop(Some(path.into())))
        );
    }

    #[test]
    fn rejects_missing_extra_and_unknown_arguments() {
        for args in [
            vec!["--check"],
            vec!["--wat"],
            vec!["a", "b"],
            vec!["--help", "a"],
            vec!["--check", "a", "b"],
            vec![""],
        ] {
            assert!(parse(&args).unwrap_err().contains("Usage:"));
        }
    }
}
