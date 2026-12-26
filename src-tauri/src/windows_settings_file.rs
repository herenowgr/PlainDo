// SPDX-License-Identifier: MIT
//! Saves and opens the settings file through the Windows file dialogs.
use crate::windows_folder::pick_path;
use serde_json::{Value, json};
use std::{fs, io, path::PathBuf};
use tauri::Manager;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
    CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::{
    FOS_FORCEFILESYSTEM, FOS_OVERWRITEPROMPT, FileSaveDialog, IFileSaveDialog, SIGDN_FILESYSPATH,
};
use windows::core::{HSTRING, w};

const MAX_BYTES: u64 = 256 * 1024;

pub(super) fn dispatch(app: &tauri::AppHandle, payload: &Value) -> io::Result<Value> {
    let owner = app
        .get_webview_window("main")
        .and_then(|window| window.hwnd().ok())
        .map_or(0, |window| window.0 as isize);
    let text = |key: &str| {
        payload[key]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| io::Error::other("Invalid settings file request."))
    };
    match payload["action"].as_str() {
        Some("save") => {
            let (name, content) = (text("name")?, text("text")?);
            let Some(path) = on_dialog_thread(move || save_path(owner, &name))? else {
                return Ok(json!({}));
            };
            fs::write(path, content)?;
            Ok(json!({ "saved": true }))
        }
        Some("open") => {
            let Some(path) = on_dialog_thread(move || pick_path(owner, false))? else {
                return Ok(json!({}));
            };
            Ok(json!({ "text": read_text(&path)? }))
        }
        _ => Err(io::Error::other("Unknown settings file action.")),
    }
}

/// A file that is too large to be a settings file reads as empty, so the app rejects it.
fn read_text(path: &std::path::Path) -> io::Result<String> {
    if fs::metadata(path)?.len() > MAX_BYTES {
        return Ok(String::new());
    }
    Ok(String::from_utf8_lossy(&fs::read(path)?).into_owned())
}

fn on_dialog_thread(
    dialog: impl FnOnce() -> io::Result<Option<PathBuf>> + Send + 'static,
) -> io::Result<Option<PathBuf>> {
    std::thread::spawn(dialog)
        .join()
        .map_err(|_| io::Error::other("The Windows file dialog did not finish."))?
}

fn save_path(owner: isize, name: &str) -> io::Result<Option<PathBuf>> {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    // Like pick_path, the modal dialog runs on its own STA thread.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(io::Error::other)?;
        let _apartment = Apartment;
        let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(io::Error::other)?;
        let options = dialog.GetOptions().map_err(io::Error::other)?;
        dialog
            .SetOptions(options | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT)
            .and_then(|()| dialog.SetFileName(&HSTRING::from(name)))
            .and_then(|()| dialog.SetDefaultExtension(w!("json")))
            .map_err(io::Error::other)?;
        if let Err(error) = dialog.Show((owner != 0).then_some(HWND(owner as *mut _))) {
            if error.code().0 as u32 == 0x800704c7 {
                return Ok(None);
            }
            return Err(io::Error::other(error));
        }
        let path = dialog
            .GetResult()
            .and_then(|item| item.GetDisplayName(SIGDN_FILESYSPATH))
            .map_err(io::Error::other)?;
        let result = path.to_string();
        CoTaskMemFree(Some(path.0.cast()));
        result
            .map(|path| Some(PathBuf::from(path)))
            .map_err(io::Error::other)
    }
}
