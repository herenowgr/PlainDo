// SPDX-License-Identifier: MIT
import type { LinkSnapshot, ProjectedCalendarLink } from '../../application/projectCalendarLinks.ts';
import { calendarLinkOccurrenceAbsent } from '../../application/projectCalendarIdentity.ts';
import { localMidnight, parseCalendar } from '../../calendar/events.ts';
import type { EventResource } from '../../calendar/events.ts';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';

export type ProjectCalendarStatus = 'today' | 'missing' | 'unverified';
export type VerifiedCalendar = { at: number; uids: ReadonlySet<string>; resources?: readonly EventResource[] };

export function projectCalendarMoment(value: string) {
  return value.length === 10 ? localMidnight(value) : new Date(value);
}

export function isUpcomingProjectEvent(current: LinkSnapshot | undefined, now: number): current is LinkSnapshot {
  return current?.state === 'confirmed' && projectCalendarMoment(current.end).getTime() > now;
}

// Index raw resources so a date window, recurrence filter or pending change cannot look like deletion.
export function projectCalendarUids(resources: readonly EventResource[]): ReadonlySet<string> | undefined {
  const uids = new Set<string>();
  try {
    for (const resource of resources) {
      const events = parseCalendar(resource.data).getAllSubcomponents('vevent');
      if (!events.length) return;
      for (const event of events) {
        const uid = event.getFirstPropertyValue('uid');
        if (typeof uid !== 'string' || !uid) return;
        uids.add(uid);
      }
    }
  } catch { return; }
  return uids;
}

export function projectCalendarStatus(
  link: ProjectedCalendarLink, current: LinkSnapshot | undefined, verified: VerifiedCalendar | undefined, now: number,
): ProjectCalendarStatus | undefined {
  if (current?.state === 'confirmed') {
    if (localDate(projectCalendarMoment(current.start)) === localDate(new Date(now))) return 'today';
    return;
  }
  if (link.snapshot.state === 'missing') return 'missing';
  if (verified && verified.at > Date.parse(link.snapshot.checkedAt)) {
    if (!verified.uids.has(link.uid)) return 'missing';
    const sameUid = verified.resources?.filter(({ data }) => parseCalendar(data).getAllSubcomponents('vevent')
      .some((entry) => entry.getFirstPropertyValue('uid') === link.uid));
    if (sameUid?.length === 1 && calendarLinkOccurrenceAbsent(sameUid[0].data, link.uid, link.occurrence)) return 'missing';
  }
  return 'unverified';
}

type ResolvedLink = { link: ProjectedCalendarLink; current: LinkSnapshot | undefined };

export function orderProjectCalendarRows(rows: readonly ResolvedLink[], now: number): ResolvedLink[] {
  const upcoming: Array<{ row: ResolvedLink; start: number }> = [];
  const remaining: ResolvedLink[] = [];
  for (const row of rows) {
    if (isUpcomingProjectEvent(row.current, now)) {
      const start = projectCalendarMoment(row.current.start).getTime();
      if (Number.isFinite(start)) {
        upcoming.push({ row, start });
        continue;
      }
    }
    remaining.push(row);
  }
  upcoming.sort((first, second) => first.start - second.start);
  return [...upcoming.map(({ row }) => row), ...remaining];
}
