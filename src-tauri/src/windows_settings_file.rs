// SPDX-License-Identifier: MIT
//! Saves and opens the settings file through the Windows file dialogs.
use crate::desktop_folder::pick_path;
use crate::windows_primitives::StaApartment;
use serde_json::{Value, json};
use std::{fs, io, path::PathBuf};
use tauri::Manager;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree,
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
    transfer(payload, move |name| {
        std::thread::spawn(move || match name {
            Some(name) => save_path(owner, &name),
            None => pick_path(owner, false),
        })
        .join()
        .map_err(|_| io::Error::other("The Windows file dialog did not finish."))?
    })
}

fn transfer(
    payload: &Value,
    choose: impl FnOnce(Option<String>) -> io::Result<Option<PathBuf>>,
) -> io::Result<Value> {
    let text = |key: &str| {
        payload[key]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| io::Error::other("Invalid settings file request."))
    };
    match payload["action"].as_str() {
        Some("save") => {
            let (name, content) = (text("name")?, text("text")?);
            let Some(path) = choose(Some(name))? else {
                return Ok(json!({}));
            };
            fs::write(path, content)?;
            Ok(json!({ "saved": true }))
        }
        Some("open") => {
            let Some(path) = choose(None)? else {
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

fn save_path(owner: isize, name: &str) -> io::Result<Option<PathBuf>> {
    // Like pick_path, the modal dialog runs on its own STA thread.
    let _apartment = StaApartment::enter()?;
    unsafe {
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

#[test]
fn settings_write_preserves_bytes_and_read_caps_at_256_kib() -> io::Result<()> {
    let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    for bytes in [262145, 262144, 262143] {
        let text = "é".repeat(bytes / 2) + if bytes % 2 == 1 { "x" } else { "" };
        let save = json!({"action":"save","name":"settings.json","text":text});
        assert_eq!(transfer(&save, |_| Ok(Some(path.clone())))?["saved"], true);
        assert_eq!(fs::read(&path)?, text.as_bytes());
        let opened = transfer(&json!({"action":"open"}), |_| Ok(Some(path.clone())))?;
        assert_eq!(opened["text"], if bytes > 262144 { "" } else { &text });
    }
    fs::remove_file(path)
}

#[test]
fn cancelled_dialogs_preserve_existing_settings() -> io::Result<()> {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir)?;
    let path = dir.join("ρυθμίσεις.json");
    fs::write(&path, "original")?;
    let save = json!({"action":"save","name":"ρυθμίσεις.json","text":"updated"});
    for request in [&save, &json!({"action":"open"})] {
        assert_eq!(transfer(request, |_| Ok(None))?, json!({}));
        let denied = transfer(request, |_| Err(io::ErrorKind::PermissionDenied.into()));
        assert_eq!(denied.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
    }
    assert_eq!(fs::read(&path)?, b"original");
    assert!(transfer(&save, |_| Ok(Some(dir.clone()))).is_err());
    assert_eq!(transfer(&save, |_| Ok(Some(path.clone())))?["saved"], true);
    assert_eq!(fs::read(&path)?, b"updated");
    fs::remove_file(path)?;
    fs::remove_dir(dir)
}
