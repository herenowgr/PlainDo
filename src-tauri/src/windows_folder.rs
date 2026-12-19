// SPDX-License-Identifier: MIT
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;
use windows::Win32::Foundation::HWND;
use windows::Win32::Storage::FileSystem::{
    MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
    CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::{
    FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog,
    SIGDN_FILESYSPATH, ShellExecuteW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::PCWSTR;

const LIST_FILES: &[&str] = &[
    "inbox.txt",
    "todo.txt",
    "projects.txt",
    "waitingfor.txt",
    "somedaymaybe.txt",
    "ticklers.txt",
    "reference.txt",
    "horizons.txt",
    "done.txt",
    "contexts.txt",
    ".gtd/views.json",
    "plaindo-import-errors.txt",
];

pub struct WindowsFolder {
    preference: PathBuf,
    candidate: Mutex<Option<PathBuf>>,
}

impl WindowsFolder {
    pub fn new(private_data: &Path) -> Self {
        Self {
            preference: private_data.join("collection-folder.txt"),
            candidate: Mutex::new(None),
        }
    }

    fn saved(&self) -> io::Result<Option<PathBuf>> {
        match fs::read_to_string(&self.preference) {
            Ok(value) => Ok(Some(PathBuf::from(value))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }
}

#[tauri::command]
pub async fn windows_folder_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    let task = tauri::async_runtime::spawn_blocking(move || dispatch(&app, &payload));
    task.await
        .map_err(|error| json!({ "message": error.to_string() }))?
        .map_err(|error| json!({ "message": error.to_string() }))
}

fn dispatch(app: &tauri::AppHandle, payload: &Value) -> io::Result<Value> {
    let folder = app.state::<WindowsFolder>();
    let action = field(payload, "action")?;
    if matches!(action, "folder_pick" | "attachment_pick" | "external_location_pick") {
        let directory =
            action == "folder_pick" || (action == "external_location_pick" && payload["directory"] == true);
        let owner = app
            .get_webview_window("main")
            .and_then(|window| window.hwnd().ok())
            .map_or(0, |window| window.0 as isize);
        let picked = std::thread::spawn(move || pick_path(owner, directory))
            .join()
            .map_err(|_| io::Error::other("The Windows folder picker did not finish."))??;
        if let Some(path) = picked {
            if action == "external_location_pick" {
                let path = path.to_str().ok_or_else(|| {
                    io::Error::other("This location cannot be represented in GTD.txt.")
                })?;
                return Ok(json!({ "path": path }));
            }
            if !directory {
                return stage(&folder, &path);
            }
            *folder
                .candidate
                .lock()
                .map_err(|_| io::Error::other("The folder choice is unavailable."))? =
                Some(path.clone());
            return Ok(account(&path));
        }
        return Ok(json!({}));
    }
    if action == "external_location_open" {
        let path = external_target(field(payload, "path")?)?;
        return open(path.as_os_str());
    }
    if action == "open_external" {
        let url = field(payload, "url")?;
        if !url.split_once(':').is_some_and(|(scheme, _)| {
            ["http", "https", "mailto"]
                .iter()
                .any(|allowed| scheme.eq_ignore_ascii_case(allowed))
        }) || url.chars().any(char::is_control)
        {
            return Err(io::Error::other("This type of link cannot be opened."));
        }
        return open(OsStr::new(url));
    }
    let candidate = folder
        .candidate
        .lock()
        .map_err(|_| io::Error::other("The folder choice is unavailable."))?;
    let saved = folder.saved()?;
    match action {
        "folder_account" => Ok(saved.as_deref().map_or_else(|| json!({}), account)),
        "folder_save" => {
            let path = select(&candidate, payload, "url")?;
            if !path.is_dir() {
                return Err(io::Error::other("The selected folder is unavailable."));
            }
            fs::create_dir_all(folder.preference.parent().expect("private data directory"))?;
            atomic_write(&folder.preference, path.to_string_lossy().as_bytes(), true)?;
            Ok(account(path))
        }
        "folder_forget" => {
            if saved.is_some() {
                fs::remove_file(&folder.preference)?;
            }
            Ok(Value::Null)
        }
        "folder_request" => {
            let path = if payload["url"].is_string() {
                select(&candidate, payload, "url")?
            } else if payload["expected"].is_string() {
                select(&saved, payload, "expected")?
            } else {
                saved.as_deref().ok_or_else(missing_folder)?
            };
            list_request(path, payload)
        }
        "folder_preflight" => {
            let root = select(&saved, payload, "url")?;
            let files = payload["files"]
                .as_array()
                .ok_or_else(|| io::Error::other("Missing list names."))?;
            for entry in files {
                let name = entry
                    .as_str()
                    .filter(|name| LIST_FILES.contains(name))
                    .ok_or_else(|| io::Error::other("Unknown collection file."))?;
                let path = location(root, name, false)?;
                OpenOptions::new().write(true).open(path).map_err(|error| {
                    io::Error::other(format!("Could not write {name}: {error}"))
                })?;
            }
            Ok(Value::Null)
        }
        "folder_stamp" => {
            let root = select(&saved, payload, "url")?;
            if !root.is_dir() {
                return Ok(json!("unavailable"));
            }
            let mut entries = DefaultHasher::new();
            for name in LIST_FILES {
                let path = location(root, name, false)?;
                match fs::metadata(path) {
                    Ok(metadata) => {
                        (name, metadata.len(), metadata.modified().ok()).hash(&mut entries)
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        name.hash(&mut entries)
                    }
                    Err(error) => return Err(error),
                }
            }
            Ok(json!(entries.finish().to_string()))
        }
        "attachment_stage_path" => stage(&folder, Path::new(field(payload, "source")?)),
        "attachment_discard" => {
            let staged = staged_path(&folder, field(payload, "id")?)?;
            match fs::remove_file(staged) {
                Ok(()) => Ok(Value::Null),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Value::Null),
                Err(error) => Err(error),
            }
        }
        "attachment_finish_move" => {
            let root = select(&saved, payload, "url")?;
            let from = field(payload, "from")?;
            let to = field(payload, "to")?;
            if from.eq_ignore_ascii_case(to)
                || !from.starts_with("files/")
                || !to.starts_with("files/")
            {
                return Err(io::Error::other(
                    "Choose two different paths inside files/.",
                ));
            }
            let staged = staged_path(&folder, field(payload, "id")?)?;
            let original = location(root, from, false)?;
            let destination = location(root, to, false)?;
            let expected = fingerprint(&staged)?;
            if fingerprint(&destination)? != expected {
                return Err(io::Error::other(
                    "The destination file changed. The original was kept.",
                ));
            }
            match fingerprint(&original) {
                Ok(hash) if hash == expected => fs::remove_file(original)?,
                Ok(_) => {
                    return Err(io::Error::other(
                        "The original file changed. Both copies were kept.",
                    ));
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                Err(error) => return Err(error),
            }
            Ok(Value::Null)
        }
        "attachment_upload" | "attachment_copy" => {
            let root = select(&saved, payload, "url")?;
            let relative = field(payload, "path")?;
            let upload = action == "attachment_upload";
            if upload && !relative.starts_with("files/") {
                return Err(io::Error::other("Choose a destination inside files/."));
            }
            let path = location(root, relative, upload)?;
            if !upload {
                return stage(&folder, &path);
            }
            let staged = staged_path(&folder, field(payload, "id")?)?;
            let mut input = fs::File::open(&staged)?;
            let result = publish(
                &path,
                false,
                |file| io::copy(&mut input, file).map(|_| ()),
                || Ok(true),
            );
            match result {
                Ok(true) => Ok(json!({ "result": "saved" })),
                Ok(false) => Ok(json!({ "result": "collision" })),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    let same = payload["recovering"] == true
                        && fingerprint(&path)? == fingerprint(&staged)?;
                    Ok(json!({ "result": if same { "saved" } else { "collision" } }))
                }
                Err(error) => Err(error),
            }
        }
        "text_read" | "text_write" | "text_delete" | "attachment_list" | "attachment_exists"
        | "attachment_access" => {
            let root = select(&saved, payload, "url")?;
            let relative = field(payload, "path")?;
            let path = location(root, relative, action == "text_write")?;
            match action {
                "text_read" => read_text(&path, None),
                "text_write" => write_text(&path, payload),
                "text_delete" => match fs::read(&path) {
                    Ok(bytes) if Some(etag(&bytes).as_str()) == payload["etag"].as_str() => {
                        fs::remove_file(path)?;
                        Ok(status(204))
                    }
                    Ok(_) => Ok(status(412)),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(status(404)),
                    Err(error) => Err(error),
                },
                "attachment_list" => list_directory(root, relative, &path),
                "attachment_exists" => Ok(json!({ "exists": path.try_exists()? })),
                _ => {
                    if !path.is_file() {
                        return Ok(json!({ "status": "missing" }));
                    }
                    if payload["open"] == true {
                        open(path.as_os_str())?;
                    }
                    Ok(json!({ "status": "fresh" }))
                }
            }
        }
        _ => Err(io::Error::other(
            "This operation is unavailable on Windows.",
        )),
    }
}

fn pick_path(owner: isize, directory: bool) -> io::Result<Option<PathBuf>> {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    // The modal picker runs on its own STA thread. HWND is passed as a numeric handle.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(io::Error::other)?;
        let _apartment = Apartment;
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(io::Error::other)?;
        let options = dialog.GetOptions().map_err(io::Error::other)?
            | FOS_FORCEFILESYSTEM
            | if directory {
                FOS_PICKFOLDERS
            } else {
                FOS_FILEMUSTEXIST
            };
        dialog.SetOptions(options).map_err(io::Error::other)?;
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
            .map(PathBuf::from)
            .map(Some)
            .map_err(io::Error::other)
    }
}

fn staged_path(folder: &WindowsFolder, id: &str) -> io::Result<PathBuf> {
    let id = uuid::Uuid::parse_str(id).map_err(io::Error::other)?;
    Ok(folder
        .preference
        .with_file_name("staged-files")
        .join(id.to_string()))
}

fn stage(folder: &WindowsFolder, path: &Path) -> io::Result<Value> {
    let name = path
        .file_name()
        .filter(|_| path.is_file())
        .ok_or_else(|| io::Error::other("Choose a file."))?;
    let id = uuid::Uuid::new_v4().to_string();
    let destination = staged_path(folder, &id)?;
    fs::create_dir_all(destination.parent().expect("staging directory"))?;
    let mut input = fs::File::open(path)?;
    publish(
        &destination,
        false,
        |file| io::copy(&mut input, file).map(|_| ()),
        || Ok(true),
    )?;
    Ok(json!({ "file": { "id": id, "name": name.to_string_lossy() } }))
}

fn fingerprint(path: &Path) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    let mut file = fs::File::open(path)?;
    let mut bytes = vec![0; 64 * 1024];
    loop {
        let read = file.read(&mut bytes)?;
        if read == 0 {
            return Ok(hash.finalize().into());
        }
        hash.update(&bytes[..read]);
    }
}

