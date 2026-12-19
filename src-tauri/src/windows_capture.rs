// SPDX-License-Identifier: MIT
use std::sync::atomic::{AtomicIsize, AtomicU8, Ordering};
use tauri::{Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, RegisterHotKey, UnregisterHotKey, VK_SPACE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetMessageW, GetWindowRect, MSG, SetForegroundWindow, WM_HOTKEY,
};

const LABEL: &str = "quick-capture";
const KEY: i32 = 1;

#[derive(Default)]
pub struct CaptureShortcut {
    registration: AtomicU8,
    previous: AtomicIsize,
}

pub fn start(app: tauri::AppHandle) {
    if !app
        .config()
        .app
        .windows
        .iter()
        .any(|window| window.label == "main" && window.visible)
    {
        return;
    }
    std::thread::spawn(move || {
        let state = app.state::<CaptureShortcut>();
        let registered = unsafe {
            RegisterHotKey(
                None,
                KEY,
                MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT,
                VK_SPACE.0.into(),
            )
        };
        let status = if registered.is_ok() { 1 } else { 2 };
        state.registration.store(status, Ordering::Relaxed);
        let _ = app.emit("capture-shortcut-changed", status);
        if registered.is_err() {
            return;
        }
        let mut message = MSG::default();
        while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
            if message.message != WM_HOTKEY || message.wParam.0 != KEY as usize {
                continue;
            }
            let foreground = unsafe { GetForegroundWindow() }.0 as isize;
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = show(&handle, foreground);
            });
        }
        let _ = unsafe { UnregisterHotKey(None, KEY) };
    });
}

fn show(app: &tauri::AppHandle, foreground: isize) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.set_focus();
    }
    app.state::<CaptureShortcut>()
        .previous
        .store(foreground, Ordering::Relaxed);
    let mut desktop = RECT::default();
    let monitor = if foreground != 0
        && unsafe { GetWindowRect(HWND(foreground as *mut _), &mut desktop) }.is_ok()
    {
        app.monitor_from_point(
            f64::from(desktop.left + desktop.right) / 2.0,
            f64::from(desktop.top + desktop.bottom) / 2.0,
        )?
    } else {
        let cursor = app.cursor_position()?;
        app.monitor_from_point(cursor.x, cursor.y)?
    };
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Quick capture · PlainDo")
        .inner_size(430.0, 230.0)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .build()?;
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
            let previous = handle
                .state::<CaptureShortcut>()
                .previous
                .swap(0, Ordering::Relaxed);
            if previous != 0 {
                let _ = unsafe { SetForegroundWindow(HWND(previous as *mut _)) };
            }
        }
    });
    window.show()?;
    window.set_focus()
}

#[tauri::command]
pub fn capture_shortcut_status(app: tauri::AppHandle) -> u8 {
    app.state::<CaptureShortcut>()
        .registration
        .load(Ordering::Relaxed)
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
pub fn close_quick_capture(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("This is not the Quick Capture window.".into());
    }
    window.close().map_err(|error| error.to_string())
}
