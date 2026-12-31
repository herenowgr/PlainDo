// SPDX-License-Identifier: MIT
use super::*;
use super::{
    archive::{Scratch, create_backup_with_calendar, move_new, read_backup_manifest},
    manifest::{LOCAL_CALENDAR, MANIFEST},
    restore::PendingRestore,
    retention::{path_missing, prune_owned_backups, retention_stage, verify_owned_backup},
};
use serde_json::json;
use std::cell::Cell;
use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;

type RestoreEdit = Box<dyn FnMut(&Path) -> io::Result<()>>;

thread_local! {
    static STOP: Cell<usize> = const { Cell::new(usize::MAX) };
    static FAIL_COMMIT: Cell<bool> = const { Cell::new(false) };
    static FULL: Cell<bool> = const { Cell::new(false) };
    static STOP_CALENDAR: Cell<bool> = const { Cell::new(false) };
    static RESTORE_EDIT: std::cell::RefCell<Option<RestoreEdit>> = const { std::cell::RefCell::new(None) };
}

pub(super) fn after_destination_check(target: &Path) -> io::Result<()> {
    RESTORE_EDIT.with_borrow_mut(|edit| match edit {
        Some(edit) => edit(target),
        None => Ok(()),
    })
}

pub(super) fn stopped() -> bool {
    STOP.get() == 0
}

pub(super) fn step() -> io::Result<()> {
    STOP.set(STOP.get() - 1);
    if stopped() {
        std::panic::resume_unwind(Box::new(()));
    }
    if FULL.replace(false) {
        return Err(io::Error::from_raw_os_error(112));
    }
    Ok(())
}

pub(super) fn commit_restore() -> io::Result<()> {
    if FAIL_COMMIT.replace(false) {
        FULL.set(true);
    }
    step()
}

fn interrupt(at: usize, work: impl FnOnce() -> io::Result<()>) -> io::Result<bool> {
    STOP.set(at);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work));
    let interrupted = stopped();
    STOP.set(usize::MAX);
    FAIL_COMMIT.set(false);
    FULL.set(false);
    match result {
        Ok(done) => done?,
        Err(payload) if !interrupted => std::panic::resume_unwind(payload),
        Err(_) => {}
    }
    Ok(interrupted)
}

fn snapshot(root: &Path, calendar: Option<&Value>) -> io::Result<Settings> {
    let source = root.join("source");
    let backups = root.join("backups");
    fs::create_dir_all(source.join("files"))?;
    fs::create_dir(&backups)?;
    for name in ["done.txt", "files/note", "todo.txt"] {
        fs::write(source.join(name), format!("new {name}"))?;
    }
    let mut settings = Settings {
        destination: Some(backups),
        ..Default::default()
    };
    create_backup_with_calendar(&source, &mut settings, calendar)?;
    Ok(settings)
}

fn review(root: &Path, backup: &Path) -> io::Result<Plan> {
    let dest = root.join("destination");
    fs::create_dir(&dest)?;
    for name in ["done.txt", "todo.txt"] {
        fs::write(dest.join(name), format!("old {name}"))?;
    }
    fs::write(dest.join("keep"), "untouched")?;
    plan_restore(backup, &dest, true)
}

fn check_collection(plan: &Plan, new: bool) -> io::Result<()> {
    let dest = &plan.destination;
    for name in ["done.txt", "todo.txt"] {
        let version = if new { "new" } else { "old" };
        assert_eq!(
            fs::read_to_string(dest.join(name))?,
            format!("{version} {name}")
        );
    }
    let note = dest.join("files/note");
    if new {
        assert_eq!(fs::read(note)?, b"new files/note");
    } else {
        assert!(path_missing(&note));
    }
    assert_eq!(fs::read(dest.join("keep"))?, b"untouched");
    Ok(())
}

