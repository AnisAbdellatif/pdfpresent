use std::{
    collections::BTreeMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Instant,
};

use presenter_core::{
    AudienceState, Intent, PdfDocument, PdfOutline, PresenterState, Project, Session,
};
use serde::Serialize;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

mod displays;
mod keep_awake;
mod platform;
mod updater;

#[derive(Default)]
struct Host {
    session: Mutex<Session>,
    opening: AtomicBool,
}

impl Host {
    fn apply_intent(
        &self,
        deck_id: Option<u32>,
        intent: Intent,
        now: Instant,
    ) -> Result<(), String> {
        let mut session = self.session.lock().map_err(|_| "Session lock failed.")?;
        if let Some(deck_id) = deck_id {
            session.document(deck_id)?;
        }
        session.apply(intent, now)
    }
}

type Shared = Arc<Host>;

#[derive(Default)]
struct OutputGate(tokio::sync::Mutex<()>);

#[derive(Default)]
struct BlackReady {
    sequence: AtomicU64,
    pending: Mutex<Option<(u64, tokio::sync::oneshot::Sender<()>)>>,
}

struct PendingBlack<'a>(&'a BlackReady);

impl Drop for PendingBlack<'_> {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

impl BlackReady {
    fn begin(&self) -> Result<(u64, tokio::sync::oneshot::Receiver<()>), String> {
        let token = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, receiver) = tokio::sync::oneshot::channel();
        *self
            .pending
            .lock()
            .map_err(|_| "Black acknowledgement lock failed.")? = Some((token, sender));
        Ok((token, receiver))
    }

    fn ack(&self, label: &str, token: u64) -> Result<(), String> {
        if label != "audience" {
            return Err("This command is audience-only.".into());
        }
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| "Black acknowledgement lock failed.")?;
        if !pending
            .as_ref()
            .is_some_and(|(expected, _)| *expected == token)
        {
            return Err("Black acknowledgement is stale.".into());
        }
        let (_, sender) = pending.take().unwrap();
        sender
            .send(())
            .map_err(|_| "Black acknowledgement expired.".into())
    }

    fn cancel(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.take();
        }
    }
}

struct Opening(Shared);

impl Opening {
    fn begin(host: Shared) -> Result<Self, String> {
        host.opening
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "A presentation is being opened or saved. Please wait.".to_string())?;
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

fn notify(app: &tauri::AppHandle, label: &str) {
    if let Err(error) = app.emit_to(label, "presentation-changed", ()) {
        eprintln!("Could not notify {label}: {error}");
    }
}

fn changed(app: &tauri::AppHandle) {
    for label in ["presenter", "audience"] {
        notify(app, label);
    }
}

#[derive(Serialize)]
#[serde(untagged)]
// Short-lived value built per call and serialized once; boxing would complicate serde flatten.
#[allow(clippy::large_enum_variant)]
enum ViewState {
    Presenter {
        #[serde(flatten)]
        session: PresenterState,
        #[serde(flatten)]
        display: displays::DisplayState,
    },
    Audience(AudienceState),
}

#[tauri::command]
async fn get_state(
    window: WebviewWindow,
    host: tauri::State<'_, Shared>,
    displays: tauri::State<'_, displays::Displays>,
) -> Result<ViewState, String> {
    let session = host.session.lock().map_err(|_| "Session lock failed.")?;
    match window.label() {
        "presenter" => {
            let state = session.presenter(Instant::now());
            drop(session);
            Ok(ViewState::Presenter {
                session: state,
                display: displays.state(&window),
            })
        }
        "audience" => Ok(ViewState::Audience(session.audience())),
        _ => Err("Unknown window.".into()),
    }
}

fn is_project_path(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdfpresent"))
}

async fn open_path(app: tauri::AppHandle, opening: Opening, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = &opening.0.session;
        if is_project_path(&path) {
            let project = Project::open(&path)?;
            session
                .lock()
                .map_err(|_| "Session lock failed.")?
                .open_project(project, Instant::now())?;
        } else {
            let document = PdfDocument::open(&path)?;
            document.render_png(1)?;
            session
                .lock()
                .map_err(|_| "Session lock failed.")?
                .open(document, Instant::now())?;
        }
        remember(&app, &path);
        changed(&app);
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

const RECENT_MAX: usize = 15;

fn recent_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("recent"))
}

