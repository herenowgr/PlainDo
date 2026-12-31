// SPDX-License-Identifier: MIT
import { supportsAndroidCalendar } from '../../platform/androidCalendar.ts';

export type PromptKind = 'calendar' | 'item';
const calendarKey = 'plaindo.askedCalendarReminders';
const batteryKey = 'plaindo.askedBattery';
let listener: ((kind: PromptKind) => void) | undefined;

const asked = (key: string) => { try { return localStorage.getItem(key) === 'yes'; } catch { return true; } };
const remember = (key: string) => { try { localStorage.setItem(key, 'yes'); } catch { /* It may ask once more. */ } };
export const askedCalendar = () => asked(calendarKey);
export const rememberCalendar = () => remember(calendarKey);
export const askedBattery = () => asked(batteryKey);
export const rememberBattery = () => remember(batteryKey);

export function onReminderPrompt(next: (kind: PromptKind) => void) {
  listener = next;
  return () => { if (listener === next) listener = undefined; };
}
/** Call after a reminder is saved. On Android it asks for what is still missing. */
export function askForReminders(kind: PromptKind) {
  if (supportsAndroidCalendar()) listener?.(kind);
}
