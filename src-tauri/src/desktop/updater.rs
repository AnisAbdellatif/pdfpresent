//! Update checks against the static per-channel feeds that the release workflow publishes.
use std::{
    error::Error,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

const FEED: &str = "https://anisabdellatif.github.io/pdfpresent";

type Failure = Box<dyn Error + Send + Sync>;

/// The update the user agreed to install; the presenter installs it once unsaved work is handled.
#[derive(Default)]
pub(super) struct PendingUpdate(Mutex<Option<Update>>);

/// Set while a check runs, so the startup and manual checks never prompt twice.
#[derive(Default)]
pub(super) struct Checking(AtomicBool);

struct CheckGuard<'a>(&'a AtomicBool);

impl Drop for CheckGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// A build's own channel: a pre-release version means beta. The beta feed also carries every
/// stable release, so betas move onto newer stables.
fn default_channel(version: &str) -> &'static str {
    if version.contains('-') {
        "beta"
    } else {
        "stable"
    }
}

fn feed_url(channel: &str) -> String {
    format!("{FEED}/{channel}/latest.json")
}

fn channel_file(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    Ok(dir.join("update-channel"))
}

fn channel(app: &AppHandle) -> String {
    let stored =
        channel_file(app).and_then(|file| std::fs::read_to_string(file).map_err(|e| e.to_string()));
    match stored.as_deref().map(str::trim) {
        Ok(chosen @ ("beta" | "stable")) => chosen.into(),
        _ => default_channel(env!("CARGO_PKG_VERSION")).into(),
    }
}

/// Why updating is off for this install, if it is. The updater replaces only AppImages on Linux;
/// a .deb is updated by the user's package tool. Dev builds must not overwrite themselves.
fn unsupported() -> Option<&'static str> {
    if cfg!(debug_assertions) {
        Some("Updates are disabled in development builds.")
    } else if cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none() {
        Some("Updates apply to the AppImage; update this install with your package manager.")
    } else {
        None
    }
}

pub fn check_on_start(app: AppHandle) {
    if unsupported().is_some() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(error) = check(&app).await {
            eprintln!("Update check failed: {error}");
        }
    });
}

#[tauri::command]
pub fn get_update_channel(window: WebviewWindow, app: AppHandle) -> Result<String, String> {
    super::presenter_only(window.label())?;
    Ok(channel(&app))
}

#[tauri::command]
pub fn set_update_channel(
    window: WebviewWindow,
    app: AppHandle,
    channel: String,
) -> Result<Option<String>, String> {
    super::presenter_only(window.label())?;
    if !matches!(channel.as_str(), "beta" | "stable") {
        return Err("Unknown update channel.".into());
    }
    write_atomically(&channel_file(&app)?, &channel).map_err(|error| error.to_string())?;
    Ok(unsupported().map(Into::into))
}

/// A crash mid-write must not leave a truncated file; rename replaces it in one step.
fn write_atomically(file: &std::path::Path, contents: &str) -> std::io::Result<()> {
    let dir = file
        .parent()
        .ok_or_else(|| std::io::Error::other("No config directory."))?;
    std::fs::create_dir_all(dir)?;
    let temporary = file.with_extension("tmp");
    std::fs::write(&temporary, contents)?;
    std::fs::rename(temporary, file)
}

/// Manual check from the settings dialog; returns the text to show.
#[tauri::command]
pub async fn check_for_updates(window: WebviewWindow, app: AppHandle) -> Result<String, String> {
    super::presenter_only(window.label())?;
    if let Some(reason) = unsupported() {
        return Ok(reason.into());
    }
    check(&app).await.map_err(|error| error.to_string())
}

/// Installs the update the user accepted, after the presenter confirmed unsaved changes.
#[tauri::command]
pub async fn install_update(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    super::presenter_only(window.label())?;
    // Shares the check flag so a check can't start (and replace the update) mid-download.
    let checking = app.state::<Checking>();
    if checking.0.swap(true, Ordering::AcqRel) {
        return Err("An update check or install is already running.".into());
    }
    let _guard = CheckGuard(&checking.0);
    let update = app
        .state::<PendingUpdate>()
        .0
        .lock()
        .map_err(|_| "Update lock failed.")?
        .take()
        .ok_or("No update is ready to install.")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| error.to_string())?;
    super::release_for_exit(&app);
    app.restart()
}

async fn check(app: &AppHandle) -> Result<String, Failure> {
    let checking = app.state::<Checking>();
    if checking.0.swap(true, Ordering::AcqRel) {
        return Ok("An update check is already running.".into());
    }
    let guard = CheckGuard(&checking.0);
    let url = feed_url(&channel(app)).parse()?;
    // Windows: the installer exits the process inside download_and_install.
    let exiting = app.clone();
    let updater = app
        .updater_builder()
        .endpoints(vec![url])?
        .on_before_exit(move || super::release_for_exit(&exiting))
        .build()?;
    let Some(update) = updater.check().await? else {
        return Ok("PDFPresent is up to date.".into());
    };
    let prompt = app.clone();
    let message = format!(
        "PDFPresent {} is available (you have {}).",
        update.version, update.current_version
    );
    let install = tauri::async_runtime::spawn_blocking(move || {
        prompt
            .dialog()
            .message(message)
            .title("Update available")
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Install and restart".into(),
                "Later".into(),
            ))
            .blocking_show()
    })
    .await?;
    if !install {
        return Ok(format!("Update {} postponed.", update.version));
    }
    let version = update.version.clone();
    *app.state::<PendingUpdate>()
        .0
        .lock()
        .map_err(|_| "Update lock failed.")? = Some(update);
    // Release the flag first: the presenter may call install_update as soon as it gets the event.
    drop(guard);
    app.emit_to("presenter", "update-install-requested", &version)?;
    Ok(format!("PDFPresent {version} is ready to install."))
}

#[cfg(test)]
mod tests {
    use super::{default_channel, feed_url, write_atomically};

    #[test]
    fn channel_follows_prerelease_suffix() {
        assert_eq!(default_channel("0.1.0-beta.1"), "beta");
        assert_eq!(default_channel("0.1.0"), "stable");
        assert!(feed_url("beta").ends_with("/beta/latest.json"));
    }

    #[test]
    fn channel_write_replaces_the_file() {
        let dir = std::env::temp_dir().join(format!("pdfpresent-channel-{}", std::process::id()));
        let file = dir.join("config").join("update-channel");
        write_atomically(&file, "beta").unwrap();
        write_atomically(&file, "stable").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "stable");
        assert_eq!(
            std::fs::read_dir(file.parent().unwrap()).unwrap().count(),
            1
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
