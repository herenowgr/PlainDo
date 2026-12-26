// SPDX-License-Identifier: MIT
import { saveWindowsReminderControls } from '../../platform/reminders.ts';

const storageKey = 'plaindo.windows-reminders';

export type WindowsReminderKind = 'actions' | 'ticklers' | 'calendar' | 'tasks';
export type WindowsReminderPreferences = Record<WindowsReminderKind, boolean>;

const defaults: WindowsReminderPreferences = { actions: false, ticklers: false, calendar: false, tasks: true };

export function readWindowsReminderPreferences(storage?: Pick<Storage, 'getItem'>): WindowsReminderPreferences {
  try {
    const stored = JSON.parse((storage ?? globalThis.localStorage).getItem(storageKey) ?? 'null') as Partial<WindowsReminderPreferences> | null;
    return { actions: stored?.actions === true, ticklers: stored?.ticklers === true, calendar: stored?.calendar === true,
      // Remind me is chosen on each task, so it works until someone turns it off.
      tasks: stored?.tasks !== false };
  } catch {
    return { ...defaults };
  }
}

export function saveWindowsReminderPreference(storage: Pick<Storage, 'getItem' | 'setItem'>,
  kind: WindowsReminderKind, enabled: boolean): WindowsReminderPreferences {
  const next = { ...readWindowsReminderPreferences(storage), [kind]: enabled };
  storage.setItem(storageKey, JSON.stringify(next));
  return next;
}

/** The saved choices stay the source of truth. Native delivery keeps a copy so it can run while minimized. */
export function syncWindowsReminderPreferences(preferences: WindowsReminderPreferences = readWindowsReminderPreferences()) {
  return saveWindowsReminderControls(preferences);
}