#[test]
fn restart_after_each_restore_and_rollback_operation() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let backup = snapshot(&base.path, None)?.last_backup.unwrap().path;
    for rollback in [false, true] {
        for at in 1.. {
            let fixture = Scratch::new(&base.path)?;
            let plan = review(&fixture.path, &backup)?;
            let journal = fixture.path.join("pending");
            let cut = interrupt(at, || {
                if rollback {
                    FAIL_COMMIT.set(true);
                    assert_eq!(
                        restore(&plan, &journal).unwrap_err().raw_os_error(),
                        Some(112)
                    );
                    Ok(())
                } else {
                    restore(&plan, &journal)
                }
            })?;
            let committed = if journal.exists() {
                serde_json::from_slice::<PendingRestore>(&fs::read(&journal)?)?.complete
                    && !rollback
            } else {
                !rollback && !cut
            };
            // Startup can itself stop while moving the first original back into place.
            if cut && !committed {
                interrupt(1, || recover_restore(&journal))?;
            }
            recover_restore(&journal)?;
            assert!(path_missing(&journal));
            check_collection(&plan, committed)?;
            if !cut {
                assert!(at > plan.entries.len());
                break;
            }
        }
    }
    Ok(())
}

#[test]
fn locked_destination_and_full_disk_leave_the_originals() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let backup = snapshot(&base.path, None)?.last_backup.unwrap().path;
    let plan = review(&base.path, &backup)?;
    let journal = base.path.join("pending");
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(plan.destination.join("todo.txt"))?;
    assert!(restore(&plan, &journal).is_err());
    drop(lock);
    recover_restore(&journal)?;
    check_collection(&plan, false)?;
    FULL.set(true);
    assert_eq!(
        restore(&plan, &journal).unwrap_err().raw_os_error(),
        Some(112)
    );
    recover_restore(&journal)?;
    check_collection(&plan, false)
}

#[test]
fn legacy_manifest_restores_but_case_collisions_and_junctions_are_rejected() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let backup = snapshot(&base.path, None)?.last_backup.unwrap().path;
    let index = backup.join(MANIFEST);
    let mut manifest: Value = serde_json::from_slice(&fs::read(&index)?)?;
    for field in ["calendar", "backupOwner", "backupId", "recoveryPoint"] {
        manifest.as_object_mut().unwrap().remove(field);
    }
    fs::write(&index, serde_json::to_vec(&manifest)?)?;
    let destination = base.path.join("empty");
    fs::create_dir(&destination)?;
    let empty_plan = plan_restore(&backup, &destination, false)?;
    restore(&empty_plan, &base.path.join("pending"))?;
    for name in ["done.txt", "todo.txt", "files/note"] {
        let expected = format!("new {name}");
        assert_eq!(fs::read(destination.join(name))?, expected.as_bytes());
        assert_eq!(fs::read(base.path.join("source").join(name))?, expected.as_bytes());
    }
    let plan = review(&base.path, &backup)?;
    restore(&plan, &base.path.join("pending"))?;
    check_collection(&plan, true)?;
    let mut alias = manifest["entries"][0].clone();
    alias["path"] = json!("DONE.TXT");
    manifest["entries"].as_array_mut().unwrap().push(alias);
    fs::write(&index, serde_json::to_vec(&manifest)?)?;
    assert!(read_backup_manifest(&backup).is_err());
    let link = base.path.join("linked");
    assert!(
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([&link, &plan.destination])
            .output()?
            .status
            .success()
    );
    assert!(folder_root(&link).is_err());
    fs::remove_dir(link)
}

pub(super) struct App {
    pub(super) cancel_dialogs: bool,
    backup: WindowsBackup,
    folder: DesktopFolder,
    journals: crate::NativeJournal,
}

impl App {
    fn new(root: &Path) -> Self {
        let journal = |name: &str| std::sync::Arc::new(crate::Journal::new(root.join(name)));
        Self {
            cancel_dialogs: false,
            backup: WindowsBackup::new(root),
            folder: DesktopFolder::new(root),
            journals: crate::NativeJournal {
                preview: journal("preview"),
                webdav: journal("webdav"),
                local: journal("local"),
                storage: journal("storage"),
                caldav: journal("caldav"),
                appearance: journal("appearance"),
                review_positions: journal("review"),
                local_calendar: journal("calendar"),
                project_calendar_links: journal("links"),
            },
        }
    }

    pub(super) fn state<T: 'static>(&self) -> &T {
        let states: [&dyn std::any::Any; 3] = [&self.backup, &self.folder, &self.journals];
        states.into_iter().find_map(|s| s.downcast_ref()).unwrap()
    }
}

