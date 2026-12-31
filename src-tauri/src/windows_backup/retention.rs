// SPDX-License-Identifier: MIT
#[cfg(test)]
use super::boundary::step;
use super::{Settings, WindowsBackup, archive::*, manifest::*};
#[cfg(not(test))]
use crate::windows_primitives::StaApartment;
use crate::windows_primitives::wide;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Component, Path, PathBuf, Prefix};
use uuid::Uuid;
use windows::Win32::Foundation::{ERROR_HANDLE_EOF, HANDLE};
use windows::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_DIRECTORY,
    FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_LIST_DIRECTORY, FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_MODE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FileDispositionInfo, FileRenameInfo, FindClose, FindFirstStreamW,
    FindNextStreamW, FindStreamInfoStandard, GetDriveTypeW, GetFileInformationByHandle,
    SetFileInformationByHandle, WIN32_FIND_STREAM_DATA,
};
#[cfg(not(test))]
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree,
};
#[cfg(not(test))]
use windows::Win32::UI::Shell::{
    FOF_NO_CONNECTED_ELEMENTS, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOFX_EARLYFAILURE,
    FOFX_NOCOPYHOOKS, FOFX_RECYCLEONDELETE, FileOperation, IFileOperation, IShellItem,
    SHCreateItemFromParsingName, SHQUERYRBINFO, SHQueryRecycleBinW, SIGDN_FILESYSPATH,
};
use windows::core::PCWSTR;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct DirectoryIdentity {
    volume: u32,
    index: u64,
}

#[derive(Deserialize, Serialize)]
pub(super) struct OwnedBackup {
    pub(super) identity: DirectoryIdentity,
    pub(super) created_at: u64,
    pub(super) index_bytes: u64,
    pub(super) index_digest: String,
}

pub(super) fn retention_limit(value: Option<&Value>) -> io::Result<Option<u16>> {
    match value {
        Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_u64()
            .filter(|count| (1..=999).contains(count))
            .map(|count| Some(count as u16))
            .ok_or_else(|| io::Error::other("Choose a backup limit from 1 to 999, or Keep all.")),
        None => Err(io::Error::other("Choose how many backups to keep.")),
    }
}

pub(super) fn commit_full_backup(
    state: &WindowsBackup,
    all: &mut BTreeMap<PathBuf, Settings>,
    source: &Path,
    calendar: Option<&Value>,
) -> io::Result<()> {
    let settings = all.entry(source.to_path_buf()).or_default();
    settings.scope = Scope::Full;
    create_backup_with_calendar(source, settings, calendar)?;
    // Keep a committed owner record before even attempting to remove an older snapshot.
    state.save(all)?;
    let settings = all
        .get_mut(source)
        .expect("settings for the active collection");
    if settings.keep_backups.is_some() {
        prune_owned_backups(settings, recycle_backup);
        if let Err(error) = state.save(all) {
            eprintln!("Could not save backup cleanup status: {error}");
            all.get_mut(source)
                .expect("settings for the active collection")
                .retention_warning =
                Some("The backup was saved, but its cleanup status could not be saved.".into());
        }
    }
    Ok(())
}

