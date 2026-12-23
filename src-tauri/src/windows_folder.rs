// SPDX-License-Identifier: MIT
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::fs::{self, File, Metadata, OpenOptions};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Read, Write};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::Command;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;
use uuid::Uuid;
use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION, ERROR_SUCCESS, GENERIC_READ,
    GENERIC_WRITE, HANDLE, HWND, WIN32_ERROR,
};
use windows::Win32::Storage::FileSystem::{
    DELETE, FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE, FileDispositionInfo,
    GetFileVersionInfoSizeW, GetFileVersionInfoW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    MoveFileExW, SetFileInformationByHandle, VS_FIXEDFILEINFO, VerQueryValueW,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
    CoTaskMemFree, CoUninitialize,
};
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY, RegGetValueW,
};
use windows::Win32::UI::Shell::{
    FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog,
    SIGDN_FILESYSPATH, ShellExecuteW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{PCWSTR, w};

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
const PROJECT_LINK_DIRECTORY: &str = "project-calendar-links";
const MAX_PROJECT_LINK_BYTES: usize = 16 * 1024;
const MAX_PROJECT_LINK_ENTRIES: usize = 4096;
const LIST_PROJECT_LINKS: &str = "listProjectCalendarLinkOperations";
const READ_PROJECT_LINK: &str = "readProjectCalendarLinkOperation";
const CREATE_PROJECT_LINK: &str = "createProjectCalendarLinkOperation";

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

    pub(super) fn saved(&self) -> io::Result<Option<PathBuf>> {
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
    if action == "open_thunderbird_message" {
        let argument = thunderbird_message_argument(field(payload, "messageId")?)?;
        let executable = registered_thunderbird().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                "Windows cannot find an installed Thunderbird.",
            )
        })?;
        Command::new(executable)
            .arg(argument)
            .spawn()
            .map_err(|error| {
                io::Error::other(format!("Thunderbird could not be opened: {error}"))
            })?;
        return Ok(Value::Null);
    }
    if action == "mailcraft" {
        return mailcraft(payload);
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
        LIST_PROJECT_LINKS | READ_PROJECT_LINK | CREATE_PROJECT_LINK => {
            Ok(select(&saved, payload, "url")
                .map(|root| project_link_request(root, action, payload))
                .unwrap_or_else(|_| unavailable_project_links(action)))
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
                check_replaceable(&path)?;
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
        "attachment_version" | "attachment_delete" => {
            let root = select(&saved, payload, "url")?;
            let expected = if action == "attachment_delete" {
                Some(field(payload, "etag")?)
            } else {
                None
            };
            attachment_file(root, field(payload, "path")?, expected)
        }
        "attachment_read" => {
            let path = if payload["id"].is_string() {
                staged_path(&folder, field(payload, "id")?)?
            } else {
                let root = select(&saved, payload, "url")?;
                location(root, field(payload, "path")?, false)?
            };
            read_part(&path, payload["offset"].as_u64().unwrap_or(0))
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

pub(super) fn pick_path(owner: isize, directory: bool) -> io::Result<Option<PathBuf>> {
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

/// Saves a download under a known ID, replacing an earlier attempt. Returns false when it is larger than the limit.
pub(super) fn stage_reader(
    folder: &WindowsFolder,
    id: &str,
    source: impl Read,
    limit: u64,
) -> io::Result<bool> {
    let destination = staged_path(folder, id)?;
    fs::create_dir_all(destination.parent().expect("staging directory"))?;
    let copied = std::cell::Cell::new(0);
    publish(
        &destination,
        true,
        |file| io::copy(&mut source.take(limit + 1), file).map(|size| copied.set(size)),
        || Ok(copied.get() <= limit),
    )
}

/// One part of a file, for playback in the app.
fn read_part(path: &Path, offset: u64) -> io::Result<Value> {
    use base64::Engine as _;
    use std::io::{Seek, SeekFrom};

    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(json!({ "status": "missing" }));
        }
        Err(error) => return Err(error),
    };
    let size = file.metadata()?.len();
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    file.take(1024 * 1024).read_to_end(&mut bytes)?;
    Ok(json!({ "status": "fresh", "size": size,
        "data": base64::engine::general_purpose::STANDARD.encode(bytes) }))
}

fn fingerprint(path: &Path) -> io::Result<[u8; 32]> {
    fingerprint_file(&mut fs::File::open(path)?)
}

fn fingerprint_file(file: &mut File) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    let mut bytes = vec![0; 64 * 1024];
    loop {
        let read = file.read(&mut bytes)?;
        if read == 0 {
            return Ok(hash.finalize().into());
        }
        hash.update(&bytes[..read]);
    }
}

fn attachment_file(root: &Path, relative: &str, expected: Option<&str>) -> io::Result<Value> {
    let mut parts = relative.split('/').peekable();
    if parts.next() != Some("files") || parts.peek().is_none() {
        return Err(io::Error::other("Choose a file inside files/."));
    }
    if !parts.clone().all(valid_location_component) {
        return Err(io::Error::other("Invalid file or folder name."));
    }

    let mut path = fs::canonicalize(root)?;
    let checked = (|| {
        let mut directories = vec![open_plain_path(&path, true)?];
        path.push("files");
        directories.push(open_plain_path(&path, true)?);
        while let Some(part) = parts.next() {
            path.push(part);
            if parts.peek().is_none() {
                break;
            }
            directories.push(open_plain_path(&path, true)?);
        }
        let mut options = OpenOptions::new();
        options
            .access_mode(GENERIC_READ.0 | if expected.is_some() { DELETE.0 } else { 0 })
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0);
        let mut file = options.open(path)?;
        let metadata = file.metadata()?;
        if is_link(&metadata) || !metadata.is_file() {
            return Err(io::Error::other("Choose a regular file inside files/."));
        }
        let digest = fingerprint_file(&mut file)?;
        let mut version = String::from("\"sha256-");
        for byte in digest {
            use std::fmt::Write as _;
            write!(version, "{byte:02x}").expect("writing to a String");
        }
        version.push('"');
        let Some(expected) = expected else {
            return Ok(json!({ "status": 200, "etag": version }));
        };
        if version != expected {
            return Ok(status(412));
        }
        // The same protected handle supplies the fingerprint and receives the deletion.
        let info = FILE_DISPOSITION_INFO { DeleteFile: 1 };
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                (&raw const info).cast(),
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        }
        .map_err(io::Error::other)?;
        drop(file);
        drop(directories);
        Ok(status(204))
    })();
    match checked {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(status(404)),
        result => result,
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

fn project_link_request(root: &Path, action: &str, payload: &Value) -> Value {
    let id = payload["id"]
        .as_str()
        .filter(|id| valid_project_link_id(id));
    let text = payload["text"]
        .as_str()
        .filter(|text| text.len() <= MAX_PROJECT_LINK_BYTES);
    if action != LIST_PROJECT_LINKS
        && (id.is_none() || action == CREATE_PROJECT_LINK && text.is_none())
    {
        return status(400);
    }
    let directory = project_link_directory(root, action == CREATE_PROJECT_LINK);
    let (path, _guards) = match directory {
        Ok(Some(directory)) => directory,
        Ok(None) if action == LIST_PROJECT_LINKS => return project_link_listing(Vec::new(), true),
        Ok(None) if action == READ_PROJECT_LINK => return status(404),
        _ => return unavailable_project_links(action),
    };
    match (action, id, text) {
        (LIST_PROJECT_LINKS, _, _) => list_project_links(&path),
        (READ_PROJECT_LINK, Some(id), _) => read_project_link(&project_link_file(&path, id)),
        (CREATE_PROJECT_LINK, Some(id), Some(text)) => {
            create_project_link(&project_link_file(&path, id), text)
        }
        _ => status(400),
    }
}

fn unavailable_project_links(action: &str) -> Value {
    if action == LIST_PROJECT_LINKS {
        project_link_listing(Vec::new(), false)
    } else {
        status(503)
    }
}

fn valid_project_link_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| {
        uuid.get_version_num() == 4
            && uuid.get_variant() == uuid::Variant::RFC4122
            && uuid.hyphenated().to_string() == id
    })
}

