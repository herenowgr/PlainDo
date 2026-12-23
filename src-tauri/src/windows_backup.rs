// SPDX-License-Identifier: MIT
use super::windows_folder::{WindowsFolder, atomic_write, pick_path};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;
use uuid::Uuid;
use windows::Win32::Foundation::{ERROR_HANDLE_EOF, HANDLE};
use windows::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ADD_SUBDIRECTORY, FILE_ATTRIBUTE_DIRECTORY,
    FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_LIST_DIRECTORY, FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_MODE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FileDispositionInfo, FileRenameInfo, FindClose, FindFirstStreamW,
    FindNextStreamW, FindStreamInfoStandard, GetDriveTypeW, GetFileInformationByHandle,
    MOVEFILE_WRITE_THROUGH, MoveFileExW, SetFileInformationByHandle, WIN32_FIND_STREAM_DATA,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
    CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::{
    FOF_NO_CONNECTED_ELEMENTS, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOFX_EARLYFAILURE,
    FOFX_NOCOPYHOOKS, FOFX_RECYCLEONDELETE, FileOperation, IFileOperation, IShellItem,
    SHCreateItemFromParsingName, SHQUERYRBINFO, SHQueryRecycleBinW, SIGDN_FILESYSPATH,
};
use windows::core::PCWSTR;

const LISTS: &[&str] = &[
    "inbox.txt",
    "todo.txt",
    "projects.txt",
    "waitingfor.txt",
    "somedaymaybe.txt",
    "ticklers.txt",
    "reference.txt",
    "horizons.txt",
    "done.txt",
];
const MANIFEST: &str = "plaindo-backup.json";
const LOCAL_CALENDAR: &str = "local-calendar.json";

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    Lists,
    #[default]
    Full,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
struct Entry {
    path: String,
    bytes: u64,
    sha256: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    path: PathBuf,
    scope: Scope,
    created_at: u64,
    files: usize,
    bytes: u64,
    #[serde(default)]
    local_calendar: bool,
    #[serde(default)]
    recovery_point: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: u8,
    scope: Scope,
    created_at: u64,
    entries: Vec<Entry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    calendar: Option<Entry>,
    #[serde(default)]
    recovery_point: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backup_owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backup_id: Option<String>,
}

