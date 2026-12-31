// SPDX-License-Identifier: MIT
#[cfg(test)]
use super::boundary;
use super::{
    Settings,
    manifest::*,
    retention::{OwnedBackup, directory_identity},
};
use crate::private_file::{epoch_millis, hex};
use crate::windows_primitives::move_write_through;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(super) fn backup_history(destination: Option<&Path>) -> io::Result<Vec<Summary>> {
    let Some(destination) = destination else {
        return Ok(Vec::new());
    };
    let entries = match folder_root(destination).and_then(fs::read_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut history = Vec::new();
    for entry in entries {
        let entry = entry?;
        if !entry
            .file_name()
            .to_string_lossy()
            .starts_with("PlainDo-backup-")
        {
            continue;
        }
        let path = entry.path();
        if let Ok(manifest) = read_backup_manifest(&path) {
            if manifest.scope == Scope::Full {
                history.push(manifest.summary(path));
            }
        }
    }
    history.sort_by(|first, second| {
        second
            .created_at
            .cmp(&first.created_at)
            .then_with(|| first.path.cmp(&second.path))
    });
    Ok(history)
}

pub(super) fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    move_write_through(from, to, false).map_err(io::Error::other)
}

pub(super) fn checked_metadata(path: &Path) -> io::Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)?;
    if crate::desktop_folder::is_link(&metadata) {
        return Err(io::Error::other(
            "Backup and restore cannot follow linked locations.",
        ));
    }
    Ok(metadata)
}

pub(super) fn folder_root(path: &Path) -> io::Result<PathBuf> {
    if !path.is_absolute() {
        return Err(io::Error::other("Choose an absolute Windows folder."));
    }
    for ancestor in path.ancestors().filter(|ancestor| ancestor.has_root()) {
        if !checked_metadata(ancestor)?.is_dir() {
            return Err(io::Error::other("The selected folder is unavailable."));
        }
    }
    path.canonicalize()
}

pub(super) fn reject_overlap(first: &Path, second: &Path) -> io::Result<()> {
    let starts_with = |path: &Path, prefix: &Path| {
        let path: Vec<_> = path
            .components()
            .map(|part| part.as_os_str().to_string_lossy().to_uppercase())
            .collect();
        let prefix: Vec<_> = prefix
            .components()
            .map(|part| part.as_os_str().to_string_lossy().to_uppercase())
            .collect();
        path.starts_with(&prefix)
    };
    if starts_with(first, second) || starts_with(second, first) {
        return Err(io::Error::other(
            "Choose a separate folder outside the collection and backup.",
        ));
    }
    Ok(())
}