fn project_link_file(directory: &Path, id: &str) -> PathBuf {
    directory.join(format!("{id}.json"))
}

/// A symbolic link or junction, which can lead outside the collection. OneDrive and other sync clients
/// also mark their files as reparse points, but those are the files themselves.
pub(super) fn is_link(metadata: &Metadata) -> bool {
    metadata.file_type().is_symlink()
}

fn open_plain_path(path: &Path, directory: bool) -> io::Result<File> {
    // Keep parent handles open without delete sharing until the operation completes.
    let mut flags = FILE_FLAG_OPEN_REPARSE_POINT;
    if directory {
        flags |= FILE_FLAG_BACKUP_SEMANTICS;
    }
    let entry = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0)
        .custom_flags(flags.0)
        .open(path)?;
    let metadata = entry.metadata()?;
    if is_link(&metadata)
        || if directory {
            !metadata.is_dir()
        } else {
            !metadata.is_file()
        }
    {
        return Err(io::Error::other(
            "Invalid file or folder in the collection.",
        ));
    }
    Ok(entry)
}

fn open_project_link_directory(path: &Path, create: bool) -> io::Result<Option<File>> {
    match open_plain_path(path, true) {
        Ok(directory) => Ok(Some(directory)),
        Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
            match fs::create_dir(path) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
                Err(error) => return Err(error),
            }
            open_plain_path(path, true).map(Some)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn project_link_directory(root: &Path, create: bool) -> io::Result<Option<(PathBuf, [File; 3])>> {
    let root = fs::canonicalize(root)?;
    let root_guard = open_plain_path(&root, true)?;
    let metadata = root.join(".gtd");
    let Some(metadata_guard) = open_project_link_directory(&metadata, create)? else {
        return Ok(None);
    };
    let directory = metadata.join(PROJECT_LINK_DIRECTORY);
    let Some(directory_guard) = open_project_link_directory(&directory, create)? else {
        return Ok(None);
    };
    Ok(Some((
        directory,
        [root_guard, metadata_guard, directory_guard],
    )))
}

fn project_link_listing(mut ids: Vec<String>, complete: bool) -> Value {
    ids.sort_unstable();
    json!({ "status": if complete { 200 } else { 503 }, "ids": ids, "complete": complete })
}

fn list_project_links(directory: &Path) -> Value {
    let Ok(entries) = fs::read_dir(directory) else {
        return project_link_listing(Vec::new(), false);
    };
    let mut ids = Vec::new();
    let mut complete = true;
    for (index, entry) in entries.enumerate() {
        if index >= MAX_PROJECT_LINK_ENTRIES {
            return project_link_listing(ids, false);
        }
        let Ok(entry) = entry else {
            complete = false;
            continue;
        };
        let name = entry.file_name();
        let path = Path::new(&name);
        if !path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
        {
            continue;
        }
        let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".json"))
            .filter(|id| valid_project_link_id(id))
        else {
            complete = false;
            continue;
        };
        if entry
            .metadata()
            .is_ok_and(|metadata| metadata.is_file() && !is_link(&metadata))
        {
            ids.push(id.to_owned());
        } else {
            complete = false;
        }
    }
    project_link_listing(ids, complete)
}