impl Manifest {
    fn summary(&self, path: PathBuf) -> Summary {
        Summary {
            path,
            scope: self.scope,
            created_at: self.created_at,
            files: self.entries.len(),
            bytes: self.entries.iter().map(|entry| entry.bytes).sum::<u64>()
                + self.calendar.as_ref().map_or(0, |entry| entry.bytes),
            local_calendar: self.calendar.is_some(),
            recovery_point: self.recovery_point,
        }
    }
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
struct DirectoryIdentity {
    volume: u32,
    index: u64,
}

#[derive(Deserialize, Serialize)]
struct OwnedBackup {
    identity: DirectoryIdentity,
    created_at: u64,
    index_bytes: u64,
    index_digest: String,
}

struct Plan {
    token: Uuid,
    backup: PathBuf,
    destination: PathBuf,
    entries: Vec<Entry>,
    current: Vec<Option<Entry>>,
    existing: bool,
    overwrite: Vec<String>,
    add: Vec<String>,
}

#[derive(Default)]
struct Session {
    selected_backup: Option<PathBuf>,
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
        match fs::read(&self.preference) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(error) => Err(error),
        }
    }

    fn save(&self, settings: &BTreeMap<PathBuf, Settings>) -> io::Result<()> {
        fs::create_dir_all(self.preference.parent().expect("private data directory"))?;
        atomic_write(&self.preference, &serde_json::to_vec(settings)?, true)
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

fn auto_backup(app: &tauri::AppHandle) -> io::Result<()> {
    let state = app.state::<WindowsBackup>();
    let Ok(_session) = state.session.try_lock() else {
        return Ok(());
    };
    let _process = state.lock_process()?;
    recover_restore(&state.recovery)?;
    let Some(source) = app.state::<WindowsFolder>().saved()? else {
        return Ok(());
    };
    let mut all = state.settings()?;
    let Some(settings) = all.get_mut(&source) else {
        return Ok(());
    };
    if settings.daily
        && settings.last_backup.as_ref().is_none_or(|last| {
            last.scope != Scope::Full
                || now().saturating_sub(last.created_at) >= 24 * 60 * 60 * 1000
        })
    {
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
pub async fn windows_backup_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    tauri::async_runtime::spawn_blocking(move || dispatch(&app, &payload))
        .await
        .map_err(|error| json!({"message": error.to_string()}))?
        .map_err(|error| json!({"message": error.to_string()}))
}

fn choose_folder(app: &tauri::AppHandle) -> io::Result<Option<PathBuf>> {
    let owner = app
        .get_webview_window("main")
        .and_then(|window| window.hwnd().ok())
        .map_or(0, |window| window.0 as isize);
    std::thread::spawn(move || pick_path(owner, true))
        .join()
        .map_err(|_| io::Error::other("The Windows folder picker did not finish."))?
}

fn dispatch(app: &tauri::AppHandle, payload: &Value) -> io::Result<Value> {
    let state = app.state::<WindowsBackup>();
    let mut session = state
        .session
        .lock()
        .map_err(|_| io::Error::other("The backup session is unavailable."))?;
    let _process = state.lock_process()?;
    recover_restore(&state.recovery)?;
    let action = payload["action"].as_str().unwrap_or_default();
    match action {
        "choose_backup" => {
            let Some(path) = choose_folder(app)? else {
                return Ok(json!({}));
            };
            let path = folder_root(&path)?;
            let summary = select_backup(&mut session, &path)?;
            session.browsed_backups.insert(path);
            return Ok(summary);
        }
        "select_backup" => {
            let source = app
                .state::<WindowsFolder>()
                .saved()?
                .ok_or_else(|| io::Error::other("Open a collection folder first."))?;
            let settings = state.settings()?.remove(&source).unwrap_or_default();
            let path = payload["path"]
                .as_str()
                .map(PathBuf::from)
                .ok_or_else(|| io::Error::other("Choose a backup from the list."))?;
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
        "restore_local_calendar" => {
            if payload["confirmReplace"] != true {
                return Err(io::Error::other(
                    "Confirm replacement of the Local calendar.",
                ));
            }
            let path = session
                .selected_backup
                .as_deref()
                .ok_or_else(|| io::Error::other("Choose a backup first."))?;
            restore_local_calendar(app, path)?;
            return Ok(json!({"restored": true}));
        }
        "choose_restore_destination" => {
            session.plan = None;
            let backup = session.selected_backup.as_ref().ok_or_else(|| {
                io::Error::other("Choose a backup before selecting where to restore it.")
            })?;
            let existing = match payload["mode"].as_str() {
                Some("new") => false,
                Some("existing") => true,
                _ => return Err(io::Error::other("Choose a restore mode.")),
            };
            let Some(destination) = choose_folder(app)? else {
                return Ok(json!({}));
            };
            let plan = plan_restore(backup, &destination, existing)?;
            let value = json!({"plan": {
                "token":plan.token.to_string(), "destination":plan.destination,
                "overwrite":plan.overwrite, "add":plan.add,
            }});
            session.plan = Some(plan);
            return Ok(value);
        }
        "restore" => {
            let plan = session
                .plan
                .as_ref()
                .ok_or_else(|| io::Error::other("Review the restore again."))?;
            if payload["token"].as_str() != Some(plan.token.to_string().as_str()) {
                return Err(io::Error::other("Review the restore again."));
            }
            if !plan.overwrite.is_empty() && payload["confirmOverwrite"] != true {
                return Err(io::Error::other(
                    "Confirm the files that will be overwritten.",
                ));
            }
            let refresh_collection = app
                .state::<WindowsFolder>()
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
            return Ok(json!({"destination":destination,"refreshCollection":refresh_collection}));
        }
        _ => {}
    }

    let source = app
        .state::<WindowsFolder>()
        .saved()?
        .ok_or_else(|| io::Error::other("Open a collection folder first."))?;
    let mut all = state.settings()?;
    let settings = all.entry(source.clone()).or_default();
    match action {
        "status" => {}
        "choose_destination" => {
            if let Some(path) = choose_folder(app)? {
                let path = folder_root(&path)?;
                reject_overlap(&folder_root(&source)?, &path)?;
                settings.destination = Some(path);
            }
        }
        "configure" => {
            settings.daily = payload["daily"]
                .as_bool()
                .ok_or_else(|| io::Error::other("Choose whether to back up daily."))?;
            if settings.daily && settings.destination.is_none() {
                return Err(io::Error::other("Choose a backup destination first."));
            }
        }
        "configure_retention" => {
            settings.keep_backups = retention_limit(payload.get("keepBackups"))?;
            settings.retention_warning = None;
        }
        "create" => {
            let calendar = app.state::<super::NativeJournal>().local_calendar.read()?;
            commit_full_backup(&state, &mut all, &source, calendar.as_ref())?;
        }
        "export_lists" => {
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
    let mut value = json!({
        "scope": settings.scope, "destination": settings.destination, "daily": settings.daily,
        "lastBackup": settings.last_backup, "keepBackups": settings.keep_backups,
    });
    let staging_warning = recover_interrupted_retention(settings, None);
    if let Some(warning) = staging_warning
        .as_ref()
        .or(settings.retention_warning.as_ref())
    {
        value["retentionWarning"] = json!(warning);
    }
    let history = backup_history(settings.destination.as_deref())?;
    if action != "create"
        && let Some(latest) = history.iter().find(|backup| !backup.recovery_point)
    {
        value["lastBackup"] = serde_json::to_value(latest)?;
    } else if settings
        .last_backup
        .as_ref()
        .is_some_and(|last| last.scope == Scope::Lists)
    {
        value["lastBackup"] = Value::Null;
    }
    value["history"] = serde_json::to_value(history)?;
    value["estimate"] =
        json!({"lists":estimate(Scope::Lists).ok(),"full":estimate(Scope::Full).ok()});
    if !matches!(action, "status" | "create") {
        state.save(&all)?;
    }
    Ok(value)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn retention_limit(value: Option<&Value>) -> io::Result<Option<u16>> {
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

fn commit_full_backup(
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

fn prune_owned_backups(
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

fn path_missing(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == io::ErrorKind::NotFound)
}

fn open_directory(path: &Path, access: u32, sharing: FILE_SHARE_MODE) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access)
        .share_mode(sharing.0)
        .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
        .open(path)
}

fn directory_identity(path: &Path) -> io::Result<DirectoryIdentity> {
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
    if super::windows_folder::is_link(&directory.metadata()?)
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

fn verify_owned_backup(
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

fn check_streams(path: &Path) -> io::Result<()> {
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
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
            "The older backup contains an extra file stream.",
        ));
    }
    Ok(())
}

fn retention_stage(path: &Path) -> io::Result<(PathBuf, PathBuf)> {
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
    destination: &File,
    expected: DirectoryIdentity,
) -> io::Result<()> {
    let handle = protected_directory(source, DELETE.0)?;
    if identity_from_handle(&handle)? != expected {
        return Err(io::Error::other("The older backup identity changed."));
    }
    // Both destinations retain the generated backup's leaf name. A zeroed header
    // means the move fails rather than overwriting an occupied destination.
    let name: Vec<_> = source
        .file_name()
        .ok_or_else(|| io::Error::other("The backup folder has no name."))?
        .encode_wide()
        .collect();
    let name_bytes = std::mem::size_of_val(name.as_slice());
    let bytes = (std::mem::offset_of!(FILE_RENAME_INFO, FileName) + name_bytes + 2)
        .max(std::mem::size_of::<FILE_RENAME_INFO>());
    let mut buffer = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // The aligned buffer contains the fixed header and the full UTF-16 name.
    unsafe {
        (*info).RootDirectory = HANDLE(destination.as_raw_handle());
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

fn recover_interrupted_retention(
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
        rename_owned_directory(&staged, &parent, owned.identity)?;
        remove_empty_retention_guard(&guard);
        Ok::<(), io::Error>(())
    };
    restore().map_err(|error| {
        io::Error::other(format!("Staging folder {}: {error}", guard_path.display()))
    })
}

fn recycle_backup(path: &Path, owner: &str, owned: &OwnedBackup) -> io::Result<()> {
    let parent_path = path
        .parent()
        .ok_or_else(|| io::Error::other("The backup folder has no parent."))?;
    let (guard_path, staged) = retention_stage(path)?;
    let (shell_path, drive) = recycle_shell_path(&staged)?;
    let mut bin = SHQUERYRBINFO {
        cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    unsafe { SHQueryRecycleBinW(PCWSTR(drive.as_ptr()), &mut bin) }.map_err(io::Error::other)?;

    let parent = protected_directory(parent_path, FILE_ADD_SUBDIRECTORY.0)?;
    fs::create_dir(&guard_path)?;
    let guard = protected_directory(&guard_path, (DELETE | FILE_ADD_SUBDIRECTORY).0)?;
    if let Err(error) = rename_owned_directory(path, &guard, owned.identity) {
        remove_empty_retention_guard(&guard);
        return Err(error);
    }

    let result = verify_owned_backup(&guard_path, &staged, owner, owned)
        .and_then(|()| recycle_staged_backup(&staged, &shell_path, owned.identity));
    if let Err(error) = result {
        // A failed attempt can leave the verified snapshot in staging. Reopen
        // it by identity and restore it only if the original name is free.
        if let Err(restore_error) = rename_owned_directory(&staged, &parent, owned.identity) {
            return Err(io::Error::other(format!(
                "Staging folder {}: {error} (restore: {restore_error})",
                guard_path.display()
            )));
        }
        remove_empty_retention_guard(&guard);
        return Err(error);
    }
    remove_empty_retention_guard(&guard);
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
    let drive_wide: Vec<_> = drive_root.encode_utf16().chain([0]).collect();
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
    let wide: Vec<_> = shell_path.as_os_str().encode_wide().chain([0]).collect();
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
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(io::Error::other)?;
        let _apartment = Apartment;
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
    if !path_missing(path) {
        return Err(io::Error::other(
            "The older backup is still in the backup folder.",
        ));
    }
    Ok(())
}

fn select_backup(session: &mut Session, path: &Path) -> io::Result<Value> {
    let path = folder_root(path)?;
    let manifest = read_backup(&path)?;
    session.plan = None;
    session.selected_backup = Some(path.clone());
    Ok(json!({ "backup": manifest.summary(path) }))
}

fn backup_history(destination: Option<&Path>) -> io::Result<Vec<Summary>> {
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

fn recovery_backup(backup: &Path, source: &Path, calendar: Option<&Value>) -> io::Result<()> {
    let destination = backup.parent().ok_or_else(|| {
        io::Error::other("Choose a backup inside a folder where a recovery copy can be saved.")
    })?;
    let mut settings = Settings {
        destination: Some(destination.to_path_buf()),
        ..Default::default()
    };
    write_backup(source, &mut settings, calendar, true)
}

fn valid_local_calendar(calendar: &Value) -> bool {
    calendar["format"] == 1
        && calendar["preferences"]["calendars"].is_array()
        && calendar["events"].as_object().is_some_and(|events| {
            events
                .values()
                .all(|event| event["etag"].is_string() && event["data"].is_string())
        })
}

fn restore_local_calendar(app: &tauri::AppHandle, backup: &Path) -> io::Result<()> {
    let manifest = read_backup(backup)?;
    let entry = manifest
        .calendar
        .ok_or_else(|| io::Error::other("This backup has no Local calendar."))?;
    let root = folder_root(backup)?;
    let file = safe_file(&root, &entry.path)?
        .ok_or_else(|| io::Error::other("The Local calendar could not be found in this backup."))?;
    let bytes = fs::read(file)?;
    let hash = digest_hex(Sha256::digest(&bytes).as_slice());
    if bytes.len() as u64 != entry.bytes || hash != entry.sha256 {
        return Err(io::Error::other(
            "The Local calendar backup changed. Choose it again.",
        ));
    }
    let mut next: Value = serde_json::from_slice(&bytes)?;
    if !valid_local_calendar(&next) {
        return Err(io::Error::other("The Local calendar backup is invalid."));
    }
    let state = app.state::<super::NativeJournal>();
    let journal = &state.local_calendar;
    let current = journal.read()?;
    if let Some(calendar) = current.as_ref() {
        if calendar["preferences"] == next["preferences"]
            && calendar["events"] == next["events"]
            && calendar.get("installation") == next.get("installation")
        {
            return Ok(());
        }
        let source = app.state::<WindowsFolder>().saved()?.ok_or_else(|| {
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
    if journal.commit(expected, next)?["saved"] != true {
        return Err(io::Error::other(
            "The Local calendar changed. Review the backup and try again.",
        ));
    }
    Ok(())
}

fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(io::Error::other)
}

fn checked_metadata(path: &Path) -> io::Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)?;
    if super::windows_folder::is_link(&metadata) {
        return Err(io::Error::other(
            "Backup and restore cannot follow linked locations.",
        ));
    }
    Ok(metadata)
}

fn folder_root(path: &Path) -> io::Result<PathBuf> {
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

fn reject_overlap(first: &Path, second: &Path) -> io::Result<()> {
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

fn validate_path(path: &str) -> io::Result<()> {
    for part in path.split('/') {
        let stem = part.split('.').next().unwrap_or_default().to_uppercase();
        let numbered_device = stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|number| {
                matches!(
                    number,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            });
        if part.is_empty()
            || part.ends_with([' ', '.'])
            || part.starts_with(' ')
            || part
                .chars()
                .any(|ch| ch.is_control() || "<>:\"\\|?*".contains(ch))
            || matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || numbered_device
            || !matches!(
                Path::new(part).components().next(),
                Some(Component::Normal(_))
            )
        {
            return Err(io::Error::other(
                "A backup contains a path Windows cannot safely restore.",
            ));
        }
    }
    Ok(())
}

fn check_namespace<'a>(paths: impl IntoIterator<Item = &'a str>) -> io::Result<()> {
    let mut files = HashSet::new();
    let mut folders = BTreeMap::new();
    for path in paths {
        validate_path(path)?;
        let key = path.to_uppercase();
        if folders.contains_key(&key) || !files.insert(key) {
            return Err(io::Error::other("Collection paths collide on Windows."));
        }
        for (index, _) in path.match_indices('/') {
            let folder = &path[..index];
            let key = folder.to_uppercase();
            if files.contains(&key)
                || folders
                    .insert(key, folder)
                    .is_some_and(|prior| prior != folder)
            {
                return Err(io::Error::other("Collection paths collide on Windows."));
            }
        }
    }
    Ok(())
}

fn collection_files(root: &Path, scope: Scope) -> io::Result<Vec<String>> {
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

fn safe_file(root: &Path, relative: &str) -> io::Result<Option<PathBuf>> {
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

fn digest_hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn file_entry(root: &Path, relative: &str, copy_to: Option<&Path>) -> io::Result<Option<Entry>> {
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
        }
    }
    if let Some(output) = output {
        output.sync_all()?;
    }
    Ok(Some(Entry {
        path: relative.to_owned(),
        bytes,
        sha256: digest_hex(digest.finalize().as_slice()),
    }))
}

struct Scratch {
    path: PathBuf,
    keep: bool,
}

impl Scratch {
    fn new(parent: &Path) -> io::Result<Self> {
        let path = parent.join(format!(".plaindo-stage-{}", Uuid::new_v4()));
        fs::create_dir(&path)?;
        Ok(Self { path, keep: false })
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

fn create_backup(source: &Path, settings: &mut Settings) -> io::Result<()> {
    create_backup_with_calendar(source, settings, None)
}

fn create_backup_with_calendar(
    source: &Path,
    settings: &mut Settings,
    calendar: Option<&Value>,
) -> io::Result<()> {
    write_backup(source, settings, calendar, false)
}

fn write_backup(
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
    if names != collection_files(&source, settings.scope)? {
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
                sha256: digest_hex(Sha256::digest(&bytes).as_slice()),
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
        created_at: now(),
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
                    index_digest: digest_hex(Sha256::digest(&manifest_bytes).as_slice()),
                },
            );
        }
    }
    settings.last_backup = Some(manifest.summary(destination));
    Ok(())
}

fn read_backup_manifest(path: &Path) -> io::Result<Manifest> {
    let root = folder_root(path)?;
    let index = safe_file(&root, MANIFEST)?
        .ok_or_else(|| io::Error::other("No PlainDo backup was found in the selected folder."))?;
    let manifest: Manifest = serde_json::from_reader(File::open(index)?)?;
    if manifest.version != 1 {
        return Err(io::Error::other(
            "This backup was made with an unsupported version.",
        ));
    }
    check_namespace(manifest.entries.iter().map(|entry| entry.path.as_str()))?;
    if manifest
        .calendar
        .as_ref()
        .is_some_and(|entry| entry.path != LOCAL_CALENDAR || manifest.scope != Scope::Full)
    {
        return Err(io::Error::other(
            "This backup contains an unexpected calendar file.",
        ));
    }
    let mut total_bytes = manifest.calendar.as_ref().map_or(0, |entry| entry.bytes);
    for entry in &manifest.entries {
        if manifest.scope == Scope::Lists && !LISTS.contains(&entry.path.as_str()) {
            return Err(io::Error::other(
                "This backup contains an unexpected collection file.",
            ));
        }
        total_bytes = total_bytes
            .checked_add(entry.bytes)
            .ok_or_else(|| io::Error::other("This backup is too large to read."))?;
    }
    Ok(manifest)
}

fn read_backup(path: &Path) -> io::Result<Manifest> {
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

fn plan_restore(backup: &Path, destination: &Path, existing: bool) -> io::Result<Plan> {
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
struct PendingRestore {
    scratch: PathBuf,
    destination: PathBuf,
    changes: Vec<(Entry, Option<Entry>)>,
    complete: bool,
}

fn save_restore(path: &Path, pending: &PendingRestore) -> io::Result<()> {
    fs::create_dir_all(path.parent().expect("private restore directory"))?;
    atomic_write(path, &serde_json::to_vec(pending)?, true)
}

fn recover_restore(path: &Path) -> io::Result<()> {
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
    }
    match folder_root(&pending.scratch) {
        Ok(scratch) => fs::remove_dir_all(scratch)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    fs::remove_file(path)
}

fn rollback_restore(pending: &PendingRestore) -> io::Result<()> {
    let root = folder_root(&pending.destination)?;
    let scratch = folder_root(&pending.scratch)?;
    let originals = scratch.join("original");
    let staged = scratch.join("new");
    for (after, before) in pending.changes.iter().rev() {
        let current = file_entry(&root, &after.path, None)?;
        let original = file_entry(&originals, &after.path, None)?;
        let target = root.join(&after.path);
        match (before, original) {
            (Some(before), Some(original)) if original == *before => {
                if current.as_ref() == Some(after) {
                    fs::remove_file(&target)?;
                    move_new(&originals.join(&after.path), &target)?;
                } else if current.is_none() {
                    move_new(&originals.join(&after.path), &target)?;
                } else if current.as_ref() != Some(before) {
                    return Err(io::Error::other(
                        "A destination file was edited outside PlainDo.",
                    ));
                }
            }
            (Some(before), None) if current.as_ref() == Some(before) => {}
            (None, None) => {
                if safe_file(&staged, &after.path)?.is_none() {
                    if current.as_ref() == Some(after) {
                        fs::remove_file(&target)?;
                    } else if current.is_some() {
                        return Err(io::Error::other(
                            "A restored file was edited outside PlainDo.",
                        ));
                    }
                }
            }
            _ => return Err(io::Error::other("An original file could not be verified.")),
        }
    }
    Ok(())
}

fn restore(plan: &Plan, journal: &Path) -> io::Result<()> {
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
    let result = (|| -> io::Result<()> {
        for (entry, present) in &pending.changes {
            if file_entry(&plan.destination, &entry.path, None)? != *present {
                return Err(io::Error::other(
                    "A destination file changed. Review the restore again.",
                ));
            }
            let target = plan.destination.join(&entry.path);
            let staged_path = staged.join(&entry.path);
            if present.is_some() {
                let saved = rollback.join(&entry.path);
                fs::create_dir_all(saved.parent().expect("rollback directory"))?;
                move_new(&target, &saved)?;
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
                }
            }
            move_new(&staged_path, &target)?;
        }
        pending.complete = true;
        save_restore(journal, &pending)?;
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

    #[test]
    fn rejects_windows_aliases_and_escape_sequences() {
        for path in [
            "../inbox.txt",
            "a//b",
            "C:/todo.txt",
            "a:stream",
            "a\\b",
            "a/NUL.txt",
            "COM¹.txt",
            "dir. /inbox.txt",
        ] {
            assert!(validate_path(path).is_err(), "{path}");
        }
        assert!(validate_path("files/café.txt").is_ok());
        assert!(check_namespace(["files/café.txt", "Files/other.txt"]).is_err());
        assert!(check_namespace(["files/café.txt", "files"]).is_err());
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
