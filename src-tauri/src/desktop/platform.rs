use tauri::{Monitor, WebviewWindow};

pub(super) fn position(window: &WebviewWindow, monitor: &Monitor) -> tauri::Result<()> {
    let position = monitor.work_area().position;
    // Tao converts physical positions using the source screen's scale on macOS.
    #[cfg(target_os = "macos")]
    let position = position.to_logical::<f64>(monitor.scale_factor());
    window.set_position(position)
}

#[derive(Default)]
pub(super) struct Fullscreen {
    // Tao's is_fullscreen() excludes macOS simple fullscreen.
    #[cfg(target_os = "macos")]
    simple: std::sync::atomic::AtomicBool,
}

impl Fullscreen {
    pub(super) fn get(&self, window: &WebviewWindow) -> tauri::Result<bool> {
        #[cfg(target_os = "macos")]
        {
            Ok(self.simple.load(std::sync::atomic::Ordering::Acquire) || window.is_fullscreen()?)
        }
        #[cfg(not(target_os = "macos"))]
        window.is_fullscreen()
    }

    pub(super) fn set(&self, window: &WebviewWindow, enabled: bool) -> tauri::Result<()> {
        #[cfg(target_os = "macos")]
        {
            // A user-entered native Space exits asynchronously; don't claim simple fullscreen succeeded.
            if window.is_fullscreen()? {
                window.set_fullscreen(false)?;
                return Err(std::io::Error::other(
                    "Wait for native fullscreen to exit, then try again.",
                )
                .into());
            }
            window.set_simple_fullscreen(enabled)?;
            self.simple
                .store(enabled, std::sync::atomic::Ordering::Release);
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        window.set_fullscreen(enabled)
    }
}