fn read_project_link(path: &Path) -> Value {
    let file = match open_plain_path(path, false) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return status(404),
        Err(_) => return status(503),
    };
    let mut bytes = Vec::new();
    if file
        .take(MAX_PROJECT_LINK_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return status(503);
    }
    if bytes.len() > MAX_PROJECT_LINK_BYTES {
        return status(422);
    }
    match String::from_utf8(bytes) {
        Ok(text) => json!({ "status": 200, "text": text }),
        Err(_) => status(422),
    }
}

fn create_project_link(path: &Path, text: &str) -> Value {
    match fs::symlink_metadata(path) {
        Ok(_) => return status(412),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(_) => return status(503),
    }
    match atomic_write(path, text.as_bytes(), false) {
        Ok(()) => status(201),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => status(412),
        Err(_) => status(503),
    }
}

fn location(root: &Path, relative: &str, create_parents: bool) -> io::Result<PathBuf> {
    if is_project_link_namespace(Path::new(relative)) {
        return Err(io::Error::other(
            "Project calendar links use a dedicated operation.",
        ));
    }
    let root = fs::canonicalize(root)?;
    let mut path = root.clone();
    if relative.is_empty() || relative == "/" {
        return Ok(path);
    }
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        if !valid_location_component(part) {
            return Err(io::Error::other("Invalid file or folder name."));
        }
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(_) => {
                let resolved = fs::canonicalize(&path)?;
                let resolved = resolved
                    .strip_prefix(&root)
                    .map_err(|_| io::Error::other("The path leaves the collection folder."))?;
                if is_project_link_namespace(resolved) {
                    return Err(io::Error::other(
                        "Project calendar links use a dedicated operation.",
                    ));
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

fn valid_location_component(part: &str) -> bool {
    !part.is_empty()
        && !part.ends_with(['.', ' '])
        && !reserved_device(part)
        && !part
            .chars()
            .any(|ch| ch.is_control() || r#"\:"<>|?*"#.contains(ch))
}

fn is_project_link_namespace(path: &Path) -> bool {
    let mut parts = path.components();
    parts
        .next()
        .is_some_and(|part| part.as_os_str().eq_ignore_ascii_case(".gtd"))
        && parts.next().is_some_and(|part| {
            part.as_os_str()
                .eq_ignore_ascii_case(PROJECT_LINK_DIRECTORY)
        })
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
        Err(error) => Err(write_error(path, &error)),
    }
}

/// Replacing a list needs write and delete access, and no other program that holds it open exclusively.
fn check_replaceable(path: &Path) -> io::Result<()> {
    OpenOptions::new()
        .access_mode(GENERIC_WRITE.0 | DELETE.0)
        .open(path)
        .map(drop)
        .map_err(|error| write_error(path, &error))
}

/// Names the file and says what stopped the write, in words that the user can act on.
fn write_error(path: &Path, error: &io::Error) -> io::Error {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let reason = match error.raw_os_error().map(|code| WIN32_ERROR(code as u32)) {
        Some(ERROR_ACCESS_DENIED) => {
            "Windows denied access. Check that the file isn't read-only and that you're allowed to change it.".into()
        }
        Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION) => {
            "Another program is using the file. Close it there and try again.".into()
        }
        _ => error.to_string(),
    };
    io::Error::new(error.kind(), format!("Could not write {name}. {reason}"))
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
            io::Error::other("Not found on this computer.")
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

fn thunderbird_message_argument(message_id: &str) -> io::Result<String> {
    let dot_atom = |part: &str| {
        part.split('.').all(|segment| {
            !segment.is_empty()
                && segment.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || b"!#$%&'*+-/=?^_`{|}~".contains(&byte)
                })
        })
    };
    let domain_literal = |part: &str| {
        part.strip_prefix('[')
            .and_then(|part| part.strip_suffix(']'))
            .is_some_and(|part| {
                !part.is_empty()
                    && part.bytes().all(|byte| {
                        ((b'!'..=b'Z').contains(&byte) && byte != b'"')
                            || (b'^'..=b'~').contains(&byte)
                    })
            })
    };
    // Older Thunderbird treats the MID argument as raw. Newer versions may
    // decode %HH before trying the original ID, so reject ambiguous raw IDs.
    let ambiguous_escape = message_id.as_bytes().windows(3).any(|bytes| {
        bytes[0] == b'%' && bytes[1].is_ascii_hexdigit() && bytes[2].is_ascii_hexdigit()
    });
    if message_id.len() > 996
        || ambiguous_escape
        || !message_id.split_once('@').is_some_and(|(local, domain)| {
            dot_atom(local) && (dot_atom(domain) || domain_literal(domain))
        })
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "This Thunderbird message ID is not supported.",
        ));
    }
    Ok(format!("mid:{message_id}"))
}

