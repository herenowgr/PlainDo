// SPDX-License-Identifier: MIT
import { isCalendarDate } from '../core/models/collection.ts';
import type { LocatedRecord } from '../core/models/collection.ts';
import { projectDetails } from '../core/rules/nextActions.ts';
import type { actionViews } from '../core/rules/nextActions.ts';
import { dependencyIds, metadataValues, recordKey, validRecordId } from '../core/rules/relationships.ts';

type Schedule = { kind: 'calendar' } | { kind: 'starts' | 'tickler'; date: string };

function earliest(dates: readonly (string | undefined)[]) {
  return dates.filter((date) => date !== undefined).sort()[0];
}

export function projectCoverage(records: readonly LocatedRecord[], actions: ReturnType<typeof actionViews>, today: string) {
  const projectDates = new Map<string, string>();
  const prerequisiteDates = new Map<string, string>();
  for (const tickler of records) {
    if (tickler.file !== 'ticklers.txt' || tickler.record.status !== 'open' || !tickler.record.description || actions.issue(tickler)) continue;
    const [date, ...otherDates] = metadataValues(tickler, 't');
    if (otherDates.length || !isCalendarDate(date) || date <= today) continue;
    const [id] = metadataValues(tickler, 'id');
    if (id && validRecordId(id)) prerequisiteDates.set(id, date);
    for (const project of actions.projectsFor(tickler)) {
      const key = recordKey(project);
      const previous = projectDates.get(key);
      if (!previous || date < previous) projectDates.set(key, date);
    }
  }

  return (project: LocatedRecord, linkedEvent: boolean) => {
    const detail = projectDetails(project, records, actions);
    let schedule: Schedule | undefined;
    if (detail.needsAttention) {
      const start = earliest(detail.blocked.map(({ reason, completionBlock }) => {
        // Core resolves the effective start, including a start inherited from a parent.
        if (completionBlock || !reason?.startsWith('Starts ')) return;
        const date = reason.slice('Starts '.length);
        if (isCalendarDate(date) && date > today) return date;
      }));
      const tickler = earliest([projectDates.get(recordKey(project)),
        ...[project, ...detail.blocked].flatMap(dependencyIds).map((id) => prerequisiteDates.get(id))]);
      if (linkedEvent) schedule = { kind: 'calendar' };
      else if (start && (!tickler || start <= tickler)) schedule = { kind: 'starts', date: start };
      else if (tickler) schedule = { kind: 'tickler', date: tickler };
    }
    return { ...detail, schedule, needsAttention: detail.needsAttention && !schedule };
  };
}
