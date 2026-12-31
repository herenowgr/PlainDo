// SPDX-License-Identifier: MIT
import { calendarOccurrences, calendarSearchEntries, offsetDays } from '@plaindo/dav-core/calendar';
import type { CalendarOccurrence, EventResource } from '@plaindo/dav-core/calendar';

export * from '@plaindo/dav-core/calendar';

export function findCalendarOccurrence(resource: EventResource, event: CalendarOccurrence) {
  const candidates = event.recurrence
    ? calendarOccurrences(resource, event.date, offsetDays(event.date, 1)) : calendarSearchEntries(resource);
  return candidates.find(({ key }) => key === event.key);
}

/** Match one day, or a range with an exclusive end. The event's last day is inclusive. */
export function overlapsCalendarDays(event: Pick<CalendarOccurrence, 'date' | 'lastDate'>, from: string, to?: string) {
  return (to === undefined ? event.date <= from : event.date < to) && event.lastDate >= from;
}
