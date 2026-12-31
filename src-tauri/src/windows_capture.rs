// SPDX-License-Identifier: MIT
use crate::desktop_folder::atomic_write;
use crate::windows_profile::WindowsProfile;
use serde::Serialize;
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::time::Duration;
use tauri::async_runtime::Sender;
use tauri::{
    Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, RegisterHotKey,
    UnregisterHotKey, VK_SPACE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetMessageW, GetWindowRect, HWND_TOPMOST, MSG, PM_NOREMOVE, PeekMessageW,
    PostThreadMessageW, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SWP_SHOWWINDOW, SetForegroundWindow, SetWindowPos, WM_APP, WM_HOTKEY,
};

pub(super) const LABEL: &str = "quick-capture";
const RECEIPT_LABEL: &str = "quick-capture-receipt";
const CAPTURE_HEIGHT: f64 = 230.0;
const RECEIPT_WIDTH: f64 = 136.0;
const RECEIPT_HEIGHT: f64 = 38.0;
const RECEIPT_MARGIN: f64 = 16.0;
const DEFAULT_SHORTCUT: &str = "Ctrl+Shift+Space";
const CHANGE_SHORTCUT: u32 = WM_APP + 1;

#[derive(Clone, Default, Serialize)]
pub struct CaptureShortcutStatus {
    label: Option<String>,
    unavailable: bool,
}

#[derive(Debug, PartialEq, Eq)]
struct Shortcut {
    modifiers: HOT_KEY_MODIFIERS,
    key: u32,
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
        let mut modifiers = MOD_NOREPEAT;
        for part in parts {
            let flag = match part {
                "Ctrl" => MOD_CONTROL,
                "Alt" => MOD_ALT,
                "Shift" => MOD_SHIFT,
                _ => return Err(invalid()),
            };
            if modifiers.contains(flag) {
                return Err(invalid());
            }
            modifiers |= flag;
        }
        if !modifiers.contains(MOD_CONTROL) && !modifiers.contains(MOD_ALT) {
            return Err(invalid());
        }
        let mut label = String::new();
        for (flag, name) in [
            (MOD_CONTROL, "Ctrl+"),
            (MOD_ALT, "Alt+"),
            (MOD_SHIFT, "Shift+"),
        ] {
            if modifiers.contains(flag) {
                label.push_str(name);
            }
        }
        let key = match key.as_bytes() {
            [byte] if byte.is_ascii_alphanumeric() => {
                let upper = byte.to_ascii_uppercase();
                label.push(char::from(upper));
                u32::from(upper)
            }
            b"Space" => {
                label.push_str("Space");
                VK_SPACE.0.into()
            }
            _ => return Err(invalid()),
        };
        Ok(Self {
            modifiers,
            key,
            label,
        })
    }

    fn register(&self, id: i32) -> Result<(), String> {
        unsafe { RegisterHotKey(None, id, self.modifiers, self.key) }.map_err(|_| {
            "Windows could not register that shortcut. It may already be in use.".into()
        })
    }
}

struct Change {
    shortcut: Shortcut,
    reply: Sender<Result<CaptureShortcutStatus, String>>,
}

#[derive(Default)]
struct WorkerState {
    thread_id: Option<u32>,
    pending: Option<Change>,
    status: CaptureShortcutStatus,
}

#[derive(Default)]
pub struct CaptureShortcut {
    worker: Mutex<WorkerState>,
    previous: AtomicIsize,
    saved_capture: AtomicBool,
    receipt_creation: Mutex<()>,
    receipt_cycle: AtomicU64,
    receipt_stopped: AtomicBool,
}

fn read_preference(path: &Path) -> Result<Shortcut, String> {
    match std::fs::read_to_string(path) {
        Ok(value) => Shortcut::parse(&value),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Shortcut::parse(DEFAULT_SHORTCUT),
        Err(_) => Err("The saved Quick Capture shortcut could not be read.".into()),
    }
}

fn save_preference(path: &Path, shortcut: &Shortcut) -> Result<(), String> {
    let parent = path.parent().expect("shortcut preference has a parent");
    std::fs::create_dir_all(parent)
        .and_then(|_| atomic_write(path, shortcut.label.as_bytes(), true))
        .map_err(|_| "The Quick Capture shortcut could not be saved.".into())
}

fn shortcut_status(active: Option<&(i32, Shortcut)>) -> CaptureShortcutStatus {
    CaptureShortcutStatus {
        label: active.map(|(_, shortcut)| shortcut.label.clone()),
        unavailable: active.is_none(),
    }
}