#[test]
fn overwrite_requires_confirmation_even_with_a_reviewed_token() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let backup = snapshot(&base.path, None)?.last_backup.unwrap().path;
    let app = App::new(&base.path);
    let plan = review(&base.path, &backup)?;
    let payload = json!({"action":"restore","token":plan.token.to_string()});
    app.backup.session.lock().unwrap().plan = Some(plan);
    assert_eq!(
        dispatch(&app, serde_json::from_value(payload)?)
            .unwrap_err()
            .to_string(),
        "Confirm the files that will be overwritten."
    );
    let session = app.backup.session.lock().unwrap();
    let plan = session.plan.as_ref().unwrap();
    check_collection(plan, false)?;
    fs::create_dir(plan.destination.join("files"))?;
    fs::write(plan.destination.join("files/note"), "added since review")?;
    assert!(restore(plan, &app.backup.recovery).is_err());
    assert_eq!(
        fs::read(plan.destination.join("files/note"))?,
        b"added since review"
    );
    assert_eq!(
        fs::read(plan.destination.join("done.txt"))?,
        b"old done.txt"
    );
    Ok(())
}

pub(super) fn before_commit() {
    if STOP_CALENDAR.replace(false) {
        STOP.set(0);
        std::panic::resume_unwind(Box::new(()));
    }
}

#[test]
fn calendar_is_separate_and_recoverable_before_commit() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let app = App::new(&base.path);
    let old = json!({"format":1,"revision":0,"preferences":{"calendars":[]},"events":{}});
    let mut next = old.clone();
    next["events"] = json!({"event":{"etag":"version","data":"meeting"}});
    let backup = snapshot(&base.path, Some(&next))?.last_backup.unwrap().path;
    let plan = review(&base.path, &backup)?;
    fs::write(
        base.path.join("collection-folder.txt"),
        plan.destination.to_str().unwrap(),
    )?;
    let journal = &app.journals.local_calendar;
    assert_eq!(journal.commit(None, old.clone())?["saved"], true);
    restore(&plan, &app.backup.recovery)?;
    assert_eq!(journal.read()?.unwrap(), old);
    let digest = read_backup(&backup)?.calendar.unwrap().sha256;
    STOP_CALENDAR.set(true);
    assert!(interrupt(usize::MAX, || restore_local_calendar(
        &app,
        &backup,
        Some(&digest)
    ))?);
    let restarted = App::new(&base.path);
    let journal = &restarted.journals.local_calendar;
    assert_eq!(journal.read()?.unwrap(), old);
    let recovery = backup_history(backup.parent())?
        .into_iter()
        .find(|entry| entry.recovery_point)
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(recovery.path.join(LOCAL_CALENDAR))?)?,
        old
    );
    restore_local_calendar(&restarted, &backup, Some(&digest))?;
    next["revision"] = json!(1);
    assert_eq!(journal.read()?.unwrap(), next);
    check_collection(&plan, true)
}

#[test]
fn restart_during_retention_preserves_the_latest_and_returns_unrecycled_backups() -> io::Result<()>
{
    for refused in [false, true] {
        for at in 1.. {
            let root = Scratch::new(&std::env::temp_dir())?;
            let base = root.path.join("a".repeat(150));
            let mut settings = snapshot(&base, None)?;
            let old = settings.last_backup.take().unwrap().path;
            create_backup(&base.join("source"), &mut settings)?;
            let fresh = settings.last_backup.as_ref().unwrap().path.clone();
            settings.keep_backups = Some(1);
            let saved = serde_json::to_vec(&settings)?;
            let recycled = old.with_file_name("recycled");
            if refused {
                fs::create_dir(&recycled)?;
            }
            let mut chosen = false;
            let cut = interrupt(at, || {
                prune_owned_backups(&mut settings, |path, owner, owned| {
                    assert_eq!(path, old);
                    chosen = true;
                    retention::recycle_backup(path, owner, owned)
                });
                Ok(())
            })?;
            assert!(chosen);
            let recovered: Settings = serde_json::from_slice(&saved)?;
            assert_eq!(recover_interrupted_retention(&recovered, None), None);
            read_backup(&fresh)?;
            let moved = !refused && recycled.exists();
            assert_eq!(old.exists(), !moved);
            read_backup(if moved { &recycled } else { &old })?;
            assert!(path_missing(&retention_stage(&old)?.1));
            if !cut {
                assert_eq!(moved, !refused);
                assert!(path_missing(&retention_stage(&old)?.0));
                break;
            }
        }
    }
    Ok(())
}

