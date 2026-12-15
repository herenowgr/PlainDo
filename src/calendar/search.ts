// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { foldSearchText, searchTerms } from '../core/rules/searchText.ts';
import type { CalendarCollection } from './calendars.ts';
import { calendarSearchEntries } from './events.ts';
import type { CalendarOccurrence, EventResource } from './events.ts';

type CalendarSearchRow = { event: CalendarOccurrence; calendar: CalendarCollection; text: string };

export function indexCalendarEvents(resources: readonly EventResource[], calendars: readonly CalendarCollection[]) {
  const visible = new Map(calendars.filter(({ visible }) => visible).map((calendar) => [calendar.url, calendar]));
  const rows: CalendarSearchRow[] = [];
  for (const resource of resources) {
    const calendar = visible.get(resource.calendar);
    if (!calendar) continue;
    try {
      for (const event of calendarSearchEntries(resource)) {
        const { location, notes, url } = event.draft;
        const text = foldSearchText([event.title, location, notes, url, calendar.name, event.date, event.time, event.lastDate].join('\n'));
        rows.push({ event, calendar, text });
      }
    } catch { /* An unreadable event should not hide other cached events. */ }
  }
  return rows.sort((a, b) => b.event.date.localeCompare(a.event.date) || b.event.time.localeCompare(a.event.time) ||
    a.event.title.localeCompare(b.event.title));
}

export function searchCalendarEvents(rows: readonly CalendarSearchRow[], query: string) {
  const terms = searchTerms(query);
  return terms.length ? rows.filter(({ text }) => terms.every((term) => text.includes(term))) : [];
}
