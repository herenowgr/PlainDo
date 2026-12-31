// SPDX-License-Identifier: MIT
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import type { CalendarOccurrence } from './events.ts';

/** Whether an event is over at `now`. An all-day event is over when its last day ends. */
export function isPastEvent(
  { allDay, lastDate, endDate, endTime }: Pick<CalendarOccurrence, 'allDay' | 'lastDate' | 'endDate' | 'endTime'>, now: Date,
) {
  const today = localDate(now);
  if (allDay) return lastDate < today;
  const time = [now.getHours(), now.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
  return endDate < today || (endDate === today && endTime.slice(0, 5) <= time);
}
