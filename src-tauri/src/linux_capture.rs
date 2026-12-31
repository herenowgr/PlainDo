// SPDX-License-Identifier: MIT
use crate::desktop_folder::atomic_write;
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState, hotkey::HotKey};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const LABEL: &str = "quick-capture";
const RECEIPT_LABEL: &str = "quick-capture-receipt";
const CAPTURE_HEIGHT: f64 = 230.0;
const RECEIPT_WIDTH: f64 = 136.0;
const RECEIPT_HEIGHT: f64 = 38.0;
const RECEIPT_MARGIN: f64 = 16.0;
const DEFAULT_SHORTCUT: &str = "Ctrl+Shift+Space";

#[derive(Clone, serde::Serialize)]
pub struct CaptureShortcutStatus {
    label: Option<String>,
    unavailable: bool,
    supported: bool,
}

struct Capture {
    supported: bool,
    preference: PathBuf,
    active: Mutex<Option<(Shortcut, GlobalHotKeyManager)>>,
    receipt_timer: Mutex<Option<gtk::glib::SourceId>>,
}

struct Shortcut {
    key: HotKey,
    label: String,
}

impl Shortcut {
    fn parse(value: &str) -> Result<Self, String> {
        let invalid = || "Choose Ctrl or Alt, optional Shift, and A–Z, 0–9 or Space.".to_string();
        if value.len() > 32 {
            return Err(invalid());
        }
        let mut parts = value.split('+');
        let key = parts.next_back().ok_or_else(invalid)?;
        let (mut ctrl, mut alt, mut shift) = (false, false, false);
        for part in parts {
            match part {
                "Ctrl" if !ctrl => ctrl = true,
                "Alt" if !alt => alt = true,
                "Shift" if !shift => shift = true,
                _ => return Err(invalid()),
            }
        }
        if !ctrl && !alt {
            return Err(invalid());
        }
        let mut label = String::new();
        for (used, modifier) in [(ctrl, "Ctrl+"), (alt, "Alt+"), (shift, "Shift+")] {
            if used {
                label.push_str(modifier);
            }
        }
        match key.as_bytes() {
            [byte] if byte.is_ascii_alphanumeric() => {
                label.push(char::from(byte.to_ascii_uppercase()))
            }
            b"Space" => label.push_str("Space"),
            _ => return Err(invalid()),
        }
        Ok(Self {
            key: label.parse().map_err(|_| invalid())?,
            label,
        })
    }
}

fn read_preference(path: &Path) -> Result<Shortcut, String> {
    match fs::read_to_string(path) {
        Ok(value) => Shortcut::parse(&value),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Shortcut::parse(DEFAULT_SHORTCUT),
        Err(_) => Err("The saved Quick Capture shortcut could not be read.".into()),
    }
}

fn save_preference(path: &Path, label: &str) -> Result<(), String> {
    fs::create_dir_all(path.parent().expect("shortcut preference has a parent"))
        .and_then(|_| atomic_write(path, label.as_bytes(), true))
        .map_err(|_| "The Quick Capture shortcut could not be saved.".into())
}

fn shortcut_status(
    supported: bool,
    active: Option<&(Shortcut, GlobalHotKeyManager)>,
) -> CaptureShortcutStatus {
    CaptureShortcutStatus {
        label: active.map(|(shortcut, _)| shortcut.label.clone()),
        unavailable: supported && active.is_none(),
        supported,
    }
}

fn replace_shortcut<T>(
    active: &mut Option<(Shortcut, T)>,
    candidate: Shortcut,
    register: impl FnOnce(HotKey) -> Result<T, String>,
    persist: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    if active
        .as_ref()
        .is_some_and(|(old, _)| old.key == candidate.key)
    {
        return Ok(());
    }
    let registration = register(candidate.key)?;
    persist(&candidate.label)?;
    *active = Some((candidate, registration));
    Ok(())
}