pub(super) fn prune_owned_backups(
    settings: &mut Settings,
    mut recycle: impl FnMut(&Path, &str, &OwnedBackup) -> io::Result<()>,
) {
    let Some(limit) = settings
        .keep_backups
        .filter(|limit| (1..=999).contains(limit))
    else {
        return;
    };
    let Some(fresh) = settings
        .last_backup
        .as_ref()
        .map(|backup| backup.path.clone())
    else {
        return;
    };
    let Some(parent) = fresh.parent() else {
        return;
    };
    let Some(owner) = settings.backup_owner.as_deref() else {
        return;
    };
    // A snapshot that could not be recorded safely must never trigger deletion of an older copy.
    if folder_root(parent).ok().as_deref() != Some(parent)
        || !settings.owned_backups.get(&fresh).is_some_and(|owned| {
            directory_identity(&fresh).is_ok_and(|identity| identity == owned.identity)
        })
    {
        settings.retention_warning =
            Some("The backup was saved, but older backups were kept because ownership could not be verified.".into());
        return;
    }

    // The owner ledger was saved before pruning. Finish any interrupted
    // restoration before deciding which snapshots count at this destination.
    if let Some(warning) = recover_interrupted_retention(settings, Some(parent)) {
        settings.retention_warning = Some(warning);
        return;
    }
    settings.owned_backups.retain(|path, _| {
        path == &fresh
            || path.parent() != Some(parent)
            || !path_missing(path)
            || retention_stage(path).is_ok_and(|(_, staged)| !path_missing(&staged))
    });
    let mut older: Vec<_> = settings
        .owned_backups
        .iter()
        .filter(|(path, _)| path.parent() == Some(parent) && *path != &fresh)
        .map(|(path, owned)| (owned.created_at, path.clone()))
        .collect();
    older.sort();
    let excess = (older.len() + 1).saturating_sub(usize::from(limit));
    let mut kept = 0;
    for (_, path) in older.into_iter().take(excess) {
        let owned = &settings.owned_backups[&path];
        match verify_owned_backup(parent, &path, owner, owned)
            .and_then(|()| recycle(&path, owner, owned))
        {
            Ok(()) => {
                settings.owned_backups.remove(&path);
            }
            Err(error) => {
                kept += 1;
                eprintln!("Kept an older backup after cleanup check: {error}");
                if path_missing(&path) {
                    settings.retention_warning =
                        Some("The backup was saved, but cleanup could not finish.".into());
                    return;
                }
            }
        }
    }
    if kept > 0 {
        settings.retention_warning = Some(format!(
            "The backup was saved. {kept} older {} could not be verified or moved to the Recycle Bin and {} kept.",
            if kept == 1 { "backup" } else { "backups" },
            if kept == 1 { "was" } else { "were" },
        ));
    }
}

pub(super) fn path_missing(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == io::ErrorKind::NotFound)
}

fn open_directory(path: &Path, access: u32, sharing: FILE_SHARE_MODE) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access)
        .share_mode(sharing.0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path)
}

pub(super) fn directory_identity(path: &Path) -> io::Result<DirectoryIdentity> {
    let directory = open_directory(
        path,
        0,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
    )?;
    identity_from_handle(&directory)
}

fn identity_from_handle(directory: &File) -> io::Result<DirectoryIdentity> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(directory.as_raw_handle()), &mut info) }
        .map_err(io::Error::other)?;
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if crate::desktop_folder::is_link(&directory.metadata()?)
        || info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0
        || index == 0
    {
        return Err(io::Error::other(
            "The backup folder identity could not be verified.",
        ));
    }
    Ok(DirectoryIdentity {
        volume: info.dwVolumeSerialNumber,
        index,
    })
}

pub(super) fn verify_owned_backup(
    parent: &Path,
    path: &Path,
    owner: &str,
    owned: &OwnedBackup,
) -> io::Result<()> {
    let uncertain = || io::Error::other("The older backup cannot be verified for cleanup.");
    if path.parent() != Some(parent)
        || folder_root(parent)? != parent
        || folder_root(path)? != path
        || directory_identity(path)? != owned.identity
    {
        return Err(uncertain());
    }
    let index = safe_file(path, MANIFEST)?.ok_or_else(uncertain)?;
    if checked_metadata(&index)?.len() != owned.index_bytes
        || !file_entry(path, MANIFEST, None)?.is_some_and(|entry| {
            entry.bytes == owned.index_bytes && entry.sha256 == owned.index_digest
        })
    {
        return Err(uncertain());
    }
    let manifest = read_backup(path)?;
    let id = manifest.backup_id.as_deref().ok_or_else(uncertain)?;
    let canonical_id = Uuid::parse_str(id)
        .ok()
        .filter(|id| id.get_version_num() == 4);
    let name = format!("PlainDo-backup-{}-{id}", manifest.created_at);
    if canonical_id.is_none_or(|uuid| uuid.to_string() != id)
        || path.file_name().and_then(|part| part.to_str()) != Some(name.as_str())
        || manifest.backup_owner.as_deref() != Some(owner)
        || manifest.created_at != owned.created_at
        || manifest.scope != Scope::Full
        || manifest.recovery_point
    {
        return Err(uncertain());
    }
    verify_retention_tree(path, &manifest)?;
    if directory_identity(path)? != owned.identity {
        return Err(uncertain());
    }
    Ok(())
}