/// Asks the PlainDo Capture Helper, which alone talks to MailCraft.
fn mailcraft(payload: &Value) -> io::Result<Value> {
    let operation = field(payload, "operation")?;
    if !matches!(operation, "status" | "on" | "off" | "open") {
        return Err(io::Error::other("This MailCraft action is not supported."));
    }
    let helper = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(r"PlainDoCaptureHelper\plaindo-capture-helper.exe"))
        .filter(|helper| helper.is_file());
    let Some(helper) = helper else {
        return Ok(json!({ "helper": "missing" }));
    };
    // An earlier helper would take the argument for a double click and install itself again.
    if file_version(&helper).is_none_or(|version| version < (0, 4)) {
        return Ok(json!({ "helper": "outdated" }));
    }
    let args = payload["args"].as_array().into_iter().flatten().filter_map(Value::as_str);
    let output = Command::new(helper).arg("--mailcraft").arg(operation).args(args).output()?;
    helper_answer(&output.stdout)
}

fn helper_answer(output: &[u8]) -> io::Result<Value> {
    let answer: Value = serde_json::from_slice(output)
        .map_err(|_| io::Error::other("The PlainDo Capture Helper did not answer."))?;
    if answer["ok"] != true {
        let message = answer["error"].as_str().unwrap_or("The PlainDo Capture Helper did not answer.");
        return Err(io::Error::other(message.to_owned()));
    }
    let mut result = answer["result"].as_object().cloned().unwrap_or_default();
    result.insert("helper".into(), json!("ready"));
    Ok(Value::Object(result))
}

