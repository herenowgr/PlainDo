// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';
import { localMidnight, offsetDays } from './events.ts';

/** The first day of a week on this device. It changes Week, Month and the order of day choices, never a saved repeat rule. */
export const weekStarts = { monday: 'Monday', sunday: 'Sunday', saturday: 'Saturday' } as const;
export type WeekStart = keyof typeof weekStarts;

const storageKey = 'plaindo.weekStart';
const dayNumbers: Record<WeekStart, number> = { sunday: 0, monday: 1, saturday: 6 };
const listeners = new Set<() => void>();
let weekStart: WeekStart | undefined;

export function readWeekStart(): WeekStart {
  if (weekStart) return weekStart;
  let saved: string | null = null;
  try { saved = localStorage.getItem(storageKey); } catch { /* Monday stays the default. */ }
  weekStart = saved && Object.hasOwn(weekStarts, saved) ? saved as WeekStart : 'monday';
  return weekStart;
}

export function saveWeekStart(next: WeekStart) {
  localStorage.setItem(storageKey, next);
  weekStart = next;
  for (const listener of listeners) listener();
}

function watch(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useWeekStart = () => useSyncExternalStore(watch, readWeekStart);

/** The first date of the week that contains `date`. */
export const startOfWeek = (date: string, first: WeekStart) =>
  offsetDays(date, -((localMidnight(date).getDay() - dayNumbers[first] + 7) % 7));

/** Day numbers in the order they are shown. Sunday is 0. */
export const weekDayOrder = (first: WeekStart) => Array.from({ length: 7 }, (_, index) => (dayNumbers[first] + index) % 7);
