// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { calendarWallTime, deviceTimeZone, offsetDays } from './events.ts';
import type { CalendarOccurrence } from './events.ts';

const dayMillis = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / dayMillis;

export function rescheduleDraft(event: CalendarOccurrence, origin: string, day: string, minute?: number) {
  const { draft } = event;
  const shift = dayNumber(day) - dayNumber(origin);
  if (minute === undefined || event.allDay || origin !== event.date) {
    return { ...draft, date: offsetDays(draft.date, shift), endDate: offsetDays(draft.endDate, shift) };
  }
  const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  if (day === event.date && time === event.time) return draft;
  const shownStart = Date.parse(`${event.date}T${event.time}`);
  const shownEnd = Date.parse(`${event.endDate}T${event.endTime}`);
  const target = new Date(`${day}T${time}`);
  const deviceZone = deviceTimeZone();
  if (calendarWallTime(target, deviceZone).slice(0, 16) !== `${day}T${time}`) {
    throw new Error('That local time does not exist on this date.');
  }
  const zone = draft.zone === 'floating' ? deviceZone : draft.zone;
  const start = calendarWallTime(target, zone);
  const end = calendarWallTime(new Date(target.getTime() + shownEnd - shownStart), zone);
  return { ...draft, date: start.slice(0, 10), start: start.slice(11, 16), endDate: end.slice(0, 10), end: end.slice(11, 16) };
}
