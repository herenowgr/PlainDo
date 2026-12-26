// SPDX-License-Identifier: MIT
import type { CalendarOccurrence } from './events.ts';

export const minutesPerDay = 24 * 60;
type Times = Pick<CalendarOccurrence, 'date' | 'lastDate' | 'time' | 'endDate' | 'endTime' | 'allDay'>;

export function timeMinutes(time: string) {
  const [hours, mins] = time.split(':').map(Number);
  return hours * 60 + mins;
}

/** All-day events, and events with a time that last 24 hours or more, belong above the hours. */
export function aboveHours({ allDay, date, endDate, time, endTime }: Times) {
  if (allDay) return true;
  const days = Math.round((Date.parse(endDate) - Date.parse(date)) / 86_400_000);
  return days * minutesPerDay + timeMinutes(endTime) - timeMinutes(time) >= minutesPerDay;
}

/** Side by side where events overlap. `shortest` is the least number of minutes an event is drawn with. */
export function layoutDay<Event extends Times>(events: readonly Event[], day: string, shortest = 20) {
  const slots = events.map((event) => {
    const start = event.date < day ? 0 : timeMinutes(event.time);
    const end = event.endDate > day ? minutesPerDay : timeMinutes(event.endTime);
    return { event, start, end: Math.min(minutesPerDay, Math.max(start + shortest, end)), lane: 0 };
  }).sort((a, b) => a.start - b.start || b.end - a.end);
  const groups: { slots: typeof slots; laneEnds: number[]; end: number }[] = [];

  for (const slot of slots) {
    let group = groups.at(-1);
    if (!group || slot.start >= group.end) {
      group = { slots: [], laneEnds: [], end: slot.end };
      groups.push(group);
    }
    const freeLane = group.laneEnds.findIndex((end) => end <= slot.start);
    slot.lane = freeLane === -1 ? group.laneEnds.length : freeLane;
    group.laneEnds[slot.lane] = slot.end;
    group.end = Math.max(group.end, slot.end);
    group.slots.push(slot);
  }
  return groups.map(({ slots, laneEnds }) => ({ slots, lanes: laneEnds.length }));
}

/** One line per event across the days it touches. Events of several days come first, so each stays one straight bar. */
export function packDays<Event extends Times>(events: readonly Event[], days: readonly string[]) {
  const last = days.length - 1;
  const several = (event: Times) => Number(event.lastDate > event.date);
  const taken: boolean[][] = [];
  return events.filter((event) => event.lastDate >= days[0] && event.date <= days[last])
    .map((event) => ({ event, from: Math.max(0, days.indexOf(event.date)),
      to: event.lastDate >= days[last] ? last : days.indexOf(event.lastDate), lane: 0 }))
    .sort((a, b) => several(b.event) - several(a.event) || a.from - b.from ||
      (several(a.event) ? b.to - a.to : 0) || Number(b.event.allDay) - Number(a.event.allDay) || a.event.time.localeCompare(b.event.time))
    .map((bar) => {
      const free = taken.findIndex((lane) => !lane.slice(bar.from, bar.to + 1).some(Boolean));
      bar.lane = free === -1 ? taken.length : free;
      const lane = taken[bar.lane] ??= [];
      for (let day = bar.from; day <= bar.to; day++) lane[day] = true;
      return bar;
    });
}

/**
 * What each day of a month row shows in `room` lines. When a day has more, its last line counts the rest.
 * `span` is set where a bar begins or comes back into view: the number of days its title can run across.
 */
export function monthRow<Event extends Times>(events: readonly Event[], days: readonly string[], room: number) {
  const bars = packDays(events, days);
  const shown = days.map((_, day) => {
    const daily = bars.filter(({ from, to }) => from <= day && to >= day);
    const limit = daily.some(({ lane }) => lane >= room) ? room - 1 : room;
    return { daily, visible: daily.filter(({ lane }) => lane < limit) };
  });
  return shown.map(({ daily, visible }, day) => ({
    count: daily.length,
    hidden: daily.length - visible.length,
    bars: visible.map((bar) => {
      let end = day;
      while (end < bar.to && shown[end + 1].visible.includes(bar)) end++;
      return { event: bar.event, lane: bar.lane, starts: bar.event.date >= days[day], ends: bar.event.lastDate <= days[day],
        span: day > bar.from && shown[day - 1].visible.includes(bar) ? 0 : end - day + 1 };
    }),
  }));
}