fn field<'a>(payload: &'a Value, key: &str) -> io::Result<&'a str> {
    payload[key]
        .as_str()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("Missing {key}.")))
}

fn missing_folder() -> io::Error {
    io::Error::new(
        io::ErrorKind::NotFound,
        "Choose the collection folder again.",
    )
}

fn select<'a>(path: &'a Option<PathBuf>, payload: &Value, key: &str) -> io::Result<&'a Path> {
    let expected = Path::new(field(payload, key)?);
    path.as_deref()
        .filter(|&value| value == expected)
        .ok_or_else(missing_folder)
}

fn account(path: &Path) -> Value {
    json!({ "endpoint": path.to_string_lossy(), "username": "", "name": path.to_string_lossy() })
}

fn status(code: u16) -> Value {
    json!({ "status": code })
}

fn etag(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut tag = String::with_capacity(66);
    tag.push('"');
    for byte in Sha256::digest(bytes) {
        write!(tag, "{byte:02x}").expect("writing to String cannot fail");
    }
    tag.push('"');
    tag
}

fn list_request(root: &Path, payload: &Value) -> io::Result<Value> {
    if !root.is_dir() {
        return Ok(status(403));
    }
    let method = field(payload, "method")?;
    if method == "PROPFIND" {
        return Ok(json!({ "status": 207, "collection": true }));
    }
    let relative = field(payload, "file")?;
    if method == "MKCOL" && relative == ".gtd" {
        let directory = location(root, relative, false)?;
        return match fs::create_dir(directory) {
            Ok(()) => Ok(status(201)),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(status(405)),
            Err(error) => Err(error),
        };
    }
    if !LIST_FILES.contains(&relative) {
        return Err(io::Error::other("Unknown collection file."));
    }
    let path = location(root, relative, method == "PUT")?;
    match method {
        "GET" => read_text(&path, payload["etag"].as_str()),
        "PUT" => write_text(&path, payload),
        _ => Ok(status(405)),
    }
}