pub(super) fn collection_files(root: &Path, scope: Scope) -> io::Result<Vec<String>> {
    let mut files = Vec::new();
    if scope == Scope::Lists {
        for &name in LISTS {
            match checked_metadata(&root.join(name)) {
                Ok(metadata) if metadata.is_file() => files.push(name.to_owned()),
                Ok(_) => return Err(io::Error::other("A collection list is not a regular file.")),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    } else {
        let mut directories = vec![String::new()];
        while let Some(directory) = directories.pop() {
            for entry in fs::read_dir(root.join(&directory))? {
                let entry = entry?;
                let name = entry
                    .file_name()
                    .into_string()
                    .map_err(|_| io::Error::other("A collection filename is not valid Unicode."))?;
                let path = if directory.is_empty() {
                    name
                } else {
                    format!("{directory}/{name}")
                };
                validate_path(&path)?;
                let metadata = checked_metadata(&entry.path())?;
                if metadata.is_dir() {
                    directories.push(path);
                } else if metadata.is_file() {
                    files.push(path);
                } else {
                    return Err(io::Error::other(
                        "A collection item is not a file or folder.",
                    ));
                }
            }
        }
    }
    files.sort();
    Ok(files)
}

pub(super) fn safe_file(root: &Path, relative: &str) -> io::Result<Option<PathBuf>> {
    validate_path(relative)?;
    let mut path = root.to_path_buf();
    let mut components = relative.split('/').peekable();
    while let Some(part) = components.next() {
        path.push(part);
        match checked_metadata(&path) {
            Ok(metadata) if components.peek().is_none() && metadata.is_file() => {
                return Ok(Some(path));
            }
            Ok(metadata) if components.peek().is_some() && metadata.is_dir() => {}
            Ok(_) => {
                return Err(io::Error::other(
                    "A file conflicts with a folder in the destination.",
                ));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        }
    }
    Ok(None)
}

pub(super) fn file_entry(
    root: &Path,
    relative: &str,
    copy_to: Option<&Path>,
) -> io::Result<Option<Entry>> {
    let Some(path) = safe_file(root, relative)? else {
        return Ok(None);
    };
    let mut file = File::open(path)?;
    let mut output = if let Some(target) = copy_to {
        let target = target.join(relative);
        fs::create_dir_all(target.parent().expect("staging directory"))?;
        Some(
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)?,
        )
    } else {
        None
    };
    let mut digest = Sha256::new();
    let mut bytes = 0;
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        let chunk = &buffer[..count];
        bytes += count as u64;
        digest.update(chunk);
        if let Some(output) = &mut output {
            output.write_all(chunk)?;
            #[cfg(test)]
            boundary::step()?;
        }
    }
    if let Some(output) = output {
        output.sync_all()?;
        #[cfg(test)]
        boundary::step()?;
    }
    Ok(Some(Entry {
        path: relative.to_owned(),
        bytes,
        sha256: hex(digest.finalize().as_slice()),
    }))
}

pub(super) struct Scratch {
    pub(super) path: PathBuf,
    pub(super) keep: bool,
}

impl Scratch {
    pub(super) fn new(parent: &Path) -> io::Result<Self> {
        let path = parent.join(format!(".plaindo-stage-{}", Uuid::new_v4()));
        fs::create_dir(&path)?;
        Ok(Self { path, keep: false })
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        #[cfg(test)]
        if std::thread::panicking() && boundary::stopped() {
            return;
        }
        if !self.keep {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

pub(super) fn create_backup(source: &Path, settings: &mut Settings) -> io::Result<()> {
    create_backup_with_calendar(source, settings, None)
}

pub(super) fn create_backup_with_calendar(
    source: &Path,
    settings: &mut Settings,
    calendar: Option<&Value>,
) -> io::Result<()> {
    write_backup(source, settings, calendar, false)
}

pub(super) fn write_backup(
    source: &Path,
    settings: &mut Settings,
    calendar: Option<&Value>,
    recovery_point: bool,
) -> io::Result<()> {
    let source = folder_root(source)?;
    let parent = folder_root(
        settings
            .destination
            .as_deref()
            .ok_or_else(|| io::Error::other("Choose a backup destination first."))?,
    )?;
    reject_overlap(&source, &parent)?;

    let scratch = Scratch::new(&parent)?;
    let staging = scratch.path.join("collection");
    fs::create_dir(&staging)?;
    let names = collection_files(&source, settings.scope)?;
    check_namespace(names.iter().map(String::as_str))?;
    let mut entries = Vec::new();
    for relative in &names {
        let copied = file_entry(&source, relative, Some(&staging))?
            .ok_or_else(|| io::Error::other("A collection file changed during backup."))?;
        entries.push(copied);
    }
    if (settings.scope == Scope::Full && !recovery_point && names.is_empty())
        || names != collection_files(&source, settings.scope)?
    {
        return Err(io::Error::other(
            "The collection changed during backup. Try again.",
        ));
    }
    for entry in &entries {
        if file_entry(&source, &entry.path, None)?.as_ref() != Some(entry) {
            return Err(io::Error::other(
                "A collection file changed during backup. Try again.",
            ));
        }
    }
    let calendar = calendar
        .map(|value| -> io::Result<Entry> {
            let bytes = serde_json::to_vec(value)?;
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(scratch.path.join(LOCAL_CALENDAR))?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            Ok(Entry {
                path: LOCAL_CALENDAR.into(),
                bytes: bytes.len() as u64,
                sha256: sha256(&bytes),
            })
        })
        .transpose()?;
    let backup_id = Uuid::new_v4().to_string();
    let owned = settings.scope == Scope::Full && !recovery_point;
    let backup_owner = owned.then(|| {
        settings
            .backup_owner
            .get_or_insert_with(|| Uuid::new_v4().to_string())
            .clone()
    });
    let manifest = Manifest {
        version: 1,
        scope: settings.scope,
        created_at: epoch_millis(),
        entries,
        calendar,
        recovery_point,
        backup_owner,
        backup_id: owned.then(|| backup_id.clone()),
    };
    let manifest_bytes = serde_json::to_vec(&manifest)?;
    let mut index = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(scratch.path.join(MANIFEST))?;
    index.write_all(&manifest_bytes)?;
    index.sync_all()?;
    drop(index);
    let destination = parent.join(format!(
        "PlainDo-{}-{}-{}",
        if manifest.scope == Scope::Full {
            "backup"
        } else {
            "export"
        },
        manifest.created_at,
        backup_id
    ));
    move_new(&scratch.path, &destination)?;
    if owned {
        settings.retention_warning = None;
        if let Ok(identity) = directory_identity(&destination) {
            settings.owned_backups.insert(
                destination.clone(),
                OwnedBackup {
                    identity,
                    created_at: manifest.created_at,
                    index_bytes: manifest_bytes.len() as u64,
                    index_digest: sha256(&manifest_bytes),
                },
            );
        }
    }
    settings.last_backup = Some(manifest.summary(destination));
    Ok(())
}

pub(super) fn read_backup_manifest(path: &Path) -> io::Result<Manifest> {
    let root = folder_root(path)?;
    let index = safe_file(&root, MANIFEST)?
        .ok_or_else(|| io::Error::other("No PlainDo backup was found in the selected folder."))?;
    super::manifest::parse(File::open(index)?)
}
pub(super) fn read_backup(path: &Path) -> io::Result<Manifest> {
    let root = folder_root(path)?;
    let manifest = read_backup_manifest(&root)?;
    let collection = folder_root(&root.join("collection"))?;
    for entry in &manifest.entries {
        if file_entry(&collection, &entry.path, None)?.as_ref() != Some(entry) {
            return Err(io::Error::other(
                "A file is missing from this backup or its contents changed.",
            ));
        }
    }
    if let Some(entry) = manifest.calendar.as_ref() {
        if file_entry(&root, LOCAL_CALENDAR, None)?.as_ref() != Some(entry) {
            return Err(io::Error::other(
                "The Local calendar backup is missing or damaged.",
            ));
        }
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    use serde_json::json;
    #[test]
    fn full_backup_history_keeps_versions_and_verifies_local_calendar() -> io::Result<()> {
        let fixture = Scratch::new(&std::env::temp_dir())?;
        let source = fixture.path.join("source");
        let destination = fixture.path.join("backups");
        fs::create_dir(&source)?;
        fs::create_dir(&destination)?;
        fs::write(source.join("done.txt"), b"x Earlier task\r\n")?;
        let mut settings = Settings {
            destination: Some(destination.clone()),
            ..Default::default()
        };
        assert!(settings.scope == Scope::Full);
        create_backup(&source, &mut settings)?;
        let first = settings.last_backup.take().unwrap();
        let calendar = json!({
            "format": 1, "revision": 0,
            "preferences": { "calendars": [], "defaultCalendar": null },
            "events": {}
        });
        fs::write(source.join("done.txt"), b"x Later task\r\n")?;
        create_backup_with_calendar(&source, &mut settings, Some(&calendar))?;
        let second = settings.last_backup.take().unwrap();
        let mut export = Settings {
            scope: Scope::Lists,
            destination: Some(destination.clone()),
            ..Default::default()
        };
        create_backup(&source, &mut export)?;

        let history = backup_history(Some(&destination))?;
        assert_eq!(history.len(), 2);
        assert!(
            history
                .windows(2)
                .all(|pair| pair[0].created_at >= pair[1].created_at)
        );
        assert!(
            history
                .iter()
                .any(|entry| entry.path == first.path && !entry.local_calendar)
        );
        assert!(
            history
                .iter()
                .any(|entry| entry.path == second.path && entry.local_calendar)
        );
        assert_eq!(
            fs::read(first.path.join("collection/done.txt"))?,
            b"x Earlier task\r\n"
        );
        assert!(read_backup(&second.path)?.calendar.is_some());
        fs::write(second.path.join(LOCAL_CALENDAR), b"damaged")?;
        assert!(read_backup(&second.path).is_err());
        Ok(())
    }
}