/// Recently opened paths, newest first, one per line; files that no longer exist are dropped.
fn recent_paths(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let text = recent_file(app)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .unwrap_or_default();
    text.lines()
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .collect()
}

fn remember(app: &tauri::AppHandle, path: &Path) {
    let Some(file) = recent_file(app) else { return };
    let Ok(path) = path.canonicalize() else {
        return;
    };
    let mut paths = recent_paths(app);
    paths.retain(|p| *p != path);
    paths.insert(0, path);
    paths.truncate(RECENT_MAX);
    let text: String = paths
        .iter()
        .filter_map(|p| p.to_str())
        .map(|p| format!("{p}\n"))
        .collect();
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    // Best effort: a failed write only loses the history entry.
    let _ = std::fs::write(file, text);
}

#[derive(Serialize)]
struct RecentFile {
    path: String,
    name: String,
    project: bool,
}

#[tauri::command]
fn recent_files(window: WebviewWindow, app: tauri::AppHandle) -> Result<Vec<RecentFile>, String> {
    presenter_only(window.label())?;
    Ok(recent_paths(&app)
        .into_iter()
        .filter_map(|path| {
            Some(RecentFile {
                name: path.file_name()?.to_str()?.into(),
                project: is_project_path(&path),
                path: path.to_str()?.into(),
            })
        })
        .collect())
}

#[tauri::command]
async fn open_recent(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
    path: PathBuf,
) -> Result<(), String> {
    presenter_only(window.label())?;
    // Only paths already in the history, so the webview cannot open arbitrary files.
    if !recent_paths(&app).contains(&path) {
        return Err("That file is no longer in the recent list.".into());
    }
    let opening = Opening::begin(host.inner().clone())?;
    open_path(app, opening, path).await
}

