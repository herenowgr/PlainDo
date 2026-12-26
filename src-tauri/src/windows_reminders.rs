// SPDX-License-Identifier: MIT
//! Windows reminder delivery while PlainDo runs, including when minimized.
//!
//! Delivery policy:
//! - Actions due today: one collection-wide count at 09:00 local time, or on the first
//!   publish later that day. At most once per collection and local day.
//! - Ticklers: delivered when a saved activation for today is published. The activation id,
//!   and the activated lines when provided, are the delivery keys for that day.
//! - Calendar events: delivered at the reminder time. After a resume, a reminder whose
//!   occurrence has not started is delivered once. Expired occurrences are skipped. The key
//!   comes from the App and covers calendar source, occurrence and reminder offset.
//! - Tasks with Remind me: one toast each at the chosen time, or when PlainDo opens later. A
//!   toast goes when its task is closed or deleted. Windows itself runs Snooze and Dismiss.
//!
//! Nothing is scheduled with Windows, so delivery stops when PlainDo quits. Delivery keys are
//! committed to private storage before a toast is shown, which keeps delivery at most once
//! across restarts. Toasts use the WinRT notifier of the installed App's AUMID, which the
//! Tauri NSIS installer assigns to the Start menu shortcut. A fresh installation can deliver
//! its first reminder before the notifier setting exists. Explicit Windows blocks still apply.
use super::windows_folder::{atomic_write, WindowsFolder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};
use uuid::Uuid;
use windows::core::{w, HSTRING, HRESULT};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};
use windows::Win32::System::SystemInformation::GetLocalTime;
use windows::UI::Notifications::{
    NotificationSetting, ToastNotification, ToastNotificationManager,
};

const LEDGER_FILE: &str = "windows-reminders.json";
const APP_LOCK_FILE: &str = "app-lock.bin";
const TICK: Duration = Duration::from_secs(15);
const MORNING_HOUR: u16 = 9;
const CALENDAR_LIMIT: usize = 250;
const TITLE_LIMIT: usize = 200;
const KEY_LIMIT: usize = 2048;
const TICKLER_LINES_LIMIT: usize = 1000;
/// A reminder without a known start, or one set at the start, is only delivered on time.
const ON_TIME_MS: u64 = 60_000;
/// The waiting times that Settings offers. A toast shows at most five choices.
const SNOOZE_MINUTES: [(u32, &str); 5] = [
    (5, "5 minutes"),
    (10, "10 minutes"),
    (15, "15 minutes"),
    (30, "30 minutes"),
    (60, "1 hour"),
];
/// Delivered calendar keys stay recorded this long even if a feed temporarily omits them.
const SENT_RETENTION_MS: u64 = 48 * 60 * 60 * 1000;
/// Keeps the target through Windows' three-day toast lifetime and later reminders from Snooze.
const TOAST_TARGET_RETENTION_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const GROUP: &str = "plaindo-reminders";
const ACTIVATION_URI: &str = "plaindo-reminder://open/";
const ACTIVATION_EVENT: &str = "plaindo:reminder-activation";
const UNAVAILABLE: &str = "Windows reminders are unavailable in this PlainDo profile.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
struct Preferences {
    actions: bool,
    ticklers: bool,
    calendar: bool,
    #[serde(default = "default_tasks")]
    tasks: bool,
    #[serde(default = "default_snooze")]
    snooze: u32,
}

/// On from the start: such a reminder exists only after someone chose Remind me on a task.
fn default_tasks() -> bool {
    true
}