fn register(key: HotKey) -> Result<GlobalHotKeyManager, String> {
    // Give each grab its own X11 connection. Dropping it releases the key even when
    // unregister leaves the request buffered (tauri-apps/global-hotkey#197).
    let manager = GlobalHotKeyManager::new()
        .map_err(|_| "Global shortcuts are unavailable in this session.")?;
    manager
        .register(key)
        .map_err(|_| "That shortcut could not be registered. It may already be in use.")?;
    Ok(manager)
}

// XWayland exports DISPLAY, but an X11 key grab there is not desktop-wide.
fn x11_session(display: &str, session: &str, wayland: &str, socket: &str) -> bool {
    !display.is_empty()
        && !session.eq_ignore_ascii_case("wayland")
        && wayland.is_empty()
        && socket.is_empty()
}

pub fn start(app: &AppHandle, private_data: &Path) {
    let variable = |name| env::var(name).unwrap_or_default();
    let supported = x11_session(
        &variable("DISPLAY"),
        &variable("XDG_SESSION_TYPE"),
        &variable("WAYLAND_DISPLAY"),
        &variable("WAYLAND_SOCKET"),
    );
    let preference = private_data.join("quick-capture-shortcut");
    app.manage(Capture {
        supported,
        preference,
        active: Mutex::new(None),
        receipt_timer: Mutex::new(None),
    });
    let state = app.state::<Capture>();
    if supported {
        let app = app.clone();
        // The global handler must be installed before the first key event.
        GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
            if event.state() != HotKeyState::Pressed {
                return;
            }
            // Ignore queued presses from a failed or retired registration.
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let state = handle.state::<Capture>();
                let current = state
                    .active
                    .lock()
                    .expect("capture shortcut")
                    .as_ref()
                    .is_some_and(|(shortcut, _)| shortcut.key.id() == event.id());
                if current {
                    let _ = show(&handle);
                }
            });
        }));
        *state.active.lock().expect("capture shortcut") = read_preference(&state.preference)
            .ok()
            .and_then(|shortcut| {
                register(shortcut.key)
                    .ok()
                    .map(|manager| (shortcut, manager))
            });
    }
}

#[tauri::command]
pub fn capture_shortcut_status(app: AppHandle) -> CaptureShortcutStatus {
    let state = app.state::<Capture>();
    let active = state.active.lock().expect("capture shortcut");
    shortcut_status(state.supported, active.as_ref())
}

#[tauri::command]
pub async fn set_capture_shortcut(
    window: WebviewWindow,
    shortcut: String,
) -> Result<CaptureShortcutStatus, String> {
    if window.label() != "main" {
        return Err("Change the Quick Capture shortcut from the main PlainDo window.".into());
    }
    let state = window.state::<Capture>();
    if !state.supported {
        return Err("Global shortcuts are unavailable in this session.".into());
    }
    let candidate = Shortcut::parse(&shortcut)?;
    let mut active = state
        .active
        .try_lock()
        .map_err(|_| "Another shortcut change is in progress. Try again.")?;
    replace_shortcut(&mut active, candidate, register, |label| {
        save_preference(&state.preference, label)
    })?;
    let status = shortcut_status(true, active.as_ref());
    drop(active);
    let _ = window.emit("capture-shortcut-changed", &status);
    Ok(status)
}

pub(super) fn activate(app: &AppHandle) {
    // A draft can outlive the main window and has no taskbar entry of its own.
    if let Some(window) = app
        .get_webview_window("main")
        .or_else(|| app.get_webview_window(LABEL))
    {
        let _ = present(&window);
    }
}

fn present(window: &WebviewWindow) -> tauri::Result<()> {
    use gtk::prelude::{Cast, GtkWindowExt, WidgetExt, WidgetExtManual};

    let window = window.gtk_window()?;
    if let Some(surface) = window
        .window()
        .and_then(|w| w.downcast::<gdkx11::X11Window>().ok())
    {
        // A D-Bus launch has no GTK input timestamp. X11 server time needs property events.
        window.add_events(gtk::gdk::EventMask::PROPERTY_CHANGE_MASK);
        window.present_with_time(gdkx11::x11_get_server_time(&surface));
    } else {
        window.present();
    }
    Ok(())
}

