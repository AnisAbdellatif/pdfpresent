use std::{ffi::OsString, path::PathBuf, process::ExitCode, time::Instant};

use presenter_core::{PdfDocument, Session};

#[cfg(feature = "desktop")]
mod desktop;

const USAGE: &str = "Usage: pdf-presenter-next [FILE.pdf]\n       pdf-presenter-next --check FILE.pdf\n       pdf-presenter-next --help\n\nDesktop mode requires a build with --features desktop.";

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
        [path] if !path.is_empty() && !path.to_string_lossy().starts_with('-') => {
            Ok(Mode::Desktop(Some(PathBuf::from(path))))
        }
        _ => Err(format!(
            "Unexpected arguments or missing PDF path.\n{USAGE}"
        )),
    }
}

fn run(mode: Mode) -> Result<(), String> {
    match mode {
        Mode::Help => println!("{USAGE}"),
        Mode::Check(path) => {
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
            desktop::run(path)?;
            #[cfg(not(feature = "desktop"))]
            {
                let _ = path;
                return Err(format!("Desktop support is not enabled.\n{USAGE}"));
            }
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    match parse_args(std::env::args_os().skip(1)).and_then(run) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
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
