use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

use presenter_core::{AudienceState, Intent, PdfDocument, PresenterState, Session};
use serde::Serialize;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct Host {
    session: Mutex<Session>,
    opening: AtomicBool,
}

type Shared = Arc<Host>;

struct Opening(Shared);

impl Opening {
    fn begin(host: Shared) -> Result<Self, String> {
        host.opening
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "A PDF is already being opened. Please wait.".to_string())?;
        Ok(Self(host))
    }
}

impl Drop for Opening {
    fn drop(&mut self) {
        self.0.opening.store(false, Ordering::Release);
    }
}

fn presenter_only(label: &str) -> Result<(), String> {
    if label == "presenter" {
        Ok(())
    } else {
        Err("This command is presenter-only.".into())
    }
}

fn authorize_render(
    label: &str,
    deck_id: u32,
    page: u32,
    public: &AudienceState,
) -> Result<(), String> {
    match label {
        "presenter" => Ok(()),
        "audience"
            if !public.blank && public.deck_id == Some(deck_id) && public.page == Some(page) =>
        {
            Ok(())
        }
        _ => Err("This slide is not available to this window.".into()),
    }
}

fn changed(app: &tauri::AppHandle) {
    for label in ["presenter", "audience"] {
        if let Err(error) = app.emit_to(label, "presentation-changed", ()) {
            eprintln!("Could not notify {label}: {error}");
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum ViewState {
    Presenter(PresenterState),
    Audience(AudienceState),
}

#[tauri::command]
async fn get_state(
    window: WebviewWindow,
    host: tauri::State<'_, Shared>,
) -> Result<ViewState, String> {
    let session = host.session.lock().map_err(|_| "Session lock failed.")?;
    match window.label() {
        "presenter" => Ok(ViewState::Presenter(session.presenter(Instant::now()))),
        "audience" => Ok(ViewState::Audience(session.audience())),
        _ => Err("Unknown window.".into()),
    }
}

async fn open_path(app: tauri::AppHandle, opening: Opening, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let document = PdfDocument::open(&path)?;
        document.render_png(1)?;
        // Session owns the atomic sidecar/deck commit; PDF subprocesses stay outside its lock.
        opening
            .0
            .session
            .lock()
            .map_err(|_| "Session lock failed.")?
            .open(document, Instant::now())?;
        changed(&app);
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_pdf(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
) -> Result<(), String> {
    presenter_only(window.label())?;
    let opening = Opening::begin(host.inner().clone())?;
    let picker_app = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        picker_app
            .dialog()
            .file()
            .add_filter("PDF document", &["pdf"])
            .blocking_pick_file()
    })
    .await
    .map_err(|error| error.to_string())?;
    if let Some(selected) = selected {
        let path = selected.into_path().map_err(|error| error.to_string())?;
        open_path(app, opening, path).await?;
    }
    Ok(())
}

#[tauri::command]
async fn dispatch(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
    intent: Intent,
) -> Result<(), String> {
    presenter_only(window.label())?;
    host.session
        .lock()
        .map_err(|_| "Session lock failed.")?
        .apply(intent, Instant::now())?;
    changed(&app);
    Ok(())
}

#[tauri::command]
async fn save_note(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
    deck_id: u32,
    page: u32,
    text: String,
) -> Result<(), String> {
    presenter_only(window.label())?;
    let host = host.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        host.session
            .lock()
            .map_err(|_| "Session lock failed.")?
            .save_note(deck_id, page, text)?;
        changed(&app);
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn render_slide(
    window: WebviewWindow,
    host: tauri::State<'_, Shared>,
    deck_id: u32,
    page: u32,
) -> Result<tauri::ipc::Response, String> {
    let host = host.inner().clone();
    let label = window.label().to_string();
    let document = {
        let session = host.session.lock().map_err(|_| "Session lock failed.")?;
        authorize_render(&label, deck_id, page, &session.audience())?;
        session.document(deck_id)?
    };
    let png = tauri::async_runtime::spawn_blocking(move || document.render_png(page))
        .await
        .map_err(|error| error.to_string())??;
    {
        let session = host.session.lock().map_err(|_| "Session lock failed.")?;
        session.document(deck_id)?;
        authorize_render(&label, deck_id, page, &session.audience())?;
    }
    Ok(tauri::ipc::Response::new(png))
}

fn windows(app: &tauri::AppHandle) -> Result<(WebviewWindow, WebviewWindow), String> {
    Ok((
        app.get_webview_window("presenter")
            .ok_or("Presenter window is unavailable.")?,
        app.get_webview_window("audience")
            .ok_or("Audience window is unavailable.")?,
    ))
}

fn same_monitor(left: &tauri::Monitor, right: &tauri::Monitor) -> bool {
    left.position() == right.position()
        && left.size() == right.size()
        && left.name() == right.name()
}

fn show_audience(presenter: &WebviewWindow, audience: &WebviewWindow) -> Result<(), String> {
    let current = presenter
        .current_monitor()
        .map_err(|error| error.to_string())?;
    let monitors = presenter
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let other = current.as_ref().and_then(|current| {
        monitors
            .iter()
            .find(|monitor| !same_monitor(monitor, current))
    });
    audience
        .set_fullscreen(false)
        .map_err(|error| error.to_string())?;
    if let Some(monitor) = other {
        audience
            .set_position(*monitor.position())
            .map_err(|error| error.to_string())?;
        audience
            .set_fullscreen(true)
            .map_err(|error| error.to_string())?;
    } else if let Some(monitor) = current.as_ref().or(monitors.first()) {
        audience
            .set_position(*monitor.position())
            .map_err(|error| error.to_string())?;
    }
    audience.show().map_err(|error| error.to_string())?;
    presenter.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
fn audience_window(
    window: WebviewWindow,
    app: tauri::AppHandle,
    action: String,
) -> Result<(), String> {
    presenter_only(window.label())?;
    let (presenter, audience) = windows(&app)?;
    let result: tauri::Result<()> = match action.as_str() {
        "toggle" => {
            if audience.is_visible().map_err(|error| error.to_string())? {
                audience.hide()
            } else {
                return show_audience(&presenter, &audience);
            }
        }
        "fullscreen" => audience.set_fullscreen(
            !audience
                .is_fullscreen()
                .map_err(|error| error.to_string())?,
        ),
        "swap" => {
            let monitors = presenter
                .available_monitors()
                .map_err(|error| error.to_string())?;
            if monitors.len() < 2 {
                return Err("Swapping displays requires at least two monitors.".into());
            }
            let presenter_monitor = presenter
                .current_monitor()
                .map_err(|error| error.to_string())?
                .ok_or("Presenter monitor is unavailable.")?;
            let audience_monitor = audience
                .current_monitor()
                .map_err(|error| error.to_string())?
                .ok_or("Audience monitor is unavailable.")?;
            let target = if same_monitor(&presenter_monitor, &audience_monitor) {
                monitors
                    .iter()
                    .find(|monitor| !same_monitor(monitor, &presenter_monitor))
                    .ok_or("No second monitor is available.")?
            } else {
                &audience_monitor
            };
            let presenter_fullscreen = presenter
                .is_fullscreen()
                .map_err(|error| error.to_string())?;
            let audience_fullscreen = audience
                .is_fullscreen()
                .map_err(|error| error.to_string())?;
            presenter
                .set_fullscreen(false)
                .map_err(|error| error.to_string())?;
            audience
                .set_fullscreen(false)
                .map_err(|error| error.to_string())?;
            presenter
                .set_position(*target.position())
                .map_err(|error| error.to_string())?;
            audience
                .set_position(*presenter_monitor.position())
                .map_err(|error| error.to_string())?;
            presenter
                .set_fullscreen(presenter_fullscreen)
                .map_err(|error| error.to_string())?;
            audience
                .set_fullscreen(audience_fullscreen)
                .map_err(|error| error.to_string())?;
            presenter.set_focus()
        }
        _ => return Err("Unknown audience action; use toggle, fullscreen, or swap.".into()),
    };
    result.map_err(|error| error.to_string())
}

pub fn run(path: Option<PathBuf>) -> Result<(), String> {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(Host::default()))
        .on_window_event(|window, event| {
            if window.label() == "presenter"
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                window.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            open_pdf,
            dispatch,
            save_note,
            render_slide,
            audience_window
        ])
        .setup(move |app| {
            let audience =
                WebviewWindowBuilder::new(app, "audience", WebviewUrl::App("audience.html".into()))
                    .title("Audience — PDF Presenter Next")
                    .inner_size(960.0, 540.0)
                    .visible(false)
                    .build()?;
            let hidden = audience.clone();
            audience.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if let Err(error) = hidden.hide() {
                        eprintln!("Could not hide audience: {error}");
                    }
                }
            });
            if let Some(path) = path {
                let handle = app.handle().clone();
                let host = app.state::<Shared>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    let result = match Opening::begin(host) {
                        Ok(opening) => open_path(handle, opening, path).await,
                        Err(error) => Err(error),
                    };
                    if let Err(error) = result {
                        eprintln!("Could not open PDF: {error}");
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_presenter_can_mutate() {
        assert!(presenter_only("presenter").is_ok());
        assert!(presenter_only("audience").is_err());
        assert!(presenter_only("unknown").is_err());
    }

    #[test]
    fn audience_can_render_only_its_public_nonblack_page() {
        let mut public = AudienceState {
            deck_id: Some(7),
            page: Some(3),
            blank: false,
        };
        assert!(authorize_render("audience", 7, 3, &public).is_ok());
        assert!(authorize_render("audience", 7, 4, &public).is_err());
        assert!(authorize_render("audience", 8, 3, &public).is_err());
        assert!(authorize_render("other", 7, 3, &public).is_err());
        assert!(authorize_render("presenter", 7, 4, &public).is_ok());
        public.blank = true;
        assert!(authorize_render("audience", 7, 3, &public).is_err());
        public.blank = false;
        public.page = None;
        assert!(authorize_render("audience", 7, 3, &public).is_err());
    }

    #[test]
    fn opening_guard_rejects_overlap_and_resets_after_error() {
        let host = Arc::new(Host::default());
        let opening = Opening::begin(host.clone()).unwrap();
        assert!(Opening::begin(host.clone()).is_err());
        drop(opening);
        assert!(Opening::begin(host).is_ok());
    }
}
