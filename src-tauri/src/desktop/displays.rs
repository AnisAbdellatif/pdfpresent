use serde::Serialize;
use tauri::{Manager, Monitor, PhysicalSize, WebviewWindow};

use super::platform::{self, Fullscreen};

#[derive(Default, Serialize)]
pub(super) struct DisplayState {
    audience_visible: Option<bool>,
    audience_fullscreen: Option<bool>,
    audience_display: Option<String>,
    display_count: Option<usize>,
    displays: Vec<DisplayChoice>,
    display_awake: super::keep_awake::Status,
}

#[derive(Serialize)]
struct DisplayChoice {
    id: String,
    name: String,
    width: u32,
    height: u32,
}

fn descriptor(monitor: &Monitor) -> String {
    let p = monitor.position();
    let s = monitor.size();
    serde_json::to_string(&(monitor.name(), p.x, p.y, s.width, s.height)).unwrap()
}

fn unique_target<'a>(monitors: &'a [Monitor], id: &str) -> Result<&'a Monitor, String> {
    let mut matching = monitors.iter().filter(|monitor| descriptor(monitor) == id);
    let target = matching.next().ok_or("Selected display is disconnected.")?;
    if matching.next().is_some() {
        return Err("Selected display is ambiguous; choose another display.".into());
    }
    Ok(target)
}

#[derive(Default)]
pub(super) struct Displays {
    presenter: Fullscreen,
    audience: Fullscreen,
    awake: super::keep_awake::KeepAwake,
}

fn same_monitor(left: &Monitor, right: &Monitor) -> bool {
    left.position() == right.position()
        && left.size() == right.size()
        && left.name() == right.name()
}

fn fitted_size(
    inner: PhysicalSize<u32>,
    border: PhysicalSize<u32>,
    available: PhysicalSize<u32>,
    ratio: f64,
) -> PhysicalSize<u32> {
    let fit = |size: u32, border: u32, limit: u32| {
        let border = (f64::from(border) * ratio).ceil() as u32;
        ((f64::from(size) * ratio).round() as u32).clamp(1, limit.saturating_sub(border).max(1))
    };
    PhysicalSize::new(
        fit(inner.width, border.width, available.width),
        fit(inner.height, border.height, available.height),
    )
}

fn move_to(window: &WebviewWindow, monitor: &Monitor) -> tauri::Result<()> {
    let inner = window.inner_size()?;
    let outer = window.outer_size()?;
    let border = PhysicalSize::new(
        outer.width.saturating_sub(inner.width),
        outer.height.saturating_sub(inner.height),
    );
    let area = monitor.work_area();
    let size = fitted_size(
        inner,
        border,
        area.size,
        monitor.scale_factor() / window.scale_factor()?,
    );
    // shortcut: Wayland controls window placement; use X11 when exact monitor placement is required.
    platform::position(window, monitor)?;
    let size = size.to_logical::<f64>(monitor.scale_factor());
    window.set_min_size(Some(tauri::LogicalSize::new(
        size.width.min(800.0),
        size.height.min(600.0),
    )))?;
    window.set_size(size)
}

impl Displays {
    pub(super) fn state(&self, presenter: &WebviewWindow) -> DisplayState {
        // Tauri's window getters dispatch to the native event loop as needed.
        let monitors = presenter.available_monitors().ok();
        let mut state = DisplayState {
            display_count: monitors.as_ref().map(Vec::len),
            displays: monitors
                .as_deref()
                .unwrap_or_default()
                .iter()
                .enumerate()
                .map(|(index, monitor)| DisplayChoice {
                    id: descriptor(monitor),
                    name: monitor
                        .name()
                        .filter(|name| !name.is_empty())
                        .cloned()
                        .unwrap_or_else(|| format!("Display {}", index + 1)),
                    width: monitor.size().width,
                    height: monitor.size().height,
                })
                .collect(),
            ..DisplayState::default()
        };
        if let Some(audience) = presenter.app_handle().get_webview_window("audience") {
            self.sync_awake(&audience);
            state.display_awake = self.awake.status();
            state.audience_visible = audience.is_visible().ok();
            state.audience_fullscreen = self.audience.get(&audience).ok();
            state.audience_display =
                audience
                    .current_monitor()
                    .ok()
                    .flatten()
                    .and_then(|monitor| {
                        monitor
                            .name()
                            .filter(|name| !name.is_empty())
                            .cloned()
                            .or_else(|| {
                                monitors
                                    .as_ref()?
                                    .iter()
                                    .position(|candidate| same_monitor(candidate, &monitor))
                                    .map(|index| format!("Display {}", index + 1))
                            })
                    });
        }
        state
    }

