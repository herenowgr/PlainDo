// SPDX-License-Identifier: MIT
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use crate::private_file::hex;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

/// The waiting times that Settings offers. A toast shows at most five choices.
pub(super) const SNOOZE_MINUTES: [(u32, &str); 5] = [
    (5, "5 minutes"),
    (10, "10 minutes"),
    (15, "15 minutes"),
    (30, "30 minutes"),
    (60, "1 hour"),
];
/// Keeps the target through Windows' three-day toast lifetime and later reminders from Snooze.
pub(super) const TOAST_TARGET_RETENTION_MS: u64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct Preferences {
    actions: bool,
    ticklers: bool,
    calendar: bool,
    #[serde(default = "default_tasks")]
    pub(super) tasks: bool,
    #[serde(default = "default_snooze")]
    pub(super) snooze: u32,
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
pub(super) struct Ledger {
    #[serde(default)]
    pub(super) preferences: Preferences,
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
    /// Reserve keys across concurrent evaluations, but retry after an interrupted show.
    #[serde(skip)]
    calendar_pending: BTreeSet<String>,
    /// Task reminder key to the delivery time in Unix milliseconds.
    #[serde(default)]
    pub(super) tasks_sent: BTreeMap<String, u64>,
    /// Opaque toast arguments to look up in this profile, including after a cold launch.
    #[serde(default)]
    pub(super) toast_targets: BTreeMap<String, ToastTarget>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum ReminderKind {
    Task,
    Event,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct ReminderActivation {
    kind: ReminderKind,
    key: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct ToastTarget {
    pub(super) sent: u64,
    pub(super) activation: ReminderActivation,
}

impl Ledger {
    pub(super) fn confirm_calendar(&mut self, token: &str) -> bool {
        let Some(target) = self.toast_targets.get(token) else { return false; };
        let key = &target.activation.key;
        if target.activation.kind != ReminderKind::Event || !self.calendar_pending.remove(key) {
            return false;
        }
        self.calendar_sent.insert(key.clone(), target.sent);
        true
    }

    pub(super) fn register_toast(&mut self, kind: ReminderKind, key: &str, sent: u64) -> String {
        let token = Uuid::new_v4().simple().to_string();
        self.toast_targets.insert(token.clone(), ToastTarget {
            sent, activation: ReminderActivation { kind, key: key.to_owned() },
        });
        token
    }
}

const MORNING_HOUR: u16 = 9;
const CALENDAR_LIMIT: usize = 250;
const TITLE_LIMIT: usize = 200;
const KEY_LIMIT: usize = 2048;
const TICKLER_LINES_LIMIT: usize = 1000;
/// A reminder without a known start, or one set at the start, is only delivered on time.
const ON_TIME_MS: u64 = 60_000;
/// Delivered calendar keys stay recorded this long even if a feed temporarily omits them.
const SENT_RETENTION_MS: u64 = 48 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct CalendarAlarm {
    pub(super) key: String,
    pub(super) at: u64,
    pub(super) start: Option<u64>,
    pub(super) title: String,
    pub(super) display_time: String,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Published {
    pub(super) collection: Option<String>,
    pub(super) due: BTreeMap<String, u32>,
    /// `None` until the App publishes its first calendar feed in this process.
    pub(super) calendar: Option<Vec<CalendarAlarm>>,
    /// `None` until the App publishes its task reminders in this process.
    pub(super) tasks: Option<Vec<CalendarAlarm>>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Activation {
    pub(super) day: String,
    pub(super) key: String,
    pub(super) count: u32,
    pub(super) lines: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
pub(super) struct Clock {
    pub(super) now: u64,
    pub(super) day: String,
    pub(super) hour: u16,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Toast {
    pub(super) tag: String,
    pub(super) title: String,
    pub(super) body: String,
    /// The waiting time that Snooze starts with. `None` leaves the toast without buttons.
    pub(super) snooze: Option<u32>,
    pub(super) token: Option<String>,
}

pub(super) fn plan(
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

pub(super) fn undo_delivery(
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
            ReminderKind::Event => {
                ledger.calendar_pending.remove(&target.activation.key);
                return;
            }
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

pub(super) fn calendar_toasts(ledger: &mut Ledger, published: &Published, clock: &Clock) -> Vec<Toast> {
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
        if toasts.len() == CALENDAR_LIMIT {
            break;
        }
        if ledger.calendar_sent.contains_key(&alarm.key)
            || !deliverable(alarm, clock.now)
            || !ledger.calendar_pending.insert(alarm.key.clone())
        {
            continue;
        }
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

pub(super) fn task_tag(key: &str) -> String {
    format!("task-{}", hex(&Sha256::digest(key.as_bytes())[..16]))
}

/// Due from the reminder time until the occurrence starts. Expired occurrences are skipped.
fn deliverable(alarm: &CalendarAlarm, now: u64) -> bool {
    now >= alarm.at
        && (alarm.start.is_some_and(|start| now < start) || now - alarm.at <= ON_TIME_MS)
}

pub(super) fn parse_preferences(payload: &Value) -> Result<Preferences, String> {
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

pub(super) fn parse_due(value: &Value) -> BTreeMap<String, u32> {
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

pub(super) fn parse_activation(payload: &Value) -> Option<Activation> {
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

pub(super) fn parse_calendar(value: &Value) -> Vec<CalendarAlarm> {
    parse_alarms(value).collect()
}

pub(super) fn parse_tasks(value: &Value) -> Vec<CalendarAlarm> {
    parse_alarms(value).take(CALENDAR_LIMIT).collect()
}

fn parse_alarms(value: &Value) -> impl Iterator<Item = CalendarAlarm> {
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

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    const KEY_A: &str = "11111111-2222-4333-8444-555555555555";
    const KEY_B: &str = "66666666-7777-4888-9999-aaaaaaaaaaaa";

    pub(crate) fn clock(now: u64, day: &str, hour: u16) -> Clock {
        Clock {
            now,
            day: day.into(),
            hour,
        }
    }

    pub(crate) fn enabled() -> Ledger {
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

    pub(crate) fn alarm(key: &str, at: u64, start: Option<u64>) -> CalendarAlarm {
        CalendarAlarm {
            key: key.into(),
            at,
            start,
            title: format!("Event {key}"),
            display_time: String::new(),
        }
    }

    pub(crate) fn calendar(alarms: Vec<CalendarAlarm>) -> Published {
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
    fn upcoming_alarm_survives_a_full_sent_feed() {
        let now = 2_000_000;
        let due = clock(now + 300_000, "2027-01-19", 9);
        for include_sent in [false, true] {
            let mut ledger = enabled();
            let mut feed: Vec<_> = (0..CALENDAR_LIMIT)
                .map(|index| {
                    let key = format!("sent-{index}");
                    ledger.calendar_sent.insert(key.clone(), now - 60_000);
                    json!({"key": key, "at": now - 60_000})
                })
                .collect();
            if !include_sent {
                feed.clear();
            }
            feed.push(json!({"key": "upcoming", "at": due.now, "title": "Upcoming"}));
            let published = calendar(parse_calendar(&json!(feed)));
            let toasts = calendar_toasts(&mut ledger, &published, &due);
            let titles: Vec<_> = toasts.iter().map(|toast| toast.title.as_str()).collect();
            assert_eq!(titles, ["Upcoming"], "include_sent={include_sent}");
        }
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
        assert!(ledger.confirm_calendar(toasts[0].token.as_deref().unwrap()));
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
}
