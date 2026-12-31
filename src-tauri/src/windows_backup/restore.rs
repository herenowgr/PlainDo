// SPDX-License-Identifier: MIT
#[cfg(test)]
use super::boundary;
use super::{Settings, DesktopFolder, archive::*, atomic_write, manifest::*};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs, io,
    path::{Path, PathBuf},
};
#[cfg(not(test))]
use tauri::Manager;
use uuid::Uuid;

pub(super) struct Plan {
    pub(super) token: Uuid,
    pub(super) backup: PathBuf,
    pub(super) destination: PathBuf,
    pub(super) entries: Vec<Entry>,
    current: Vec<Option<Entry>>,
    pub(super) existing: bool,
    pub(super) overwrite: Vec<String>,
    pub(super) add: Vec<String>,
}

pub(super) fn recovery_backup(
    backup: &Path,
    source: &Path,
    calendar: Option<&Value>,
) -> io::Result<()> {
    let destination = backup.parent().ok_or_else(|| {
        io::Error::other("Choose a backup inside a folder where a recovery copy can be saved.")
    })?;
    let mut settings = Settings {
        destination: Some(destination.to_path_buf()),
        ..Default::default()
    };
    write_backup(source, &mut settings, calendar, true)
}

pub(super) fn valid_local_calendar(calendar: &Value) -> bool {
    calendar["format"] == 1
        && calendar["preferences"]["calendars"].is_array()
        && calendar["events"].as_object().is_some_and(|events| {
            events
                .values()
                .all(|event| event["etag"].is_string() && event["data"].is_string())
        })
}

pub(super) fn restore_local_calendar(
    #[cfg(not(test))] app: &tauri::AppHandle,
    #[cfg(test)] app: &boundary::App,
    backup: &Path,
    selected_digest: Option<&str>,
) -> io::Result<()> {
    let manifest = read_backup(backup)?;
    let entry = manifest
        .calendar
        .ok_or_else(|| io::Error::other("This backup has no Local calendar."))?;
    let root = folder_root(backup)?;
    let file = safe_file(&root, &entry.path)?
        .ok_or_else(|| io::Error::other("The Local calendar could not be found in this backup."))?;
    let bytes = fs::read(file)?;
    let hash = sha256(&bytes);
    if bytes.len() as u64 != entry.bytes
        || hash != entry.sha256
        || Some(hash.as_str()) != selected_digest
    {
        return Err(io::Error::other(
            "The Local calendar backup changed. Choose it again.",
        ));
    }
    let mut next: Value = serde_json::from_slice(&bytes)?;
    if !valid_local_calendar(&next) {
        return Err(io::Error::other("The Local calendar backup is invalid."));
    }
    let state = app.state::<crate::NativeJournal>();
    let journal = &state.local_calendar;
    let current = journal.read()?;
    if let Some(calendar) = current.as_ref() {
        if calendar["preferences"] == next["preferences"]
            && calendar["events"] == next["events"]
            && calendar.get("installation") == next.get("installation")
        {
            return Ok(());
        }
        let source = app.state::<DesktopFolder>().saved()?.ok_or_else(|| {
            io::Error::other(
                "Open a collection to save a recovery copy before replacing the Local calendar.",
            )
        })?;
        recovery_backup(backup, &source, Some(calendar))?;
    }
    let expected = current
        .as_ref()
        .and_then(|calendar| calendar["revision"].as_u64());
    let revision = expected
        .map_or(Some(0), |revision| revision.checked_add(1))
        .ok_or_else(|| io::Error::other("The Local calendar revision is out of range."))?;
    next["revision"] = json!(revision);
    #[cfg(test)]
    boundary::before_commit();
    if journal.commit(expected, next)?["saved"] != true {
        return Err(io::Error::other(
            "The Local calendar changed. Review the backup and try again.",
        ));
    }
    Ok(())
}

