// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';
import { calendarCollectionKey } from './calendars.ts';
import type { CalendarAccount } from './calendars.ts';

const storageKey = 'plaindo.calendarStripHidden';
const listeners = new Set<() => void>();
let hidden: ReadonlySet<string> | undefined;

export function calendarStripKey(account: Pick<CalendarAccount, 'endpoint' | 'username'>, calendar: string) {
  return JSON.stringify([calendarCollectionKey(account.endpoint), account.username, calendarCollectionKey(calendar)]);
}

export function readHiddenStripCalendars(): ReadonlySet<string> {
  if (hidden) return hidden;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    hidden = new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === 'string') : []);
  } catch {
    hidden = new Set();
  }
  return hidden;
}

export function saveCalendarInStrip(key: string, shown: boolean) {
  const next = new Set(readHiddenStripCalendars());
  if (shown) next.delete(key);
  else next.add(key);
  localStorage.setItem(storageKey, JSON.stringify([...next]));
  hidden = next;
  for (const listener of listeners) listener();
}

function watch(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useHiddenStripCalendars = () => useSyncExternalStore(watch, readHiddenStripCalendars);
