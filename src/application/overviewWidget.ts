// SPDX-License-Identifier: MIT
import type { CalendarCollection } from '../calendar/calendars.ts';
import type { CalendarOccurrence } from '../calendar/events.ts';
import { calendarInstant, offsetDays, overlapsCalendarDays, parseCalendar } from '../calendar/events.ts';
import ICAL from 'ical.js';
import { calendarCollectionKey, calendarDisplayColor } from '../calendar/calendars.ts';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { weeklyReview } from '../core/models/weeklyReview.ts';
import { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import { recordKey } from '../core/rules/relationships.ts';
import { dueDate, selectViewRows } from '@plaindo/gtdtxt-core/rules/views';
import type { CustomView } from '@plaindo/gtdtxt-core/rules/views';
import { samplePath } from './checklists.ts';
import { mailReference, type MailClient } from './mailReference.ts';
import { projectCoverage } from './projectCoverage.ts';
import { activateTicklers } from './ticklers.ts';
import { openWeeklyReviews } from './weeklyReview.ts';

/** Enough days for the widget to stay right while PlainDo is closed for a while. */
export const overviewDays = 7;
const eventsPerDay = 6;

export type OverviewCounts = {
  inbox: number; next: number; overdue: number; projects: number; followUps: number;
  /** Shown only while a Weekly Review is due or in progress. */
  review: '' | 'Due today' | 'Continue';
  views: { id: string; name: string; count: number }[];
};
type OverviewEvent = { title: string; time: string; color: string; end: number; mailClient?: MailClient };
export type OverviewDay = OverviewCounts & { date: string; eventCount: number; events: OverviewEvent[] };

/** What Home would show on each day if nothing else changed: due ticklers reach Inbox and start dates arrive. */
export function overviewCounts({ collection, ticklerHold, views, availability, scheduled, reviewActive }: {
  collection: Collection;
  ticklerHold?: Parameters<typeof activateTicklers>[2];
  views: readonly CustomView[];
  availability?: Parameters<typeof actionViews>[2];
  /** A project whose next step is a linked calendar event. */
  scheduled: (row: LocatedRecord) => boolean;
  reviewActive: boolean;
}, day: string): OverviewCounts {
  const records = readRecords(activateTicklers(collection, day, ticklerHold).collection);
  const actions = actionViews(records, day, availability);
  const coverage = projectCoverage(records, actions, day);
  const available = new Set(actions.next.map(recordKey));
  const open = (file: LocatedRecord['file']) => records.filter((row) => row.file === file && row.record.status === 'open');
  const due = openWeeklyReviews(records).find((row) => {
    const review = weeklyReview(row);
    return review?.path === samplePath && review.date <= day;
  });
  const blocked = due && actions.all.find((row) => recordKey(row) === recordKey(due))?.reason;
  return {
    inbox: open('inbox.txt').length,
    next: actions.next.length,
    overdue: actions.next.filter((row) => (dueDate(row) ?? day) < day).length,
    projects: open('projects.txt').filter((row) => coverage(row, scheduled(row)).needsAttention).length,
    followUps: open('waitingfor.txt').filter((row) => dueDate(row) === day).length,
    review: reviewActive ? 'Continue' : due && !blocked ? 'Due today' : '',
    views: views.filter(({ pinned }) => pinned).map(({ id, name, filters }) => ({ id, name, count: (filters.availableOnly
      ? selectViewRows(records.filter((row) => available.has(recordKey(row))), { ...filters, availableOnly: false }, day)
      : selectViewRows(records, filters, day)).length })),
  };
}

function eventEnd(event: CalendarOccurrence) {
  const { draft, source } = event;
  const seconds = (event.endSecond ?? 0) * 1000;
  if (!draft || draft.zone === 'floating' || event.editRestriction === 'zone') {
    return Date.parse(`${event.endDate}T${event.endTime}:00`) + seconds;
  }
  // The display clock repeats during a fall-back. Use the event's original
  // instant, or the end of this occurrence in the series time zone.
  const root = parseCalendar(source.data);
  const items = root.getAllSubcomponents('vevent').filter((item) => item.getFirstPropertyValue('uid') === event.uid);
  const master = items.find((item) => !item.hasProperty('recurrence-id'));
  const occurrence = event.recurrence?.toString();
  // An Android series stores an exact instant only for its own start. An
  // exception has its own times and must take precedence over the master.
  const item = occurrence ? items.find((entry) => entry.getFirstPropertyValue('recurrence-id')?.toString() === occurrence)
    ?? (master?.getFirstPropertyValue('dtstart')?.toString() === occurrence ? master : undefined) : master;
  if (item) {
    const end = item.getFirstProperty('dtend');
    const exact = end?.getParameter('x-plaindo-instant');
    if (typeof exact === 'string' && Number.isFinite(Date.parse(exact))) return Date.parse(exact);
    const value = end?.getFirstValue();
    if (value instanceof ICAL.Time && (!event.recurring || value.zone === ICAL.Timezone.utcTimezone)) {
      return value.toJSDate().getTime();
    }
    const start = item.getFirstProperty('dtstart')?.getParameter('x-plaindo-instant');
    const duration = item.getFirstPropertyValue('duration');
    if (!end && typeof start === 'string' && Number.isFinite(Date.parse(start)) && duration instanceof ICAL.Duration) {
      return Date.parse(start) + duration.toSeconds() * 1000;
    }
  }
  return calendarInstant(draft.endDate, draft.end, draft.zone, root).getTime() + seconds;
}

export function overviewEvents(events: readonly CalendarOccurrence[], calendars: readonly CalendarCollection[], day: string,
  time: (value: string) => string): Pick<OverviewDay, 'eventCount' | 'events'> {
  const colors = new Map(calendars.map((calendar) => [calendarCollectionKey(calendar.url), calendarDisplayColor(calendar)]));
  const next = offsetDays(day, 1);
  const allDay = (event: CalendarOccurrence) => event.allDay || event.date < day && event.endDate > day;
  const shown = events.filter((event) => overlapsCalendarDays(event, day))
    .sort((a, b) => Number(allDay(b)) - Number(allDay(a)));
  const now = Date.now();
  const upcoming: OverviewEvent[] = [];
  for (const event of shown) {
    const end = event.allDay || event.endDate > day ? Date.parse(`${next}T00:00:00`) : eventEnd(event);
    if (end <= now) continue;
    const mail = mailReference(event.title);
    upcoming.push({
      title: mail?.title ?? event.title,
      ...(mail && { mailClient: mail.client }),
      time: allDay(event) ? 'All day' : event.date < day ? `Until ${time(event.endTime)}` : time(event.time),
      color: colors.get(calendarCollectionKey(event.source.calendar)) ?? '',
      end,
    });
    if (upcoming.length === eventsPerDay) break;
  }
  return { eventCount: shown.length, events: upcoming };
}
