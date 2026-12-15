// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke } from '@tauri-apps/api/core';

export type ReminderStatus = { enabled: boolean; calendarEnabled: boolean; allowed: boolean; calendarAllowed: boolean;
  preciseCalendarEnabled: boolean; preciseCalendarAllowed: boolean };
export type CalendarReminder = { key: string; at: number; title: string; localStart?: string; minutesBefore?: number };
type Activation = { day: string; id: string; count: number };

export const reminderStatus = () => invoke<ReminderStatus>('reminders_native', { payload: { action: 'status' } });
export const enableReminders = (enabled: boolean, kind: 'task' | 'calendar') =>
  invoke<ReminderStatus>('reminders_native', { payload: { action: 'enable', enabled, kind } });
export const openReminderSettings = () => invoke<void>('reminders_native', { payload: { action: 'settings' } });
export const enablePreciseCalendarReminders = (enabled: boolean) =>
  invoke<ReminderStatus>('reminders_native', { payload: { action: 'preciseCalendar', enabled } });
export const openExactAlarmSettings = () => invoke<void>('reminders_native', { payload: { action: 'exactAlarmSettings' } });
let updates = Promise.resolve();
let calendarUpdates = Promise.resolve();

export function publishCalendarReminders(events: CalendarReminder[]) {
  const update = calendarUpdates.then(() => invoke<void>('reminders_native', { payload: { action: 'calendar', events } }));
  calendarUpdates = update.catch(() => undefined);
  return update;
}

export function publishReminders(due: Record<string, number>, activation?: Activation) {
  const update = updates.then(() => invoke<void>('reminders_native', { payload: {
    action: 'update', due, activationKey: activation?.id, activationDay: activation?.day, activationCount: activation?.count ?? 0,
  } }));
  updates = update.catch(() => undefined);
  return update;
}
