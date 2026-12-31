// SPDX-License-Identifier: MIT
#[cfg(not(test))]
use super::desktop_folder::pick_path;
use super::desktop_folder::{DesktopFolder, atomic_write};
use crate::backup_manifest as manifest;
use crate::private_file::{epoch_millis, read_json_or_default, save_private_json};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

mod archive;
mod restore;
mod retention;
pub(crate) use retention::check_streams;

use archive::{
    backup_history, collection_files, create_backup, folder_root, read_backup, reject_overlap,
};
use manifest::{Scope, Summary};
use restore::{
    Plan, plan_restore, recover_restore, recovery_backup, restore, restore_local_calendar,
    valid_local_calendar,
};
use retention::{OwnedBackup, commit_full_backup, recover_interrupted_retention, retention_limit};

// Field errors must wait until after recovery and the relevant session checks.
#[derive(Deserialize)]
#[serde(from = "Value")]
pub enum Request {
    ChooseBackup,
    SelectBackup(Option<PathBuf>),
    RestoreLocalCalendar {
        confirm_replace: bool,
    },
    ChooseRestoreDestination {
        mode: Option<String>,
    },
    Restore {
        token: Option<String>,
        confirm_overwrite: bool,
    },
    Status,
    ChooseDestination,
    Configure {
        daily: Option<bool>,
    },
    ConfigureRetention(io::Result<Option<u16>>),
    Create,
    ExportLists,
    Unknown,
}