#[test]
fn retention_recovery_never_replaces_an_occupied_name() -> io::Result<()> {
    let root = Scratch::new(&std::env::temp_dir())?;
    let settings = snapshot(&root.path, None)?;
    let original = &settings.last_backup.as_ref().unwrap().path;
    let (guard, staged) = retention_stage(original)?;
    fs::create_dir(&guard)?;
    move_new(original, &staged)?;
    fs::create_dir(original)?;
    let occupant = retention::directory_identity(original)?;
    assert!(recover_interrupted_retention(&settings, None).is_some());
    assert_eq!(retention::directory_identity(original)?, occupant);
    read_backup(&staged)?;
    Ok(())
}

#[test]
fn interrupted_retention_keeps_verified_copies_reachable() -> io::Result<()> {
    for at in 1.. {
        let base = Scratch::new(&std::env::temp_dir())?;
        let mut settings = snapshot(&base.path, None)?;
        let old = settings.last_backup.take().unwrap().path;
        let source = base.path.join("source");
        create_backup(&source, &mut settings)?;
        let damaged = settings.last_backup.take().unwrap().path;
        fs::write(damaged.join("collection/todo.txt"), "edited")?;
        create_backup(&source, &mut settings)?;
        let fresh = settings.last_backup.as_ref().unwrap().path.clone();
        let mut foreign = Settings {
            destination: settings.destination.clone(),
            ..Default::default()
        };
        let separate = base.path.join("separate");
        fs::create_dir(&separate)?;
        fs::write(separate.join("todo.txt"), "foreign")?;
        create_backup(&separate, &mut foreign)?;
        let other = foreign.last_backup.unwrap().path;
        settings.owned_backups.extend(foreign.owned_backups);
        settings.keep_backups = Some(1);
        let saved = serde_json::to_vec(&settings)?;
        let (guard, staged) = retention_stage(&old)?;
        let recycled = base.path.join("recycled");
        let cut = interrupt(at, || {
            prune_owned_backups(&mut settings, |path, owner, owned| {
                assert_eq!(path, old);
                fs::create_dir(&guard)?;
                step()?;
                move_new(path, &staged)?;
                step()?;
                verify_owned_backup(&guard, &staged, owner, owned)?;
                step()?;
                move_new(&staged, &recycled)?;
                step()?;
                fs::remove_dir(&guard)?;
                step()
            });
            Ok(())
        })?;
        let recovered: Settings = serde_json::from_slice(&saved)?;
        let warning = recover_interrupted_retention(&recovered, None);
        if let Some(message) = warning {
            assert!(cut && !recycled.exists());
            assert!(message.contains("Staging folder"));
            assert!(path_missing(&old));
            read_backup(&staged)?;
        } else {
            assert!(path_missing(&staged));
            assert_eq!(path_missing(&old), recycled.exists());
            read_backup(if recycled.exists() { &recycled } else { &old })?;
        }
        read_backup(&fresh)?;
        read_backup(&other)?;
        assert_eq!(fs::read(damaged.join("collection/todo.txt"))?, b"edited");
        if !cut {
            assert!(recycled.exists());
            break;
        }
    }
    Ok(())
}

#[test]
fn cancelled_backup_pickers_keep_saved_locations() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let mut app = App::new(&base.path);
    app.cancel_dialogs = true;
    let source = base.path.join("source");
    let settings = snapshot(&base.path, None)?;
    let backup = settings.last_backup.as_ref().unwrap().path.clone();
    let destination = settings.destination.clone();
    open_collection_at(&app, &source)?;
    app.backup.save(&BTreeMap::from([(source.clone(), settings)]))?;
    select_backup(&mut app.backup.session.lock().unwrap(), &backup)?;
    assert!(matches!(dispatch(&app, Request::ChooseBackup)?, Answer::Cancelled {}));
    let restore = Request::ChooseRestoreDestination { mode: Some("new".into()) };
    assert!(matches!(dispatch(&app, restore)?, Answer::Cancelled {}));
    dispatch(&app, Request::ChooseDestination)?;
    assert_eq!(app.backup.settings()?[&source].destination, destination);
    assert_eq!(app.backup.session.lock().unwrap().selected_backup.as_ref().unwrap().0, backup);
    assert_eq!(fs::read(source.join("todo.txt"))?, b"new todo.txt");
    Ok(())
}