#[tauri::command]
async fn close_file(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
) -> Result<(), String> {
    presenter_only(window.label())?;
    let _opening = Opening::begin(host.inner().clone())?;
    host.session
        .lock()
        .map_err(|_| "Session lock failed.")?
        .close()?;
    changed(&app);
    Ok(())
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
            .set_parent(&window)
            .add_filter("Presentations", &["pdf", "pdfpresent"])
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
async fn save_project(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
    deck_id: u32,
    drafts: BTreeMap<u32, String>,
) -> Result<bool, String> {
    presenter_only(window.label())?;
    let saving = Opening::begin(host.inner().clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let source = {
            let session = saving
                .0
                .session
                .lock()
                .map_err(|_| "Session lock failed.")?;
            session.document(deck_id)?;
            session.source_path().map(Path::to_path_buf)
        };
        let name = source
            .as_deref()
            .and_then(Path::file_stem)
            .and_then(|s| s.to_str())
            .unwrap_or("Presentation");
        let mut picker = app
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("PDFPresent project", &["pdfpresent"])
            .set_file_name(format!("{name}.pdfpresent"));
        if let Some(directory) = source.as_deref().and_then(Path::parent) {
            picker = picker.set_directory(directory);
        }
        let Some(selected) = picker.blocking_save_file() else {
            return Ok(false);
        };
        let mut path = selected.into_path().map_err(|error| error.to_string())?;
        if !is_project_path(&path) {
            let mut filename = path.into_os_string();
            filename.push(".pdfpresent");
            path = filename.into();
            if path.exists()
                && !app
                    .dialog()
                    .message("Replace the existing project file?")
                    .title("Save Project")
                    .parent(&window)
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCancel)
                    .blocking_show()
            {
                return Ok(false);
            }
        }
        let save = saving
            .0
            .session
            .lock()
            .map_err(|_| "Session lock failed.")?
            .project_snapshot(deck_id, drafts)?;
        // Write without the session lock so slide changes stay responsive.
        let source = save.write(&path)?;
        remember(&app, &path);
        saving
            .0
            .session
            .lock()
            .map_err(|_| "Session lock failed.")?
            .finish_project_save(save, source);
        notify(&app, "presenter");
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn request_presenter_exit(app: &tauri::AppHandle) {
    if let Err(error) = app.emit_to("presenter", "presentation-close-requested", ()) {
        eprintln!("Could not request presenter close: {error}");
    }
}

#[tauri::command]
fn exit_presenter(window: WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    presenter_only(window.label())?;
    app.state::<BlackReady>().cancel();
    app.exit(0);
    Ok(())
}

#[cfg(target_os = "macos")]
fn open_received(app: &tauri::AppHandle, urls: Vec<tauri::Url>) {
    let app = app.clone();
    let host = app.state::<Shared>().inner().clone();
    let opening = Opening::begin(host);
    tauri::async_runtime::spawn(async move {
        let error_app = app.clone();
        let result = async {
            let opening = opening?;
            if urls.len() != 1 {
                return Err("Open one presentation at a time.".to_string());
            }
            let path = urls[0]
                .to_file_path()
                .map_err(|_| "Only local presentations can be opened.".to_string())?;
            let check_app = app.clone();
            let host = opening.0.clone();
            let selected =
                tauri::async_runtime::spawn_blocking(move || -> Result<Option<PathBuf>, String> {
                    let path = path.canonicalize().map_err(|error| error.to_string())?;
                    let loaded = {
                        let session = host.session.lock().map_err(|_| "Session lock failed.")?;
                        match session.source_path() {
                            Some(source) if source == path => return Ok(None),
                            source => source.is_some(),
                        }
                    };
                    let presenter = check_app
                        .get_webview_window("presenter")
                        .ok_or("Presenter window is unavailable.")?;
                    if loaded
                        && !check_app
                            .dialog()
                            .message("Open another presentation and discard any unsaved changes?")
                            .title("Open Presentation")
                            .parent(&presenter)
                            .kind(MessageDialogKind::Warning)
                            .buttons(MessageDialogButtons::OkCancel)
                            .blocking_show()
                    {
                        return Ok(None);
                    }
                    Ok(Some(path))
                })
                .await
                .map_err(|error| error.to_string())??;
            if let Some(path) = selected {
                open_path(app, opening, path).await?;
            }
            Ok::<(), String>(())
        }
        .await;
        if let Err(error) = result {
            show_open_error(&error_app, error);
        }
    });
}

/// Release Windows builds have no console, so open failures must be shown, not printed.
fn show_open_error(app: &tauri::AppHandle, error: String) {
    let mut dialog = app
        .dialog()
        .message(error)
        .title("Could not open presentation")
        .kind(MessageDialogKind::Error);
    if let Some(presenter) = app.get_webview_window("presenter") {
        dialog = dialog.parent(&presenter);
    }
    dialog.show(|_| {});
}

#[tauri::command]
async fn dispatch(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
    intent: Intent,
    deck_id: Option<u32>,
) -> Result<(), String> {
    presenter_only(window.label())?;
    if matches!(
        intent,
        Intent::SetOutputMode { .. } | Intent::ToggleBlank | Intent::ToggleFreeze
    ) {
        let _gate = app.state::<OutputGate>();
        let _guard = _gate.0.lock().await;
        host.apply_intent(deck_id, intent, Instant::now())?;
        changed(&app);
    } else {
        host.apply_intent(deck_id, intent, Instant::now())?;
        changed(&app);
    }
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum ImportKind {
    Notes,
    SlideTargets,
}

#[tauri::command]
async fn import_slide_data(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
    deck_id: u32,
    page: u32,
    kind: ImportKind,
) -> Result<bool, String> {
    presenter_only(window.label())?;
    let host = host.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (label, extensions, warning) = match kind {
            ImportKind::Notes => (
                "Import notes",
                &["txt", "md"][..],
                "This replaces saved notes on the slides in the file. Other slides are unchanged.",
            ),
            ImportKind::SlideTargets => (
                "Import slide targets",
                &["json"][..],
                "This replaces targets on the slides in the file. Other slides are unchanged.",
            ),
        };
        let Some(selected) = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(label)
            .add_filter(label, extensions)
            .blocking_pick_file()
        else {
            return Ok(false);
        };
        let path = selected.into_path().map_err(|error| error.to_string())?;
        const LIMIT: u64 = 4 * 1024 * 1024;
        let metadata = path.metadata().map_err(|error| error.to_string())?;
        if !metadata.is_file() || metadata.len() > LIMIT {
            return Err("Select a regular file no larger than 4 MiB".into());
        }
        let mut bytes = Vec::new();
        File::open(path)
            .and_then(|file| file.take(LIMIT + 1).read_to_end(&mut bytes))
            .map_err(|error| error.to_string())?;
        if bytes.len() as u64 > LIMIT {
            return Err("Import file exceeds 4 MiB".into());
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| "Import file must be UTF-8")?;
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        if !app
            .dialog()
            .message(warning)
            .title(label)
            .parent(&window)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show()
        {
            return Ok(false);
        }
        let mut session = host.session.lock().map_err(|_| "Session lock failed.")?;
        match kind {
            ImportKind::Notes => session.import_notes(deck_id, page, text)?,
            ImportKind::SlideTargets => session.import_slide_targets(deck_id, text)?,
        }
        drop(session);
        notify(&app, "presenter");
        Ok(true)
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
    max_side: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    let host = host.inner().clone();
    let label = window.label().to_string();
    let document = {
        let session = host.session.lock().map_err(|_| "Session lock failed.")?;
        authorize_render(&label, deck_id, page, &session.audience())?;
        session.document(deck_id)?
    };
    let png = tauri::async_runtime::spawn_blocking(move || {
        document.render_png_sized(page, max_side.unwrap_or(1920))
    })
    .await
    .map_err(|error| error.to_string())??;
    {
        let session = host.session.lock().map_err(|_| "Session lock failed.")?;
        session.document(deck_id)?;
        authorize_render(&label, deck_id, page, &session.audience())?;
    }
    Ok(tauri::ipc::Response::new(png))
}

#[tauri::command]
async fn get_outline(
    window: WebviewWindow,
    host: tauri::State<'_, Shared>,
    deck_id: u32,
) -> Result<PdfOutline, String> {
    presenter_only(window.label())?;
    let document = host
        .session
        .lock()
        .map_err(|_| "Session lock failed.")?
        .document(deck_id)?;
    let outline = tauri::async_runtime::spawn_blocking(move || document.outline())
        .await
        .map_err(|error| error.to_string())??;
    host.session
        .lock()
        .map_err(|_| "Session lock failed.")?
        .document(deck_id)?;
    Ok(outline)
}

#[tauri::command]
async fn get_page_label(
    window: WebviewWindow,
    host: tauri::State<'_, Shared>,
    deck_id: u32,
    page: u32,
) -> Result<Option<String>, String> {
    presenter_only(window.label())?;
    let document = host
        .session
        .lock()
        .map_err(|_| "Session lock failed.")?
        .document(deck_id)?;
    let label = tauri::async_runtime::spawn_blocking(move || document.page_label(page))
        .await
        .map_err(|error| error.to_string())??;
    host.session
        .lock()
        .map_err(|_| "Session lock failed.")?
        .document(deck_id)?;
    Ok(label)
}

#[tauri::command]
fn audience_black_ready(
    window: WebviewWindow,
    ready: tauri::State<'_, BlackReady>,
    token: u64,
) -> Result<(), String> {
    ready.ack(window.label(), token)
}

#[tauri::command]
async fn audience_window(
    window: WebviewWindow,
    app: tauri::AppHandle,
    host: tauri::State<'_, Shared>,
    displays: tauri::State<'_, displays::Displays>,
    action: String,
    display_id: Option<String>,
) -> Result<(), String> {
    presenter_only(window.label())?;
    let gate = app.state::<OutputGate>();
    let ready = app.state::<BlackReady>();
    let _guard = gate.0.lock().await;
    let showing = action == "show_black" || (action == "toggle" && !displays.is_visible(&app)?);
    if action == "show_black" && displays.is_visible(&app)? {
        return Err("Hide the audience before showing black.".into());
    }
    if showing {
        if action == "show_black" {
            host.apply_intent(
                None,
                Intent::SetOutputMode {
                    mode: presenter_core::OutputMode::Black,
                },
                Instant::now(),
            )?;
            changed(&app);
        }
        if host
            .session
            .lock()
            .map_err(|_| "Session lock failed.")?
            .audience()
            .blank
        {
            let (token, receiver) = ready.begin()?;
            let _pending = PendingBlack(&ready);
            let result = async {
                app.emit_to("audience", "audience-black-preflight", token)
                    .map_err(|e| e.to_string())?;
                tokio::time::timeout(std::time::Duration::from_secs(3), receiver)
                    .await
                    .map_err(|_| "Audience black preflight timed out.".to_string())?
                    .map_err(|_| "Audience black preflight was canceled.".to_string())?;
                if displays.is_visible(&app)?
                    || !host
                        .session
                        .lock()
                        .map_err(|_| "Session lock failed.")?
                        .audience()
                        .blank
                {
                    return Err("Audience black preflight state changed.".into());
                }
                displays.show(&app, display_id.as_deref(), true)
            }
            .await;
            notify(&app, "presenter");
            return result;
        } else {
            displays.show(&app, display_id.as_deref(), false)?;
        }
    } else {
        displays.action(&app, &action)?;
    }
    notify(&app, "presenter");
    Ok(())
}

/// Last cleanup before the process goes away: drops the deck so a project's temp PDF is deleted.
fn release_for_exit(app: &tauri::AppHandle) {
    app.state::<displays::Displays>().stop_awake();
    if let Ok(mut session) = app.state::<Shared>().session.lock() {
        *session = Session::default();
    }
}

pub fn run(path: Option<PathBuf>, context: tauri::Context<tauri::Wry>) -> Result<(), String> {
    let builder = tauri::Builder::default();
    #[cfg(all(feature = "e2e", debug_assertions))]
    let builder = if std::env::var("PDFPRESENT_E2E").as_deref() == Ok("1") {
        // The plugin's own `init()` stays silent without TAURI_WEBDRIVER_PORT, but the docs promise 4445.
        let port = std::env::var("TAURI_WEBDRIVER_PORT")
            .ok()
            .and_then(|p| p.parse().ok())
            .unwrap_or(4445);
        builder.plugin(tauri_plugin_wdio_webdriver::init_with_port(port))
    } else {
        builder
    };
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Arc::new(Host::default()))
        .manage(displays::Displays::default())
        .manage(OutputGate::default())
        .manage(BlackReady::default())
        .manage(updater::PendingUpdate::default())
        .manage(updater::Checking::default())
        .on_window_event(|window, event| {
            if window.label() == "presenter"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                request_presenter_exit(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            open_pdf,
            close_file,
            recent_files,
            open_recent,
            save_project,
            exit_presenter,
            dispatch,
            save_note,
            import_slide_data,
            render_slide,
            get_outline,
            get_page_label,
            audience_window,
            audience_black_ready,
            updater::get_update_channel,
            updater::set_update_channel,
            updater::check_for_updates,
            updater::install_update
        ])
        .setup(move |app| {
            updater::check_on_start(app.handle().clone());
            let audience =
                WebviewWindowBuilder::new(app, "audience", WebviewUrl::App("audience.html".into()))
                    .title("Audience — PDFPresent")
                    .inner_size(960.0, 540.0)
                    .background_color(tauri::window::Color(0, 0, 0, 255))
                    .visible(false)
                    .build()?;
            let hidden = audience.clone();
            audience.on_window_event(move |event| match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    hidden.app_handle().state::<BlackReady>().cancel();
                    if let Err(error) = hidden
                        .app_handle()
                        .state::<displays::Displays>()
                        .hide(&hidden)
                    {
                        eprintln!("Could not hide audience: {error}");
                    }
                }
                tauri::WindowEvent::Destroyed => hidden
                    .app_handle()
                    .state::<displays::Displays>()
                    .stop_awake(),
                _ => {}
            });
            if let Some(path) = path {
                let handle = app.handle().clone();
                let handle_for_error = handle.clone();
                let host = app.state::<Shared>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    let result = match Opening::begin(host) {
                        Ok(opening) => open_path(handle, opening, path).await,
                        Err(error) => Err(error),
                    };
                    if let Err(error) = result {
                        show_open_error(&handle_for_error, error);
                    }
                });
            }
            Ok(())
        })
        .build(context)
        .map_err(|error| error.to_string())?
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } if app.get_webview_window("presenter").is_some() => {
                api.prevent_exit();
                request_presenter_exit(app);
            }
            tauri::RunEvent::Exit => release_for_exit(app),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => open_received(app, urls),
            _ => {}
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn black_ack_rejects_wrong_window_stale_duplicate_and_cancelled_tokens() {
        let ready = BlackReady::default();
        let (first, receiver) = ready.begin().unwrap();
        assert!(ready.ack("presenter", first).is_err());
        assert!(ready.ack("audience", first + 1).is_err());
        ready.ack("audience", first).unwrap();
        assert!(receiver.blocking_recv().is_ok());
        assert!(ready.ack("audience", first).is_err());
        let (second, receiver) = ready.begin().unwrap();
        assert!(second > first);
        ready.cancel();
        assert!(receiver.blocking_recv().is_err());
        assert!(ready.ack("audience", second).is_err());
    }

    #[test]
    fn display_status_is_flat_and_presenter_only() {
        use tauri::ipc::{InvokeResponseBody, IpcResponse};

        let session = Session::default();
        let InvokeResponseBody::Json(presenter) = (ViewState::Presenter {
            session: session.presenter(Instant::now()),
            display: displays::DisplayState::default(),
        })
        .body()
        .unwrap() else {
            panic!("expected JSON");
        };
        for field in [
            "audience_page",
            "audience_visible",
            "audience_fullscreen",
            "audience_display",
            "display_count",
        ] {
            assert!(presenter.contains(&format!("\"{field}\":null")));
        }
        assert!(presenter.contains("\"displays\":[]"));
        assert!(presenter.contains("\"display_awake\":\"idle\""));
        assert!(!presenter.contains("\"display\":"));
        assert!(!presenter.contains("\"session\":"));
        let InvokeResponseBody::Json(audience) =
            ViewState::Audience(session.audience()).body().unwrap()
        else {
            panic!("expected JSON");
        };
        assert_eq!(audience, r#"{"deck_id":null,"page":null,"blank":false}"#);
    }

    #[test]
    fn recognizes_project_extension_case_insensitively() {
        assert!(is_project_path(Path::new("Talk.PDFPresent")));
        assert!(!is_project_path(Path::new("Talk.pdfpresent.pdf")));
    }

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
    fn guarded_jump_requires_the_current_deck() {
        let host = Host::default();
        let now = Instant::now();
        let jump = Intent::Jump { page: 2 };
        assert_eq!(
            host.apply_intent(Some(1), jump, now).unwrap_err(),
            "No matching PDF is open"
        );
        assert_eq!(host.session.lock().unwrap().presenter(now).page, None);

        let Some(library) = std::env::var_os("PDFIUM_TEST_LIBRARY") else {
            return;
        };
        presenter_core::init_pdfium(std::path::Path::new(&library)).unwrap();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../crates/presenter-core/tests/fixtures/two-pages.pdf");
        let document = PdfDocument::open(&path).unwrap();
        let deck_id = {
            let mut session = host.session.lock().unwrap();
            session.open(document, now).unwrap();
            session.presenter(now).deck_id.unwrap()
        };
        assert_eq!(
            host.apply_intent(Some(deck_id + 1), jump, now).unwrap_err(),
            "No matching PDF is open"
        );
        assert_eq!(host.session.lock().unwrap().presenter(now).page, Some(1));
        host.apply_intent(Some(deck_id), jump, now).unwrap();
        assert_eq!(host.session.lock().unwrap().presenter(now).page, Some(2));
        host.apply_intent(None, Intent::Previous, now).unwrap();
        assert_eq!(host.session.lock().unwrap().presenter(now).page, Some(1));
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
