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
use super::desktop_folder::DesktopFolder;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
#[cfg(test)]
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::Duration;
use tauri::{Emitter, Manager};
#[cfg(test)]
use uuid::Uuid;
use windows::core::{w, HSTRING, HRESULT};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Com::CoIncrementMTAUsage;
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};
use windows::Win32::System::SystemInformation::GetLocalTime;
use windows::UI::Notifications::{
    NotificationSetting, ToastNotification, ToastNotificationManager,
};

#[cfg(test)]
use crate::reminder_plan::ReminderKind;

use crate::private_file::{epoch_millis, hex, read_json_or_default, save_private_json};
use crate::reminder_plan::{
    self, Ledger, Preferences, ReminderActivation, SNOOZE_MINUTES, TOAST_TARGET_RETENTION_MS,
    Activation, CalendarAlarm, Clock, Published, Toast, parse_activation, parse_calendar,
    parse_due, parse_preferences, plan, task_tag, undo_delivery,
};

const LEDGER_FILE: &str = "windows-reminders.json";
const TICK: Duration = Duration::from_secs(15);
const GROUP: &str = "plaindo-reminders";
const ACTIVATION_URI: &str = "plaindo-reminder://open/";
const ACTIVATION_EVENT: &str = "plaindo:reminder-activation";
const UNAVAILABLE: &str = "Windows reminders are unavailable in this PlainDo profile.";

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
    private_data: PathBuf,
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
            private_data: private_data.to_owned(),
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
        // A click can arrive before Show returns.
        next.confirm_calendar(token);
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
        #[cfg(test)]
        if self.aumid.is_empty() {
            return DeliverySetting::FirstUse;
        }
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
        folder: &DesktopFolder,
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
        folder: &DesktopFolder,
        alarms: Vec<CalendarAlarm>,
    ) -> Result<(), String> {
        self.lock()?.published.calendar = Some(alarms);
        self.evaluate(folder, None);
        Ok(())
    }

    fn publish_tasks(&self, folder: &DesktopFolder, tasks: Vec<CalendarAlarm>) -> Result<(), String> {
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

    /// Persist activation targets before showing, and confirm calendar delivery afterwards.
    fn evaluate(&self, folder: &DesktopFolder, activation: Option<&Activation>) {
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
        let redact = !toasts.is_empty()
            && super::windows_app_lock::WindowsAppLock::redact_reminders(&self.private_data);
        for toast in toasts {
            let toast = if redact { redacted(&toast) } else { toast };
            let result = self.show(&toast);
            let Ok(mut inner) = self.lock() else {
                return;
            };
            if let Err(error) = result {
                eprintln!("A Windows reminder could not be shown: {error}");
                let mut next = inner.ledger.clone();
                undo_delivery(&mut next, &toast, current.as_deref(), activation, &clock);
                if next != inner.ledger {
                    match save_ledger(&self.ledger_path, &next) {
                        Ok(()) => inner.ledger = next,
                        Err(error) => eprintln!("Windows reminders were not delivered: {error}"),
                    }
                }
            } else if toast.token.as_deref().is_some_and(|token| inner.ledger.confirm_calendar(token)) {
                if let Err(error) = save_ledger(&self.ledger_path, &inner.ledger) {
                    eprintln!("Windows reminder delivery could not be saved: {error}");
                }
            }
        }
    }

    fn show(&self, toast: &Toast) -> windows::core::Result<()> {
        #[cfg(test)]
        if self.aumid.is_empty() {
            let saved = read_ledger(&self.ledger_path).unwrap();
            assert!(saved.toast_targets.contains_key(toast.token.as_ref().unwrap()));
            return Err(windows::core::Error::from_hresult(HRESULT(0x8007_0005u32 as i32)));
        }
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
        // A second launch can arrive before the first frame is ready.
        if window.is_visible().unwrap_or(false) {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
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
        let reminders = app.state::<WindowsReminders>();
        let folder = app.state::<DesktopFolder>();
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
        let folder = app.state::<DesktopFolder>();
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
                reminders.publish_tasks(&folder, reminder_plan::parse_tasks(&payload["events"]))?;
                Ok(Value::Null)
            }
            _ => Err("Unknown reminder operation.".into()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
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

fn collection_key(path: &Path) -> String {
    let normalized = path.as_os_str().to_string_lossy().to_uppercase();
    hex(&Sha256::digest(normalized.as_bytes())[..16])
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
    read_json_or_default(path)
}

fn save_ledger(path: &Path, ledger: &Ledger) -> io::Result<()> {
    save_private_json(path, ledger)
}

fn local_clock() -> Clock {
    let local = unsafe { GetLocalTime() };
    Clock {
        now: epoch_millis(),
        day: format!("{:04}-{:02}-{:02}", local.wYear, local.wMonth, local.wDay),
        hour: local.wHour,
    }
}

/// WinRT calls from the async runtime's blocking pool need COM. It stays on for the life of
/// the process, because the windows crate keeps objects that Windows unloads with COM.
fn with_com<T>(call: impl FnOnce() -> windows::core::Result<T>) -> windows::core::Result<T> {
    static COM: std::sync::Once = std::sync::Once::new();
    COM.call_once(|| {
        let _ = unsafe { CoIncrementMTAUsage() };
    });
    call()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::reminder_plan::{
        calendar_toasts,
        tests::{alarm, calendar, clock, enabled},
    };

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
    fn refused_task_is_retried_after_restart_without_repeating_an_event() -> io::Result<()> {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let reminders = WindowsReminders::new(&root, "");
        let now = local_clock();
        let mut published = calendar(vec![alarm("meeting", now.now, None)]);
        let mut ledger = enabled();
        let events = plan(&mut ledger, &published, None, None, &now);
        assert_eq!(events.len(), 1);
        assert!(ledger.confirm_calendar(events[0].token.as_deref().unwrap()));
        published.tasks = Some(vec![alarm("call", 1, None)]);
        {
            let mut inner = reminders.inner.lock().unwrap();
            inner.ledger = ledger;
            inner.published = published.clone();
        }
        reminders.evaluate(&DesktopFolder::new(&root), None);
        let mut saved = read_ledger(&reminders.ledger_path)?;
        assert_eq!(saved.toast_targets.len(), 1);
        assert!(saved.tasks_sent.is_empty());
        let retry = plan(&mut saved, &published, None, None, &now);
        assert_eq!(retry.len(), 1);
        assert_eq!(retry[0].tag, task_tag("call"));
        fs::remove_dir_all(root)
    }

    #[test]
    fn restart_retries_interrupted_delivery() -> io::Result<()> {
        let before = clock(1_000_000, "2027-01-19", 9);
        let after = clock(1_001_000, "2027-01-19", 9);
        let published = calendar(vec![alarm("meeting", before.now, Some(1_300_000))]);
        for persist_before_exit in [false, true] {
            let root = std::env::temp_dir().join(format!("plaindo-review-{}", Uuid::new_v4()));
            let path = root.join(LEDGER_FILE);
            let initial = enabled();
            let mut planned = initial.clone();
            assert_eq!(plan(&mut planned, &published, None, None, &before).len(), 1);
            // Stop at evaluate's persistence boundary without invoking show.
            let result = (|| {
                save_ledger(&path, if persist_before_exit { &planned } else { &initial })?;
                let reopened = WindowsReminders::new(&root, "");
                let mut inner = reopened.lock().unwrap();
                assert!(!inner.blocked);
                Ok::<_, io::Error>(plan(&mut inner.ledger, &published, None, None, &after).len())
            })();
            if root.exists() {
                fs::remove_dir_all(&root)?;
            }
            assert_eq!(result?, 1, "persist_before_exit={persist_before_exit}");
        }
        Ok(())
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