fn replace_shortcut(
    active: &mut Option<(i32, Shortcut)>,
    next_id: &mut i32,
    candidate: Shortcut,
    register: impl FnOnce(i32, &Shortcut) -> Result<(), String>,
    persist: impl FnOnce(&Shortcut) -> Result<(), String>,
    mut retire: impl FnMut(i32),
) -> Result<CaptureShortcutStatus, String> {
    if active
        .as_ref()
        .is_some_and(|(_, shortcut)| *shortcut == candidate)
    {
        return Ok(shortcut_status(active.as_ref()));
    }
    let id = *next_id;
    if id > 0xbfff {
        return Err("Restart PlainDo before changing this shortcut again.".into());
    }
    register(id, &candidate)?;
    // Keep retired IDs distinct from the active registration, including messages already queued.
    *next_id += 1;
    if let Err(error) = persist(&candidate) {
        retire(id);
        return Err(error);
    }
    if let Some((previous, _)) = active.replace((id, candidate)) {
        retire(previous);
    }
    Ok(shortcut_status(active.as_ref()))
}

pub fn start(app: tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let handle = app.clone();
        main.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                handle
                    .state::<CaptureShortcut>()
                    .receipt_stopped
                    .store(true, Ordering::Release);
                if let Some(receipt) = handle.get_webview_window(RECEIPT_LABEL) {
                    let _ = receipt.destroy();
                }
            }
        });
    }
    if !app
        .config()
        .app
        .windows
        .iter()
        .any(|window| window.label == "main" && window.visible)
    {
        return;
    }
    let preference = Some(app.state::<WindowsProfile>().data.join("quick-capture-shortcut"));
    std::thread::spawn(move || {
        let state = app.state::<CaptureShortcut>();
        let mut message = MSG::default();
        // Create the thread message queue before publishing its ID to callers.
        let _ = unsafe { PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE) };
        let mut active = preference
            .as_deref()
            .and_then(|path| read_preference(path).ok())
            .and_then(|shortcut| shortcut.register(1).ok().map(|()| (1, shortcut)));
        let mut next_id = 2;
        let mut retired = Vec::new();
        let status = shortcut_status(active.as_ref());
        {
            let mut worker = state.worker.lock().expect("shortcut worker state");
            worker.status = status.clone();
            worker.thread_id = Some(unsafe { GetCurrentThreadId() });
        }
        let _ = app.emit("capture-shortcut-changed", status);
        while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
            if message.message == CHANGE_SHORTCUT {
                let change = state
                    .worker
                    .lock()
                    .expect("shortcut worker state")
                    .pending
                    .take();
                if let Some(change) = change {
                    retired.retain(|id| unsafe { UnregisterHotKey(None, *id) }.is_err());
                    let result = replace_shortcut(
                        &mut active,
                        &mut next_id,
                        change.shortcut,
                        |id, shortcut| shortcut.register(id),
                        |shortcut| {
                            preference
                                .as_deref()
                                .ok_or_else(|| {
                                    "The Quick Capture shortcut could not be saved.".to_string()
                                })
                                .and_then(|path| save_preference(path, shortcut))
                        },
                        |id| {
                            if unsafe { UnregisterHotKey(None, id) }.is_err() {
                                retired.push(id);
                            }
                        },
                    );
                    if let Ok(status) = &result {
                        state.worker.lock().expect("shortcut worker state").status = status.clone();
                        let _ = app.emit("capture-shortcut-changed", status);
                    }
                    let _ = change.reply.try_send(result);
                }
                continue;
            }
            if message.message != WM_HOTKEY
                || !active
                    .as_ref()
                    .is_some_and(|(id, _)| message.wParam.0 == *id as usize)
            {
                continue;
            }
            let foreground = unsafe { GetForegroundWindow() }.0 as isize;
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = show(&handle, foreground);
            });
        }
        for id in retired.into_iter().chain(active.map(|(id, _)| id)) {
            let _ = unsafe { UnregisterHotKey(None, id) };
        }
        let status = shortcut_status(None);
        {
            let mut worker = state.worker.lock().expect("shortcut worker state");
            worker.thread_id = None;
            worker.pending = None;
            worker.status = status.clone();
        }
        let _ = app.emit("capture-shortcut-changed", status);
    });
}