/// The major and minor version in the file's properties.
fn file_version(path: &Path) -> Option<(u32, u32)> {
    let name = wide(path.as_os_str());
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(name.as_ptr()), None);
        let mut data = vec![0u8; size as usize];
        if size == 0 || GetFileVersionInfoW(PCWSTR(name.as_ptr()), None, size, data.as_mut_ptr().cast()).is_err() {
            return None;
        }
        let mut found = std::ptr::null_mut();
        let mut length = 0;
        let read = VerQueryValueW(data.as_ptr().cast(), w!("\\"), &mut found, &mut length);
        if !read.as_bool() || (length as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>() {
            return None;
        }
        // SAFETY: the pointer stays inside `data` and Windows reported the full structure.
        let version = found.cast::<VS_FIXEDFILEINFO>().read_unaligned().dwFileVersionMS;
        Some((version >> 16, version & 0xffff))
    }
}

fn registered_thunderbird() -> Option<PathBuf> {
    // The Thunderbird Windows installer stores its executable's absolute path here.
    // Use the registered executable directly so no protocol or command interpreter
    // can rewrite the raw Message-ID before Thunderbird handles it.
    let app_paths = w!("Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\thunderbird.exe");
    let mut buffer = vec![0u16; 32_768];
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for flags in [RRF_RT_REG_SZ, RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY] {
            let mut size = (buffer.len() * std::mem::size_of::<u16>()) as u32;
            let result = unsafe {
                RegGetValueW(
                    root,
                    app_paths,
                    PCWSTR::null(),
                    flags,
                    None,
                    Some(buffer.as_mut_ptr().cast()),
                    Some(&mut size),
                )
            };
            if result != ERROR_SUCCESS {
                continue;
            }
            let Some(length) = buffer.iter().position(|character| *character == 0) else {
                continue;
            };
            let path = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length]));
            if path.is_absolute()
                && matches!(
                    path.components().next(),
                    Some(Component::Prefix(prefix))
                        if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
                )
                && path
                    .file_name()
                    .and_then(OsStr::to_str)
                    .is_some_and(|name| name.eq_ignore_ascii_case("thunderbird.exe"))
                && path.is_file()
            {
                return Some(path);
            }
        }
    }
    None
}

