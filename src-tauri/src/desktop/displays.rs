use tauri::{Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

use super::platform::Fullscreen;

#[derive(Default)]
pub(super) struct Displays {
    presenter: Fullscreen,
    audience: Fullscreen,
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
    window.set_position(PhysicalPosition::new(area.position.x, area.position.y))?;
    // Size after moving so an OS DPI transition cannot scale the requested physical size twice.
    window.set_min_size(Some(PhysicalSize::new(
        size.width.min(800),
        size.height.min(600),
    )))?;
    window.set_size(size)
}

impl Displays {
    pub(super) fn hide(&self, audience: &WebviewWindow) -> tauri::Result<()> {
        self.audience.set(audience, false)?;
        audience.hide()
    }

    fn show(&self, presenter: &WebviewWindow, audience: &WebviewWindow) -> Result<(), String> {
        let current = presenter.current_monitor().map_err(|e| e.to_string())?;
        let monitors = presenter.available_monitors().map_err(|e| e.to_string())?;
        let other = current.as_ref().and_then(|current| {
            monitors
                .iter()
                .find(|monitor| !same_monitor(monitor, current))
        });
        self.audience
            .set(audience, false)
            .map_err(|e| e.to_string())?;
        if let Some(monitor) = other.or(current.as_ref()).or(monitors.first()) {
            move_to(audience, monitor).map_err(|e| e.to_string())?;
        }
        // Tao simple fullscreen uses the window's current NSScreen, so move before entering.
        audience.show().map_err(|e| e.to_string())?;
        self.audience
            .set(audience, other.is_some())
            .map_err(|e| e.to_string())?;
        presenter.set_focus().map_err(|e| e.to_string())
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
                    self.show(&presenter, &audience)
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