fn monitor_for_window(app: &tauri::AppHandle, foreground: isize) -> tauri::Result<Option<Monitor>> {
    let mut desktop = RECT::default();
    if foreground != 0
        && unsafe { GetWindowRect(HWND(foreground as *mut _), &mut desktop) }.is_ok()
    {
        app.monitor_from_point(
            f64::from(desktop.left + desktop.right) / 2.0,
            f64::from(desktop.top + desktop.bottom) / 2.0,
        )
    } else {
        let cursor = app.cursor_position()?;
        app.monitor_from_point(cursor.x, cursor.y)
    }
}

fn receipt_window(app: &tauri::AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(receipt) = app.get_webview_window(RECEIPT_LABEL) {
        return Ok(receipt);
    }
    let builder = WebviewWindowBuilder::new(app, RECEIPT_LABEL, WebviewUrl::App("index.html".into()))
        .title("Saved to Inbox · PlainDo")
        .inner_size(RECEIPT_WIDTH, RECEIPT_HEIGHT)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .transparent(true)
        .no_redirection_bitmap(true)
        .focused(false)
        .focusable(false)
        .skip_taskbar(true)
        .visible(false);
    let builder = match app.state::<WindowsProfile>().webview_data.clone() {
        Some(directory) => builder.data_directory(directory),
        None => builder,
    };
    let receipt = builder.build()?;
    if let Err(error) = receipt.set_ignore_cursor_events(true) {
        let _ = receipt.destroy();
        return Err(error);
    }
    Ok(receipt)
}

fn prepare_receipt(app: &tauri::AppHandle, saved_from: Option<isize>) {
    let handle = app.clone();
    // WebView2 window creation must happen outside synchronous window event callbacks.
    let _ = std::thread::Builder::new().spawn(move || {
        let state = handle.state::<CaptureShortcut>();
        let receipt = {
            let Ok(_creating) = state.receipt_creation.lock() else {
                return;
            };
            if state.receipt_stopped.load(Ordering::Acquire) {
                return;
            }
            let Ok(receipt) = receipt_window(&handle) else {
                return;
            };
            receipt
        };
        if state.receipt_stopped.load(Ordering::Acquire) {
            let _ = receipt.destroy();
        } else if let Some(foreground) = saved_from {
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if !app
                    .state::<CaptureShortcut>()
                    .receipt_stopped
                    .load(Ordering::Acquire)
                {
                    let _ = show_receipt(&app, &receipt, foreground);
                }
            });
        }
    });
}

fn hide_receipt(hwnd: HWND) {
    let _ = unsafe {
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_HIDEWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )
    };
}

fn show_receipt(app: &tauri::AppHandle, receipt: &WebviewWindow, foreground: isize) -> Option<()> {
    let monitor = monitor_for_window(app, foreground)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let hwnd = HWND(receipt.hwnd().ok()?.0 as _);
    let area = monitor.work_area();
    let pixels = |logical: f64| (logical * monitor.scale_factor()).round() as i32;
    let width = pixels(RECEIPT_WIDTH).min(area.size.width as i32);
    let height = pixels(RECEIPT_HEIGHT).min(area.size.height as i32);
    let x = area.position.x + (area.size.width as i32 - width - pixels(RECEIPT_MARGIN)).max(0);
    let y = area.position.y + (area.size.height as i32 - height - pixels(RECEIPT_MARGIN)).max(0);
    // This also positions a reused window without activating it or bringing PlainDo forward.
    unsafe {
        SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    }
    .ok()?;
    let cycle = app
        .state::<CaptureShortcut>()
        .receipt_cycle
        .fetch_add(1, Ordering::Relaxed)
        + 1;
    let handle = app.clone();
    if std::thread::Builder::new()
        .spawn(move || {
            std::thread::sleep(Duration::from_secs(3));
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let state = app.state::<CaptureShortcut>();
                if !state.receipt_stopped.load(Ordering::Acquire)
                    && state.receipt_cycle.load(Ordering::Relaxed) == cycle
                    && let Some(hwnd) = app
                        .get_webview_window(RECEIPT_LABEL)
                        .and_then(|receipt| receipt.hwnd().ok())
                {
                    hide_receipt(HWND(hwnd.0 as _));
                }
            });
        })
        .is_err()
    {
        hide_receipt(hwnd);
    }
    Some(())
}

