// SPDX-License-Identifier: MIT
use super::{
    DesktopFolder, field, is_link, location, open, open_plain_path, publish, select, status,
    valid_location_component,
};
use crate::desktop_collection::attachment_version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
#[cfg(windows)]
use std::fs::OpenOptions;
use std::io::{self, Read};
#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use windows::Win32::Foundation::{GENERIC_READ, HANDLE};
#[cfg(windows)]
use windows::Win32::Storage::FileSystem::{
    DELETE, FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_SHARE_READ, FileDispositionInfo, SetFileInformationByHandle,
};

pub(super) fn attachment_request(
    folder: &DesktopFolder,
    saved: &Option<PathBuf>,
    action: &str,
    payload: &Value,
) -> io::Result<Value> {
    match action {
        "attachment_stage_path" => stage(folder, Path::new(field(payload, "source")?)),
        "attachment_discard" => {
            let staged = staged_path(folder, field(payload, "id")?)?;
            match fs::remove_file(staged) {
                Ok(()) => Ok(Value::Null),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Value::Null),
                Err(error) => Err(error),
            }
        }
        "attachment_finish_move" => {
            let root = select(saved, payload, "url")?;
            let from = field(payload, "from")?;
            let to = field(payload, "to")?;
            if from == to || (cfg!(windows) && from.eq_ignore_ascii_case(to))
                || !from.starts_with("files/")
                || !to.starts_with("files/")
            {
                return Err(io::Error::other(
                    "Choose two different paths inside files/.",
                ));
            }
            let staged = staged_path(folder, field(payload, "id")?)?;
            location(root, to, false)?;
            let expected = fingerprint(&staged)?;
            // Hold the destination and its parents until the original has been removed.
            let (mut destination, _directories, destination_path) = protected_attachment(root, to, false)?;
            #[cfg(target_os = "linux")]
            let verified = destination.metadata()?;
            if fingerprint_file(&mut destination)? != expected {
                return Err(io::Error::other(
                    "The destination file changed. The original was kept.",
                ));
            }
            let version = attachment_version(expected);
            let result = checked_attachment(root, from, Some(&version), Some(&destination_path))?;
            if result != status(204) && result != status(404) {
                return Err(io::Error::other(
                    "The original file changed. Both copies were kept.",
                ));
            }
            // A retry can find the source already gone. Keep staging until the target is confirmed.
            #[cfg(target_os = "linux")]
            if !super::publication::same_version(&verified, &fs::symlink_metadata(&destination_path)?) {
                return Err(io::Error::other("The destination changed. The staged copy was kept."));
            }
            Ok(Value::Null)
        }
        "attachment_upload" | "attachment_copy" => {
            let root = select(saved, payload, "url")?;
            let relative = field(payload, "path")?;
            let upload = action == "attachment_upload";
            if upload && !relative.starts_with("files/") {
                return Err(io::Error::other("Choose a destination inside files/."));
            }
            let path = location(root, relative, upload)?;
            if !upload {
                check_move_streams(&path)?;
                return stage(folder, &path);
            }
            let staged = staged_path(folder, field(payload, "id")?)?;
            let mut input = fs::File::open(&staged)?;
            let result = publish(
                &path,
                false,
                |file| {
                    io::copy(&mut input, file)?;
                    #[cfg(target_os = "linux")]
                    if let Some(from) = payload["from"].as_str() {
                        copy_move_permissions(root, from, &staged, file, payload["recovering"] == true)?;
                    }
                    Ok(())
                },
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
            let root = select(saved, payload, "url")?;
            let expected = if action == "attachment_delete" {
                Some(field(payload, "etag")?)
            } else {
                None
            };
            attachment_file(root, field(payload, "path")?, expected)
        }
        "attachment_same_file" => {
            let root = select(saved, payload, "url")?;
            let resolve = |key| fs::canonicalize(location(root, field(payload, key)?, false)?);
            Ok(json!(resolve("from")? == resolve("path")?))
        }
        "attachment_read" => {
            let path = if payload["id"].is_string() {
                staged_path(folder, field(payload, "id")?)?
            } else {
                let root = select(saved, payload, "url")?;
                location(root, field(payload, "path")?, false)?
            };
            read_part(&path, payload["offset"].as_u64().unwrap_or(0))
        }
        "attachment_list" | "attachment_exists" | "attachment_access" => {
            let root = select(saved, payload, "url")?;
            let relative = field(payload, "path")?;
            let path = location(root, relative, false)?;
            match action {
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
        _ => Err(io::Error::other("This attachment operation is unavailable.")),
    }
}

fn staged_path(folder: &DesktopFolder, id: &str) -> io::Result<PathBuf> {
    let id = uuid::Uuid::parse_str(id).map_err(io::Error::other)?;
    Ok(folder
        .preference
        .with_file_name("staged-files")
        .join(id.to_string()))
}

pub(super) fn stage(folder: &DesktopFolder, path: &Path) -> io::Result<Value> {
    let name = path
        .file_name()
        .filter(|_| path.is_file())
        .ok_or_else(|| io::Error::other("Choose a file."))?;
    let id = uuid::Uuid::new_v4().to_string();
    let destination = staged_path(folder, &id)?;
    fs::create_dir_all(destination.parent().expect("staging directory"))?;
    #[cfg(target_os = "linux")]
    if name.to_str().is_none() {
        return Err(io::Error::other("Choose a file with a UTF-8 name."));
    }
    #[cfg(windows)]
    let mut input = fs::File::open(path)?;
    #[cfg(target_os = "linux")]
    let mut input = open_plain_path(path, false)?;
    publish(
        &destination,
        false,
        |file| io::copy(&mut input, file).map(|_| ()),
        || Ok(true),
    )?;
    Ok(json!({ "file": { "id": id, "name": name.to_string_lossy() } }))
}

/// Saves a download under a known ID, replacing an earlier attempt. Returns false when it is larger than the limit.
#[cfg(windows)]
pub(crate) fn stage_reader(
    folder: &DesktopFolder,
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
            #[cfg(test)]
            tests::AFTER_HASH.with(|hook| {
                if let Some(run) = hook.borrow_mut().as_mut() {
                    run();
                }
            });
            return Ok(hash.finalize().into());
        }
        hash.update(&bytes[..read]);
    }
}