fn show(app: &AppHandle) -> tauri::Result<()> {
    let image = app.try_state::<crate::linux_update::AppImage>();
    let _capture = match image.as_ref().map(|image| image.restart.try_lock()) {
        Some(Err(_)) => return Ok(()),
        guard => guard,
    };
    if let Some(window) = app.get_webview_window(LABEL) {
        return present(&window);
    }
    if app.get_webview_window("main").is_none() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Quick capture · PlainDo")
        .inner_size(430.0, CAPTURE_HEIGHT)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .center()
        .build()?;
    window.set_focus()
}

#[tauri::command]
pub async fn open_quick_capture(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Open Quick Capture from the main PlainDo window.".into());
    }
    let handle = window.app_handle().clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let _ = sender.try_send(show(&handle).map_err(|error| error.to_string()));
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Quick Capture could not be opened.".to_string())?
}

fn show_receipt(app: &AppHandle) -> tauri::Result<()> {
    use gtk::prelude::WidgetExt;
    let Some(main) = app.get_webview_window("main") else {
        return Ok(());
    };
    let receipt = match app.get_webview_window(RECEIPT_LABEL) {
        Some(receipt) => receipt,
        None => WebviewWindowBuilder::new(app, RECEIPT_LABEL, WebviewUrl::App("index.html".into()))
            .title("Saved to Inbox · PlainDo")
            .inner_size(RECEIPT_WIDTH, RECEIPT_HEIGHT)
            .decorations(false)
            .transparent(true)
            .resizable(false)
            .focused(false)
            .focusable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible(false)
            .build()?,
    };
    if let Ok(Some(monitor)) = main.current_monitor() {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let inset = |size: f64| ((size + RECEIPT_MARGIN) * scale).round() as i32;
        let _ = receipt.set_position(PhysicalPosition::new(
            area.position.x + area.size.width as i32 - inset(RECEIPT_WIDTH),
            area.position.y + area.size.height as i32 - inset(RECEIPT_HEIGHT),
        ));
    }
    // A hidden GTK window may not have a GDK surface until it is realized.
    if let Ok(window) = receipt.gtk_window() {
        if let Some(surface) = window.window() {
            surface.set_pass_through(true);
        } else {
            window.connect_realize(|window| {
                if let Some(surface) = window.window() {
                    surface.set_pass_through(true);
                }
            });
        }
    }
    // Without a natural child size GTK gives a non-resizable window 200 × 200.
    receipt
        .default_vbox()?
        .set_size_request(RECEIPT_WIDTH as i32, RECEIPT_HEIGHT as i32);
    receipt.show()?;
    let state = app.state::<Capture>();
    let mut timer = state.receipt_timer.lock().expect("receipt timer");
    if let Some(previous) = timer.take() {
        previous.remove();
    }
    *timer = Some(gtk::glib::timeout_add_local_once(
        Duration::from_secs(3),
        move || {
            receipt
                .state::<Capture>()
                .receipt_timer
                .lock()
                .expect("receipt timer")
                .take();
            let _ = receipt.destroy();
        },
    ));
    Ok(())
}

#[tauri::command]
pub async fn close_quick_capture(window: WebviewWindow, saved: Option<bool>) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("This is not the Quick Capture window.".into());
    }
    let app = window.app_handle().clone();
    window.close().map_err(|error| error.to_string())?;
    if saved.unwrap_or(false) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = show_receipt(&handle);
        });
    }
    Ok(())
}

#[tauri::command]
pub fn fit_quick_capture(window: WebviewWindow, height: f64) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("This is not the Quick Capture window.".into());
    }
    let fit = || -> tauri::Result<()> {
        let inner = window.inner_size()?;
        let usual = (CAPTURE_HEIGHT * window.scale_factor()?).round();
        let mut target = height.ceil().max(usual) as u32;
        if let Some(monitor) = window.current_monitor()? {
            let frame = window.outer_size()?.height.saturating_sub(inner.height);
            target = target.min(monitor.work_area().size.height.saturating_sub(frame));
        }
        if target != inner.height {
            window.set_size(PhysicalSize::new(inner.width, target))?;
        }
        Ok(())
    };
    fit().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests;