fn verify_retention_tree(root: &Path, manifest: &Manifest) -> io::Result<()> {
    let mut files = HashSet::from([MANIFEST.to_owned()]);
    let mut dirs = HashSet::from(["collection".to_owned()]);
    if manifest.calendar.is_some() {
        files.insert(LOCAL_CALENDAR.to_owned());
    }
    for entry in &manifest.entries {
        let name = format!("collection/{}", entry.path);
        for (index, _) in name.match_indices('/') {
            dirs.insert(name[..index].to_owned());
        }
        files.insert(name);
    }
    let unexpected =
        || io::Error::other("The older backup contains files or folders outside its manifest.");
    check_streams(root)?;
    let mut pending = vec![String::new()];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(root.join(&directory))? {
            let entry = entry?;
            let name = entry.file_name().into_string().map_err(|_| unexpected())?;
            let name = if directory.is_empty() {
                name
            } else {
                format!("{directory}/{name}")
            };
            let metadata = checked_metadata(&entry.path())?;
            if metadata.is_dir() && dirs.remove(&name) {
                pending.push(name);
            } else if !metadata.is_file() || !files.remove(&name) {
                return Err(unexpected());
            }
            check_streams(&entry.path())?;
        }
    }
    if !dirs.is_empty() || !files.is_empty() {
        return Err(unexpected());
    }
    Ok(())
}

pub(crate) fn check_streams(path: &Path) -> io::Result<()> {
    let wide = wide(path.as_os_str());
    let mut stream = WIN32_FIND_STREAM_DATA::default();
    let data = (&mut stream as *mut WIN32_FIND_STREAM_DATA).cast();
    let end = windows::core::HRESULT::from_components(1, 7, ERROR_HANDLE_EOF.0);
    let handle = match unsafe {
        FindFirstStreamW(PCWSTR(wide.as_ptr()), FindStreamInfoStandard, data, None)
    } {
        Ok(handle) => handle,
        Err(error) if error.code() == end => return Ok(()),
        Err(error) => return Err(io::Error::other(error)),
    };
    let name: Vec<_> = stream
        .cStreamName
        .into_iter()
        .take_while(|unit| *unit != 0)
        .collect();
    let next = unsafe { FindNextStreamW(handle, data) };
    unsafe { FindClose(handle) }.map_err(io::Error::other)?;
    if name != "::$DATA".encode_utf16().collect::<Vec<_>>()
        || !matches!(next, Err(error) if error.code() == end)
    {
        return Err(io::Error::other(
            "The file contains an extra data stream.",
        ));
    }
    Ok(())
}

pub(super) fn retention_stage(path: &Path) -> io::Result<(PathBuf, PathBuf)> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| io::Error::other("The backup folder name could not be verified."))?;
    validate_path(name)?;
    let guard = path.with_file_name(format!(".plaindo-retention-{name}"));
    let staged = guard.join(name);
    Ok((guard, staged))
}

fn protected_directory(path: &Path, access: u32) -> io::Result<File> {
    let handle = open_directory(
        path,
        access | FILE_LIST_DIRECTORY.0,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
    )?;
    if folder_root(path)? != path || directory_identity(path)? != identity_from_handle(&handle)? {
        return Err(io::Error::other("The backup folder identity changed."));
    }
    Ok(handle)
}

fn rename_owned_directory(
    source: &Path,
    destination: &Path,
    _protected_parent: &File,
    expected: DirectoryIdentity,
) -> io::Result<()> {
    let handle = protected_directory(source, DELETE.0)?;
    if identity_from_handle(&handle)? != expected {
        return Err(io::Error::other("The older backup identity changed."));
    }
    // Windows 10 requires a full path and a null RootDirectory. The zeroed
    // header also prevents replacing an occupied destination.
    let name: Vec<_> = destination.as_os_str().encode_wide().collect();
    let name_bytes = std::mem::size_of_val(name.as_slice());
    let bytes = (std::mem::offset_of!(FILE_RENAME_INFO, FileName) + name_bytes + 2)
        .max(std::mem::size_of::<FILE_RENAME_INFO>());
    let mut buffer = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // The aligned buffer contains the fixed header and the full UTF-16 name.
    unsafe {
        (*info).FileNameLength = name_bytes as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            std::ptr::addr_of_mut!((*info).FileName).cast::<u16>(),
            name.len(),
        );
        SetFileInformationByHandle(
            HANDLE(handle.as_raw_handle()),
            FileRenameInfo,
            info.cast(),
            bytes as u32,
        )
    }
    .map_err(io::Error::other)
}

