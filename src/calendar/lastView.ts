// SPDX-License-Identifier: MIT
export type CalendarMode = 'day' | 'week' | 'month' | 'agenda';

const storageKey = 'plaindo.calendarView';
const modes: readonly string[] = ['day', 'week', 'month', 'agenda'] satisfies CalendarMode[];

/** The view chosen last on this device, or nothing before the first choice. */
export function readCalendarView(): CalendarMode | undefined {
  try {
    const saved = localStorage.getItem(storageKey);
    return saved && modes.includes(saved) ? saved as CalendarMode : undefined;
  } catch { return undefined; }
}

export function saveCalendarView(mode: CalendarMode) {
  // Without storage the choice lasts until Calendar closes.
  try { localStorage.setItem(storageKey, mode); } catch { /* The view still changes. */ }
}
