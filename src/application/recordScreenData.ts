// SPDX-License-Identifier: MIT
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import type { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import { dueDate, selectViewRows } from '@plaindo/gtdtxt-core/rules/views';
import type { ViewFilters } from '@plaindo/gtdtxt-core/rules/views';
import type { CollectionFile } from '../core/models/document.ts';
import { indexIdentities, metadataValues, recordKey } from '../core/rules/relationships.ts';
import type { projectCoverage } from './projectCoverage.ts';

type ListName = 'Home' | 'Next Actions' | CollectionFile;
type Actions = ReturnType<typeof actionViews>;
type Coverage = ReturnType<ReturnType<typeof projectCoverage>>;

function listRecords(records: readonly LocatedRecord[], file: CollectionFile) {
  return records.filter((row) => row.file === file && (file === 'done.txt' || row.record.status === 'open'));
}

export function listCount(records: readonly LocatedRecord[], actions: Actions, file: ListName) {
  if (file === 'Next Actions') return actions.next.length;
  if (file === 'todo.txt') return actions.all.length;
  return file === 'Home' ? 0 : listRecords(records, file).length;
}

export function rowsForList(records: readonly LocatedRecord[], actions: Actions, file: ListName | null,
  verified: ReadonlyMap<string, unknown>, coverage: (row: LocatedRecord) => Coverage,
  formatSchedule: (schedule: Coverage['schedule']) => string | undefined) {
  if (file === 'Next Actions') return actions.next;
  if (file === 'todo.txt') return actions.all;
  if (!file || file === 'Home') return [];
  return listRecords(records, file).map((row) => {
    if (file !== 'projects.txt') {
      return { ...row, reason: actions.issue(row),
        completionBlock: file === 'waitingfor.txt' ? actions.completionBlock(row) : undefined,
        verifiedSuccessor: file === 'done.txt' && verified.has(row.raw) };
    }
    const detail = coverage(row);
    const scheduled = formatSchedule(detail.schedule);
    return { ...row, completionBlock: actions.completionBlock(row),
      needsAttention: detail.needsAttention,
      availableCount: detail.available.length,
      reason: detail.schedule?.kind !== 'calendar' && scheduled
        ? [scheduled, detail.reason].filter(Boolean).join(' · ')
        : detail.reason || scheduled || (detail.needsAttention ? 'Needs a next step' : undefined) };
  });
}

export function selectRecordRows<T extends LocatedRecord>(rows: readonly T[], filters: ViewFilters,
  today: string, availableKeys: ReadonlySet<string>) {
  if (!filters.availableOnly) return selectViewRows(rows, filters, today);
  return selectViewRows(rows.filter((row) => availableKeys.has(recordKey(row))), { ...filters, availableOnly: false }, today);
}

function overdue(row: LocatedRecord, today: string) {
  const due = dueDate(row);
  return !!due && due < today;
}

export function rowsForSubset<T extends LocatedRecord>(rows: T[], subset: 'overdue' | 'follow-ups' | undefined, today: string) {
  return subset === 'overdue' ? rows.filter((row) => overdue(row, today))
    : subset === 'follow-ups' ? rows.filter((row) => dueDate(row) === today) : rows;
}

export function closedRowsForList(records: readonly LocatedRecord[], file: CollectionFile, filters: ViewFilters, today: string) {
  return selectViewRows(records.filter((row) => row.file === file && row.record.status !== 'open'), filters, today);
}

export function homeListCounts(records: readonly LocatedRecord[], actions: Actions, today: string,
  coverage: (row: LocatedRecord) => Coverage) {
  return {
    homeProjectCount: listRecords(records, 'projects.txt').filter((row) => coverage(row).needsAttention).length,
    homeOverdueCount: actions.next.filter((row) => overdue(row, today)).length,
    homeFollowUpCount: listRecords(records, 'waitingfor.txt').filter((row) => dueDate(row) === today).length,
  };
}

export function selectOpenProject(records: readonly LocatedRecord[], raw: string, followRename = false) {
  const matches = records.filter((row) => row.file === 'projects.txt' && row.raw === raw && row.record.status === 'open');
  if (matches.length || !followRename) return matches.length === 1 ? matches[0] : undefined;
  const previous = parseRecord(raw, 'projects.txt');
  if (!previous) return;
  const ids = previous.metadata.filter(({ key }) => key === 'id');
  if (ids.length !== 1) return;
  const renamed = indexIdentities(records).resolve(ids[0].value);
  if (renamed?.file === 'projects.txt' && renamed.record.status === 'open' &&
      renamed.record.projects.join(' ') === previous.projects.join(' ')) return renamed;
}

export function projectFileRows(project: LocatedRecord, detail: Coverage) {
  return [project, ...detail.available, ...detail.blocked, ...detail.waiting]
    .map((row) => ({ row, paths: metadataValues(row, 'file') })).filter(({ paths }) => paths.length > 0);
}
