// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';

export type TimeFormat = '24' | '12';

const storageKey = 'plaindo.timeFormat';
const listeners = new Set<() => void>();
let timeFormat: TimeFormat | undefined;

export function readTimeFormat(): TimeFormat {
  if (timeFormat) return timeFormat;
  try { timeFormat = localStorage.getItem(storageKey) === '12' ? '12' : '24'; }
  catch { timeFormat = '24'; }
  return timeFormat;
}

export function saveTimeFormat(next: TimeFormat) {
  localStorage.setItem(storageKey, next);
  timeFormat = next;
  for (const listener of listeners) listener();
}

function watch(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useTimeFormat = () => useSyncExternalStore(watch, readTimeFormat);

/** Shows a stored HH:mm time in the chosen format. Saved times always stay HH:mm. */
export function formatTime(time: string, format = readTimeFormat()) {
  const [hour, minute] = time.split(':');
  if (format === '24') return `${hour}:${minute}`;
  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? 'AM' : 'PM'}`;
}

/** The label of a whole hour in a day or week grid. */
export function formatHour(hour: number, format = readTimeFormat()) {
  return format === '24' ? `${String(hour).padStart(2, '0')}:00` : `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
}

const mediumDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** The local clock time of a moment. */
export const formatClock = (date: Date) => formatTime(`${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`);

/** The local date and clock time of a moment. */
export const formatDateTime = (date: Date) => `${mediumDate.format(date)}, ${formatClock(date)}`;

/**
 * Reads a typed time, such as 13:35, 1335, 9 or 1:35 pm, as HH:mm.
 * With `near`, a 12-hour time without AM or PM stays in the same half of the day as that time.
 */
export function parseTime(text: string, near?: string): string | undefined {
  const match = /^(\d{1,2})(?:[:.]?(\d{2}))?\s*(?:([ap])\.?m?\.?)?$/iu.exec(text.trim());
  if (!match) return;
  const [, hours, minute = '00', half] = match;
  let hour = Number(hours);
  if (half) {
    if (hour < 1 || hour > 12) return;
    hour = hour % 12 + (half.toLowerCase() === 'p' ? 12 : 0);
  } else if (near && hour >= 1 && hour <= 12) {
    hour = hour % 12 + (Number(near.slice(0, 2)) < 12 ? 0 : 12);
  }
  if (hour > 23 || Number(minute) > 59) return;
  return `${String(hour).padStart(2, '0')}:${minute}`;
}