#[test]
fn command_preserves_payload_errors_and_status_fields() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let app = App::new(&base.path);
    let request = |payload| dispatch(&app, serde_json::from_value(payload)?);
    let missing = json!({"action":"configure_retention"});
    assert_eq!(
        request(missing.clone()).unwrap_err().to_string(),
        "Open a collection folder first."
    );
    let source = base.path.join("source");
    fs::create_dir(&source)?;
    fs::write(
        base.path.join("collection-folder.txt"),
        source.to_str().unwrap(),
    )?;
    for (payload, message) in [
        (json!(["create"]), "Unknown backup action."),
        (
            json!({"action":"configure","daily":1}),
            "Choose whether to back up daily.",
        ),
        (
            json!({"action":"select_backup","path":false}),
            "Choose a backup from the list.",
        ),
        (
            json!({"action":"restore_local_calendar","confirmReplace":"true"}),
            "Confirm replacement of the Local calendar.",
        ),
        (missing, "Choose how many backups to keep."),
        (
            json!({"action":"configure_retention","keepBackups":1000}),
            "Choose a backup limit from 1 to 999, or Keep all.",
        ),
    ] {
        assert_eq!(request(payload).unwrap_err().to_string(), message);
    }
    for limit in [Some(999), None] {
        let answer = request(json!({"action":"configure_retention","keepBackups":limit}))?;
        assert_eq!(
            serde_json::to_value(answer)?,
            json!({
                "scope":"full","destination":null,"daily":false,"lastBackup":null,
                "keepBackups":limit,"history":[],"estimate":{"lists":0,"full":0}
            })
        );
    }
    Ok(())
}

fn confirm_overwrite_of(app: &App, plan: Plan) -> io::Result<Answer> {
    let token = plan.token.to_string();
    app.backup.session.lock().unwrap().plan = Some(plan);
    dispatch(
        app,
        Request::Restore {
            token: Some(token),
            confirm_overwrite: true,
        },
    )
}

#[test]
fn keeps_edit_after_destination_check() -> io::Result<()> {
    for edit in [false, true] {
        let base = Scratch::new(&std::env::temp_dir())?;
        let backup = snapshot(&base.path, None)?.last_backup.unwrap().path;
        let plan = review(&base.path, &backup)?;
        let dest = plan.destination.clone();
        let app = App::new(&base.path);
        if edit {
            RESTORE_EDIT.with(|slot| {
                slot.replace(Some(Box::new(|target| {
                    if target.ends_with("done.txt") {
                        fs::write(target, b"late edit")?;
                    }
                    Ok(())
                })))
            });
        }
        let result = confirm_overwrite_of(&app, plan);
        RESTORE_EDIT.with(|slot| slot.take());
        if edit {
            assert!(result.is_err());
            assert!(!app.backup.recovery.exists());
            assert_eq!(fs::read(dest.join("done.txt"))?, b"late edit");
        } else {
            result?;
        }
        let recovery = backup_history(backup.parent())?
            .into_iter()
            .find(|entry| entry.recovery_point)
            .unwrap();
        let live = fs::read_to_string(dest.join("done.txt"))?;
        let saved = fs::read_to_string(recovery.path.join("collection/done.txt"))?;
        let expected = if edit { "late edit" } else { "old done.txt" };
        assert!(
            live == expected || saved == expected,
            "expected {expected:?}; live={live:?}, recovery={saved:?}"
        );
    }
    Ok(())
}

fn open_collection_at(app: &App, source: &Path) -> io::Result<()> {
    fs::write(
        app.backup
            .preference
            .with_file_name("collection-folder.txt"),
        source.to_str().unwrap(),
    )
}

#[test]
fn recovers_despite_edit_to_untouched_file() -> io::Result<()> {
    for edit in [false, true] {
        let base = Scratch::new(&std::env::temp_dir())?;
        let backup = snapshot(&base.path, None)?.last_backup.unwrap().path;
        let plan = review(&base.path, &backup)?;
        let dest = plan.destination.clone();
        let app = App::new(&base.path);
        open_collection_at(&app, &dest)?;
        if edit {
            let dest = dest.clone();
            RESTORE_EDIT.with(|slot| {
                slot.replace(Some(Box::new(move |target| {
                    if target.ends_with("files/note") {
                        assert_eq!(fs::read(dest.join("done.txt"))?, b"new done.txt");
                        fs::write(dest.join("todo.txt"), b"external edit")?;
                    }
                    Ok(())
                })))
            });
        } else {
            FAIL_COMMIT.set(true);
        }
        let result = confirm_overwrite_of(&app, plan);
        RESTORE_EDIT.with(|slot| slot.take());
        assert!(result.is_err(), "restore must abort in both cases");
        let restarted = App::new(&base.path);
        let retry = dispatch(&restarted, Request::Status);
        let done = fs::read_to_string(dest.join("done.txt"))?;
        let todo = fs::read_to_string(dest.join("todo.txt"))?;
        assert_eq!(
            todo,
            if edit {
                "external edit"
            } else {
                "old todo.txt"
            }
        );
        assert!(
            retry.is_ok() && done == "old done.txt" && !restarted.backup.recovery.exists(),
            "status error={:?}; done.txt={done:?}",
            retry.err().map(|error| error.to_string())
        );
    }
    Ok(())
}