pub(super) fn plan_restore(backup: &Path, destination: &Path, existing: bool) -> io::Result<Plan> {
    let destination = folder_root(destination)?;
    reject_overlap(backup, &destination)?;
    if !existing && fs::read_dir(&destination)?.next().is_some() {
        return Err(io::Error::other(
            "Choose an empty folder for a new collection.",
        ));
    }
    let entries = read_backup(backup)?.entries;
    let current = entries
        .iter()
        .map(|entry| file_entry(&destination, &entry.path, None))
        .collect::<io::Result<Vec<_>>>()?;
    let mut overwrite = Vec::new();
    let mut add = Vec::new();
    for (entry, present) in entries.iter().zip(&current) {
        match present {
            None => add.push(entry.path.clone()),
            Some(present) if present != entry => overwrite.push(entry.path.clone()),
            Some(_) => {}
        }
    }
    Ok(Plan {
        token: Uuid::new_v4(),
        backup: backup.to_path_buf(),
        destination,
        entries,
        current,
        existing,
        overwrite,
        add,
    })
}

#[derive(Deserialize, Serialize)]
pub(super) struct PendingRestore {
    scratch: PathBuf,
    pub(super) destination: PathBuf,
    changes: Vec<(Entry, Option<Entry>)>,
    pub(super) complete: bool,
}

fn save_restore(path: &Path, pending: &PendingRestore) -> io::Result<()> {
    fs::create_dir_all(path.parent().expect("private restore directory"))?;
    atomic_write(path, &serde_json::to_vec(pending)?, true)
}

pub(super) fn recover_restore(path: &Path) -> io::Result<()> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut pending: PendingRestore = serde_json::from_slice(&bytes)?;
    let parent = pending.destination.parent();
    if parent != pending.scratch.parent()
        || !pending
            .scratch
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.strip_prefix(".plaindo-stage-")
                    .is_some_and(|id| Uuid::parse_str(id).is_ok())
            })
    {
        return Err(io::Error::other(
            "The pending restore location is unavailable.",
        ));
    }

    if !pending.complete {
        rollback_restore(&pending).map_err(|error| {
            io::Error::other(format!(
                "The previous restore still needs recovery. Original files are kept in {}. {error}",
                pending.scratch.display(),
            ))
        })?;
        pending.complete = true;
        save_restore(path, &pending)?;
        #[cfg(test)]
        boundary::step()?;
    }
    match folder_root(&pending.scratch) {
        Ok(scratch) => fs::remove_dir_all(scratch)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    #[cfg(test)]
    boundary::step()?;
    fs::remove_file(path)
}

fn rollback_restore(pending: &PendingRestore) -> io::Result<()> {
    let root = folder_root(&pending.destination)?;
    let scratch = folder_root(&pending.scratch)?;
    let originals = scratch.join("original");
    let staged = scratch.join("new");
    for (after, before) in pending.changes.iter().rev() {
        let original = file_entry(&originals, &after.path, None)?;
        // Both moves are still pending. Leave external changes alone.
        if original.is_none() && safe_file(&staged, &after.path)?.is_some() {
            continue;
        }
        let current = file_entry(&root, &after.path, None)?;
        let target = root.join(&after.path);
        match (before, original) {
            (Some(_), Some(_))
                if current.is_none() && safe_file(&staged, &after.path)?.is_some() =>
            {
                // The replacement never landed. Return even a late edit to its owner.
                move_new(&originals.join(&after.path), &target)?;
                #[cfg(test)]
                boundary::step()?;
            }
            (Some(before), Some(original)) if original == *before => {
                if current.as_ref() == Some(after) {
                    fs::remove_file(&target)?;
                    #[cfg(test)]
                    boundary::step()?;
                    move_new(&originals.join(&after.path), &target)?;
                    #[cfg(test)]
                    boundary::step()?;
                } else if current.is_none() {
                    move_new(&originals.join(&after.path), &target)?;
                    #[cfg(test)]
                    boundary::step()?;
                } else if current.as_ref() != Some(before) {
                    return Err(io::Error::other(
                        "A destination file was edited outside PlainDo.",
                    ));
                }
            }
            (Some(before), None) if current.as_ref() == Some(before) => {}
            (None, None) => {
                if current.as_ref() == Some(after) {
                    fs::remove_file(&target)?;
                    #[cfg(test)]
                    boundary::step()?;
                } else if current.is_some() {
                    return Err(io::Error::other(
                        "A restored file was edited outside PlainDo.",
                    ));
                }
            }
            _ => return Err(io::Error::other("An original file could not be verified.")),
        }
    }
    Ok(())
}