#[cfg(windows)]
fn check_move_streams(path: &Path) -> io::Result<()> {
    crate::windows_backup::check_streams(path).map_err(|error| {
        io::Error::other(format!("Cannot safely copy all file data. The original was kept. {error}"))
    })
}

#[cfg(target_os = "linux")]
fn move_mode(source: &File, target: &fs::Metadata) -> io::Result<u32> {
    use std::os::unix::fs::MetadataExt;
    let source = source.metadata()?;
    let mode = source.mode() & 0o777;
    if source.uid() != target.uid() || (mode & 0o070 != 0 && source.gid() != target.gid()) {
        return Err(io::Error::other("Cannot keep the original file permissions. The original was kept."));
    }
    Ok(mode)
}

#[cfg(target_os = "linux")]
fn copy_move_permissions(root: &Path, from: &str, staged: &Path, output: &File, recovering: bool) -> io::Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let (mut original, _parents, _) = match protected_attachment(root, from, false) {
        Err(e) if recovering && e.kind() == io::ErrorKind::NotFound => return Ok(()),
        result => result?,
    };
    let target = output.metadata()?;
    let mode = move_mode(&original, &target)?;
    // Only grant access to the verified bytes, before publishing the new file without replacement.
    if mode != target.mode() & 0o777 {
        if fingerprint_file(&mut original)? != fingerprint(staged)? {
            return Err(io::Error::other("The original file changed. Both copies were kept."));
        }
        output.set_permissions(fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn check_move_streams(path: &Path) -> io::Result<()> {
    // A byte copy cannot preserve extended attributes belonging to the original.
    match rustix::fs::listxattr_query(path) {
        Ok(0) | Err(rustix::io::Errno::NOTSUP) => Ok(()),
        _ => Err(io::Error::other("Cannot safely copy all file data. The original was kept.")),
    }
}

fn protected_attachment(root: &Path, relative: &str, _delete: bool) -> io::Result<(File, Vec<File>, PathBuf)> {
    let mut parts = relative.split('/').peekable();
    if parts.next() != Some("files") || parts.peek().is_none() {
        return Err(io::Error::other("Choose a file inside files/."));
    }
    if !parts.clone().all(valid_location_component) {
        return Err(io::Error::other("Invalid file or folder name."));
    }

    let mut path = super::collection_root(root)?;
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
    #[cfg(target_os = "linux")]
    let file = open_plain_path(&path, false)?;
    #[cfg(windows)]
    let file = OpenOptions::new()
        .access_mode(GENERIC_READ.0 | if _delete { DELETE.0 } else { 0 })
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(&path)?;
    let metadata = file.metadata()?;
    if is_link(&metadata) || !metadata.is_file() {
        return Err(io::Error::other("Choose a regular file inside files/."));
    }
    Ok((file, directories, path))
}

pub(super) fn attachment_file(root: &Path, relative: &str, expected: Option<&str>) -> io::Result<Value> {
    checked_attachment(root, relative, expected, None)
}

fn checked_attachment(root: &Path, relative: &str, expected: Option<&str>, destination: Option<&Path>) -> io::Result<Value> {
    #[cfg(target_os = "linux")]
    if expected.is_some() && relative.starts_with("files/") {
        super::publication::recover_deletion(&location(root, relative, false)?)?;
    }
    let (mut file, directories, path) = match protected_attachment(root, relative, expected.is_some()) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(status(404)),
        result => result?,
    };
    let digest = fingerprint_file(&mut file)?;
    let version = attachment_version(digest);
    let Some(expected) = expected else {
        return Ok(json!({ "status": 200, "etag": version }));
    };
    if version != expected {
        return Ok(status(412));
    }
    if destination.is_some() {
        check_move_streams(&path)?;
    }
    #[cfg(target_os = "linux")]
    {
        // An open Linux handle cannot prevent renames. Check both versions again
        // after taking the original out of the public namespace.
        let result = super::publication::delete_if(&path, |held| {
            if fingerprint_file(held)? != digest {
                return Ok(false);
            }
            if let Some(target) = destination {
                use std::os::unix::fs::MetadataExt;
                let mut current = open_plain_path(target, false)?;
                let before = current.metadata()?;
                if move_mode(held, &before)? != before.mode() & 0o777 {
                    return Err(io::Error::other("File permissions differ. Both copies were kept."));
                }
                return Ok(fingerprint_file(&mut current)? == digest
                    && super::publication::same_version(&before, &fs::symlink_metadata(target)?));
            }
            Ok(true)
        });
        drop(directories);
        result
    }
    #[cfg(windows)]
    {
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
    }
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
        let Ok(name) = entry.file_name().into_string() else { continue };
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

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    thread_local! {
        pub(super) static AFTER_HASH: std::cell::RefCell<Option<Box<dyn FnMut()>>> =
            const { std::cell::RefCell::new(None) };
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn move_rechecks_both_paths_after_copy() -> io::Result<()> {
        for (edit, at, remove) in [
            ("a.bin", 3, false), ("b.bin", 3, false), ("b.bin", 3, true),
            ("b.bin", 5, false), ("b.bin", 5, true), ("b.bin", 2, true), ("same-size", 5, false),
        ] {
            let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
            fs::create_dir_all(root.join("files"))?;
            let folder = DesktopFolder::new(&root);
            let original = root.join("files/a.bin");
            let destination = root.join("files/b.bin");
            let edited = root.join("files").join(if edit == "same-size" { "b.bin" } else { edit });
            fs::write(&original,b"old")?;
            fs::write(&destination,b"old")?;
            let id = stage(&folder, &original)?["file"]["id"].clone();
            if at == 2 {
                fs::remove_file(&original)?; // Retry after a successful deletion.
            }
            let mut count = 0;
            let path = edited.clone();
            AFTER_HASH.with(|hook| hook.replace(Some(Box::new(move || {
                count += 1;
                if count == at {
                    if remove { fs::remove_file(&path).unwrap(); }
                    else if edit == "same-size" {
                        let file = File::options().write(true).open(&path).unwrap();
                        let modified = file.metadata().unwrap().modified().unwrap();
                        std::thread::sleep(std::time::Duration::from_millis(10));
                        fs::write(&path, b"new").unwrap();
                        file.set_modified(modified).unwrap();
                    } else if at == 5 {
                        let incoming = path.with_extension("incoming");
                        fs::write(&incoming, b"external edit").unwrap();
                        fs::rename(incoming, &path).unwrap();
                    } else { fs::write(&path,b"external edit").unwrap(); }
                }
            }))));
            let result = attachment_request(&folder,&Some(root.clone()),"attachment_finish_move",
                &json!({"url":root, "from":"files/a.bin", "to":"files/b.bin", "id":id}));
            AFTER_HASH.with(|hook| hook.take());
            assert!(result.is_err(), "edit of {edit} at hash {at}, remove={remove}");
            assert_eq!(fs::read(staged_path(&folder, id.as_str().unwrap())?)?, b"old");
            if remove {
                assert!(!destination.exists());
            } else if edit == "same-size" {
                assert_eq!(fs::read(edited)?, b"new");
            } else {
                assert_eq!(fs::read(edited)?,b"external edit");
                assert!(destination.exists());
            }
            assert_eq!(original.exists(), at != 2);
            fs::remove_dir_all(root)?;
        }
        Ok(())
    }

    #[test]
    fn listing_keeps_user_files_named_like_pending_deletions() -> io::Result<()> {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let files = root.join("files");
        fs::create_dir_all(&files)?;
        fs::write(files.join(".plaindo-delete-notes"), b"mine")?;
        #[cfg(target_os = "linux")]
        {
            let held = super::super::publication::deletion_path(&files.join("a.bin"));
            fs::write(&held, b"pending")?;
            let relative = held.strip_prefix(&root).unwrap().to_str().unwrap();
            assert!(location(&root, relative, false).is_err());
        }
        let list = list_directory(&root, "files", &files)?;
        assert_eq!(list["entries"], json!([{"path":"files/.plaindo-delete-notes", "directory":false}]));
        fs::remove_dir_all(root)
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn move_preserves_permissions_but_import_and_staging_remain_private() -> io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::create_dir(root.join("files"))?;
        let folder = DesktopFolder::new(root);
        let request = |action, payload| attachment_request(&folder, &Some(root.to_owned()), action, &payload);
        let original = root.join("files/a.bin");
        fs::write(&original, b"original")?;
        fs::set_permissions(&original, fs::Permissions::from_mode(0o640))?;
        let id = request("attachment_copy", json!({"url":root, "path":"files/a.bin"}))?["file"]["id"].clone();
        let mode = |path| fs::metadata(path).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode(staged_path(&folder, id.as_str().unwrap())?), 0o600);
        request("attachment_upload", json!({"url":root, "id":id, "path":"files/import.bin"}))?;
        let upload = |path| request("attachment_upload",
            json!({"url":root, "id":id, "path":path, "from":"files/a.bin"}));
        assert_eq!(upload("files/import.bin")?["result"], "collision");
        assert_eq!(upload("files/b.bin")?["result"], "saved");
        let finish = |to| request("attachment_finish_move",
            json!({"url":root, "from":"files/a.bin", "to":to, "id":id}));
        assert!(finish("files/import.bin").is_err());
        assert!(original.exists());
        finish("files/b.bin")?;
        assert_eq!(mode(root.join("files/b.bin")), 0o640);
        assert_eq!(mode(root.join("files/import.bin")), 0o600);
        assert!(!original.exists());
        Ok(())
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn staging_rejects_links_and_keeps_external_files_on_collision() -> io::Result<()> {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir_all(root.join("files"))?;
        let folder = DesktopFolder::new(&root);
        let source = root.join("εικόνα.bin");
        fs::write(&source,b"external")?;
        std::os::unix::fs::symlink(&source,root.join("files/link"))?;
        assert!(stage(&folder,&root.join("files/link")).is_err());
        assert!(attachment_file(&root,"files/link",None).is_err());
        let id = stage(&folder,&source)?["file"]["id"].clone();
        let request = |root:&Path| attachment_request(&folder,&Some(root.to_owned()),"attachment_upload",
            &json!({"url":source.parent().unwrap(),"id":id,"path":"files/image.bin"}));
        assert!(request(&root.join("different")).is_err());
        assert_eq!(request(&root)?["result"],"saved");
        assert_eq!(request(&root)?["result"],"collision");
        assert_eq!(fs::read(&source)?,b"external");
        fs::remove_dir_all(root)
    }

    #[cfg(windows)]
    #[test]
    fn finish_move_protects_the_verified_original() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-test-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("files"))?;
        let folder = DesktopFolder::new(&root);
        let original = root.join("files/a.bin");
        let replacement = root.join("edited.bin");
        fs::write(&original, b"old")?;
        fs::write(root.join("files/b.bin"), b"old")?;
        fs::write(&replacement, b"edit")?;
        let staged = stage(&folder, &original)?;
        let destination = root.join("files/b.bin");
        let hashes = std::rc::Rc::new(std::cell::Cell::new(0));
        let count = hashes.clone();
        AFTER_HASH.with(|hook| hook.replace(Some(Box::new(move || {
            count.set(count.get() + 1);
            // Staged file, destination, then original.
            if count.get() == 3 {
                let error = fs::rename(&replacement, &destination).unwrap_err();
                assert!(matches!(error.raw_os_error(), Some(5 | 32)));
                assert!(fs::write(&destination, b"edit").is_err());
                let error = fs::rename(&replacement, &original).unwrap_err();
                assert!(matches!(error.raw_os_error(), Some(5 | 32)));
            }
        }))));
        attachment_request(&folder, &Some(root.clone()), "attachment_finish_move",
            &json!({ "from": "files/a.bin", "to": "files/b.bin",
                "id": staged["file"]["id"], "url": root }))?;
        AFTER_HASH.with(|hook| hook.take());
        assert_eq!(hashes.get(), 3);
        assert!(!root.join("files/a.bin").exists());
        assert_eq!(fs::read(root.join("edited.bin"))?, b"edit");
        assert_eq!(fs::read(root.join("files/b.bin"))?, b"old");
        fs::remove_dir_all(root)
    }

    #[cfg(windows)]
    #[test]
    fn move_keeps_named_streams_on_the_original() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-attachment-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("files"))?;
        let folder = DesktopFolder::new(&root);
        let original = root.join("files/σχέδιο.bin");
        let stream = root.join("files/σχέδιο.bin:note");
        fs::write(&original, b"original")?;
        let staged = stage(&folder, &original)?;
        fs::write(root.join("files/new.bin"), b"original")?;
        fs::write(&stream, b"extra")?;
        for action in ["attachment_copy", "attachment_finish_move"] {
            let result = attachment_request(&folder, &Some(root.clone()), action,
                &json!({ "path": "files/σχέδιο.bin", "from": "files/σχέδιο.bin", "to": "files/new.bin",
                    "id": staged["file"]["id"], "url": root }));
            assert!(result.unwrap_err().to_string().contains("original was kept"));
            assert_eq!(fs::read(&original)?, b"original");
            assert_eq!(fs::read(&stream)?, b"extra");
        }
        fs::remove_dir_all(root)
    }

    #[test]
    fn attachment_identity_distinguishes_expansions_and_protects_aliases() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-attachment-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("files"))?;
        let folder = DesktopFolder::new(&root);
        let same = |from: &str, path: &str| attachment_request(
            &folder, &Some(root.clone()), "attachment_same_file",
            &json!({ "url": root, "from": from, "path": path }),
        );
        let own = "files/Straße.txt";
        let archived = "files/Strasse.txt";
        let shared = "files/τέλος.txt";
        fs::write(root.join(own), b"own")?;
        fs::write(root.join(archived), b"archive")?;
        fs::write(root.join(shared), b"shared")?;
        assert_eq!(same(own, archived)?, false);
        if root.join("files/ΤΈΛΟΣ.txt").exists() {
            assert_eq!(same(shared, "files/ΤΈΛΟΣ.txt")?, true);
        }
        let version = attachment_file(&root, own, None)?;
        assert_eq!(attachment_file(&root, own, version["etag"].as_str())?, status(204));
        assert!(!root.join(own).exists());
        assert_eq!(fs::read(root.join(archived))?, b"archive");
        assert_eq!(fs::read(root.join(shared))?, b"shared");
        fs::remove_dir_all(root)
    }

    #[test]
    fn attachment_identity_uses_the_resolved_name() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-attachment-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("files"))?;
        fs::write(root.join("files/Plan.pdf"), b"same")?;
        fs::write(root.join("files/Other.pdf"), b"same")?;
        let folder = DesktopFolder::new(&root);
        let same = |path: &str| attachment_request(
            &folder, &Some(root.clone()), "attachment_same_file",
            &json!({ "url": root, "from": "files/Plan.pdf", "path": path }),
        );
        if root.join("files/plan.pdf").exists() {
            assert_eq!(same("files/plan.pdf")?, true);
        }
        assert_eq!(same("files/Other.pdf")?, false);
        assert!(same("files/missing.pdf").is_err());
        fs::remove_dir_all(root)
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
        assert_eq!(etag, "\"sha256-06eb7d6a69ee19e5fbdf749018d3d2abfa04bcbd1365db312eb86dc7169389b8\"");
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
}
