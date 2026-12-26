// SPDX-License-Identifier: MIT
import type { CalendarOccurrence } from './events.ts';
import { formatTime } from '../design/timeFormat.ts';

/** The time of a timed event. An event that ends when it starts shows one time. */
export function eventTimeLabel({ date, time, endDate, endTime }: Pick<CalendarOccurrence, 'date' | 'time' | 'endDate' | 'endTime'>) {
  const [start, end] = [formatTime(time), formatTime(endTime)];
  if (date === endDate && time === endTime) return start;
  // 1:35–2:35 PM names the half of the day once when both times share it.
  return `${date === endDate && start.slice(-3) === end.slice(-3) ? start.replace(/ [AP]M$/u, '') : start}–${end}`;
}
