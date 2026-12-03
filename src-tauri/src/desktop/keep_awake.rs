use std::sync::{Arc, Mutex, mpsc};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    #[default]
    Idle,
    Pending,
    Active,
    Unavailable,
}

pub(super) struct KeepAwake {
    desired: Mutex<bool>,
    status: Arc<Mutex<Status>>,
    updates: mpsc::Sender<bool>,
}

impl Default for KeepAwake {
    fn default() -> Self {
        let (updates, receiver) = mpsc::channel();
        let status = Arc::new(Mutex::new(Status::Idle));
        let shared = status.clone();
        std::thread::spawn(move || worker(receiver, shared, acquire));
        Self {
            desired: Mutex::new(false),
            status,
            updates,
        }
    }
}

impl KeepAwake {
    pub(super) fn set(&self, active: bool) {
        let mut desired = self.desired.lock().unwrap();
        if *desired != active {
            *desired = active;
            *self.status.lock().unwrap() = if active {
                Status::Pending
            } else {
                Status::Idle
            };
            let _ = self.updates.send(active);
        }
    }

    pub(super) fn status(&self) -> Status {
        *self.status.lock().unwrap()
    }
}

// The worker alone owns the native guard. A failed acquisition is retried only after visibility cycles off.
fn worker<G>(
    receiver: mpsc::Receiver<bool>,
    status: Arc<Mutex<Status>>,
    mut acquire: impl FnMut() -> Result<G, String>,
) {
    let mut guard = None;
    let mut attempted = false;
    let mut pending = None;
    while let Some(mut active) = pending.take().or_else(|| receiver.recv().ok()) {
        let mut hidden = !active;
        while let Ok(next) = receiver.try_recv() {
            hidden |= !next;
            active = next;
        }
        if hidden {
            drop(guard.take());
            attempted = false;
        }
        if !active {
            *status.lock().unwrap() = Status::Idle;
        } else if !attempted {
            attempted = true;
            let result = acquire();
            // Acquisition may block; a hide/show cycle invalidates even a successful late guard.
            let mut hidden = false;
            while let Ok(next) = receiver.try_recv() {
                hidden |= !next;
                active = next;
            }
            if hidden || !active {
                drop(result);
                attempted = false;
                *status.lock().unwrap() = if active {
                    Status::Pending
                } else {
                    Status::Idle
                };
                if active {
                    pending = Some(true);
                }
            } else {
                match result {
                    Ok(value) => {
                        guard = Some(value);
                        *status.lock().unwrap() = Status::Active;
                    }
                    Err(error) => {
                        eprintln!("Display sleep prevention unavailable: {error}");
                        *status.lock().unwrap() = Status::Unavailable;
                    }
                }
            }
        }
    }
    drop(guard);
}

#[cfg(target_os = "macos")]
fn acquire() -> Result<impl Drop, String> {
    use core_foundation::{base::TCFType, string::CFString};
    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPMAssertionCreateWithName(
            ty: *const std::ffi::c_void,
            level: u32,
            name: *const std::ffi::c_void,
            id: *mut u32,
        ) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
    }
    struct Assertion(u32);
    impl Drop for Assertion {
        fn drop(&mut self) {
            // SAFETY: this ID was returned by a successful CreateWithName call.
            if unsafe { IOPMAssertionRelease(self.0) } != 0 {
                eprintln!("Could not release display sleep assertion");
            }
        }
    }
    let ty = CFString::new("PreventUserIdleDisplaySleep");
    let name = CFString::new("PDFPresent audience display");
    let mut id = 0;
    // SAFETY: both CFStrings remain alive for the call and `id` is writable.
    let result = unsafe {
        IOPMAssertionCreateWithName(
            ty.as_CFTypeRef().cast(),
            255,
            name.as_CFTypeRef().cast(),
            &mut id,
        )
    };
    if result == 0 {
        Ok(Assertion(id))
    } else {
        Err(format!("IOPMAssertionCreateWithName returned {result}"))
    }
}

