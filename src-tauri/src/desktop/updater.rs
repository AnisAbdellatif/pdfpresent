//! Update checks against the static per-channel feeds that the release workflow publishes.
use std::error::Error;

use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

const FEED: &str = "https://anisabdellatif.github.io/pdfpresent";

type Failure = Box<dyn Error + Send + Sync>;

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
) -> Result<(), String> {
    super::presenter_only(window.label())?;
    if !matches!(channel.as_str(), "beta" | "stable") {
        return Err("Unknown update channel.".into());
    }
    let file = channel_file(&app)?;
    let dir = file.parent().ok_or("No config directory.")?;
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    std::fs::write(file, channel).map_err(|error| error.to_string())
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

async fn check(app: &AppHandle) -> Result<String, Failure> {
    let url = feed_url(&channel(app)).parse()?;
    let updater = app.updater_builder().endpoints(vec![url])?.build()?;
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
    update.download_and_install(|_, _| {}, || {}).await?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::{default_channel, feed_url};

    #[test]
    fn channel_follows_prerelease_suffix() {
        assert_eq!(default_channel("0.1.0-beta.1"), "beta");
        assert_eq!(default_channel("0.1.0"), "stable");
        assert!(feed_url("beta").ends_with("/beta/latest.json"));
    }
}