pub(super) fn open(target: &OsStr) -> io::Result<Value> {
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

    const PROJECT_LINK_ID: &str = "daabced0-2eb2-4729-82bf-45c1f1f507c3";

    #[test]
    fn helper_answers_become_results_or_messages() {
        let ready = helper_answer(br#"{"ok":true,"result":{"open":true,"shortcut":null}}"#).unwrap();
        assert_eq!(ready, json!({ "helper": "ready", "open": true, "shortcut": null }));
        let refused = helper_answer(br#"{"ok":false,"error":"Select one.","code":"input"}"#).unwrap_err();
        assert_eq!(refused.to_string(), "Select one.");
        assert!(helper_answer(b"\x02\0\0\0{}").is_err());
    }

    #[test]
    fn file_versions_are_read_from_windows_programs() {
        let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
        assert!(file_version(&system).is_some_and(|version| version >= (6, 0)));
        assert_eq!(file_version(Path::new(r"C:\missing.exe")), None);
    }

    #[test]
    fn thunderbird_accepts_one_raw_message_id_argument() {
        for id in [
            "abc123@example.org",
            "a+b=/c?$#d@mx.example.org",
            "a%z@[127.0.0.1]",
        ] {
            assert_eq!(
                thunderbird_message_argument(id).unwrap(),
                format!("mid:{id}")
            );
        }
    }

    #[test]
    fn thunderbird_rejects_non_message_ids_before_launch() {
        for id in [
            "",
            "abc",
            "@example.org",
            "abc@example.org@other.org",
            "abc@example.org -compose",
            "abc@example.org\n-compose",
            "<abc@example.org>",
            "abc%20@example.org",
            "abc@example..org",
            "abc@[]",
            "abc@[\"]",
            "abc@[example\" \"-compose]",
        ] {
            assert!(thunderbird_message_argument(id).is_err(), "{id:?}");
        }
        assert!(thunderbird_message_argument(&format!("{}@example.org", "x".repeat(998))).is_err());
    }

    #[test]
    fn attachment_deletion_requires_the_current_binary_version() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-attachment-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("files/subfolder"))?;
        let relative = "files/subfolder/notes.bin";
        let file = root.join(relative);
        fs::write(&file, [0x00, 0xFF])?;
        let version = attachment_file(&root, relative, None)?;
        let etag = version["etag"].as_str().unwrap();
        assert!(attachment_file(&root, "files/subfolder", Some(etag)).is_err());
        assert!(attachment_file(&root, "files/../todo.txt", Some(etag)).is_err());
        assert!(attachment_file(&root, "checklists/notes.bin", Some(etag)).is_err());
        fs::write(&file, [0xFF, 0x00])?;
        assert_eq!(attachment_file(&root, relative, Some(etag))?, status(412));
        assert_eq!(fs::read(&file)?, [0xFF, 0x00]);
        let version = attachment_file(&root, relative, None)?;
        let etag = version["etag"].as_str().unwrap();
        assert_eq!(attachment_file(&root, relative, Some(etag))?, status(204));
        assert_eq!(attachment_file(&root, relative, Some(etag))?, status(404));
        assert!(!file.exists());
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn project_calendar_link_operations_are_bounded_and_create_only() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-project-links-{}", Uuid::new_v4()));
        fs::create_dir(&root)?;
        let request = |action, payload| project_link_request(&root, action, &payload);
        let empty = json!({ "status": 200, "ids": [], "complete": true });
        let identifier = json!({ "id": PROJECT_LINK_ID });
        assert_eq!(request(LIST_PROJECT_LINKS, json!({})), empty);
        assert_eq!(request(READ_PROJECT_LINK, identifier.clone()), status(404));
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": "../other", "text": "{}" })
            ),
            status(400)
        );
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": PROJECT_LINK_ID, "text": "a".repeat(MAX_PROJECT_LINK_BYTES + 1) })
            ),
            status(400)
        );
        assert!(!root.join(".gtd").exists());

        let text = r#"{"version":1,"title":"Συνάντηση"}"#;
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": PROJECT_LINK_ID, "text": text })
            ),
            status(201)
        );
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": PROJECT_LINK_ID, "text": "{}" })
            ),
            status(412)
        );
        assert_eq!(
            request(READ_PROJECT_LINK, identifier.clone()),
            json!({ "status": 200, "text": text })
        );
        assert_eq!(
            request(LIST_PROJECT_LINKS, json!({})),
            json!({ "status": 200, "ids": [PROJECT_LINK_ID], "complete": true })
        );
        assert!(location(&root, ".gtd/PROJECT-CALENDAR-LINKS", false).is_err());
        assert!(location(&root, ".gtd/views.json", false).is_ok());

        let directory = root.join(".gtd").join(PROJECT_LINK_DIRECTORY);
        fs::write(directory.join("noncanonical.json"), "{}").unwrap();
        assert_eq!(
            request(LIST_PROJECT_LINKS, json!({})),
            json!({ "status": 503, "ids": [PROJECT_LINK_ID], "complete": false })
        );
        fs::write(project_link_file(&directory, PROJECT_LINK_ID), [0xFF])?;
        assert_eq!(request(READ_PROJECT_LINK, identifier), status(422));

        fs::remove_dir_all(&root)?;
        assert_eq!(
            request(LIST_PROJECT_LINKS, json!({})),
            json!({ "status": 503, "ids": [], "complete": false })
        );
        Ok(())
    }

    #[test]
    fn project_calendar_link_namespace_rejects_directory_reparse_points() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-project-links-{}", Uuid::new_v4()));
        let namespace = root.join(".gtd").join(PROJECT_LINK_DIRECTORY);
        let outside = root.join("other");
        fs::create_dir_all(namespace.parent().unwrap())?;
        fs::create_dir(&outside)?;
        match std::os::windows::fs::symlink_dir(&outside, &namespace) {
            Ok(()) => (),
            Err(error) if error.raw_os_error() == Some(1314) => {
                // Creating a directory symlink requires Developer Mode or the corresponding privilege.
                fs::remove_dir_all(&root)?;
                return Ok(());
            }
            Err(error) => return Err(error),
        }
        assert_eq!(
            project_link_request(&root, LIST_PROJECT_LINKS, &json!({}))["complete"],
            false
        );
        assert_eq!(
            project_link_request(
                &root,
                CREATE_PROJECT_LINK,
                &json!({ "id": PROJECT_LINK_ID, "text": "{}" })
            ),
            status(503)
        );
        assert!(!project_link_file(&outside, PROJECT_LINK_ID).exists());
        fs::remove_dir(&namespace)?;
        fs::remove_dir_all(&root)?;
        Ok(())
    }

    #[test]
    fn junctions_inside_the_collection_are_rejected() -> io::Result<()> {
        let base = std::env::temp_dir().join(format!("plaindo-junction-{}", Uuid::new_v4()));
        let root = base.join("collection");
        let outside = base.join("outside");
        fs::create_dir_all(root.join(".gtd"))?;
        fs::create_dir(&outside)?;
        fs::write(outside.join("a.txt"), "outside")?;
        for link in [
            root.join("files"),
            root.join(".gtd").join(PROJECT_LINK_DIRECTORY),
        ] {
            // Unlike a symbolic link, a junction needs no privilege.
            assert!(
                std::process::Command::new("cmd")
                    .args(["/C", "mklink", "/J"])
                    .args([&link, &outside])
                    .output()?
                    .status
                    .success()
            );
            assert!(is_link(&fs::symlink_metadata(&link)?));
        }
        assert!(attachment_file(&root, "files/a.txt", None).is_err());
        assert_eq!(
            project_link_request(&root, LIST_PROJECT_LINKS, &json!({})),
            json!({ "status": 503, "ids": [], "complete": false })
        );
        assert!(outside.join("a.txt").exists());
        fs::remove_dir(root.join("files"))?;
        fs::remove_dir(root.join(".gtd").join(PROJECT_LINK_DIRECTORY))?;
        fs::remove_dir_all(&base)
    }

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
    fn protected_lists_are_named_with_the_reason() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-protected-{}", Uuid::new_v4()));
        fs::create_dir_all(&root)?;
        let path = root.join("ticklers.txt");
        fs::write(&path, "Renew\r\n")?;
        check_replaceable(&path)?;
        let current = etag(b"Renew\r\n");
        let put = || write_text(&path, &json!({ "etag": current, "body": "" }));

        let permissions = fs::metadata(&path)?.permissions();
        let mut protected = permissions.clone();
        protected.set_readonly(true);
        fs::set_permissions(&path, protected)?;
        for message in [
            check_replaceable(&path).unwrap_err().to_string(),
            put().unwrap_err().to_string(),
        ] {
            assert!(message.starts_with("Could not write ticklers.txt. Windows denied access."), "{message}");
        }
        fs::set_permissions(&path, permissions)?;

        let held = OpenOptions::new().read(true).share_mode(FILE_SHARE_READ.0).open(&path)?;
        let message = check_replaceable(&path).unwrap_err().to_string();
        assert!(message.contains("Another program is using the file."), "{message}");
        drop(held);

        assert_eq!(fs::read_to_string(&path)?, "Renew\r\n");
        assert_eq!(fs::read_dir(&root)?.count(), 1);
        assert_eq!(put()?["status"], 204);
        fs::remove_dir_all(&root)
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