fn default_snooze() -> u32 {
    10
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            actions: false,
            ticklers: false,
            calendar: false,
            tasks: default_tasks(),
            snooze: default_snooze(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Ledger {
    #[serde(default)]
    preferences: Preferences,
    /// Collection key to the local day of its last due-today delivery.
    #[serde(default)]
    due_delivered: BTreeMap<String, String>,
    #[serde(default)]
    tickler_day: Option<String>,
    #[serde(default)]
    tickler_keys: BTreeSet<String>,
    /// Calendar delivery key to the delivery time in Unix milliseconds.
    #[serde(default)]
    calendar_sent: BTreeMap<String, u64>,
    /// Task reminder key to the delivery time in Unix milliseconds.
    #[serde(default)]
    tasks_sent: BTreeMap<String, u64>,
    /// Opaque toast arguments to look up in this profile, including after a cold launch.
    #[serde(default)]
    toast_targets: BTreeMap<String, ToastTarget>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ReminderKind {
    Task,
    Event,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct ReminderActivation {
    kind: ReminderKind,
    key: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
struct ToastTarget {
    sent: u64,
    activation: ReminderActivation,
}

impl Ledger {
    fn register_toast(&mut self, kind: ReminderKind, key: &str, sent: u64) -> String {
        let token = Uuid::new_v4().simple().to_string();
        self.toast_targets.insert(token.clone(), ToastTarget {
            sent, activation: ReminderActivation { kind, key: key.to_owned() },
        });
        token
    }
}

#[derive(Clone, Debug, PartialEq)]
struct CalendarAlarm {
    key: String,
    at: u64,
    start: Option<u64>,
    title: String,
    display_time: String,
}

#[derive(Clone, Debug, Default)]
struct Published {
    collection: Option<String>,
    due: BTreeMap<String, u32>,
    /// `None` until the App publishes its first calendar feed in this process.
    calendar: Option<Vec<CalendarAlarm>>,
    /// `None` until the App publishes its task reminders in this process.
    tasks: Option<Vec<CalendarAlarm>>,
}

#[derive(Clone, Debug, PartialEq)]
struct Activation {
    day: String,
    key: String,
    count: u32,
    lines: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
struct Clock {
    now: u64,
    day: String,
    hour: u16,
}

#[derive(Clone, Debug, PartialEq)]
struct Toast {
    tag: String,
    title: String,
    body: String,
    /// The waiting time that Snooze starts with. `None` leaves the toast without buttons.
    snooze: Option<u32>,
    token: Option<String>,
}

struct Inner {
    ledger: Ledger,
    published: Published,
    /// Set when the private ledger exists but could not be read. Delivery stays off so a
    /// lost ledger can never cause repeat alerts.
    blocked: bool,
    pending_activation: Option<ReminderActivation>,
}

pub(super) struct WindowsReminders {
    ledger_path: PathBuf,
    app_lock: PathBuf,
    aumid: String,
    inner: Mutex<Inner>,
    wake: Condvar,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DeliverySetting {
    Known(NotificationSetting),
    FirstUse,
    Unavailable,
}

impl DeliverySetting {
    fn allows_delivery(self) -> bool {
        matches!(
            self,
            Self::Known(NotificationSetting::Enabled) | Self::FirstUse
        )
    }
}

impl WindowsReminders {
    pub(super) fn new(private_data: &Path, aumid: &str) -> Self {
        let ledger_path = private_data.join(LEDGER_FILE);
        let (ledger, blocked) = match read_ledger(&ledger_path) {
            Ok(ledger) => (ledger, false),
            Err(error) => {
                eprintln!("Windows reminders are paused: {error}");
                (Ledger::default(), true)
            }
        };
        Self {
            ledger_path,
            app_lock: private_data.join(APP_LOCK_FILE),
            aumid: aumid.to_owned(),
            inner: Mutex::new(Inner {
                ledger,
                published: Published::default(),
                blocked,
                pending_activation: None,
            }),
            wake: Condvar::new(),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, Inner>, String> {
        self.inner.lock().map_err(|_| UNAVAILABLE.to_owned())
    }

    fn queue_activation(&self, token: &str, now: u64) -> Result<bool, String> {
        let mut inner = self.lock()?;
        if inner.blocked {
            return Ok(false);
        }
        let mut next = inner.ledger.clone();
        let Some(target) = next.toast_targets.remove(token) else { return Ok(false); };
        if now.saturating_sub(target.sent) >= TOAST_TARGET_RETENTION_MS {
            return Ok(false);
        }
        save_ledger(&self.ledger_path, &next).map_err(|_| UNAVAILABLE.to_owned())?;
        inner.ledger = next;
        inner.pending_activation = Some(target.activation);
        Ok(true)
    }

    fn setting(&self) -> DeliverySetting {
        with_com(|| {
            let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
                self.aumid.as_str(),
            ))?;
            Ok(classify_setting(
                notifier.Setting(),
                is_current_nsis_install,
            ))
        })
        .unwrap_or(DeliverySetting::Unavailable)
    }

    fn status(&self) -> Result<Value, String> {
        let inner = self.lock()?;
        let setting = self.setting();
        Ok(json!({
            "supported": setting != DeliverySetting::Unavailable && !inner.blocked,
            "allowed": setting.allows_delivery() && !inner.blocked,
            "setting": setting_name(setting),
            "preferences": inner.ledger.preferences,
        }))
    }

    fn set_preferences(&self, preferences: Preferences) -> Result<(), String> {
        {
            let mut inner = self.lock()?;
            if inner.blocked {
                return Err(UNAVAILABLE.into());
            }
            if inner.ledger.preferences != preferences {
                let mut next = inner.ledger.clone();
                next.preferences = preferences;
                save_ledger(&self.ledger_path, &next).map_err(|_| UNAVAILABLE.to_owned())?;
                inner.ledger = next;
            }
        }
        self.wake.notify_all();
        Ok(())
    }

    fn publish_due(
        &self,
        folder: &WindowsFolder,
        collection: String,
        due: BTreeMap<String, u32>,
        activation: Option<Activation>,
    ) -> Result<(), String> {
        {
            let mut inner = self.lock()?;
            inner.published.collection = Some(collection);
            inner.published.due = due;
        }
        self.evaluate(folder, activation.as_ref());
        Ok(())
    }

    fn publish_calendar(
        &self,
        folder: &WindowsFolder,
        alarms: Vec<CalendarAlarm>,
    ) -> Result<(), String> {
        self.lock()?.published.calendar = Some(alarms);
        self.evaluate(folder, None);
        Ok(())
    }

    fn publish_tasks(&self, folder: &WindowsFolder, tasks: Vec<CalendarAlarm>) -> Result<(), String> {
        let gone: Vec<String> = {
            let mut inner = self.lock()?;
            let earlier = inner.published.tasks.replace(tasks.clone());
            earlier
                .unwrap_or_default()
                .into_iter()
                .filter(|old| tasks.iter().all(|task| task.key != old.key))
                .map(|old| task_tag(&old.key))
                .collect()
        };
        for tag in gone {
            // Nothing is shown for most of them, so a failure here is normal.
            let _ = with_com(|| {
                ToastNotificationManager::History()?.RemoveGroupedTagWithId(
                    &HSTRING::from(tag.as_str()),
                    &HSTRING::from(GROUP),
                    &HSTRING::from(self.aumid.as_str()),
                )
            });
        }
        self.evaluate(folder, None);
        Ok(())
    }

    /// Commits delivery keys first and shows toasts only after the commit succeeds.
    fn evaluate(&self, folder: &WindowsFolder, activation: Option<&Activation>) {
        if !self.setting().allows_delivery() {
            return;
        }
        let (toasts, current, clock) = {
            let Ok(mut inner) = self.inner.lock() else {
                return;
            };
            if inner.blocked {
                return;
            }
            let mut next = inner.ledger.clone();
            let current = folder
                .saved()
                .ok()
                .flatten()
                .map(|path| collection_key(&path));
            let clock = local_clock();
            let toasts = plan(
                &mut next,
                &inner.published,
                current.as_deref(),
                activation,
                &clock,
            );
            if next != inner.ledger {
                if let Err(error) = save_ledger(&self.ledger_path, &next) {
                    eprintln!("Windows reminders were not delivered: {error}");
                    return;
                }
                inner.ledger = next;
            }
            (toasts, current, clock)
        };
        let redact = self.app_lock.exists();
        for toast in toasts {
            let toast = if redact { redacted(&toast) } else { toast };
            if let Err(error) = self.show(&toast) {
                eprintln!("A Windows reminder could not be shown: {error}");
                let Ok(mut inner) = self.lock() else {
                    return;
                };
                let mut next = inner.ledger.clone();
                undo_delivery(&mut next, &toast, current.as_deref(), activation, &clock);
                if next != inner.ledger {
                    match save_ledger(&self.ledger_path, &next) {
                        Ok(()) => inner.ledger = next,
                        Err(error) => eprintln!("Windows reminders were not delivered: {error}"),
                    }
                }
            }
        }
    }

    fn show(&self, toast: &Toast) -> windows::core::Result<()> {
        with_com(|| {
            let document = XmlDocument::new()?;
            document.LoadXml(&HSTRING::from(toast_xml(toast).as_str()))?;
            let notification = ToastNotification::CreateToastNotification(&document)?;
            notification.SetTag(&HSTRING::from(toast.tag.as_str()))?;
            notification.SetGroup(&HSTRING::from(GROUP))?;
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
                self.aumid.as_str(),
            ))?
            .Show(&notification)
        })
    }
}

fn protocol_token(uri: &str) -> Option<&str> {
    let token = uri.strip_prefix(ACTIVATION_URI)?;
    (token.len() == 32 && token.bytes().all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))).then_some(token)
}

pub(super) fn activate(app: &tauri::AppHandle, uri: Option<&str>) {
    if let Some(uri) = uri {
        let Some(token) = protocol_token(uri) else { return; };
        let Some(reminders) = app.try_state::<WindowsReminders>() else { return; };
        if reminders.queue_activation(token, local_clock().now) != Ok(true) {
            return;
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        if uri.is_some() {
            let _ = window.emit(ACTIVATION_EVENT, ());
        }
    }
}

#[tauri::command]
pub(super) async fn take_windows_reminder_activation(window: tauri::WebviewWindow) -> Result<Option<ReminderActivation>, String> {
    if window.label() != "main" {
        return Ok(None);
    }
    let app = window.app_handle();
    let status = super::windows_app_lock::dispatch(app.clone(), json!({"action": "status"}))
        .await.map_err(|_| UNAVAILABLE.to_owned())?;
    if status["locked"].as_bool() != Some(false) {
        return Ok(None);
    }
    let reminders = app.state::<WindowsReminders>();
    let pending = reminders.lock()?.pending_activation.take();
    Ok(pending)
}

/// Runs the delivery check while the process is alive. Quitting PlainDo stops delivery.
pub(super) fn start(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let _apartment = Apartment::enter();
        let reminders = app.state::<WindowsReminders>();
        let folder = app.state::<WindowsFolder>();
        loop {
            reminders.evaluate(&folder, None);
            let Ok(guard) = reminders.inner.lock() else {
                return;
            };
            let _ = reminders.wake.wait_timeout(guard, TICK);
        }
    });
}

pub(super) async fn dispatch(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let reminders = app.state::<WindowsReminders>();
        let folder = app.state::<WindowsFolder>();
        match payload["action"].as_str().unwrap_or_default() {
            "status" => reminders.status(),
            "preferences" => {
                reminders.set_preferences(parse_preferences(&payload)?)?;
                reminders.status()
            }
            "update" => {
                let saved = folder.saved().map_err(|error| error.to_string())?;
                let Some(collection) = saved.filter(|path| {
                    payload["collection"]
                        .as_str()
                        .is_some_and(|sent| path.as_path() == Path::new(sent))
                }) else {
                    return Ok(Value::Null);
                };
                reminders.publish_due(
                    &folder,
                    collection_key(&collection),
                    parse_due(&payload["due"]),
                    parse_activation(&payload),
                )?;
                Ok(Value::Null)
            }
            "calendar" => {
                reminders.publish_calendar(&folder, parse_calendar(&payload["events"]))?;
                Ok(Value::Null)
            }
            "tasks" => {
                reminders.publish_tasks(&folder, parse_calendar(&payload["events"]))?;
                Ok(Value::Null)
            }
            _ => Err("Unknown reminder operation.".into()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn plan(
    ledger: &mut Ledger,
    published: &Published,
    current: Option<&str>,
    activation: Option<&Activation>,
    clock: &Clock,
) -> Vec<Toast> {
    let mut toasts = Vec::new();
    if let Some(collection) =
        current.filter(|&active| published.collection.as_deref() == Some(active))
    {
        toasts.extend(due_toast(ledger, published, clock));
        if let Some(activation) = activation {
            toasts.extend(tickler_toast(ledger, activation, collection, clock));
        }
    }
    toasts.extend(calendar_toasts(ledger, published, clock));
    toasts.extend(task_toasts(ledger, published, clock));
    ledger.toast_targets.retain(|_, target| clock.now.saturating_sub(target.sent) < TOAST_TARGET_RETENTION_MS);
    toasts
}

fn undo_delivery(
    ledger: &mut Ledger,
    toast: &Toast,
    collection: Option<&str>,
    activation: Option<&Activation>,
    clock: &Clock,
) {
    if let Some(token) = &toast.token {
        // A consumed or expired token no longer identifies a delivery we own.
        let Some(target) = ledger.toast_targets.remove(token) else {
            return;
        };
        let sent = match target.activation.kind {
            ReminderKind::Event => &mut ledger.calendar_sent,
            ReminderKind::Task => &mut ledger.tasks_sent,
        };
        if sent.get(&target.activation.key) == Some(&target.sent) {
            sent.remove(&target.activation.key);
        }
        return;
    }

    let Some(collection) = collection else {
        return;
    };
    match toast.tag.as_str() {
        "due" if ledger.due_delivered.get(collection) == Some(&clock.day) => {
            ledger.due_delivered.remove(collection);
        }
        "tickler" if ledger.tickler_day.as_ref() == Some(&clock.day) => {
            if let Some(activation) = activation {
                let (id, content) = tickler_delivery_keys(activation, collection, &clock.day);
                ledger.tickler_keys.remove(&id);
                if let Some(content) = content {
                    ledger.tickler_keys.remove(&content);
                }
            }
        }
        _ => {}
    }
}

fn due_toast(ledger: &mut Ledger, published: &Published, clock: &Clock) -> Option<Toast> {
    // Earlier days never replay, so only today's entries need to stay.
    ledger.due_delivered.retain(|_, day| *day >= clock.day);
    if !ledger.preferences.actions || clock.hour < MORNING_HOUR {
        return None;
    }
    let collection = published.collection.as_ref()?;
    let count = published.due.get(&clock.day).copied().unwrap_or(0);
    if count == 0 || ledger.due_delivered.get(collection) == Some(&clock.day) {
        return None;
    }
    ledger
        .due_delivered
        .insert(collection.clone(), clock.day.clone());
    Some(Toast {
        tag: "due".into(),
        snooze: None,
        token: None,
        title: "Due today".into(),
        body: if count == 1 {
            "One action or waiting item is due today.".into()
        } else {
            format!("{count} actions and waiting items are due today.")
        },
    })
}

fn tickler_toast(
    ledger: &mut Ledger,
    activation: &Activation,
    collection: &str,
    clock: &Clock,
) -> Option<Toast> {
    if ledger.tickler_day.as_deref() != Some(clock.day.as_str()) {
        ledger.tickler_day = Some(clock.day.clone());
        ledger.tickler_keys.clear();
    }
    if !ledger.preferences.ticklers
        || activation.day != clock.day
        || activation.count == 0
        || !valid_activation_key(&activation.key)
    {
        return None;
    }
    let (id, content) = tickler_delivery_keys(activation, collection, &clock.day);
    if ledger.tickler_keys.contains(&id)
        || content
            .as_ref()
            .is_some_and(|key| ledger.tickler_keys.contains(key))
    {
        return None;
    }
    ledger.tickler_keys.insert(id);
    if let Some(content) = content {
        ledger.tickler_keys.insert(content);
    }
    Some(Toast {
        tag: "tickler".into(),
        snooze: None,
        token: None,
        title: "Reminders in Inbox".into(),
        body: if activation.count == 1 {
            "One reminder moved to Inbox.".into()
        } else {
            format!("{} reminders moved to Inbox.", activation.count)
        },
    })
}

fn tickler_delivery_keys(
    activation: &Activation,
    collection: &str,
    day: &str,
) -> (String, Option<String>) {
    let id = format!("{collection}:id:{}", activation.key);
    let content = activation
        .lines
        .as_ref()
        .filter(|lines| !lines.is_empty())
        .map(|lines| format!("{collection}:{}", content_key(day, lines)));
    (id, content)
}

fn calendar_toasts(ledger: &mut Ledger, published: &Published, clock: &Clock) -> Vec<Toast> {
    let Some(alarms) = published.calendar.as_ref() else {
        return Vec::new();
    };
    let present: BTreeSet<&str> = alarms.iter().map(|alarm| alarm.key.as_str()).collect();
    ledger.calendar_sent.retain(|key, sent| {
        present.contains(key.as_str()) || clock.now.saturating_sub(*sent) < SENT_RETENTION_MS
    });
    if !ledger.preferences.calendar {
        return Vec::new();
    }
    let mut toasts = Vec::new();
    for alarm in alarms {
        if ledger.calendar_sent.contains_key(&alarm.key) || !deliverable(alarm, clock.now) {
            continue;
        }
        ledger.calendar_sent.insert(alarm.key.clone(), clock.now);
        toasts.push(Toast {
            tag: format!("calendar-{}", hex(&Sha256::digest(alarm.key.as_bytes())[..16])),
            title: alarm.title.clone(),
            body: alarm.display_time.clone(),
            snooze: Some(ledger.preferences.snooze),
            token: Some(ledger.register_toast(ReminderKind::Event, &alarm.key, clock.now)),
        });
    }
    toasts
}

/// One toast for each task, so each can be snoozed by itself.
fn task_toasts(ledger: &mut Ledger, published: &Published, clock: &Clock) -> Vec<Toast> {
    let Some(tasks) = published.tasks.as_ref() else {
        return Vec::new();
    };
    let present: BTreeSet<&str> = tasks.iter().map(|task| task.key.as_str()).collect();
    ledger.tasks_sent.retain(|key, sent| {
        present.contains(key.as_str()) || clock.now.saturating_sub(*sent) < SENT_RETENTION_MS
    });
    if !ledger.preferences.tasks {
        return Vec::new();
    }
    let mut toasts = Vec::new();
    for task in tasks {
        if clock.now < task.at || ledger.tasks_sent.contains_key(&task.key) {
            continue;
        }
        ledger.tasks_sent.insert(task.key.clone(), clock.now);
        toasts.push(Toast {
            tag: task_tag(&task.key),
            title: task.title.clone(),
            body: task.display_time.clone(),
            snooze: Some(ledger.preferences.snooze),
            token: Some(ledger.register_toast(ReminderKind::Task, &task.key, clock.now)),
        });
    }
    toasts
}

fn task_tag(key: &str) -> String {
    format!("task-{}", hex(&Sha256::digest(key.as_bytes())[..16]))
}

/// Due from the reminder time until the occurrence starts. Expired occurrences are skipped.
fn deliverable(alarm: &CalendarAlarm, now: u64) -> bool {
    now >= alarm.at
        && (alarm.start.is_some_and(|start| now < start) || now - alarm.at <= ON_TIME_MS)
}

fn redacted(toast: &Toast) -> Toast {
    Toast {
        tag: toast.tag.clone(),
        snooze: toast.snooze,
        token: toast.token.clone(),
        title: "PlainDo reminder".into(),
        body: "Open PlainDo to view".into(),
    }
}

fn parse_preferences(payload: &Value) -> Result<Preferences, String> {
    let flag = |name: &str| {
        payload[name]
            .as_bool()
            .ok_or_else(|| "Choose which reminders to show.".to_owned())
    };
    Ok(Preferences {
        actions: flag("actions")?,
        ticklers: flag("ticklers")?,
        calendar: flag("calendar")?,
        tasks: payload["tasks"].as_bool().unwrap_or_else(default_tasks),
        snooze: payload["snooze"]
            .as_u64()
            .and_then(|minutes| u32::try_from(minutes).ok())
            .filter(|minutes| SNOOZE_MINUTES.iter().any(|(offered, _)| offered == minutes))
            .unwrap_or_else(default_snooze),
    })
}

fn parse_due(value: &Value) -> BTreeMap<String, u32> {
    value
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(day, count)| {
            let count = u32::try_from(count.as_u64()?).ok()?;
            (valid_day(day) && count > 0).then(|| (day.clone(), count))
        })
        .collect()
}

fn parse_activation(payload: &Value) -> Option<Activation> {
    let lines = payload["activationLines"].as_array().map(|lines| {
        lines
            .iter()
            .filter_map(Value::as_str)
            .take(TICKLER_LINES_LIMIT)
            .map(str::to_owned)
            .collect()
    });
    Some(Activation {
        day: payload["activationDay"]
            .as_str()
            .filter(|day| valid_day(day))?
            .to_owned(),
        key: payload["activationKey"].as_str()?.to_owned(),
        count: u32::try_from(payload["activationCount"].as_u64()?).ok()?,
        lines,
    })
}

fn parse_calendar(value: &Value) -> Vec<CalendarAlarm> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|event| {
            let key = event["key"]
                .as_str()
                .filter(|key| !key.is_empty() && key.len() <= KEY_LIMIT)?;
            let at = event["at"].as_u64().filter(|at| *at > 0)?;
            let start = event["start"].as_u64().or_else(|| {
                event["minutesBefore"]
                    .as_u64()
                    .and_then(|minutes| minutes.checked_mul(60_000))
                    .and_then(|offset| at.checked_add(offset))
            });
            Some(CalendarAlarm {
                key: key.to_owned(),
                at,
                start,
                title: event["title"]
                    .as_str()
                    .unwrap_or_default()
                    .chars()
                    .take(TITLE_LIMIT)
                    .collect(),
                display_time: event["displayTime"]
                    .as_str()
                    .unwrap_or_default()
                    .trim()
                    .chars()
                    .take(TITLE_LIMIT)
                    .collect(),
            })
        })
        .take(CALENDAR_LIMIT)
        .collect()
}

fn valid_day(day: &str) -> bool {
    let bytes = day.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| {
            if index == 4 || index == 7 {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
}

fn valid_activation_key(key: &str) -> bool {
    key.len() == 36
        && key
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

fn content_key(day: &str, lines: &[String]) -> String {
    let mut sorted: Vec<&str> = lines.iter().map(String::as_str).collect();
    sorted.sort_unstable();
    let mut digest = Sha256::new();
    digest.update(day.as_bytes());
    for line in sorted {
        digest.update([0]);
        digest.update(line.as_bytes());
    }
    format!("lines:{}", hex(digest.finalize().as_slice()))
}

fn collection_key(path: &Path) -> String {
    let normalized = path.as_os_str().to_string_lossy().to_uppercase();
    hex(&Sha256::digest(normalized.as_bytes())[..16])
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn classify_setting(
    setting: windows::core::Result<NotificationSetting>,
    installed: impl FnOnce() -> bool,
) -> DeliverySetting {
    // On a fresh NSIS installation, WinRT can report ERROR_NOT_FOUND until the first
    // real toast. Windows still decides whether to display that toast.
    const SETTING_NOT_FOUND: HRESULT = HRESULT(0x8007_0490u32 as i32);
    match setting {
        Ok(setting) => DeliverySetting::Known(setting),
        Err(error) if error.code() == SETTING_NOT_FOUND && installed() => DeliverySetting::FirstUse,
        Err(_) => DeliverySetting::Unavailable,
    }
}

fn is_current_nsis_install() -> bool {
    let Ok(executable) = std::env::current_exe().and_then(std::fs::canonicalize) else {
        return false;
    };
    let uninstall_key = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PlainDo");
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().any(|root| {
        let mut path = vec![0u16; 32_768];
        let mut bytes = (path.len() * std::mem::size_of::<u16>()) as u32;
        // The size covers the writable UTF-16 buffer for the duration of this read.
        let result = unsafe {
            RegGetValueW(
                root, uninstall_key, w!("InstallLocation"), RRF_RT_REG_SZ,
                None, Some(path.as_mut_ptr().cast()), Some(&mut bytes),
            )
        };
        if result != ERROR_SUCCESS {
            return false;
        }
        let length = path.iter().position(|character| *character == 0).unwrap_or(path.len());
        String::from_utf16(&path[..length]).ok()
            .and_then(|path| std::fs::canonicalize(path.trim_matches('"')).ok())
            .is_some_and(|path| executable.parent() == Some(path.as_path()))
    })
}

fn setting_name(setting: DeliverySetting) -> &'static str {
    match setting {
        DeliverySetting::Unavailable => "unavailable",
        DeliverySetting::FirstUse => "firstUse",
        DeliverySetting::Known(NotificationSetting::Enabled) => "enabled",
        DeliverySetting::Known(NotificationSetting::DisabledForApplication) => "disabledForApplication",
        DeliverySetting::Known(NotificationSetting::DisabledForUser) => "disabledForUser",
        DeliverySetting::Known(NotificationSetting::DisabledByGroupPolicy) => "disabledByGroupPolicy",
        DeliverySetting::Known(NotificationSetting::DisabledByManifest) => "disabledByManifest",
        DeliverySetting::Known(_) => "disabled",
    }
}

fn toast_xml(toast: &Toast) -> String {
    let activation = toast.token.as_ref().map(|token| {
        format!(" activationType=\"protocol\" launch=\"{ACTIVATION_URI}{token}\"")
    }).unwrap_or_default();
    format!(
        "<toast{activation}><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual>{}</toast>",
        escape(&toast.title),
        escape(&toast.body),
        toast.snooze.map(snooze_xml).unwrap_or_default()
    )
}

/// Windows shows the toast again after the chosen time, and writes both buttons in its own language.
fn snooze_xml(minutes: u32) -> String {
    let choices: String = SNOOZE_MINUTES
        .iter()
        .map(|(id, name)| format!("<selection id=\"{id}\" content=\"{name}\"/>"))
        .collect();
    format!(
        "<actions><input id=\"snooze\" type=\"selection\" defaultInput=\"{minutes}\">{choices}</input>\
         <action activationType=\"system\" arguments=\"snooze\" hint-inputId=\"snooze\" content=\"\"/>\
         <action activationType=\"system\" arguments=\"dismiss\" content=\"\"/></actions>"
    )
}

fn escape(text: &str) -> String {
    text.chars()
        .filter(|ch| !ch.is_control() || *ch == '\n')
        .fold(String::with_capacity(text.len()), |mut out, ch| {
            match ch {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&apos;"),
                _ => out.push(ch),
            }
            out
        })
}

fn read_ledger(path: &Path) -> io::Result<Ledger> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Ledger::default()),
        Err(error) => Err(error),
    }
}

fn save_ledger(path: &Path, ledger: &Ledger) -> io::Result<()> {
    fs::create_dir_all(path.parent().expect("private data directory"))?;
    atomic_write(path, &serde_json::to_vec(ledger)?, true)
}

fn local_clock() -> Clock {
    let local = unsafe { GetLocalTime() };
    Clock {
        now: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        day: format!("{:04}-{:02}-{:02}", local.wYear, local.wMonth, local.wDay),
        hour: local.wHour,
    }
}

struct Apartment(bool);

impl Apartment {
    fn enter() -> Self {
        Self(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() }
        }
    }
}

/// WinRT calls from the async runtime's blocking pool run inside a COM apartment.
fn with_com<T>(call: impl FnOnce() -> windows::core::Result<T>) -> windows::core::Result<T> {
    let _apartment = Apartment::enter();
    call()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_verified_install_can_deliver_when_its_setting_does_not_exist_yet() {
        let missing = || windows::core::Error::from_hresult(HRESULT(0x8007_0490u32 as i32));
        let access_denied = windows::core::Error::from_hresult(HRESULT(0x8007_0005u32 as i32));
        assert!(classify_setting(Err(missing()), || true).allows_delivery());
        assert!(!classify_setting(Err(missing()), || false).allows_delivery());
        assert!(!classify_setting(Err(access_denied), || true).allows_delivery());
        assert!(!classify_setting(Ok(NotificationSetting::DisabledForApplication), || {
            panic!("a known Windows notification setting needs no installation lookup")
        }).allows_delivery());
    }

    const KEY_A: &str = "11111111-2222-4333-8444-555555555555";
    const KEY_B: &str = "66666666-7777-4888-9999-aaaaaaaaaaaa";

    fn clock(now: u64, day: &str, hour: u16) -> Clock {
        Clock {
            now,
            day: day.into(),
            hour,
        }
    }

    fn enabled() -> Ledger {
        Ledger {
            preferences: Preferences {
                actions: true,
                ticklers: true,
                calendar: true,
                ..Preferences::default()
            },
            ..Ledger::default()
        }
    }

    fn due(collection: &str, day: &str, count: u32) -> Published {
        Published {
            collection: Some(collection.into()),
            due: BTreeMap::from([(day.into(), count)]),
            ..Published::default()
        }
    }

    fn activation(key: &str, lines: &[&str]) -> Activation {
        Activation {
            day: "2026-12-21".into(),
            key: key.into(),
            count: lines.len() as u32,
            lines: Some(lines.iter().map(|line| line.to_string()).collect()),
        }
    }

    #[test]
    fn a_previous_collection_cannot_deliver_its_due_count_or_tickler_after_switching() {
        let mut ledger = enabled();
        let published = due("A", "2026-12-21", 2);
        let activation = activation(KEY_A, &["Send the agenda"]);
        let now = clock(0, "2026-12-21", 9);
        assert!(plan(&mut ledger, &published, Some("B"), Some(&activation), &now).is_empty());
        assert!(plan(&mut ledger, &published, None, Some(&activation), &now).is_empty());
        assert_eq!(
            plan(&mut ledger, &published, Some("A"), Some(&activation), &now).len(),
            2
        );
    }

    #[test]
    fn due_today_waits_for_nine_and_delivers_once_per_collection_and_day() {
        let mut ledger = enabled();
        let published = due("A", "2026-12-21", 2);
        assert!(due_toast(&mut ledger, &published, &clock(0, "2026-12-21", 8)).is_none());
        let toast = due_toast(&mut ledger, &published, &clock(0, "2026-12-21", 9)).unwrap();
        assert_eq!(toast.body, "2 actions and waiting items are due today.");
        assert!(due_toast(&mut ledger, &published, &clock(0, "2026-12-21", 15)).is_none());
        // A restart reads the same ledger and does not repeat today's count.
        let mut restarted: Ledger =
            serde_json::from_slice(&serde_json::to_vec(&ledger).unwrap()).unwrap();
        assert!(due_toast(&mut restarted, &published, &clock(0, "2026-12-21", 16)).is_none());
        // Another collection gets its own count on the same day.
        assert!(due_toast(
            &mut ledger,
            &due("B", "2026-12-21", 1),
            &clock(0, "2026-12-21", 10)
        )
        .is_some());
        // Opening on a later day never replays the earlier day's count.
        assert!(due_toast(
            &mut ledger,
            &due("A", "2026-12-21", 2),
            &clock(0, "2026-12-22", 10)
        )
        .is_none());
        assert!(ledger.due_delivered.is_empty());
    }

    #[test]
    fn due_today_respects_the_control_and_needs_a_collection() {
        let mut ledger = Ledger::default();
        let published = due("A", "2026-12-21", 1);
        assert!(due_toast(&mut ledger, &published, &clock(0, "2026-12-21", 9)).is_none());
        let mut ledger = enabled();
        let mut no_collection = published.clone();
        no_collection.collection = None;
        assert!(due_toast(&mut ledger, &no_collection, &clock(0, "2026-12-21", 9)).is_none());
        assert!(due_toast(
            &mut ledger,
            &due("A", "2026-12-22", 1),
            &clock(0, "2026-12-21", 9)
        )
        .is_none());
    }

    #[test]
    fn tickler_activation_delivers_once_and_undo_with_the_same_lines_stays_silent() {
        let mut ledger = enabled();
        let today = clock(0, "2026-12-21", 7);
        let first = activation(KEY_A, &["Call dentist t:2026-12-21"]);
        assert_eq!(
            tickler_toast(&mut ledger, &first, "first", &today)
                .unwrap()
                .body,
            "One reminder moved to Inbox."
        );
        assert!(
            tickler_toast(&mut ledger, &first, "first", &today).is_none(),
            "restored undo state after restart"
        );
        let again = activation(KEY_B, &["Call dentist t:2026-12-21"]);
        assert!(
            tickler_toast(&mut ledger, &again, "first", &today).is_none(),
            "undo then same-day activation"
        );
        assert!(
            tickler_toast(&mut ledger, &first, "second", &today).is_some(),
            "another collection can deliver its own activation"
        );
        let other = activation(KEY_B, &["Renew passport t:2026-12-21"]);
        assert!(tickler_toast(&mut ledger, &other, "first", &today).is_some());
    }

    #[test]
    fn tickler_rejects_stale_invalid_or_disabled_activations() {
        let mut ledger = enabled();
        let stale = activation(KEY_A, &["Old"]);
        assert!(tickler_toast(&mut ledger, &stale, "first", &clock(0, "2026-12-22", 9)).is_none());
        let mut invalid = activation("not-a-key", &["Line"]);
        invalid.day = "2026-12-22".into();
        assert!(
            tickler_toast(&mut ledger, &invalid, "first", &clock(0, "2026-12-22", 9)).is_none()
        );
        let mut disabled = Ledger::default();
        assert!(tickler_toast(
            &mut disabled,
            &activation(KEY_A, &["Line"]),
            "first",
            &clock(0, "2026-12-21", 9)
        )
        .is_none());
    }

    fn alarm(key: &str, at: u64, start: Option<u64>) -> CalendarAlarm {
        CalendarAlarm {
            key: key.into(),
            at,
            start,
            title: format!("Event {key}"),
            display_time: String::new(),
        }
    }

    fn calendar(alarms: Vec<CalendarAlarm>) -> Published {
        Published {
            calendar: Some(alarms),
            ..Published::default()
        }
    }

    #[test]
    fn a_failed_toast_retries_without_repeating_other_toasts() {
        let day = "2026-12-21";
        let now = clock(1_000, day, 9);
        let later = clock(16_000, day, 9);
        let mut published = due("A", day, 1);
        published.calendar = Some(vec![alarm("event", now.now, Some(60_000))]);
        published.tasks = Some(vec![alarm("task", now.now, None)]);
        let activation = activation(KEY_A, &["Call dentist"]);
        let mut ledger = enabled();
        let toasts = plan(&mut ledger, &published, Some("A"), Some(&activation), &now);
        assert_eq!(toasts.len(), 4);

        for failed in &toasts {
            let mut next = ledger.clone();
            let activated = toasts
                .iter()
                .filter(|toast| toast.tag != failed.tag)
                .find_map(|toast| toast.token.as_ref())
                .unwrap();
            next.toast_targets.remove(activated);
            undo_delivery(&mut next, failed, Some("A"), Some(&activation), &now);
            assert!(!next.toast_targets.contains_key(activated));
            if let Some(token) = &failed.token {
                assert!(!next.toast_targets.contains_key(token));
            }
            if failed.tag == "tickler" {
                assert!(plan(&mut next, &published, Some("A"), None, &later).is_empty());
            }
            let retried = plan(&mut next, &published, Some("A"), Some(&activation), &later);
            assert_eq!(retried.len(), 1, "failed toast {}", failed.tag);
            assert_eq!(retried[0].tag, failed.tag);
            assert_eq!(retried[0].snooze, failed.snooze);
            assert!(plan(&mut next, &published, Some("A"), Some(&activation), &later).is_empty());
        }
    }

    #[test]
    fn a_failed_expired_toast_is_skipped() {
        let day = "2026-12-21";
        let now = clock(1_000, day, 9);
        let mut published = due("A", day, 1);
        published.calendar = Some(vec![alarm("event", now.now, Some(now.now + 60_000))]);
        let activation = activation(KEY_A, &["Call dentist"]);
        let mut ledger = enabled();
        let toasts = plan(&mut ledger, &published, Some("A"), Some(&activation), &now);
        assert_eq!(toasts.len(), 3);
        for toast in toasts {
            undo_delivery(&mut ledger, &toast, Some("A"), Some(&activation), &now);
        }
        let tomorrow = clock(now.now + 86_400_000, "2026-12-22", 9);
        assert!(plan(&mut ledger, &published, Some("A"), Some(&activation), &tomorrow).is_empty());
    }

    #[test]
    fn calendar_resume_delivers_before_start_once_and_skips_expired() {
        let minute = 60_000;
        let mut ledger = enabled();
        let published = calendar(vec![
            alarm("pending", 100 * minute, Some(115 * minute)),
            alarm("expired", 50 * minute, Some(60 * minute)),
            alarm("future", 200 * minute, Some(215 * minute)),
        ]);
        let toasts = calendar_toasts(&mut ledger, &published, &clock(110 * minute, "d", 9));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].title, "Event pending");
        assert!(toasts[0].body.is_empty());
        assert!(calendar_toasts(&mut ledger, &published, &clock(112 * minute, "d", 9)).is_empty());
        let mut restarted: Ledger =
            serde_json::from_slice(&serde_json::to_vec(&ledger).unwrap()).unwrap();
        assert!(calendar_toasts(&mut restarted, &published, &clock(113 * minute, "d", 9)).is_empty());
        assert!(
            calendar_toasts(&mut ledger, &published, &clock(216 * minute, "d", 9)).is_empty(),
            "future occurrence started before resume"
        );
    }

    #[test]
    fn calendar_offset_change_and_cancellation_use_the_delivery_key() {
        let minute = 60_000;
        let mut ledger = enabled();
        let first = calendar(vec![alarm("event|10", 100 * minute, Some(110 * minute))]);
        assert_eq!(calendar_toasts(&mut ledger, &first, &clock(101 * minute, "d", 9)).len(), 1);
        let edited = calendar(vec![alarm("event|5", 105 * minute, Some(110 * minute))]);
        assert_eq!(calendar_toasts(&mut ledger, &edited, &clock(106 * minute, "d", 9)).len(), 1);
        let cancelled = calendar(Vec::new());
        assert!(calendar_toasts(&mut ledger, &cancelled, &clock(120 * minute, "d", 9)).is_empty());
    }

    #[test]
    fn calendar_reminder_at_start_or_without_start_is_only_on_time() {
        let minute = 60_000;
        let mut ledger = enabled();
        let mut timed = alarm("zero", 100 * minute, Some(100 * minute));
        timed.display_time = "2:30–3:00 PM".into();
        let mut all_day = alarm("unknown", 100 * minute, None);
        all_day.display_time = "All day".into();
        let published = calendar(vec![timed.clone(), timed, all_day]);
        assert!(calendar_toasts(
            &mut ledger.clone(),
            &published,
            &clock(102 * minute, "d", 9)
        )
        .is_empty());
        let toasts = calendar_toasts(&mut ledger, &published, &clock(100 * minute + 15_000, "d", 9));
        assert_eq!(
            toasts
                .iter()
                .map(|toast| (toast.title.as_str(), toast.body.as_str()))
                .collect::<Vec<_>>(),
            [("Event zero", "2:30–3:00 PM"), ("Event unknown", "All day")]
        );
        assert_ne!(toasts[0].tag, toasts[1].tag);
        assert!(toasts
            .iter()
            .all(|toast| toast.snooze == Some(ledger.preferences.snooze)));
        with_com(|| {
            for toast in &toasts {
                let xml = XmlDocument::new()?;
                xml.LoadXml(&HSTRING::from(toast_xml(toast)))?;
                let notification = ToastNotification::CreateToastNotification(&xml)?;
                notification.SetTag(&HSTRING::from(toast.tag.as_str()))?;
                assert_eq!(notification.Tag()?.to_string_lossy(), toast.tag);
            }
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn calendar_keys_survive_a_brief_feed_gap() {
        let minute = 60_000;
        let mut ledger = enabled();
        let published = calendar(vec![alarm("a", 100 * minute, Some(130 * minute))]);
        assert_eq!(calendar_toasts(&mut ledger, &published, &clock(101 * minute, "d", 9)).len(), 1);
        assert!(calendar_toasts(
            &mut ledger,
            &calendar(Vec::new()),
            &clock(102 * minute, "d", 9)
        )
        .is_empty());
        assert!(calendar_toasts(&mut ledger, &published, &clock(103 * minute, "d", 9)).is_empty());
    }

    #[test]
    fn parses_the_shared_reminder_payloads() {
        let payload = json!({
            "due": {"2026-12-21": 2, "bad": 1, "2026-12-22": 0},
            "activationKey": KEY_A, "activationDay": "2026-12-21", "activationCount": 1,
            "activationLines": ["Line"],
        });
        assert_eq!(
            parse_due(&payload["due"]),
            BTreeMap::from([("2026-12-21".to_owned(), 2)])
        );
        assert_eq!(
            parse_activation(&payload).unwrap().lines,
            Some(vec!["Line".to_owned()])
        );
        assert!(parse_activation(&json!({"activationCount": 0})).is_none());
        let events = parse_calendar(&json!([
            {"key": "a", "at": 1000, "title": "A", "minutesBefore": 10},
            {"key": "b", "at": 1000, "title": "B", "start": 5000, "displayTime": "  All day  "},
            {"key": "c", "at": 1000, "title": "C", "displayTime": 1750},
            {"key": "", "at": 1000, "title": "skip"},
        ]));
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].start, Some(601_000));
        assert_eq!(events[1].start, Some(5000));
        assert!(events[0].display_time.is_empty());
        assert_eq!(events[1].display_time, "All day");
        assert!(events[2].display_time.is_empty());
        assert!(parse_preferences(&json!({"actions": true, "ticklers": false})).is_err());
    }

    #[test]
    fn toast_text_is_escaped_and_redaction_hides_content() {
        let toast = Toast {
            tag: "calendar".into(),
            title: "A & B".into(),
            body: "<x>\u{0007}".into(),
            snooze: None,
            token: None,
        };
        assert!(toast_xml(&toast).contains("<text>A &amp; B</text><text>&lt;x&gt;</text>"));
        assert_eq!(redacted(&toast).body, "Open PlainDo to view");
    }

    #[test]
    fn a_task_reminder_delivers_once_even_after_a_missed_time() {
        let minute = 60_000;
        // The ledger of an earlier version has no choice for tasks yet.
        let mut ledger: Ledger = serde_json::from_str(
            r#"{"preferences":{"actions":false,"ticklers":false,"calendar":false}}"#,
        )
        .unwrap();
        let mut timed = alarm("due", 500 * minute, None);
        timed.display_time = "16:45".into();
        let published = Published {
            tasks: Some(vec![
                alarm("missed", 100 * minute, None),
                timed,
                alarm("later", 900 * minute, None),
            ]),
            ..Published::default()
        };
        let toasts = task_toasts(&mut ledger, &published, &clock(501 * minute, "d", 9));
        assert_eq!(
            toasts
                .iter()
                .map(|toast| (toast.title.as_str(), toast.body.as_str()))
                .collect::<Vec<_>>(),
            [("Event missed", ""), ("Event due", "16:45")]
        );
        assert_ne!(toasts[0].tag, toasts[1].tag);
        assert_ne!(toasts[0].token, toasts[1].token);
        assert!(task_toasts(&mut ledger, &published, &clock(502 * minute, "d", 9)).is_empty());
        ledger.preferences.tasks = false;
        assert!(task_toasts(&mut ledger, &published, &clock(901 * minute, "d", 9)).is_empty());
    }

    #[test]
    fn snooze_starts_with_the_chosen_time_and_survives_app_lock() {
        let preferences = json!({"actions": true, "ticklers": true, "calendar": true, "tasks": false, "snooze": 30});
        let parsed = parse_preferences(&preferences).unwrap();
        assert_eq!((parsed.tasks, parsed.snooze), (false, 30));
        let unknown = json!({"actions": true, "ticklers": true, "calendar": true, "snooze": 7});
        assert_eq!(parse_preferences(&unknown).unwrap().snooze, 10);
        let toast = redacted(&Toast {
            tag: "task-a".into(),
            title: "Reminder".into(),
            body: "Private".into(),
            snooze: Some(30),
            token: Some("0123456789abcdef0123456789abcdef".into()),
        });
        let xml = toast_xml(&toast);
        assert!(xml.contains("defaultInput=\"30\"") && xml.contains("arguments=\"snooze\""));
        assert!(xml.contains("activationType=\"protocol\" launch=\"plaindo-reminder://open/0123456789abcdef0123456789abcdef\""));
        assert!(!xml.contains("Private"));
        with_com(|| XmlDocument::new()?.LoadXml(&HSTRING::from(xml.as_str()))).unwrap();
    }

    #[test]
    fn protocol_launch_resolves_an_exact_private_target_once_after_restart() -> io::Result<()> {
        let folder = std::env::temp_dir().join(format!("plaindo-reminders-{}", Uuid::new_v4()));
        let ledger_path = folder.join(LEDGER_FILE);
        let key = "[\"https://calendar.test/shared/event.ics\\nuid\\n2027-01-19T12:00:00Z\",1800]";
        let mut ledger = Ledger::default();
        let token = ledger.register_toast(ReminderKind::Event, key, 1000);
        let uri = format!("{ACTIVATION_URI}{token}");
        assert!(!uri.contains("calendar.test"));
        assert_eq!(protocol_token(&uri), Some(token.as_str()));
        assert_eq!(protocol_token(&format!("{uri}?next=1")), None);
        assert_eq!(protocol_token(&uri.replace("/open/", "/other/")), None);
        save_ledger(&ledger_path, &ledger)?;

        let reopened = WindowsReminders::new(&folder, "eu.plaindo.test");
        assert_eq!(reopened.queue_activation(&token, 1000 + TOAST_TARGET_RETENTION_MS), Ok(false));
        assert_eq!(reopened.queue_activation(&token, 2000), Ok(true));
        assert_eq!(reopened.queue_activation(&token, 2000), Ok(false));
        let mut inner = reopened.lock().unwrap();
        let target = inner.pending_activation.take().unwrap();
        assert_eq!(serde_json::to_value(target)?, json!({"kind": "event", "key": key}));
        assert!(inner.pending_activation.take().is_none());
        assert!(read_ledger(&ledger_path)?.toast_targets.is_empty());
        fs::remove_dir_all(folder)
    }

    #[test]
    fn unreadable_ledger_blocks_delivery() -> io::Result<()> {
        let folder =
            std::env::temp_dir().join(format!("plaindo-reminders-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder)?;
        fs::write(folder.join(LEDGER_FILE), b"{broken")?;
        let reminders = WindowsReminders::new(&folder, "eu.plaindo.test");
        assert!(reminders.inner.lock().unwrap().blocked);
        assert!(reminders.set_preferences(Preferences::default()).is_err());
        fs::remove_dir_all(folder)
    }
}