fn location(root: &Path, relative: &str, create_parents: bool) -> io::Result<PathBuf> {
    let root = fs::canonicalize(root)?;
    let mut path = root.clone();
    if relative.is_empty() || relative == "/" {
        return Ok(path);
    }
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        if part.is_empty()
            || part.ends_with(['.', ' '])
            || reserved_device(part)
            || part
                .chars()
                .any(|ch| ch.is_control() || r#"\:"<>|?*"#.contains(ch))
        {
            return Err(io::Error::other("Invalid file or folder name."));
        }
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(_) => {
                if !fs::canonicalize(&path)?.starts_with(&root) {
                    return Err(io::Error::other("The path leaves the collection folder."));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if create_parents && parts.peek().is_some() {
                    fs::create_dir(&path)?;
                }
            }
            Err(error) => return Err(error),
        }
    }
    Ok(path)
}

fn reserved_device(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "AUX" | "CON" | "NUL" | "PRN" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].into_iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|number| {
            matches!(
                number,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

fn list_directory(root: &Path, relative: &str, path: &Path) -> io::Result<Value> {
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(json!({ "entries": [], "cached": false }));
        }
        Err(error) => return Err(error),
    };
    let mut result = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".plaindo-write-") {
            continue;
        }
        let route = if relative.is_empty() {
            name
        } else {
            format!("{relative}/{name}")
        };
        if location(root, &route, false).is_ok() {
            result.push(json!({ "path": route, "directory": entry.path().is_dir() }));
        }
    }
    Ok(json!({ "entries": result, "cached": false }))
}

