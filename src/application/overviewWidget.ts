// SPDX-License-Identifier: MIT
import type { CalendarCollection } from '../calendar/calendars.ts';
import type { CalendarOccurrence } from '../calendar/events.ts';
import { offsetDays } from '../calendar/events.ts';
import { calendarCollectionKey, calendarDisplayColor } from '../calendar/calendars.ts';
import { readRecords } from '../core/models/collection.ts';
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { weeklyReview } from '../core/models/weeklyReview.ts';
import { actionViews } from '../core/rules/nextActions.ts';
import { recordKey } from '../core/rules/relationships.ts';
import { dueDate, selectViewRows } from '../core/rules/views.ts';
import type { CustomView } from '../core/rules/views.ts';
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
export type OverviewEvent = { title: string; time: string; color: string; end: number; mailClient?: MailClient };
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

export function overviewEvents(events: readonly CalendarOccurrence[], calendars: readonly CalendarCollection[], day: string,
  time: (value: string) => string): Pick<OverviewDay, 'eventCount' | 'events'> {
  const colors = new Map(calendars.map((calendar) => [calendarCollectionKey(calendar.url), calendarDisplayColor(calendar)]));
  const next = offsetDays(day, 1);
  const shown = events.filter((event) => event.date <= day && event.lastDate >= day);
  return {
    eventCount: shown.length,
    events: shown.map((event) => {
      const mail = mailReference(event.title);
      return {
        title: mail?.title ?? event.title,
        ...(mail && { mailClient: mail.client }),
        time: event.allDay || event.date < day && event.endDate > day ? 'All day' : event.date < day ? `Until ${time(event.endTime)}` : time(event.time),
        color: colors.get(calendarCollectionKey(event.source.calendar)) ?? '',
        end: Date.parse(event.allDay || event.endDate > day ? `${next}T00:00:00` : `${event.endDate}T${event.endTime}:00`),
      };
    }).sort((a, b) => Number(b.time === 'All day') - Number(a.time === 'All day')).slice(0, eventsPerDay),
  };
}