    fn sync_awake(&self, audience: &WebviewWindow) {
        match (audience.is_visible(), audience.is_minimized()) {
            (Ok(visible), Ok(minimized)) => self.awake.set(visible && !minimized),
            _ => self.awake.set(false),
        }
    }

    pub(super) fn stop_awake(&self) {
        self.awake.set(false);
    }

    pub(super) fn hide(&self, audience: &WebviewWindow) -> tauri::Result<()> {
        // macOS native fullscreen can refuse to exit; hiding must still work.
        if let Err(error) = self.audience.set(audience, false) {
            eprintln!("Could not leave audience fullscreen: {error}");
        }
        audience.hide()?;
        self.awake.set(false);
        Ok(())
    }

    pub(super) fn is_visible(&self, app: &tauri::AppHandle) -> Result<bool, String> {
        app.get_webview_window("audience")
            .ok_or("Audience window is unavailable.".to_string())?
            .is_visible()
            .map_err(|e| e.to_string())
    }

    pub(super) fn show(
        &self,
        app: &tauri::AppHandle,
        display_id: Option<&str>,
        black: bool,
    ) -> Result<(), String> {
        let presenter = app
            .get_webview_window("presenter")
            .ok_or("Presenter window is unavailable.")?;
        let audience = app
            .get_webview_window("audience")
            .ok_or("Audience window is unavailable.")?;
        let result = (|| {
            let current = presenter.current_monitor().map_err(|e| e.to_string())?;
            let monitors = presenter.available_monitors().map_err(|e| e.to_string())?;
            let target = if let Some(id) = display_id {
                Some(unique_target(&monitors, id)?)
            } else {
                current
                    .as_ref()
                    .and_then(|current| {
                        monitors
                            .iter()
                            .find(|monitor| !same_monitor(monitor, current))
                    })
                    .or(current.as_ref())
                    .or(monitors.first())
            }
            .ok_or("No display is available.")?;
            let secondary = current
                .as_ref()
                .is_some_and(|current| !same_monitor(current, target));
            self.audience
                .set(&audience, false)
                .map_err(|e| e.to_string())?;
            move_to(&audience, target).map_err(|e| e.to_string())?;
            // Explicit live output must be on the chosen monitor before it becomes visible.
            if let Some(id) = display_id {
                let fresh = presenter.available_monitors().map_err(|e| e.to_string())?;
                unique_target(&fresh, id)?;
                // GTK reports the primary monitor for an unrealized window, not its placement.
                let can_verify_hidden = !cfg!(target_os = "linux") || fresh.len() == 1;
                if !black
                    && (!can_verify_hidden
                        || !audience
                            .current_monitor()
                            .ok()
                            .flatten()
                            .is_some_and(|actual| same_monitor(&actual, target)))
                {
                    return Err("Cannot confirm the selected display. Use Show black to check placement first.".into());
                }
            }
            audience.show().map_err(|e| e.to_string())?;
            if secondary {
                #[cfg(target_os = "macos")]
                self.audience
                    .set(&audience, true)
                    .map_err(|e| e.to_string())?;
                #[cfg(not(target_os = "macos"))]
                audience
                    .set_fullscreen_on_monitor(target.position().cast::<f64>())
                    .map_err(|e| e.to_string())?;
            }
            presenter.set_focus().map_err(|e| e.to_string())?;
            Ok::<_, String>(
                display_id.is_none()
                    || audience
                        .current_monitor()
                        .ok()
                        .flatten()
                        .is_some_and(|actual| same_monitor(&actual, target)),
            )
        })();
        match result {
            Ok(matches_target) => {
                self.sync_awake(&audience);
                if matches_target {
                    Ok(())
                } else if black {
                    Err("Cannot confirm the selected display. The audience output is black; check placement before going live.".into())
                } else {
                    if let Err(error) = self.hide(&audience) {
                        eprintln!("Could not hide audience after failed placement: {error}");
                    }
                    Err("Audience display changed while opening. Use Show black to check placement first.".into())
                }
            }
            Err(error) => {
                if let Err(hide_error) = self.hide(&audience) {
                    eprintln!("Could not hide audience after failed placement: {hide_error}");
                }
                Err(error)
            }
        }
    }

