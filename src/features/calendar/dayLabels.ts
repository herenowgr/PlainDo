// SPDX-License-Identifier: MIT
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
const dayLabels = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const labelDate = (date: string) => new Date(date + 'T00:00:00Z');
const listDates = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const listDatesWithYear = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const compactListDates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const compactListDatesWithYear = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
/** A date of the files as lists show it. The year appears only when it is not this one. A date that does not exist stays as written. */
export function formatListDate(date: string, today: string, compact = false) {
  if (!isCalendarDate(date)) return date;
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  const formatter = sameYear ? (compact ? compactListDates : listDates) : (compact ? compactListDatesWithYear : listDatesWithYear);
  return formatter.format(labelDate(date));
}
export const formatDay = (date: string) => dayLabels.format(labelDate(date));