pub(super) fn restore(plan: &Plan, journal: &Path) -> io::Result<()> {
    let refreshed = plan_restore(&plan.backup, &plan.destination, plan.existing)?;
    if refreshed.entries != plan.entries || refreshed.current != plan.current {
        return Err(io::Error::other(
            "The backup or destination changed. Review the restore again.",
        ));
    }
    let parent = plan
        .destination
        .parent()
        .ok_or_else(|| io::Error::other("Choose a collection folder below the drive root."))?;
    let mut scratch = Scratch::new(parent)?;
    let staged = scratch.path.join("new");
    let rollback = scratch.path.join("original");
    let collection = folder_root(&plan.backup.join("collection"))?;
    for (entry, present) in plan.entries.iter().zip(&plan.current) {
        if Some(entry) == present.as_ref() {
            continue;
        }
        if file_entry(&collection, &entry.path, Some(&staged))?.as_ref() != Some(entry) {
            return Err(io::Error::other(
                "The backup changed while staging the restore.",
            ));
        }
    }
    let mut pending = PendingRestore {
        scratch: scratch.path.clone(),
        destination: plan.destination.clone(),
        changes: plan
            .entries
            .iter()
            .cloned()
            .zip(plan.current.iter().cloned())
            .filter(|(after, before)| Some(after) != before.as_ref())
            .collect(),
        complete: false,
    };
    save_restore(journal, &pending)?;
    scratch.keep = true;
    #[cfg(test)]
    boundary::step()?;
    let result = (|| -> io::Result<()> {
        for (entry, present) in &pending.changes {
            if file_entry(&plan.destination, &entry.path, None)? != *present {
                return Err(io::Error::other(
                    "A destination file changed. Review the restore again.",
                ));
            }
            let target = plan.destination.join(&entry.path);
            #[cfg(test)]
            boundary::after_destination_check(&target)?;
            let staged_path = staged.join(&entry.path);
            if present.is_some() {
                let saved = rollback.join(&entry.path);
                fs::create_dir_all(saved.parent().expect("rollback directory"))?;
                move_new(&target, &saved)?;
                super::retention::check_streams(&saved).map_err(|error| {
                    io::Error::other(format!(
                        "Cannot safely back up all file streams for {}. Restore to a new folder instead. {error}",
                        entry.path
                    ))
                })?;
                if file_entry(&rollback, &entry.path, None)? != *present {
                    return Err(io::Error::other(
                        "A destination file changed. Review the restore again.",
                    ));
                }
                #[cfg(test)]
                boundary::step()?;
            } else {
                let mut missing = Vec::new();
                for directory in target
                    .ancestors()
                    .skip(1)
                    .take_while(|path| *path != plan.destination)
                {
                    if directory.exists() {
                        break;
                    }
                    missing.push(directory.to_path_buf());
                }
                for directory in missing.into_iter().rev() {
                    fs::create_dir(&directory)?;
                    #[cfg(test)]
                    boundary::step()?;
                }
            }
            move_new(&staged_path, &target)?;
            #[cfg(test)]
            boundary::step()?;
        }
        pending.complete = true;
        #[cfg(test)]
        boundary::commit_restore()?;
        save_restore(journal, &pending)?;
        #[cfg(test)]
        boundary::step()?;
        Ok(())
    })();
    recover_restore(journal)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_both_scopes_and_checks_current_bytes_before_overwrite() -> io::Result<()> {
        let fixture = Scratch::new(&std::env::temp_dir())?;
        let source = fixture.path.join("source");
        let backup_target = fixture.path.join("backups");
        let destination = fixture.path.join("restored");
        let lists_destination = fixture.path.join("lists");
        let journal = fixture.path.join("journal.json");
        for folder in [&source, &backup_target, &destination, &lists_destination] {
            fs::create_dir(folder)?;
        }
        fs::create_dir(source.join("files"))?;
        fs::write(source.join("inbox.txt"), b"Test file:caf\xc3\xa9.txt\r\n")?;
        fs::write(source.join("files/café.txt"), b"attachment\r\n")?;
        fs::write(source.join("contexts.txt"), b"@office\r\n")?;

        let mut settings = Settings {
            scope: Scope::Lists,
            destination: Some(backup_target),
            ..Settings::default()
        };
        create_backup(&source, &mut settings)?;
        let lists = settings.last_backup.take().unwrap();
        assert_eq!(lists.files, 1);
        restore(
            &plan_restore(&lists.path, &lists_destination, false)?,
            &journal,
        )?;
        assert_eq!(
            fs::read(lists_destination.join("inbox.txt"))?,
            b"Test file:caf\xc3\xa9.txt\r\n"
        );
        assert!(!lists_destination.join("files").exists());
        assert!(!lists_destination.join("contexts.txt").exists());

        settings.scope = Scope::Full;
        create_backup(&source, &mut settings)?;
        let full = settings.last_backup.take().unwrap();
        assert_eq!(full.files, 3);
        fs::write(destination.join("inbox.txt"), b"before")?;
        fs::write(destination.join("unrelated.txt"), b"keep")?;
        let reviewed = plan_restore(&full.path, &destination, true)?;
        assert_eq!(reviewed.overwrite, ["inbox.txt"]);
        fs::write(destination.join("inbox.txt"), b"changed")?;
        assert!(restore(&reviewed, &journal).is_err());
        assert_eq!(fs::read(destination.join("inbox.txt"))?, b"changed");
        restore(&plan_restore(&full.path, &destination, true)?, &journal)?;
        assert_eq!(fs::read(destination.join("unrelated.txt"))?, b"keep");
        assert_eq!(
            fs::read(destination.join("files/café.txt"))?,
            b"attachment\r\n"
        );
        assert_eq!(fs::read(destination.join("contexts.txt"))?, b"@office\r\n");
        Ok(())
    }

    #[test]
    fn recovers_original_after_interrupted_restore() -> io::Result<()> {
        let fixture = Scratch::new(&std::env::temp_dir())?;
        let root = folder_root(&fixture.path)?;
        let destination = root.join("destination");
        fs::create_dir(&destination)?;
        let mut scratch = Scratch::new(&root)?;
        let staged = scratch.path.join("new");
        let original = scratch.path.join("original");
        fs::create_dir(&staged)?;
        fs::create_dir(&original)?;
        fs::write(staged.join("inbox.txt"), b"backed up inbox")?;
        fs::write(destination.join("inbox.txt"), b"unchanged original inbox")?;
        let before = file_entry(&destination, "inbox.txt", None)?;
        let after = file_entry(&staged, "inbox.txt", None)?.unwrap();
        let journal = root.join("recovery.json");
        save_restore(
            &journal,
            &PendingRestore {
                scratch: scratch.path.clone(),
                destination: destination.clone(),
                changes: vec![(after, before)],
                complete: false,
            },
        )?;
        scratch.keep = true;
        move_new(&destination.join("inbox.txt"), &original.join("inbox.txt"))?;
        move_new(&staged.join("inbox.txt"), &destination.join("inbox.txt"))?;

        recover_restore(&journal)?;
        assert_eq!(
            fs::read(destination.join("inbox.txt"))?,
            b"unchanged original inbox"
        );
        assert!(!journal.exists());
        assert!(!scratch.path.exists());
        recover_restore(&journal)
    }
}
