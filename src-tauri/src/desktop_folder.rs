// SPDX-License-Identifier: MIT
use crate::desktop_collection::{
    LIST_FILES, account, etag, field, is_project_link_namespace, missing_folder, read_text, select,
    status,
};
#[cfg(windows)]
use crate::desktop_collection::valid_location_component;
#[cfg(target_os = "linux")]
use publication::valid_location_component;
use serde_json::{Value, json};
use std::fs::{self, Metadata};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;
#[cfg(windows)]
#[path = "windows_folder/publication.rs"]
mod publication;
#[cfg(target_os = "linux")]
#[path = "desktop_folder/linux_file.rs"]
mod publication;
#[cfg(target_os = "linux")]
#[path = "desktop_folder/linux_shell.rs"]
mod shell;
#[cfg(all(test, target_os = "linux"))]
mod linux_tests;
use publication::{check_replaceable, open_plain_path, publish_checked, write_error};

mod attachments;
#[cfg(windows)]
#[path = "windows_folder/mailcraft.rs"]
mod mailcraft;
mod project_links;
#[cfg(windows)]
#[path = "windows_folder/shell.rs"]
mod shell;
#[cfg(windows)]
#[path = "windows_folder/thunderbird.rs"]
mod thunderbird;

use attachments::{attachment_request, stage};
use project_links::{
    CREATE_PROJECT_LINK, LIST_PROJECT_LINKS, READ_PROJECT_LINK, project_link_request,
    unavailable_project_links,
};
#[cfg(windows)]
pub(super) use attachments::stage_reader;
#[cfg(windows)]
pub(super) use shell::{open, pick_path};
#[cfg(target_os = "linux")]
use shell::open;

pub struct DesktopFolder {
    preference: PathBuf,
    candidate: Mutex<Option<PathBuf>>,
}

impl DesktopFolder {
    pub fn new(private_data: &Path) -> Self {
        Self {
            preference: private_data.join("collection-folder.txt"),
            candidate: Mutex::new(None),
        }
    }

    fn picked(&self, action: &str, picked: Option<PathBuf>) -> io::Result<Value> {
        if let Some(path) = picked {
            #[cfg(target_os = "linux")]
            let path = {
                if path.to_str().is_none() {
                    return Err(io::Error::other("Choose a path with a UTF-8 name."));
                }
                if action == "folder_pick" {
                    publication::check_collection(&path)?;
                }
                path
            };
            if action == "external_location_pick" {
                let path = path.to_str().ok_or_else(|| {
                    io::Error::other("This location cannot be represented in GTD.txt.")
                })?;
                return Ok(json!({ "path": path }));
            }
            if action == "attachment_pick" {
                return stage(self, &path);
            }
            *self
                .candidate
                .lock()
                .map_err(|_| io::Error::other("The folder choice is unavailable."))? =
                Some(path.clone());
            return Ok(account(&path));
        }
        Ok(json!({}))
    }

