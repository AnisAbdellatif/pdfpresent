//! Startup update check against the static per-channel feed that the release workflow publishes.
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

const FEED: &str = "https://anisabdellatif.github.io/pdfpresent";

/// The channel is the one the installed build came from: a pre-release version means beta.
/// The beta feed also carries every stable release, so betas move onto newer stables.
fn feed_url(version: &str) -> String {
    let channel = if version.contains('-') {
        "beta"
    } else {
        "stable"
    };
    format!("{FEED}/{channel}/latest.json")
}

pub fn check_on_start(app: AppHandle) {
    // The updater replaces only AppImages on Linux; a .deb is updated by the user's package tool.
    // shortcut: no manual "Check for updates" action or channel switch, add when asked for.
    if cfg!(debug_assertions)
        || (cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none())
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(error) = check(&app).await {
            eprintln!("Update check failed: {error}");
        }
    });
}

async fn check(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let url = feed_url(env!("CARGO_PKG_VERSION")).parse()?;
    let updater = app.updater_builder().endpoints(vec![url])?.build()?;
    let Some(update) = updater.check().await? else {
        return Ok(());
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
    if install {
        update.download_and_install(|_, _| {}, || {}).await?;
        app.restart();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::feed_url;

    #[test]
    fn channel_follows_prerelease_suffix() {
        assert!(feed_url("0.1.0-beta.1").ends_with("/beta/latest.json"));
        assert!(feed_url("0.1.0").ends_with("/stable/latest.json"));
    }
}
