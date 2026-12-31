// SPDX-License-Identifier: MIT
import { emptyEventDraft, offsetDays, overlapsCalendarDays } from './events.ts';
import type { CalendarOccurrence } from './events.ts';
import type { CalendarCollection } from './calendars.ts';

/** Dates by holiday name. `2026-03-20/4` starts on that date and lasts four days. */
export type HolidayCountry = { name: string; holidays: Record<string, string[]> };
export type HolidayData = { countries: Record<string, HolidayCountry> };
export type ContactBirthday = { id: string; name: string; date: string };

const holidayUrl = 'https://holidays.plaindo.invalid/';
const birthdayUrl = 'https://birthdays.plaindo.invalid/';
// PlainDo shows these days itself. They are never saved in a calendar or a list.
export const holidayCalendar: CalendarCollection = { url: holidayUrl, name: 'Holidays', color: '#e0a03a', access: 'read-only', visible: true };
export const birthdayCalendar: CalendarCollection = { url: birthdayUrl, name: 'Contact birthdays', color: '#d36ab4', access: 'read-only', visible: true };
export const isPlainDoDay = (event: CalendarOccurrence) => event.source.calendar === holidayUrl || event.source.calendar === birthdayUrl;

function allDay(calendar: string, key: string, title: string, date: string, days = 1): CalendarOccurrence {
  const draft = { ...emptyEventDraft(date, calendar), title, allDay: true, endDate: offsetDays(date, days) };
  return {
    key: `${calendar}${key}/${date}`, uid: key, source: { calendar, url: `${calendar}${encodeURIComponent(key)}.ics`, data: '' },
    title, date, lastDate: offsetDays(date, days - 1), time: '', endTime: '', endDate: offsetDays(date, days),
    allDay: true, recurring: false, writable: false, reminders: [], draft, series: draft,
  };
}

/** Holidays that touch the days from `from` up to, but not including, `to`. */
export function holidayEvents(country: HolidayCountry, from: string, to: string): CalendarOccurrence[] {
  return Object.entries(country.holidays).flatMap(([name, dates]) => dates.flatMap((entry) => {
    const [date, days = '1'] = entry.split('/');
    const event = allDay(holidayUrl, name, name, date, Number(days));
    return overlapsCalendarDays(event, from, to) ? [event] : [];
  }));
}

/** Contacts store a birthday as 1990-05-12, 19900512 or, without a year, --05-12. */
export function birthdayMonthDay(value: string) {
  const match = /^(?:(\d{4})-?|--)(\d{2})-?(\d{2})(?:$|T)/u.exec(value.trim());
  if (!match) return;
  const [, year, month, day] = match;
  const valid = new Date(Date.UTC(2000, Number(month) - 1, Number(day)));
  if (valid.toISOString().slice(5, 10) !== `${month}-${day}`) return;
  return { year: year ? Number(year) : undefined, monthDay: `${month}-${day}` };
}

export function birthdayEvents(contacts: readonly ContactBirthday[], from: string, to: string): CalendarOccurrence[] {
  const found = new Map<string, CalendarOccurrence>();
  for (const { id, name, date } of contacts) {
    const birthday = birthdayMonthDay(date);
    if (!birthday || !name.trim()) continue;
    for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
      if (birthday.year && year < birthday.year) continue;
      const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
      const day = `${String(year).padStart(4, '0')}-${birthday.monthDay === '02-29' && !leap ? '02-28' : birthday.monthDay}`;
      if (day < from || day >= to) continue;
      // Android can return several birthday rows for one contact.
      const same = `${id}/${day}`;
      if (!found.has(same)) found.set(same, allDay(birthdayUrl, id, `${name.trim()}’s birthday`, day));
    }
  }
  return [...found.values()];
}
