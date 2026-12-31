// SPDX-License-Identifier: MIT
use super::{etag, is_link};
use crate::windows_primitives::move_write_through;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION, GENERIC_WRITE, WIN32_ERROR,
};
use windows::Win32::Storage::FileSystem::{
    DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

pub(super) fn open_plain_path(path: &Path, directory: bool) -> io::Result<File> {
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

/// Replacing a list needs write and delete access, and no other program that holds it open exclusively.
pub(super) fn check_replaceable(path: &Path) -> io::Result<()> {
    OpenOptions::new()
        .access_mode(GENERIC_WRITE.0 | DELETE.0)
        .open(path)
        .map(drop)
        .map_err(|error| write_error(path, &error))
}

/// Names the file and says what stopped the write, in words that the user can act on.
pub(super) fn write_error(path: &Path, error: &io::Error) -> io::Error {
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

pub(super) fn replace_checked(temporary: &Path, path: &Path, expected: &str) -> io::Result<bool> {
    // A rename can still win after validation. Keep the exact file we displaced.
    let backup = path.with_file_name(format!(
        "{}.conflict-{}",
        path.file_name().unwrap_or_default().to_string_lossy(),
        uuid::Uuid::new_v4()
    ));
    crate::windows_primitives::replace_with_backup(temporary, path, &backup)
        .map_err(|error| io::Error::from_raw_os_error((error.code().0 & 0xffff) as i32))?;
    // Do not discard an edit through a handle that stayed open across the rename.
    let mut displaced = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0 | FILE_SHARE_DELETE.0)
        .open(&backup)?;
    let mut bytes = Vec::new();
    io::Read::read_to_end(&mut displaced, &mut bytes)?;
    if etag(&bytes) != expected {
        return Err(io::Error::other(format!(
            "Another program saved at the same time. Its version is in {}.",
            backup.display()
        )));
    }
    fs::remove_file(backup)?;
    Ok(true)
}

pub(super) fn publish_checked(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut fs::File) -> io::Result<()>,
    check: impl FnOnce() -> io::Result<bool>,
    expected: Option<&str>,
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
        if let Some(expected) = expected {
            match fs::read(path) {
                Ok(bytes) if etag(&bytes) != expected => return Ok(false),
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
                Err(error) => return Err(error),
                Ok(_) => {}
            }
            return replace_checked(&temporary, path, expected);
        }
        move_write_through(&temporary, path, replace)
            .map_err(|error| io::Error::from_raw_os_error((error.code().0 & 0xffff) as i32))?;
        Ok(true)
    })();
    if !matches!(result, Ok(true)) {
        let _ = fs::remove_file(&temporary);
    }
    result
}