impl From<Value> for Request {
    fn from(payload: Value) -> Self {
        match payload["action"].as_str().unwrap_or_default() {
            "choose_backup" => Self::ChooseBackup,
            "select_backup" => Self::SelectBackup(payload["path"].as_str().map(PathBuf::from)),
            "restore_local_calendar" => Self::RestoreLocalCalendar {
                confirm_replace: payload["confirmReplace"] == true,
            },
            "choose_restore_destination" => Self::ChooseRestoreDestination {
                mode: payload["mode"].as_str().map(str::to_owned),
            },
            "restore" => Self::Restore {
                token: payload["token"].as_str().map(str::to_owned),
                confirm_overwrite: payload["confirmOverwrite"] == true,
            },
            "status" => Self::Status,
            "choose_destination" => Self::ChooseDestination,
            "configure" => Self::Configure {
                daily: payload["daily"].as_bool(),
            },
            "configure_retention" => {
                Self::ConfigureRetention(retention_limit(payload.get("keepBackups")))
            }
            "create" => Self::Create,
            "export_lists" => Self::ExportLists,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Answer {
    Cancelled {},
    Selected {
        backup: Summary,
    },
    Calendar {
        restored: bool,
    },
    Review {
        plan: Review,
    },
    Restored {
        destination: PathBuf,
        #[serde(rename = "refreshCollection")]
        refresh_collection: bool,
    },
    Status(Status),
}
#[derive(Debug, Serialize)]
pub struct Review {
    token: String,
    destination: PathBuf,
    overwrite: Vec<String>,
    add: Vec<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    scope: Scope,
    destination: Option<PathBuf>,
    daily: bool,
    last_backup: Option<Summary>,
    keep_backups: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retention_warning: Option<String>,
    history: Vec<Summary>,
    estimate: Estimate,
}
#[derive(Debug, Serialize)]
struct Estimate {
    lists: Option<u64>,
    full: Option<u64>,
}
#[derive(Serialize)]
pub struct BackupError {
    message: String,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    scope: Scope,
    destination: Option<PathBuf>,
    daily: bool,
    last_backup: Option<Summary>,
    #[serde(default)]
    keep_backups: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backup_owner: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    owned_backups: BTreeMap<PathBuf, OwnedBackup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retention_warning: Option<String>,
}

#[derive(Default)]
struct Session {
    selected_backup: Option<(PathBuf, Option<String>)>,
    plan: Option<Plan>,
    browsed_backups: HashSet<PathBuf>,
}

pub struct WindowsBackup {
    preference: PathBuf,
    recovery: PathBuf,
    session: Mutex<Session>,
}

impl WindowsBackup {
    pub fn new(private_data: &Path) -> Self {
        Self {
            preference: private_data.join("collection-backup.json"),
            recovery: private_data.join("collection-restore-pending.json"),
            session: Mutex::default(),
        }
    }

    fn settings(&self) -> io::Result<BTreeMap<PathBuf, Settings>> {
        read_json_or_default(&self.preference)
    }

    fn save(&self, settings: &BTreeMap<PathBuf, Settings>) -> io::Result<()> {
        save_private_json(&self.preference, settings)
    }

    fn lock_process(&self) -> io::Result<File> {
        fs::create_dir_all(self.preference.parent().expect("private data directory"))?;
        OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .share_mode(0)
            .open(self.preference.with_extension("lock"))
            .map_err(|error| {
                if error.raw_os_error() == Some(32) {
                    io::Error::other("Another PlainDo window is using backup and restore.")
                } else {
                    error
                }
            })
    }
}

pub fn start(app: tauri::AppHandle) {
    let state = app.state::<WindowsBackup>();
    let recovery = || -> io::Result<()> {
        let _process = state.lock_process()?;
        recover_restore(&state.recovery)?;
        for settings in state.settings()?.values() {
            if let Some(warning) = recover_interrupted_retention(settings, None) {
                eprintln!("{warning}");
            }
        }
        Ok(())
    };
    if let Err(error) = recovery() {
        eprintln!("Collection restore recovery failed: {error}");
    }
    std::thread::spawn(move || {
        loop {
            if let Err(error) = auto_backup(&app) {
                eprintln!("Automatic collection backup failed: {error}");
            }
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

fn daily_backup_due(settings: &Settings, now: u64) -> bool {
    settings.daily
        && settings.last_backup.as_ref().is_none_or(|last| {
            last.scope != Scope::Full
                || now < last.created_at
                || now - last.created_at >= 24 * 60 * 60 * 1000
        })
}

fn auto_backup(app: &tauri::AppHandle) -> io::Result<()> {
    let state = app.state::<WindowsBackup>();
    let Ok(_session) = state.session.try_lock() else {
        return Ok(());
    };
    let _process = state.lock_process()?;
    recover_restore(&state.recovery)?;
    let Some(source) = app.state::<DesktopFolder>().saved()? else {
        return Ok(());
    };
    let mut all = state.settings()?;
    let Some(settings) = all.get_mut(&source) else {
        return Ok(());
    };
    if daily_backup_due(settings, epoch_millis()) {
        let calendar = app.state::<super::NativeJournal>().local_calendar.read()?;
        if calendar.as_ref().is_some_and(|calendar| {
            calendar.get("installation").is_none() && valid_local_calendar(calendar)
        }) {
            // Only the main WebView can migrate the legacy installation ID.
            // Leave this backup due so the worker can retry after migration.
            return Ok(());
        }
        commit_full_backup(&state, &mut all, &source, calendar.as_ref())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn windows_backup_native(
    app: tauri::AppHandle,
    payload: Request,
) -> Result<Answer, BackupError> {
    tauri::async_runtime::spawn_blocking(move || dispatch(&app, payload))
        .await
        .map_err(|error| BackupError {
            message: error.to_string(),
        })?
        .map_err(|error| BackupError {
            message: error.to_string(),
        })
}

#[cfg(not(test))]
fn choose_folder(app: &tauri::AppHandle) -> io::Result<Option<PathBuf>> {
    let owner = app
        .get_webview_window("main")
        .and_then(|window| window.hwnd().ok())
        .map_or(0, |window| window.0 as isize);
    std::thread::spawn(move || pick_path(owner, true))
        .join()
        .map_err(|_| io::Error::other("The Windows folder picker did not finish."))?
}

fn dispatch(
    #[cfg(not(test))] app: &tauri::AppHandle,
    #[cfg(test)] app: &dyn std::any::Any,
    action: Request,
) -> io::Result<Answer> {
    #[cfg(test)]
    let app = app.downcast_ref::<boundary::App>().unwrap();
    #[cfg(test)]
    let choose_folder = |app: &boundary::App| -> io::Result<Option<PathBuf>> {
        assert!(app.cancel_dialogs, "unexpected dialog");
        Ok(None)
    };
    let state = app.state::<WindowsBackup>();
    let mut session = state
        .session
        .lock()
        .map_err(|_| io::Error::other("The backup session is unavailable."))?;
    let _process = state.lock_process()?;
    recover_restore(&state.recovery)?;
    match action {
        Request::ChooseBackup => {
            let Some(path) = choose_folder(app)? else {
                return Ok(Answer::Cancelled {});
            };
            let path = folder_root(&path)?;
            let summary = select_backup(&mut session, &path)?;
            session.browsed_backups.insert(path);
            return Ok(summary);
        }
        Request::SelectBackup(path) => {
            let source = app
                .state::<DesktopFolder>()
                .saved()?
                .ok_or_else(|| io::Error::other("Open a collection folder first."))?;
            let settings = state.settings()?.remove(&source).unwrap_or_default();
            let path = path.ok_or_else(|| io::Error::other("Choose a backup from the list."))?;
            if !session.browsed_backups.contains(&path)
                && !backup_history(settings.destination.as_deref())?
                    .iter()
                    .any(|entry| entry.path == path)
            {
                return Err(io::Error::other(
                    "This backup is no longer in the selected destination.",
                ));
            }
            return select_backup(&mut session, &path);
        }
        Request::RestoreLocalCalendar { confirm_replace } => {
            if !confirm_replace {
                return Err(io::Error::other(
                    "Confirm replacement of the Local calendar.",
                ));
            }
            let (path, digest) = session
                .selected_backup
                .as_ref()
                .ok_or_else(|| io::Error::other("Choose a backup first."))?;
            restore_local_calendar(app, path, digest.as_deref())?;
            return Ok(Answer::Calendar { restored: true });
        }
        Request::ChooseRestoreDestination { mode } => {
            session.plan = None;
            let (backup, _) = session.selected_backup.as_ref().ok_or_else(|| {
                io::Error::other("Choose a backup before selecting where to restore it.")
            })?;
            let existing = match mode.as_deref() {
                Some("new") => false,
                Some("existing") => true,
                _ => return Err(io::Error::other("Choose a restore mode.")),
            };
            let Some(destination) = choose_folder(app)? else {
                return Ok(Answer::Cancelled {});
            };
            let plan = plan_restore(backup, &destination, existing)?;
            let value = Answer::Review {
                plan: Review {
                    token: plan.token.to_string(),
                    destination: plan.destination.clone(),
                    overwrite: plan.overwrite.clone(),
                    add: plan.add.clone(),
                },
            };
            session.plan = Some(plan);
            return Ok(value);
        }
        Request::Restore {
            token,
            confirm_overwrite,
        } => {
            let plan = session
                .plan
                .as_ref()
                .ok_or_else(|| io::Error::other("Review the restore again."))?;
            if token.as_deref() != Some(plan.token.to_string().as_str()) {
                return Err(io::Error::other("Review the restore again."));
            }
            if !plan.overwrite.is_empty() && !confirm_overwrite {
                return Err(io::Error::other(
                    "Confirm the files that will be overwritten.",
                ));
            }
            let refresh_collection = app
                .state::<DesktopFolder>()
                .saved()?
                .and_then(|path| folder_root(&path).ok())
                .is_some_and(|path| {
                    path.as_os_str().to_string_lossy().to_uppercase()
                        == plan
                            .destination
                            .as_os_str()
                            .to_string_lossy()
                            .to_uppercase()
                });
            if plan.existing && !plan.overwrite.is_empty() {
                recovery_backup(&plan.backup, &plan.destination, None)?;
            }
            restore(plan, &state.recovery)?;
            let destination = plan.destination.clone();
            session.plan = None;
            return Ok(Answer::Restored {
                destination,
                refresh_collection,
            });
        }
        _ => {}
    }

    let source = app
        .state::<DesktopFolder>()
        .saved()?
        .ok_or_else(|| io::Error::other("Open a collection folder first."))?;
    let mut all = state.settings()?;
    let settings = all.entry(source.clone()).or_default();
    let save_settings = !matches!(action, Request::Status | Request::Create);
    match action {
        Request::Status => {}
        Request::ChooseDestination => {
            if let Some(path) = choose_folder(app)? {
                let path = folder_root(&path)?;
                reject_overlap(&folder_root(&source)?, &path)?;
                settings.destination = Some(path);
            }
        }
        Request::Configure { daily } => {
            settings.daily =
                daily.ok_or_else(|| io::Error::other("Choose whether to back up daily."))?;
            if settings.daily && settings.destination.is_none() {
                return Err(io::Error::other("Choose a backup destination first."));
            }
        }
        Request::ConfigureRetention(limit) => {
            settings.keep_backups = limit?;
            settings.retention_warning = None;
        }
        Request::Create => {
            let calendar = app.state::<super::NativeJournal>().local_calendar.read()?;
            commit_full_backup(&state, &mut all, &source, calendar.as_ref())?;
        }
        Request::ExportLists => {
            let mut export = Settings {
                scope: Scope::Lists,
                destination: settings.destination.clone(),
                ..Default::default()
            };
            create_backup(&source, &mut export)?;
        }
        _ => return Err(io::Error::other("Unknown backup action.")),
    }
    let settings = &all[&source];
    let root = folder_root(&source)?;
    let estimate = |scope| -> io::Result<u64> {
        collection_files(&root, scope)?
            .iter()
            .try_fold(0_u64, |sum, path| {
                sum.checked_add(fs::metadata(root.join(path))?.len())
                    .ok_or_else(|| io::Error::other("The collection is too large to measure."))
            })
    };

    let retention_warning = recover_interrupted_retention(settings, None)
        .or_else(|| settings.retention_warning.clone());
    let history = backup_history(settings.destination.as_deref())?;
    let last_backup = settings
        .last_backup
        .clone()
        .filter(|last| last.scope != Scope::Lists);
    let status = Status {
        scope: settings.scope,
        destination: settings.destination.clone(),
        daily: settings.daily,
        last_backup: last_backup.filter(|last| last.created_at <= manifest::MAX_JS_DATE_MS),
        keep_backups: settings.keep_backups,
        retention_warning,
        history,
        estimate: Estimate {
            lists: estimate(Scope::Lists).ok(),
            full: estimate(Scope::Full).ok(),
        },
    };
    if save_settings {
        state.save(&all)?;
    }
    Ok(Answer::Status(status))
}

fn select_backup(session: &mut Session, path: &Path) -> io::Result<Answer> {
    let path = folder_root(path)?;
    let manifest = read_backup(&path)?;
    session.plan = None;
    let digest = manifest.calendar.as_ref().map(|entry| entry.sha256.clone());
    session.selected_backup = Some((path.clone(), digest));
    Ok(Answer::Selected {
        backup: manifest.summary(path),
    })
}

#[cfg(test)]
#[path = "backup_boundary.rs"]
mod boundary;
