// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';

/** Reminder choices of this device. An empty default means that a new event starts without a reminder. */
export const defaultReminders = {
  '': 'No reminder', 0: 'At start', 5: '5 minutes before', 10: '10 minutes before', 30: '30 minutes before', 60: '1 hour before',
} as const;
export const snoozeTimes = { 5: '5 minutes', 10: '10 minutes', 15: '15 minutes', 30: '30 minutes', 60: '1 hour' } as const;

const defaultKey = 'plaindo.defaultReminder';
const snoozeKey = 'plaindo.snoozeMinutes';
const listeners = new Set<() => void>();

function read(key: string, options: object, fallback: string) {
  let saved: string | null = null;
  try { saved = localStorage.getItem(key); } catch { /* The usual choice stays. */ }
  return saved !== null && Object.hasOwn(options, saved) ? saved : fallback;
}
function save(key: string, value: string) {
  localStorage.setItem(key, value);
  for (const listener of listeners) listener();
}
function watch(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const readDefaultReminder = () => read(defaultKey, defaultReminders, '');
export const saveDefaultReminder = (value: string) => save(defaultKey, value);
export const useDefaultReminder = () => useSyncExternalStore(watch, readDefaultReminder);
export const readSnoozeTime = () => read(snoozeKey, snoozeTimes, '10');
export function saveAndPublishSnoozeTime<T>(value: string, publish: () => T): T {
  save(snoozeKey, value);
  return publish();
}
export const useSnoozeTime = () => useSyncExternalStore(watch, readSnoozeTime);