fn show(app: &tauri::AppHandle, foreground: isize) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.set_focus();
    }
    let state = app.state::<CaptureShortcut>();
    state.previous.store(foreground, Ordering::Relaxed);
    state.saved_capture.store(false, Ordering::Relaxed);
    let monitor = monitor_for_window(app, foreground)?;
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Quick capture · PlainDo")
        .inner_size(430.0, CAPTURE_HEIGHT)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false);
    let builder = match app.state::<WindowsProfile>().webview_data.clone() {
        Some(directory) => builder.data_directory(directory),
        None => builder,
    };
    let window = builder.build()?;
    if let Some(monitor) = monitor {
        let origin = monitor.position();
        let size = monitor.size();
        let capture = window.outer_size()?;
        window.set_position(PhysicalPosition::new(
            origin.x + (size.width as i32 - capture.width as i32) / 2,
            origin.y + (size.height as i32 - capture.height as i32) / 2,
        ))?;
    } else {
        window.center()?;
    }
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let state = handle.state::<CaptureShortcut>();
            let previous = state.previous.swap(0, Ordering::Relaxed);
            if previous != 0 {
                let _ = unsafe { SetForegroundWindow(HWND(previous as *mut _)) };
            }
            if state.saved_capture.swap(false, Ordering::AcqRel)
                && !state.receipt_stopped.load(Ordering::Acquire)
            {
                if let Some(receipt) = handle.get_webview_window(RECEIPT_LABEL) {
                    let _ = show_receipt(&handle, &receipt, previous);
                } else {
                    prepare_receipt(&handle, Some(previous));
                }
            }
        }
    });
    window.show()?;
    window.set_focus()?;
    // Start loading the passive receipt while the user is still editing the capture.
    if app.get_webview_window(RECEIPT_LABEL).is_none() {
        prepare_receipt(app, None);
    }
    Ok(())
}

#[tauri::command]
pub fn capture_shortcut_status(app: tauri::AppHandle) -> CaptureShortcutStatus {
    app.state::<CaptureShortcut>()
        .worker
        .lock()
        .expect("shortcut worker state")
        .status
        .clone()
}

#[tauri::command]
pub async fn set_capture_shortcut(
    window: tauri::WebviewWindow,
    shortcut: String,
) -> Result<CaptureShortcutStatus, String> {
    if window.label() != "main" {
        return Err("Change the Quick Capture shortcut from the main PlainDo window.".into());
    }
    let shortcut = Shortcut::parse(&shortcut)?;
    let (reply, mut receiver) = tauri::async_runtime::channel(1);
    {
        let state = window.state::<CaptureShortcut>();
        let mut worker = state.worker.lock().expect("shortcut worker state");
        let thread_id = worker
            .thread_id
            .ok_or_else(|| "The Windows shortcut service is unavailable.".to_string())?;
        if worker.pending.is_some() {
            return Err("Another shortcut change is in progress. Try again.".into());
        }
        worker.pending = Some(Change { shortcut, reply });
        if unsafe { PostThreadMessageW(thread_id, CHANGE_SHORTCUT, WPARAM(0), LPARAM(0)) }.is_err()
        {
            worker.pending = None;
            return Err("The Windows shortcut service is unavailable.".into());
        }
    }
    receiver
        .recv()
        .await
        .ok_or_else(|| "The Windows shortcut service stopped.".to_string())?
}

#[tauri::command]
pub async fn open_quick_capture(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Open Quick Capture from the main PlainDo window.".into());
    }
    let app = window.app_handle().clone();
    let handle = app.clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    app.run_on_main_thread(move || {
        let foreground = unsafe { GetForegroundWindow() }.0 as isize;
        let result = show(&handle, foreground).map_err(|error| error.to_string());
        let _ = sender.try_send(result);
    })
    .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Quick Capture could not be opened.".to_string())?
}

#[tauri::command]
pub fn close_quick_capture(window: tauri::WebviewWindow, saved: Option<bool>) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("This is not the Quick Capture window.".into());
    }
    let state = window.state::<CaptureShortcut>();
    state
        .saved_capture
        .store(saved.unwrap_or(false), Ordering::Release);
    if let Err(error) = window.close() {
        state.saved_capture.store(false, Ordering::Relaxed);
        return Err(error.to_string());
    }
    Ok(())
}

