// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import type { ReminderActivation } from '../application/reminderActivation.ts';
import { readSnoozeTime } from '../application/reminderSettings.ts';
import { desktopAdapter, isDesktop } from './windows.ts';

export type ReminderStatus = { enabled: boolean; calendarEnabled: boolean; allowed: boolean; calendarAllowed: boolean;
  /** Android allows PlainDo reminders at an exact time. */
  preciseAllowed: boolean;
  /** Android allows the notifications of Remind me on tasks. */
  itemsAllowed: boolean;
  /** Android may delay PlainDo in the background to save battery. */
  batteryLimited: boolean };
/** `start` is the occurrence start in Unix ms. Windows uses it to skip expired occurrences after a resume. */
export type CalendarReminder = { key: string; at: number; title: string; displayTime?: string;
  localStart?: string; minutesBefore?: number; start?: number };
/** `lines` are the activated Tickler lines. Windows uses them so Undo and a same-day activation stay silent. */
type Activation = { day: string; id: string; count: number; lines?: readonly string[] };
type WindowsReminderSetting = 'enabled' | 'disabledForApplication' | 'disabledForUser' | 'disabledByGroupPolicy' |
  'disabledByManifest' | 'disabled' | 'firstUse' | 'unavailable';
export type WindowsReminderControls = { actions: boolean; ticklers: boolean; calendar: boolean; tasks: boolean };
export type WindowsReminderStatus = { supported: boolean; allowed: boolean; setting: WindowsReminderSetting;
  preferences: WindowsReminderControls };

export const reminderStatus = () => invoke<ReminderStatus>('reminders_native', { payload: { action: 'status' } });
export const enableReminders = (enabled: boolean, kind: 'task' | 'calendar' | 'item') =>
  invoke<ReminderStatus>('reminders_native', { payload: { action: 'enable', enabled, kind } });
export const openReminderSettings = () => invoke<void>('reminders_native', { payload: { action: 'settings' } });
export const openExactAlarmSettings = () => invoke<void>('reminders_native', { payload: { action: 'exactAlarmSettings' } });
/** Android's battery page for PlainDo. */
export const openBatterySettings = () => invoke<void>('reminders_native', { payload: { action: 'batterySettings' } });
export const windowsReminderStatus = () =>
  invoke<WindowsReminderStatus>('reminders_native', { payload: { action: 'status' } });
export const takeDesktopReminderActivation = () => desktopAdapter?.reminders
  ? invoke<ReminderActivation | null>(desktopAdapter.reminders) : Promise.resolve(null);
export async function takeAndroidReminderActivation() {
  const entry = await invoke<Partial<ReminderActivation>>('reminders_native', { payload: { action: 'takeActivation' } });
  if ((entry.kind === 'task' || entry.kind === 'event') && typeof entry.key === 'string') {
    return { kind: entry.kind, key: entry.key };
  }
}
let preferenceUpdates: Promise<unknown> = Promise.resolve();
let updates = Promise.resolve();
let calendarUpdates = Promise.resolve();
let taskUpdates = Promise.resolve();

export function saveWindowsReminderControls(controls: WindowsReminderControls) {
  const saved = preferenceUpdates.then(() =>
    invoke<WindowsReminderStatus>('reminders_native', { payload: { action: 'preferences', ...controls, snooze: Number(readSnoozeTime()) } }));
  preferenceUpdates = saved.catch(() => undefined);
  return saved;
}

export function publishCalendarReminders(events: CalendarReminder[]) {
  const payload = isDesktop ? events : events.map((event) => {
    const android = { ...event };
    delete android.start;
    return android;
  });
  const update = calendarUpdates.then(async () => {
    if (isDesktop) await preferenceUpdates;
    return invoke<void>('reminders_native', { payload: { action: 'calendar', events: payload } });
  });
  calendarUpdates = update.catch(() => undefined);
  return update;
}

/** Remind me on tasks. A reminder that is missing here has its notification taken back. */
export function publishTaskReminders(tasks: Pick<CalendarReminder, 'key' | 'at' | 'title' | 'displayTime' | 'localStart' | 'minutesBefore'>[]) {
  const update = taskUpdates.then(async () => {
    if (isDesktop) await preferenceUpdates;
    return invoke<void>('reminders_native', { payload: { action: 'tasks', events: tasks } });
  });
  taskUpdates = update.catch(() => undefined);
  return update;
}

/** Tells Android how long Snooze waits. Windows gets it with the other choices. */
export const publishSnoozeTime = () =>
  invoke<void>('reminders_native', { payload: { action: 'snooze', minutes: Number(readSnoozeTime()) } });

export function publishReminders(due: Record<string, number>, activation?: Activation, windowsCollection?: string) {
  const update = updates.then(async () => {
    if (isDesktop) await preferenceUpdates;
    return invoke<void>('reminders_native', { payload: {
      action: 'update', due, activationKey: activation?.id, activationDay: activation?.day, activationCount: activation?.count ?? 0,
      ...(isDesktop ? { collection: windowsCollection, activationLines: activation?.lines } : {}),
    } });
  });
  updates = update.catch(() => undefined);
  return update;
}

const windowsReminderStorageKey = 'plaindo.windows-reminders';

export type WindowsReminderKind = 'actions' | 'ticklers' | 'calendar' | 'tasks';
export type WindowsReminderPreferences = Record<WindowsReminderKind, boolean>;

const windowsReminderDefaults: WindowsReminderPreferences = { actions: false, ticklers: false, calendar: false, tasks: true };

export function readWindowsReminderPreferences(storage?: Pick<Storage, 'getItem'>): WindowsReminderPreferences {
  try {
    const stored = JSON.parse((storage ?? globalThis.localStorage).getItem(windowsReminderStorageKey) ?? 'null') as Partial<WindowsReminderPreferences> | null;
    return { actions: stored?.actions === true, ticklers: stored?.ticklers === true, calendar: stored?.calendar === true,
      // Remind me is chosen on each task, so it works until someone turns it off.
      tasks: stored?.tasks !== false };
  } catch {
    return { ...windowsReminderDefaults };
  }
}

export function saveWindowsReminderPreference(storage: Pick<Storage, 'getItem' | 'setItem'>,
  kind: WindowsReminderKind, enabled: boolean): WindowsReminderPreferences {
  const next = { ...readWindowsReminderPreferences(storage), [kind]: enabled };
  storage.setItem(windowsReminderStorageKey, JSON.stringify(next));
  return next;
}

export function saveDeviceWindowsReminderPreference(kind: WindowsReminderKind, enabled: boolean) {
  return saveWindowsReminderPreference(localStorage, kind, enabled);
}

/** The saved choices stay the source of truth. Native delivery keeps a copy so it can run while minimized. */
export function syncWindowsReminderPreferences(preferences: WindowsReminderPreferences = readWindowsReminderPreferences()) {
  return saveWindowsReminderControls(preferences);
}