#[test]
fn status_receipt_belongs_to_open_collection() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let a = snapshot(&base.path, None)?;
    let b = base.path.join("collection-b");
    let empty = base.path.join("empty-destination");
    fs::create_dir(&b)?;
    fs::create_dir(&empty)?;
    fs::write(b.join("todo.txt"), b"collection B")?;
    let app = App::new(&base.path);
    open_collection_at(&app, &b)?;
    for shared in [false, true] {
        let destination = if shared {
            a.destination.clone()
        } else {
            Some(empty.clone())
        };
        app.backup.save(&BTreeMap::from([(
            b.clone(),
            Settings {
                destination,
                ..Default::default()
            },
        )]))?;
        let status = serde_json::to_value(dispatch(&app, Request::Status)?)?;
        assert_eq!(
            status["lastBackup"],
            Value::Null,
            "collection B has never been backed up"
        );
    }
    Ok(())
}

#[test]
fn empty_daily_source_cannot_prune_usable_backup() -> io::Result<()> {
    for empty in [false, true] {
        let base = Scratch::new(&std::env::temp_dir())?;
        let source = base.path.join("source");
        let backups = base.path.join("backups");
        fs::create_dir(&source)?;
        fs::create_dir(&backups)?;
        fs::write(source.join("todo.txt"), b"usable task list")?;
        let app = App::new(&base.path);
        let mut all = BTreeMap::from([(
            source.clone(),
            Settings {
                destination: Some(backups),
                daily: true,
                keep_backups: Some(1),
                ..Default::default()
            },
        )]);
        commit_full_backup(&app.backup, &mut all, &source, None)?;
        let first = all[&source].last_backup.as_ref().unwrap().path.clone();
        if empty {
            fs::remove_file(source.join("todo.txt"))?;
        }
        let result = commit_full_backup(&app.backup, &mut all, &source, None);
        let latest = all[&source].last_backup.as_ref().unwrap();
        assert!(
            latest.files > 0 && first.exists() == empty && result.is_err() == empty,
            "commit error={:?}; latest files={}; first snapshot present={}",
            result.err().map(|error| error.to_string()),
            latest.files,
            first.exists()
        );
    }
    Ok(())
}

#[test]
fn daily_backup_after_clock_correction() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let mut settings = snapshot(&base.path, None)?;
    settings.daily = true;
    let created = settings.last_backup.as_ref().unwrap().created_at;
    let day = 24 * 60 * 60 * 1000;
    assert!(!daily_backup_due(&settings, created));
    assert!(!daily_backup_due(&settings, created + day - 1));
    assert!(daily_backup_due(&settings, created + day));
    assert!(daily_backup_due(&settings, created - 365 * day));
    Ok(())
}

fn review_open_collection(app: &App, source: &Path) -> io::Result<()> {
    fs::write(
        app.backup
            .preference
            .with_file_name("collection-folder.txt"),
        source.to_str().unwrap(),
    )
}