    pub(super) fn saved(&self) -> io::Result<Option<PathBuf>> {
        match fs::read_to_string(&self.preference) {
            Ok(value) => Ok(Some(PathBuf::from(value))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn linux_folder_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    folder_native(app, payload).await
}

#[cfg(windows)]
#[tauri::command]
pub async fn windows_folder_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    folder_native(app, payload).await
}

async fn folder_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    let task = tauri::async_runtime::spawn_blocking(move || dispatch(&app, &payload));
    task.await
        .map_err(|error| json!({ "message": error.to_string() }))?
        .map_err(|error| json!({ "message": error.to_string() }))
}

fn dispatch(app: &tauri::AppHandle, payload: &Value) -> io::Result<Value> {
    let folder = app.state::<DesktopFolder>();
    let action = field(payload, "action")?;
    if matches!(action, "folder_pick" | "attachment_pick" | "external_location_pick") {
        let directory =
            action == "folder_pick" || (action == "external_location_pick" && payload["directory"] == true);
        #[cfg(windows)]
        let owner = app
            .get_webview_window("main")
            .and_then(|window| window.hwnd().ok())
            .map_or(0, |window| window.0 as isize);
        #[cfg(windows)]
        let picked = std::thread::spawn(move || pick_path(owner, directory))
            .join()
            .map_err(|_| io::Error::other("The Windows folder picker did not finish."))??;
        #[cfg(target_os = "linux")]
        let picked = shell::pick_path(app, directory)?;
        return folder.picked(action, picked);
    }
    if action == "external_location_open" {
        let path = shell::external_target(field(payload, "path")?)?;
        return open(path.as_os_str());
    }
    #[cfg(windows)]
    if action == "open_thunderbird_message" {
        return thunderbird::open_message(field(payload, "messageId")?);
    }
    #[cfg(windows)]
    if action == "mailcraft" {
        return mailcraft::mailcraft(payload);
    }
    if action == "open_external" {
        let url = field(payload, "url")?;
        if !url.split_once(':').is_some_and(|(scheme, _)| {
            ["http", "https", "mailto"].iter().any(|allowed| scheme.eq_ignore_ascii_case(allowed))
        }) || url.chars().any(char::is_control) {
            return Err(io::Error::other("This type of link cannot be opened."));
        }
        #[cfg(windows)]
        return open(std::ffi::OsStr::new(url));
        #[cfg(target_os = "linux")]
        return shell::launch(url);
    }
    folder.request(payload)
}

impl DesktopFolder {
    fn request(&self, payload: &Value) -> io::Result<Value> {
        let action = field(payload, "action")?;
        let candidate = self
            .candidate
            .lock()
            .map_err(|_| io::Error::other("The folder choice is unavailable."))?;
        let saved = self.saved()?;
        match action {
            "folder_account" => Ok(saved.as_deref().map_or_else(|| json!({}), account)),
            "folder_save" => {
                let path = select(&candidate, payload, "url")?;
                if !path.is_dir() {
                    return Err(io::Error::other("The selected folder is unavailable."));
                }
                #[cfg(target_os = "linux")]
                publication::check_collection(path)?;
                fs::create_dir_all(self.preference.parent().expect("private data directory"))?;
                atomic_write(&self.preference, path.to_string_lossy().as_bytes(), true)?;
                Ok(account(path))
            }
            "folder_forget" => {
                if saved.is_some() {
                    fs::remove_file(&self.preference)?;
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
            #[cfg(target_os = "linux")]
            "attachment_recover" => {
                let root = select(&saved, payload, "url")?;
                let relative = field(payload, "path")?;
                if !relative.starts_with("files/") {
                    return Err(io::Error::other("Choose a file inside files/."));
                }
                publication::recover_deletion(&location(root, relative, false)?)?;
                Ok(Value::Null)
            }
            "attachment_stage_path" | "attachment_discard" | "attachment_finish_move"
            | "attachment_same_file" | "attachment_upload" | "attachment_copy" | "attachment_version" | "attachment_delete"
            | "attachment_read" | "attachment_list" | "attachment_exists" | "attachment_access" => {
                attachment_request(self, &saved, action, payload)
            }
            "text_read" | "text_write" | "text_delete" => {
                let root = select(&saved, payload, "url")?;
                let relative = field(payload, "path")?;
                let path = location(root, relative, action == "text_write")?;
                #[cfg(target_os = "linux")]
                if path != root {
                    // A checklist retry reads the version before deciding whether to delete.
                    publication::recover_deletion(&path)?;
                }
                match action {
                    "text_read" => read_text(&path, None),
                    "text_write" => write_text(&path, payload),
                    #[cfg(target_os = "linux")]
                    _ => publication::delete_if(&path, |file| {
                        use std::io::Read;
                        let mut bytes = Vec::new();
                        file.read_to_end(&mut bytes)?;
                        Ok(Some(etag(&bytes).as_str()) == payload["etag"].as_str())
                    }),
                    #[cfg(windows)]
                    _ => match fs::read(&path) {
                        Ok(bytes) if Some(etag(&bytes).as_str()) == payload["etag"].as_str() => {
                            fs::remove_file(path)?;
                            Ok(status(204))
                        }
                        Ok(_) => Ok(status(412)),
                        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(status(404)),
                        Err(error) => Err(error),
                    },
                }
            }
            #[cfg(target_os = "linux")]
            _ => Err(io::Error::other("This operation is unavailable on Linux.")),
            #[cfg(windows)]
            _ => Err(io::Error::other("This operation is unavailable on Windows.")),
        }
    }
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

/// A symbolic link or junction, which can lead outside the collection. OneDrive and other sync clients
/// also mark their files as reparse points, but those are the files themselves.
pub(super) fn is_link(metadata: &Metadata) -> bool {
    metadata.file_type().is_symlink()
}

fn collection_root(root: &Path) -> io::Result<PathBuf> {
    let resolved = fs::canonicalize(root)?;
    #[cfg(target_os = "linux")]
    if root != resolved {
        return Err(io::Error::other("Choose the original collection folder again."));
    }
    Ok(resolved)
}

fn location(root: &Path, relative: &str, create_parents: bool) -> io::Result<PathBuf> {
    if is_project_link_namespace(Path::new(relative)) {
        return Err(io::Error::other(
            "Project calendar links use a dedicated operation.",
        ));
    }
    let root = collection_root(root)?;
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
            #[cfg(target_os = "linux")]
            Ok(ref entry) if !entry.is_file() && !entry.is_dir() => {
                return Err(io::Error::other("Choose a regular file or folder in the collection."));
            }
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

fn write_text(path: &Path, payload: &Value) -> io::Result<Value> {
    crate::desktop_collection::write_text(path, payload, |bytes, expected| {
        write_checked(path, bytes, expected.is_some(), expected, || Ok(true))
            .map_err(|error| write_error(path, &error))
    })
}

pub(super) fn atomic_write(path: &Path, bytes: &[u8], replace: bool) -> io::Result<()> {
    write_checked(path, bytes, replace, None, || Ok(true)).map(|_| ())
}

fn write_checked(
    path: &Path,
    bytes: &[u8],
    replace: bool,
    expected: Option<&str>,
    check: impl FnOnce() -> io::Result<bool>,
) -> io::Result<bool> {
    publish_checked(path, replace, |file| file.write_all(bytes), check, expected)
}

fn publish(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut fs::File) -> io::Result<()>,
    check: impl FnOnce() -> io::Result<bool>,
) -> io::Result<bool> {
    publish_checked(path, replace, write, check, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::publication::replace_checked;
    #[cfg(windows)]
    use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt};
    #[cfg(windows)]
    use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
    #[cfg(windows)]
    use super::attachments::attachment_file;
    #[cfg(windows)]
    use crate::desktop_collection::PROJECT_LINK_DIRECTORY;
    use uuid::Uuid;

    #[test]
    fn replacement_keeps_a_conflicting_displaced_file() -> io::Result<()> {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&root)?;
        let path = root.join("todo.txt");
        let temporary = root.join("new");
        fs::write(&path, "External")?;
        fs::write(&temporary, "Local")?;
        let error = replace_checked(&temporary, &path, &etag(b"Original")).unwrap_err();
        fs::remove_file(path)?;
        let backup = fs::read_dir(&root)?.next().unwrap()?.path();
        assert!(error.to_string().contains(&backup.display().to_string()));
        assert_eq!(fs::read_to_string(&backup)?, "External");
        fs::remove_file(backup)?;
        fs::remove_dir(root)
    }

    fn check_intervening_save(external_save: bool) -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-review-sync-6-{}", Uuid::new_v4()));
        fs::create_dir(&root)?;
        let path = root.join("todo.txt");
        fs::write(&path, "Original\n")?;
        check_replaceable(&path)?;
        let expected = etag(&fs::read(&path)?);
        let published = write_checked(&path, b"PlainDo edit\n", true, Some(&expected), || {
            let matches = etag(&fs::read(&path)?) == expected;
            assert!(matches);
            if external_save {
                fs::write(&path, "External edit\n")?;
            }
            Ok(matches)
        })?;
        let contents = fs::read_to_string(&path)?;
        fs::remove_file(&path)?;
        fs::remove_dir(&root)?;
        if external_save {
            assert_eq!((published, contents.as_str()), (false, "External edit\n"));
        } else {
            assert_eq!((published, contents.as_str()), (true, "PlainDo edit\n"));
        }
        Ok(())
    }

    #[test]
    fn checked_save_without_intervening_save() -> io::Result<()> {
        check_intervening_save(false)
    }

    #[test]
    fn checked_save_preserves_intervening_save() -> io::Result<()> {
        check_intervening_save(true)
    }

    #[cfg(windows)]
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

    #[cfg(windows)]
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

    #[cfg(windows)]
    #[test]
    fn cancelled_pickers_keep_the_previous_choice() -> io::Result<()> {
        let folder = DesktopFolder::new(&std::env::temp_dir());
        let previous = PathBuf::from("προηγούμενος");
        *folder.candidate.lock().unwrap() = Some(previous.clone());
        for action in ["folder_pick", "external_location_pick", "attachment_pick"] {
            assert_eq!(folder.picked(action, None)?, json!({}));
            assert_eq!(folder.candidate.lock().unwrap().as_ref(), Some(&previous));
        }
        let path = PathBuf::from("διαδρομή");
        assert_eq!(folder.picked("external_location_pick", Some(path.clone()))?, json!({"path":path}));
        assert_eq!(folder.candidate.lock().unwrap().as_ref(), Some(&previous));
        assert_eq!(folder.picked("folder_pick", Some(path.clone()))?, account(&path));
        assert_eq!(*folder.candidate.lock().unwrap(), Some(path));
        Ok(())
    }

    #[test]
    fn interrupted_pair_keeps_external_edits_and_completed_file() -> io::Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(root.join("files"))?;
        let source = "unknown:x\r\n? untouched\r\n";
        let updated = format!("{source}New item\n");
        fs::write(root.join("files/note"), [255, 0, 1])?;
        for file in ["inbox.txt", "todo.txt"] {
            fs::write(root.join(file), source)?;
        }
        let put = |file| list_request(&root, &json!({
            "method":"PUT","file":file,"body":updated,"etag":etag(source.as_bytes())
        }));
        assert_eq!(put("inbox.txt")?["status"], 204);
        fs::write(root.join("todo.txt"), "external\r\n")?;
        assert_eq!(put("todo.txt")?["status"], 412);
        assert_eq!(put("inbox.txt")?["status"], 412);
        assert_eq!(fs::read(root.join("inbox.txt"))?, updated.as_bytes());
        assert_eq!(fs::read(root.join("todo.txt"))?, b"external\r\n");
        assert_eq!(fs::read(root.join("files/note"))?, [255, 0, 1]);
        fs::remove_dir_all(root)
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
