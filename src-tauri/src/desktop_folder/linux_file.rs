// SPDX-License-Identifier: MIT
use super::{collection_root, etag, status};
use rustix::fs::{Access, AtFlags, CWD, OFlags, RenameFlags, accessat, renameat_with};
use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;
use uuid::Uuid;

pub(super) fn check_collection(root: &Path) -> io::Result<()> {
    collection_root(root)?;
    open_plain_path(root, true)?;
    accessat(
        CWD,
        root,
        Access::READ_OK | Access::WRITE_OK | Access::EXEC_OK,
        AtFlags::empty(),
    )
    .map_err(|_| io::Error::other("Choose a folder you can read and write."))
}

pub(super) fn open_plain_path(path: &Path, directory: bool) -> io::Result<File> {
    let mut flags = OFlags::NOFOLLOW | OFlags::NONBLOCK;
    if directory {
        flags |= OFlags::DIRECTORY;
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(flags.bits() as i32)
        .open(path)?;
    if !directory && !file.metadata()?.is_file() {
        return Err(io::Error::other("Choose a regular file."));
    }
    Ok(file)
}

pub(super) fn write_error(path: &Path, error: &io::Error) -> io::Error {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    io::Error::new(error.kind(), format!("Could not write {name}. {error}"))
}

pub(super) fn check_replaceable(path: &Path) -> io::Result<()> {
    open_plain_path(path, false)?;
    accessat(CWD, path, Access::WRITE_OK, AtFlags::empty())
        .and_then(|_| {
            accessat(
                CWD,
                path.parent().unwrap(),
                Access::WRITE_OK | Access::EXEC_OK,
                AtFlags::empty(),
            )
        })
        .map_err(|error| write_error(path, &error.into()))
}

fn current(path: &Path) -> io::Result<String> {
    let mut bytes = Vec::new();
    open_plain_path(path, false)?.read_to_end(&mut bytes)?;
    Ok(etag(&bytes))
}

fn sync_parent(path: &Path) -> io::Result<()> {
    open_plain_path(path.parent().unwrap(), true)?.sync_all()
}

// After an exchange the temporary name belongs to the displaced version. Never
// clean it up on an error, even if the other writer won after the last read.
pub(super) fn replace_checked(temporary: &Path, path: &Path, expected: &str) -> io::Result<bool> {
    if let Err(error) = renameat_with(CWD, temporary, CWD, path, RenameFlags::EXCHANGE) {
        let _ = fs::remove_file(temporary);
        return Err(error.into());
    }
    sync_parent(path)?;
    if current(temporary).as_deref().ok() != Some(expected) {
        return Err(io::Error::other(format!(
            "Another program saved at the same time. Its version is in {}.",
            temporary.display()
        )));
    }
    fs::remove_file(temporary)?;
    sync_parent(path)?;
    Ok(true)
}

pub(super) fn publish_checked(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut File) -> io::Result<()>,
    check: impl FnOnce() -> io::Result<bool>,
    expected: Option<&str>,
) -> io::Result<bool> {
    let temporary = path.with_file_name(format!(".plaindo-write-{}", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temporary)?;
    let prepare = (|| {
        write(&mut file)?;
        if expected.is_some() {
            check_replaceable(path)?;
            file.set_permissions(fs::Permissions::from_mode(
                fs::symlink_metadata(path)?.mode() & 0o777,
            ))?;
        }
        file.sync_all()?;
        if !check()? {
            return Ok(false);
        }
        if let Some(expected) = expected {
            return Ok(current(path)? == expected);
        }
        Ok(true)
    })();
    drop(file);
    if !matches!(prepare, Ok(true)) {
        let _ = fs::remove_file(temporary);
        return prepare;
    }
    if let Some(expected) = expected {
        return replace_checked(&temporary, path, expected);
    }
    let flags = if replace {
        RenameFlags::empty()
    } else {
        RenameFlags::NOREPLACE
    };
    if let Err(error) = renameat_with(CWD, &temporary, CWD, path, flags) {
        let _ = fs::remove_file(temporary);
        return Err(error.into());
    }
    sync_parent(path)?;
    Ok(true)
}

const DELETION_PREFIX: &str = ".plaindo-delete-";

pub(super) fn valid_location_component(name: &str) -> bool {
    crate::desktop_collection::valid_location_component(name)
        && !name.strip_prefix(DELETION_PREFIX).is_some_and(|suffix| {
            suffix.len() == 64 && suffix.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        })
}

// A journal retry must find a displaced source even after a process restart.
// Include the original name in the mapping without exceeding NAME_MAX.
pub(super) fn deletion_path(path: &Path) -> std::path::PathBuf {
    use sha2::{Digest, Sha256};
    let name = path.file_name().unwrap().as_encoded_bytes();
    path.with_file_name(format!(
        "{DELETION_PREFIX}{}",
        crate::private_file::hex(&Sha256::digest(name))
    ))
}

pub(super) fn recover_deletion(path: &Path) -> io::Result<()> {
    let held = deletion_path(path);
    match fs::symlink_metadata(&held) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
        Ok(entry) if entry.is_file() => (),
        Ok(_) => return Err(io::Error::other("Invalid pending deletion.")),
    }
    renameat_with(CWD, &held, CWD, path, RenameFlags::NOREPLACE).map_err(|_| {
        io::Error::other(format!(
            "The file changed. A copy is in {}.",
            held.display()
        ))
    })?;
    sync_parent(path)
}

// Moving the original to its recovery name changes ctime even when no bytes changed.
fn same_after_rename(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.len() == b.len()
        && a.mode() == b.mode()
        && a.mtime() == b.mtime()
        && a.mtime_nsec() == b.mtime_nsec()
}

pub(super) fn same_version(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    same_after_rename(a, b) && a.ctime() == b.ctime() && a.ctime_nsec() == b.ctime_nsec()
}

// Linux has no delete-by-handle. Verify the file under a unique name, restoring
// it without overwriting a new arrival if the version or destination changed.
pub(super) fn delete_if(
    path: &Path,
    matches: impl FnOnce(&mut File) -> io::Result<bool>,
) -> io::Result<Value> {
    let held = deletion_path(path);
    let original = match open_plain_path(path, false) {
        Ok(file) => file.metadata()?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(status(404)),
        Err(e) => return Err(e),
    };
    check_replaceable(path)?;
    renameat_with(CWD, path, CWD, &held, RenameFlags::NOREPLACE)?;
    let result = (|| {
        let mut file = open_plain_path(&held, false)?;
        let before = file.metadata()?;
        Ok(same_after_rename(&original, &before)
            && matches(&mut file)?
            && same_version(&before, &fs::symlink_metadata(&held)?))
    })();
    if matches!(result, Ok(true)) {
        fs::remove_file(&held)?;
        sync_parent(path)?;
        return Ok(status(204));
    }
    recover_deletion(path)?;
    result.map(|_| status(412))
}