/// Makes room for the lock screen, in physical pixels, around the same center. It never gets shorter than usual.
#[tauri::command]
pub fn fit_quick_capture(window: tauri::WebviewWindow, height: f64) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("This is not the Quick Capture window.".into());
    }
    let fit = || -> tauri::Result<()> {
        let inner = window.inner_size()?;
        let outer = window.outer_size()?;
        let frame = outer.height.saturating_sub(inner.height);
        let usual = (CAPTURE_HEIGHT * window.scale_factor()?).round();
        let mut target = height.ceil().max(usual) as u32;
        let area = window.current_monitor()?.map(|monitor| *monitor.work_area());
        if let Some(area) = area {
            target = target.min(area.size.height.saturating_sub(frame));
        }
        if target == inner.height {
            return Ok(());
        }
        let position = window.outer_position()?;
        let mut y = position.y + (inner.height as i32 - target as i32) / 2;
        if let Some(area) = area {
            let bottom = area.position.y + area.size.height as i32 - (target + frame) as i32;
            y = y.min(bottom).max(area.position.y);
        }
        window.set_size(PhysicalSize::new(inner.width, target))?;
        window.set_position(PhysicalPosition::new(position.x, y))
    };
    fit().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn canonicalizes_and_validates_shortcuts() {
        assert_eq!(
            Shortcut::parse("Shift+Alt+Ctrl+a").unwrap().label,
            "Ctrl+Alt+Shift+A"
        );
        assert_eq!(Shortcut::parse("Alt+0").unwrap().key, u32::from(b'0'));
        assert_eq!(
            Shortcut::parse(DEFAULT_SHORTCUT).unwrap().key,
            u32::from(VK_SPACE.0)
        );
        for invalid in [
            "",
            "Space",
            "Shift+A",
            "Win+Ctrl+A",
            "Ctrl+F12",
            "Ctrl+Ctrl+A",
            "Ctrl+é",
            "Ctrl++A",
            "Ctrl+A+B",
        ] {
            assert!(Shortcut::parse(invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn replaces_only_after_registration_and_persistence() {
        let mut active = Some((1, Shortcut::parse(DEFAULT_SHORTCUT).unwrap()));
        let mut next = 2;
        let operations = RefCell::new(Vec::new());
        let result = replace_shortcut(
            &mut active,
            &mut next,
            Shortcut::parse("Ctrl+A").unwrap(),
            |id, _| {
                operations.borrow_mut().push(("register", id));
                Ok(())
            },
            |_| {
                operations.borrow_mut().push(("persist", 0));
                Ok(())
            },
            |id| operations.borrow_mut().push(("release", id)),
        )
        .unwrap();
        assert_eq!(
            operations.into_inner(),
            [("register", 2), ("persist", 0), ("release", 1)]
        );
        assert_eq!(result.label.as_deref(), Some("Ctrl+A"));
        assert_eq!(active.unwrap().0, 2);
    }

    #[test]
    fn preserves_active_shortcut_on_conflict_or_failed_save() {
        let mut active = Some((1, Shortcut::parse(DEFAULT_SHORTCUT).unwrap()));
        let mut next = 2;
        let conflict = replace_shortcut(
            &mut active,
            &mut next,
            Shortcut::parse("Ctrl+A").unwrap(),
            |_, _| Err("conflict".into()),
            |_| panic!("a conflicting shortcut must not be persisted"),
            |_| panic!("the old shortcut must remain registered"),
        );
        assert!(conflict.is_err());
        assert_eq!(next, 2);
        let mut released = Vec::new();
        let failure = replace_shortcut(
            &mut active,
            &mut next,
            Shortcut::parse("Ctrl+A").unwrap(),
            |_, _| Ok(()),
            |_| Err("write failed".into()),
            |id| released.push(id),
        );
        assert!(failure.is_err());
        assert_eq!(released, [2]);
        assert_eq!(active.unwrap().0, 1);
        assert_eq!(
            next, 3,
            "a queued hotkey must not become active after a failed change"
        );
    }

    #[test]
    fn reads_saved_preference_on_restart() {
        let directory =
            std::env::temp_dir().join(format!("plaindo-shortcut-{}", uuid::Uuid::new_v4()));
        let path = directory.join("shortcut");
        assert_eq!(read_preference(&path).unwrap().label, DEFAULT_SHORTCUT);
        save_preference(&path, &Shortcut::parse("Alt+K").unwrap()).unwrap();
        assert_eq!(read_preference(&path).unwrap().label, "Alt+K");
        save_preference(&path, &Shortcut::parse("Ctrl+Shift+M").unwrap()).unwrap();
        assert_eq!(read_preference(&path).unwrap().label, "Ctrl+Shift+M");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