#[test]
fn calendar_confirmation_is_bound_to_selected_content() -> io::Result<()> {
    for swap in [false, true] {
        let base = Scratch::new(&std::env::temp_dir())?;
        let app = App::new(&base.path);
        let reviewed = json!({"format":1,"revision":0,"preferences":{"calendars":[]},"events":{}});
        let mut replacement = reviewed.clone();
        replacement["events"] = json!({"event":{"etag":"version-b","data":"replacement meeting"}});
        let mut settings = snapshot(&base.path, Some(&reviewed))?;
        let selected = settings.last_backup.take().unwrap().path;
        let source = base.path.join("source");
        review_open_collection(&app, &source)?;
        app.backup.save(&BTreeMap::from([(
            source.clone(),
            Settings {
                destination: settings.destination.clone(),
                ..Default::default()
            },
        )]))?;
        dispatch(&app, Request::SelectBackup(Some(selected.clone())))?;
        if swap {
            create_backup_with_calendar(&source, &mut settings, Some(&replacement))?;
            let replacement_backup = settings.last_backup.unwrap().path;
            move_new(&selected, &base.path.join("original-selection"))?;
            move_new(&replacement_backup, &selected)?;
        }
        let result = dispatch(
            &app,
            Request::RestoreLocalCalendar {
                confirm_replace: true,
            },
        );
        let installed = app.journals.local_calendar.read()?;
        assert!(
            if swap {
                result.is_err() && installed.is_none()
            } else {
                result.is_ok() && installed.as_ref() == Some(&reviewed)
            },
            "restore accepted={}; installed={installed:?}",
            result.is_ok()
        );
    }
    Ok(())
}

#[test]
fn receipt_has_a_renderable_timestamp() -> io::Result<()> {
    let base = Scratch::new(&std::env::temp_dir())?;
    let settings = snapshot(&base.path, None)?;
    let backup = settings.last_backup.as_ref().unwrap();
    let source = base.path.join("source");
    let app = App::new(&base.path);
    review_open_collection(&app, &source)?;
    for invalid in [false, true] {
        let created_at = if invalid {
            9_000_000_000_000_000
        } else {
            backup.created_at
        };
        let path = backup.path.join(MANIFEST);
        let mut index: Value = serde_json::from_slice(&fs::read(&path)?)?;
        index["createdAt"] = json!(created_at);
        fs::write(path, serde_json::to_vec(&index)?)?;
        let mut saved = backup.clone();
        saved.created_at = created_at;
        app.backup.save(&BTreeMap::from([(
            source.clone(),
            Settings {
                destination: settings.destination.clone(),
                last_backup: Some(saved),
                ..Default::default()
            },
        )]))?;
        let status = serde_json::to_value(dispatch(&app, Request::Status)?)?;
        assert_eq!(status["history"].as_array().unwrap().is_empty(), invalid);
        let receipt = &status["lastBackup"];
        assert!(
            receipt.is_null() || receipt["createdAt"].as_u64().unwrap() <= 8_640_000_000_000_000,
            "status published createdAt={}",
            receipt["createdAt"]
        );
        if created_at == backup.created_at {
            assert_eq!(receipt["createdAt"], json!(created_at));
        }
    }
    Ok(())
}

fn review_overwrite(app: &App, plan: Plan) -> io::Result<Answer> {
    let token = plan.token.to_string();
    app.backup.session.lock().unwrap().plan = Some(plan);
    dispatch(
        app,
        Request::Restore {
            token: Some(token),
            confirm_overwrite: true,
        },
    )
}

#[test]
fn recovery_preserves_attachment_streams() -> io::Result<()> {
    for stream in [false, true] {
        let base = Scratch::new(&std::env::temp_dir())?;
        let backup = snapshot(&base.path, None)?.last_backup.unwrap().path;
        let dest = review(&base.path, &backup)?.destination;
        fs::create_dir(dest.join("files"))?;
        fs::write(dest.join("files/note"), b"old attachment")?;
        if stream {
            fs::write(dest.join("files/note:notes"), b"attachment metadata")?;
            assert_eq!(
                fs::read(dest.join("files/note:notes"))?,
                b"attachment metadata"
            );
        }
        let app = App::new(&base.path);
        let result = review_overwrite(&app, plan_restore(&backup, &dest, true)?);
        if stream {
            assert!(result.is_err());
            assert_eq!(fs::read(dest.join("files/note"))?, b"old attachment");
            assert_eq!(
                fs::read(dest.join("files/note:notes"))?,
                b"attachment metadata"
            );
            assert!(!app.backup.recovery.exists());
            continue;
        }
        result?;
        let recovery = backup_history(backup.parent())?
            .into_iter()
            .find(|entry| entry.recovery_point)
            .unwrap();
        assert_eq!(fs::read(dest.join("files/note"))?, b"new files/note");
        assert_eq!(
            fs::read(recovery.path.join("collection/files/note"))?,
            b"old attachment"
        );
    }
    Ok(())
}