#[cfg(target_os = "windows")]
fn acquire() -> Result<impl Drop, String> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{
            Power::{
                PowerClearRequest, PowerCreateRequest, PowerRequestDisplayRequired, PowerSetRequest,
            },
            Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0},
        },
    };
    struct Request(OwnedHandle);
    impl Drop for Request {
        fn drop(&mut self) {
            // SAFETY: request stays valid until after the clear call.
            if unsafe { PowerClearRequest(self.0.as_raw_handle(), PowerRequestDisplayRequired) }
                == 0
            {
                eprintln!(
                    "Could not clear display power request: {}",
                    std::io::Error::last_os_error()
                );
            }
        }
    }
    use std::os::windows::io::AsRawHandle;
    let mut name: Vec<u16> = "PDFPresent audience display\0".encode_utf16().collect();
    let context = REASON_CONTEXT {
        Version: 0,
        Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
        Reason: REASON_CONTEXT_0 {
            SimpleReasonString: name.as_mut_ptr(),
        },
    };
    // SAFETY: context and its UTF-16 string live through the call.
    let handle = unsafe { PowerCreateRequest(&context) };
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return Err(std::io::Error::last_os_error().to_string());
    }
    // SAFETY: a valid, newly owned Win32 handle is transferred to OwnedHandle.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    // SAFETY: the handle remains valid through the call.
    if unsafe { PowerSetRequest(handle.as_raw_handle(), PowerRequestDisplayRequired) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(Request(handle))
}

#[cfg(target_os = "linux")]
fn acquire() -> Result<impl Drop, String> {
    use gio::glib::variant::ToVariant;
    use gio::{BusType, DBusConnection, DBusConnectionFlags};
    struct Inhibitor {
        connection: DBusConnection,
        destination: &'static str,
        path: &'static str,
        interface: &'static str,
        method: &'static str,
        cookie: u32,
    }
    impl Drop for Inhibitor {
        fn drop(&mut self) {
            let _ = self.connection.call_sync(
                Some(self.destination),
                self.path,
                self.interface,
                self.method,
                Some(&(self.cookie,).to_variant()),
                None,
                gio::DBusCallFlags::NONE,
                2000,
                gio::Cancellable::NONE,
            );
            let _ = self.connection.close_sync(gio::Cancellable::NONE);
        }
    }
    let address = gio::dbus_address_get_for_bus_sync(BusType::Session, gio::Cancellable::NONE)
        .map_err(|e| e.to_string())?;
    let connection = DBusConnection::for_address_sync(
        &address,
        DBusConnectionFlags::AUTHENTICATION_CLIENT | DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
        None,
        gio::Cancellable::NONE,
    )
    .map_err(|e| e.to_string())?;
    let targets = [
        (
            "org.freedesktop.ScreenSaver",
            "/org/freedesktop/ScreenSaver",
            "org.freedesktop.ScreenSaver",
            "UnInhibit",
            ("PDFPresent", "Audience display is visible").to_variant(),
        ),
        (
            "org.gnome.SessionManager",
            "/org/gnome/SessionManager",
            "org.gnome.SessionManager",
            "Uninhibit",
            ("PDFPresent", 0u32, "Audience display is visible", 8u32).to_variant(),
        ),
    ];
    let mut errors = Vec::new();
    for (destination, path, interface, method, args) in targets {
        match connection.call_sync(
            Some(destination),
            path,
            interface,
            "Inhibit",
            Some(&args),
            Some(gio::glib::VariantTy::new("(u)").unwrap()),
            gio::DBusCallFlags::NONE,
            2000,
            gio::Cancellable::NONE,
        ) {
            Ok(value) => {
                let (cookie,) = value
                    .get::<(u32,)>()
                    .ok_or("Invalid D-Bus inhibition cookie")?;
                return Ok(Inhibitor {
                    connection,
                    destination,
                    path,
                    interface,
                    method,
                    cookie,
                });
            }
            Err(error) => errors.push(error.to_string()),
        }
    }
    let _ = connection.close_sync(gio::Cancellable::NONE);
    Err(errors.join("; "))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn coalesces_late_acquisition_and_retries_only_after_hidden() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        struct Guard(Arc<AtomicUsize>);
        impl Drop for Guard {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
        let drops = Arc::new(AtomicUsize::new(0));
        let calls = Arc::new(AtomicUsize::new(0));
        let (tx, rx) = mpsc::channel();
        let (entered_tx, entered_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let status = Arc::new(Mutex::new(Status::Idle));
        let d = drops.clone();
        let c = calls.clone();
        let s = status.clone();
        let worker = std::thread::spawn(move || {
            worker(rx, s, || {
                c.fetch_add(1, Ordering::SeqCst);
                entered_tx.send(()).unwrap();
                resume_rx.recv().unwrap();
                Ok(Guard(d.clone()))
            })
        });
        tx.send(true).unwrap();
        entered_rx.recv().unwrap();
        tx.send(false).unwrap();
        tx.send(true).unwrap();
        resume_tx.send(()).unwrap();
        entered_rx.recv().unwrap();
        resume_tx.send(()).unwrap();
        // Barrier: the worker must process this false before terminating.
        tx.send(false).unwrap();
        drop(tx);
        worker.join().unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(drops.load(Ordering::SeqCst), 2);
        assert_eq!(*status.lock().unwrap(), Status::Idle);
    }
}