    pub(super) fn action(&self, app: &tauri::AppHandle, action: &str) -> Result<(), String> {
        let presenter = app
            .get_webview_window("presenter")
            .ok_or("Presenter window is unavailable.")?;
        let audience = app
            .get_webview_window("audience")
            .ok_or("Audience window is unavailable.")?;
        match action {
            "toggle" => {
                if audience.is_visible().map_err(|e| e.to_string())? {
                    self.hide(&audience).map_err(|e| e.to_string())
                } else {
                    Err("Show must use the black preflight.".into())
                }
            }
            "fullscreen" => self
                .audience
                .get(&audience)
                .and_then(|enabled| self.audience.set(&audience, !enabled))
                .map_err(|e| e.to_string()),
            "swap" => {
                let monitors = presenter.available_monitors().map_err(|e| e.to_string())?;
                if monitors.len() < 2 {
                    return Err("Swapping displays requires at least two monitors.".into());
                }
                let current = presenter
                    .current_monitor()
                    .map_err(|e| e.to_string())?
                    .ok_or("Presenter monitor is unavailable.")?;
                let public = audience
                    .current_monitor()
                    .map_err(|e| e.to_string())?
                    .ok_or("Audience monitor is unavailable.")?;
                let target = if same_monitor(&current, &public) {
                    monitors
                        .iter()
                        .find(|monitor| !same_monitor(monitor, &current))
                        .ok_or("No second monitor is available.")?
                } else {
                    &public
                };
                let presenter_fullscreen =
                    self.presenter.get(&presenter).map_err(|e| e.to_string())?;
                let audience_fullscreen =
                    self.audience.get(&audience).map_err(|e| e.to_string())?;
                self.presenter
                    .set(&presenter, false)
                    .map_err(|e| e.to_string())?;
                self.audience
                    .set(&audience, false)
                    .map_err(|e| e.to_string())?;
                let moved = move_to(&presenter, target).and_then(|()| move_to(&audience, &current));
                let presenter_restored = self.presenter.set(&presenter, presenter_fullscreen);
                let audience_restored = self.audience.set(&audience, audience_fullscreen);
                moved
                    .and(presenter_restored)
                    .and(audience_restored)
                    .and_then(|()| presenter.set_focus())
                    .map_err(|e| e.to_string())
            }
            _ => Err("Unknown audience action; use toggle, fullscreen, or swap.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_mixed_dpi_size_in_physical_pixels() {
        assert_eq!(
            fitted_size(
                PhysicalSize::new(1280, 860),
                PhysicalSize::new(0, 40),
                PhysicalSize::new(1920, 1040),
                2.0
            ),
            PhysicalSize::new(1920, 960)
        );
        assert_eq!(
            fitted_size(
                PhysicalSize::new(1920, 1080),
                PhysicalSize::new(0, 40),
                PhysicalSize::new(1280, 720),
                0.5
            ),
            PhysicalSize::new(960, 540)
        );
        assert_eq!(
            fitted_size(
                PhysicalSize::new(800, 600),
                PhysicalSize::new(10, 40),
                PhysicalSize::new(640, 480),
                1.0
            ),
            PhysicalSize::new(630, 440)
        );
    }
}