fn remove_empty_retention_guard(guard: &File) {
    // Windows refuses to remove a nonempty directory. This only addresses the
    // exact staging container held open by the App, never anything inside it.
    let info = FILE_DISPOSITION_INFO { DeleteFile: 1 };
    let _ = unsafe {
        SetFileInformationByHandle(
            HANDLE(guard.as_raw_handle()),
            FileDispositionInfo,
            (&raw const info).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
}

pub(super) fn recover_interrupted_retention(
    settings: &Settings,
    destination: Option<&Path>,
) -> Option<String> {
    let owner = settings.backup_owner.as_deref()?;
    let mut warning = None;
    for (path, owned) in &settings.owned_backups {
        let Some(parent) = path.parent() else {
            continue;
        };
        if destination.is_none_or(|selected| selected == parent)
            && let Err(error) = recover_staged_backup(parent, path, owner, owned)
        {
            warning.get_or_insert_with(|| {
                format!("An older backup could not be returned to its original location. {error}")
            });
        }
    }
    warning
}

fn recover_staged_backup(
    parent: &Path,
    original: &Path,
    owner: &str,
    owned: &OwnedBackup,
) -> io::Result<()> {
    let (guard_path, staged) = retention_stage(original)?;
    if path_missing(&staged) {
        return Ok(());
    }
    let restore = || {
        let parent = protected_directory(parent, FILE_ADD_SUBDIRECTORY.0)?;
        let guard = protected_directory(&guard_path, DELETE.0)?;
        verify_owned_backup(&guard_path, &staged, owner, owned)?;
        rename_owned_directory(&staged, original, &parent, owned.identity)?;
        remove_empty_retention_guard(&guard);
        Ok::<(), io::Error>(())
    };
    restore().map_err(|error| {
        io::Error::other(format!("Staging folder {}: {error}", guard_path.display()))
    })
}

pub(super) fn recycle_backup(path: &Path, owner: &str, owned: &OwnedBackup) -> io::Result<()> {
    let parent_path = path
        .parent()
        .ok_or_else(|| io::Error::other("The backup folder has no parent."))?;
    let (guard_path, staged) = retention_stage(path)?;
    let (shell_path, _drive) = recycle_shell_path(&staged)?;
    #[cfg(not(test))]
    let mut bin = SHQUERYRBINFO {
        cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    #[cfg(not(test))]
    unsafe { SHQueryRecycleBinW(PCWSTR(_drive.as_ptr()), &mut bin) }.map_err(io::Error::other)?;

    let parent = protected_directory(parent_path, FILE_ADD_SUBDIRECTORY.0)?;
    fs::create_dir(&guard_path)?;
    #[cfg(test)]
    step()?;
    let guard = protected_directory(&guard_path, FILE_ADD_SUBDIRECTORY.0)?;
    // Windows refuses a rename into a folder held with DELETE access.
    // Reopen only the same empty guard for deletion after the move.
    let remove_guard = |guard: File| {
        let identity = identity_from_handle(&guard);
        drop(guard);
        if let Ok(expected) = identity
            && let Ok(handle) = protected_directory(&guard_path, DELETE.0)
            && identity_from_handle(&handle).is_ok_and(|id| id == expected)
        {
            remove_empty_retention_guard(&handle);
        }
    };
    if let Err(error) = rename_owned_directory(path, &staged, &guard, owned.identity) {
        remove_guard(guard);
        return Err(error);
    }

    #[cfg(test)]
    step()?;
    let result = verify_owned_backup(&guard_path, &staged, owner, owned)
        .and_then(|()| recycle_staged_backup(&staged, &shell_path, owned.identity));
    if let Err(error) = result {
        // A failed attempt can leave the verified snapshot in staging. Reopen
        // it by identity and restore it only if the original name is free.
        if let Err(restore_error) = rename_owned_directory(&staged, path, &parent, owned.identity) {
            return Err(io::Error::other(format!(
                "Staging folder {}: {error} (restore: {restore_error})",
                guard_path.display()
            )));
        }
        #[cfg(test)]
        step()?;
        remove_guard(guard);
        return Err(error);
    }
    remove_guard(guard);
    #[cfg(test)]
    step()?;
    Ok(())
}

fn recycle_shell_path(path: &Path) -> io::Result<(PathBuf, Vec<u16>)> {
    // Converting an extended path must never silently change its meaning.
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Err(io::Error::other(
            "The backup cannot be moved to the Recycle Bin.",
        ));
    };
    let drive = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => letter,
        _ => return Err(io::Error::other("The backup is not on a local drive.")),
    };
    let drive_root = format!("{}:\\", char::from(drive));
    let drive_wide = wide(drive_root.as_ref());
    const DRIVE_FIXED: u32 = 3;
    if unsafe { GetDriveTypeW(PCWSTR(drive_wide.as_ptr())) } != DRIVE_FIXED {
        return Err(io::Error::other(
            "The backup is not on a fixed local drive.",
        ));
    }
    if parts.next() != Some(Component::RootDir) {
        return Err(io::Error::other(
            "The backup path is not a rooted local path.",
        ));
    }
    let mut shell_path = PathBuf::from(drive_root);
    for part in parts {
        let Component::Normal(name) = part else {
            return Err(io::Error::other(
                "The backup path has an unsupported component.",
            ));
        };
        validate_path(name.to_str().ok_or_else(|| {
            io::Error::other("The backup path cannot be safely passed to the Recycle Bin.")
        })?)?;
        shell_path.push(name);
    }
    Ok((shell_path, drive_wide))
}

fn recycle_staged_backup(
    path: &Path,
    shell_path: &Path,
    expected: DirectoryIdentity,
) -> io::Result<()> {
    #[cfg(not(test))]
    let wide = wide(shell_path.as_os_str());
    let verify_path = |candidate: &Path| {
        if folder_root(candidate)? != path || directory_identity(candidate)? != expected {
            return Err(io::Error::other(
                "The Recycle Bin target identity could not be verified.",
            ));
        }
        Ok(())
    };
    let target = protected_directory(path, 0)?;
    verify_path(shell_path)?;
    #[cfg(not(test))]
    let _apartment = StaApartment::enter()?;
    #[cfg(not(test))]
    unsafe {
        let operation: IFileOperation =
            CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)
                .map_err(io::Error::other)?;
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).map_err(io::Error::other)?;
        let resolved = item
            .GetDisplayName(SIGDN_FILESYSPATH)
            .map_err(io::Error::other)?;
        let resolved_path = resolved.to_string();
        CoTaskMemFree(Some(resolved.0.cast()));
        verify_path(Path::new(&resolved_path.map_err(io::Error::other)?))?;
        operation
            .SetOperationFlags(
                FOFX_RECYCLEONDELETE
                    | FOF_NO_CONNECTED_ELEMENTS
                    | FOF_NOCONFIRMATION
                    | FOF_SILENT
                    | FOF_NOERRORUI
                    | FOFX_EARLYFAILURE
                    | FOFX_NOCOPYHOOKS,
            )
            .map_err(io::Error::other)?;
        operation
            .DeleteItem(&item, None)
            .map_err(io::Error::other)?;
        verify_path(shell_path)?;
        // The Shell must be able to rename the directory. Keep both enclosing
        // directories protected throughout this final handoff.
        drop(target);
        operation.PerformOperations().map_err(io::Error::other)?;
        if operation
            .GetAnyOperationsAborted()
            .map_err(io::Error::other)?
            .as_bool()
        {
            return Err(io::Error::other(
                "The Recycle Bin operation did not finish.",
            ));
        }
    }
    #[cfg(test)]
    {
        step()?;
        drop(target);
        move_new(path, &path.parent().unwrap().with_file_name("recycled"))?;
        step()?;
    }
    if !path_missing(path) {
        return Err(io::Error::other(
            "The older backup is still in the backup folder.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    use serde_json::json;
    #[test]
    fn retention_removes_only_verified_older_backups_created_for_the_same_collection()
    -> io::Result<()> {
        let fixture = Scratch::new(&std::env::temp_dir())?;
        let source = fixture.path.join("source");
        let other_source = fixture.path.join("other");
        let destination = fixture.path.join("backups");
        let recycled = fixture.path.join("recycled");
        for folder in [&source, &other_source, &destination, &recycled] {
            fs::create_dir(folder)?;
        }
        fs::write(source.join("inbox.txt"), b"collection A")?;
        fs::write(other_source.join("inbox.txt"), b"collection B")?;
        let mut settings = Settings {
            destination: Some(destination.clone()),
            ..Default::default()
        };
        let mut foreign_settings = Settings {
            destination: settings.destination.clone(),
            ..Default::default()
        };
        let mut export_settings = Settings {
            scope: Scope::Lists,
            destination: settings.destination.clone(),
            ..Default::default()
        };
        create_backup(&source, &mut settings)?;
        let older = settings.last_backup.as_ref().unwrap().path.clone();
        create_backup(&source, &mut settings)?;
        let with_unexpected_file = settings.last_backup.as_ref().unwrap().path.clone();
        fs::write(with_unexpected_file.join("collection/user.txt"), b"keep me")?;
        create_backup(&source, &mut settings)?;
        let with_extra_dir = settings.last_backup.as_ref().unwrap().path.clone();
        fs::create_dir(with_extra_dir.join("collection/user-folder"))?;
        create_backup(&source, &mut settings)?;
        let imported = settings.last_backup.as_ref().unwrap().path.clone();
        move_new(&imported, &fixture.path.join("app-created-original"))?;
        fs::create_dir(&imported)?;
        fs::create_dir(imported.join("collection"))?;
        fs::copy(
            fixture.path.join("app-created-original").join(MANIFEST),
            imported.join(MANIFEST),
        )?;
        fs::copy(
            fixture
                .path
                .join("app-created-original/collection/inbox.txt"),
            imported.join("collection/inbox.txt"),
        )?;
        create_backup(&other_source, &mut foreign_settings)?;
        let other = foreign_settings.last_backup.as_ref().unwrap().path.clone();
        create_backup(&source, &mut export_settings)?;
        let export = export_settings.last_backup.as_ref().unwrap().path.clone();
        write_backup(&source, &mut foreign_settings, None, true)?;
        let recovery = foreign_settings.last_backup.as_ref().unwrap().path.clone();
        create_backup(&source, &mut foreign_settings)?;
        let legacy = foreign_settings.last_backup.as_ref().unwrap().path.clone();
        let mut manifest = read_backup(&legacy)?;
        manifest.backup_owner = None;
        manifest.backup_id = None;
        fs::write(legacy.join(MANIFEST), serde_json::to_vec(&manifest)?)?;
        assert!(read_backup(&legacy).is_ok());
        assert!(settings.keep_backups.is_none());
        settings.keep_backups = retention_limit(Some(&json!(1)))?;
        assert!(
            older.exists(),
            "changing the setting does not remove a backup"
        );

        create_backup(&source, &mut settings)?;
        let fresh = settings.last_backup.as_ref().unwrap().path.clone();
        prune_owned_backups(&mut settings, |path, _, _| {
            move_new(path, &recycled.join(path.file_name().unwrap()))
        });
        assert!(!older.exists());
        assert!(recycled.join(older.file_name().unwrap()).is_dir());
        for kept in [
            &fresh,
            &with_unexpected_file,
            &with_extra_dir,
            &imported,
            &other,
            &export,
            &recovery,
            &legacy,
        ] {
            assert!(kept.is_dir(), "expected to keep {kept:?}");
        }
        assert_eq!(
            fs::read(with_unexpected_file.join("collection/user.txt"))?,
            b"keep me",
        );
        assert!(settings.retention_warning.is_some());
        assert!(!settings.owned_backups.contains_key(&older));
        assert!(read_backup(&fresh).is_ok());
        Ok(())
    }
}
