// SPDX-License-Identifier: MIT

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

export function watchTimeFormat(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