fn read_text(path: &Path, known: Option<&str>) -> io::Result<Value> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(status(404)),
        Err(error) => return Err(error),
    };
    let current = etag(&bytes);
    if known == Some(current.as_str()) {
        return Ok(status(304));
    }
    Ok(match String::from_utf8(bytes) {
        Ok(text) => json!({ "status": 200, "text": text, "etag": current }),
        Err(_) => json!({ "status": 200, "malformed": true }),
    })
}

fn write_text(path: &Path, payload: &Value) -> io::Result<Value> {
    let body = field(payload, "body")?.as_bytes();
    let create = payload["create"] == true;
    let expected = payload["etag"].as_str();
    let current = match fs::read(path) {
        Ok(bytes) => Some(etag(&bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    if (create && current.is_some())
        || (!create && (current.is_none() || current.as_deref() != expected))
    {
        return Ok(status(412));
    }
    let result = write_checked(path, body, !create, || {
        if create {
            return Ok(true);
        }
        match fs::read(path) {
            Ok(bytes) => Ok(Some(etag(&bytes).as_str()) == expected),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    });
    match result {
        Ok(true) => Ok(json!({ "status": if create { 201 } else { 204 }, "etag": etag(body) })),
        Ok(false) => Ok(status(412)),
        Err(error) if create && error.kind() == io::ErrorKind::AlreadyExists => Ok(status(412)),
        Err(error) => Err(error),
    }
}

pub(super) fn atomic_write(path: &Path, bytes: &[u8], replace: bool) -> io::Result<()> {
    write_checked(path, bytes, replace, || Ok(true)).map(|_| ())
}

fn write_checked(
    path: &Path,
    bytes: &[u8],
    replace: bool,
    check: impl FnOnce() -> io::Result<bool>,
) -> io::Result<bool> {
    publish(path, replace, |file| file.write_all(bytes), check)
}

fn publish(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut fs::File) -> io::Result<()>,
    check: impl FnOnce() -> io::Result<bool>,
) -> io::Result<bool> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let temporary = path.with_file_name(format!(
        ".plaindo-write-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)?;
    let result = (|| {
        write(&mut file)?;
        file.sync_all()?;
        drop(file);
        if !check()? {
            return Ok(false);
        }
        let from = wide(temporary.as_os_str());
        let to = wide(path.as_os_str());
        let flags = if replace {
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH
        } else {
            MOVEFILE_WRITE_THROUGH
        };
        unsafe { MoveFileExW(PCWSTR(from.as_ptr()), PCWSTR(to.as_ptr()), flags) }
            .map_err(|error| io::Error::from_raw_os_error((error.code().0 & 0xffff) as i32))?;
        Ok(true)
    })();
    if !matches!(result, Ok(true)) {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

fn external_target(value: &str) -> io::Result<&Path> {
    use std::path::{Component, Prefix};

    let path = Path::new(value);
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(_, _)))
        || value.chars().any(char::is_control)
        || value.get(2..).is_some_and(|tail| tail.contains(':'))
    {
        return Err(io::Error::other("Choose an absolute Windows file or folder path."));
    }
    let target = path.canonicalize().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            io::Error::other("This location is missing or unavailable on this device.")
        } else {
            io::Error::other("Windows could not access this location.")
        }
    })?;
    let metadata = target.metadata()?;
    if metadata.is_file() {
        let runnable = |path: &Path| {
            path.extension().and_then(OsStr::to_str).is_some_and(|extension| matches!(
                extension.to_ascii_lowercase().as_str(),
                "exe" | "com" | "bat" | "cmd" | "msi" | "msp" | "scr" | "ps1" | "vbs" |
                    "vbe" | "js" | "jse" | "wsf" | "lnk" | "url" | "reg" | "hta"
            ))
        };
        if runnable(path) || runnable(&target) {
            return Err(io::Error::other("Use File Explorer to open this type of file."));
        }
    } else if !metadata.is_dir() {
        return Err(io::Error::other("This location is not a file or folder."));
    }
    Ok(path)
}

fn open(target: &OsStr) -> io::Result<Value> {
    let target = wide(target);
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err(io::Error::other(
            "Windows could not open this link or file.",
        ));
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_targets_must_exist_and_cannot_launch_programs() -> io::Result<()> {
        let directory = std::env::current_dir()?;
        let file = directory.join("Cargo.toml");
        assert_eq!(external_target(directory.to_str().unwrap())?, directory);
        assert_eq!(external_target(file.to_str().unwrap())?, file);
        assert!(external_target("Cargo.toml").is_err());
        assert!(external_target(file.join("absent").to_str().unwrap()).is_err());
        let executable = std::env::current_exe()?;
        assert!(external_target(executable.to_str().unwrap()).is_err());
        Ok(())
    }

    #[test]
    fn existing_collection_reads_and_conditional_writes() -> io::Result<()> {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir()
            .join(format!("plaindo-{}-{nonce}", std::process::id()))
            .join("Συλλογή");
        fs::create_dir_all(&root)?;
        let request = |payload| list_request(&root, &payload);
        let original = "2026-12-15 ελληνικά @one @two unknown:value\r\n";
        fs::write(root.join("todo.txt"), original)?;
        let read = request(json!({ "method": "GET", "file": "todo.txt" }))?;
        assert_eq!(read["text"], original);
        assert_eq!(
            request(json!({ "method": "GET", "file": "todo.txt", "etag": read["etag"] }))?["status"],
            304
        );
        assert_eq!(
            request(json!({ "method": "GET", "file": "inbox.txt" }))?["status"],
            404
        );
        assert_eq!(
            request(json!({ "method": "PUT", "file": "todo.txt", "create": true, "body": "" }))?["status"],
            412
        );
        fs::write(root.join("todo.txt"), "edited elsewhere\r\n")?;
        assert_eq!(
            request(
                json!({ "method": "PUT", "file": "todo.txt", "etag": read["etag"], "body": original })
            )?["status"],
            412
        );
        assert_eq!(
            fs::read_to_string(root.join("todo.txt"))?,
            "edited elsewhere\r\n"
        );
        let current = request(json!({ "method": "GET", "file": "todo.txt" }))?;
        assert_eq!(
            request(
                json!({ "method": "PUT", "file": "todo.txt", "etag": current["etag"], "body": original })
            )?["status"],
            204
        );
        assert_eq!(fs::read_to_string(root.join("todo.txt"))?, original);
        assert!(location(&root, "../outside.txt", false).is_err());
        assert!(location(&root, "NUL.txt", false).is_err());
        fs::remove_file(root.join("todo.txt"))?;
        fs::remove_dir(&root)?;
        fs::remove_dir(root.parent().unwrap())?;
        Ok(())
    }
}
