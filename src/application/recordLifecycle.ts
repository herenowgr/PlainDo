// SPDX-License-Identifier: MIT
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { CollectionFile } from '../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { serializeDocument } from '@plaindo/gtdtxt-core/serializer/serializeDocument';
import { metadataValues, recordKey } from '../core/rules/relationships.ts';
import { omitMetadata } from '@plaindo/gtdtxt-core/serializer/recordText';
import {
  archiveClosedRecord, closeRecordChange as closeWithArchive, closureImpact, restoreRecord,
} from '@plaindo/gtdtxt-core/writing/recordLifecycle';
import { appendLines, applyChanges } from './collectionEdits.ts';
import { unchangedSuccessor } from './recurringActions.ts';
import type { OccurrenceProof } from './recurringActions.ts';

export * from '@plaindo/gtdtxt-core/writing/recordLifecycle';

type CloseOptions = Parameters<typeof closeWithArchive>[2];
type Selection = Parameters<typeof closeWithArchive>[1];
const originField = new Set(['from']);

type Impact = ReturnType<typeof closureImpact>;
type Availability = Parameters<typeof closureImpact>[3];
export type DescendantRecurrenceRequest = NonNullable<Impact['descendantRecurrence']>[number];
export type RecurrenceSelection = NonNullable<CloseOptions['recurrence']>;
export type DescendantRecurrenceSelection = Pick<DescendantRecurrenceRequest, 'line' | 'raw'> & { recurrence: RecurrenceSelection };

export function completionQuestion(collection: Collection, row: LocatedRecord, today: string,
  availability: Availability, reason?: string) {
  if (reason) throw new Error(reason);
  const impact = closureImpact(collection, row, today, availability);
  if (!impact.descendants && row.file !== 'projects.txt' && !impact.recurrenceWarning && !impact.recurrenceChoices) return;
  return { kind: 'complete' as const, ...impact };
}

export function cancellationQuestion(collection: Collection, row: LocatedRecord) {
  return { kind: 'cancel' as const, ...closureImpact(collection, row) };
}

export function closeRecordAction(collection: Collection, row: LocatedRecord,
  options: Pick<CloseOptions, 'outcome' | 'descendants' | 'cancelExclusive' | 'recurrence'> & {
    shown?: readonly DescendantRecurrenceRequest[]; picked?: readonly DescendantRecurrenceSelection[];
  }, availability: Availability, date: () => string, shouldArchive: () => boolean) {
  const { outcome, descendants, cancelExclusive, recurrence, shown, picked } = options;
  let descendantRecurrence: Record<number, RecurrenceSelection> | undefined;
  if (shown && descendants === 'complete') {
    // Choices apply only to the same subtasks the dialog showed.
    const latest = closureImpact(collection, row, date(), availability).descendantRecurrence ?? [];
    const same = latest.length === shown.length && latest.every((child) =>
      shown.some((seen) => seen.line === child.line && seen.raw === child.raw));
    if (!same) throw new Error('The subtasks changed. Review the completion choices again.');
    descendantRecurrence = {};
    for (const child of latest.filter((entry) => entry.recurrenceChoices)) {
      const choice = picked?.find((entry) => entry.line === child.line && entry.raw === child.raw);
      if (!choice) throw new Error('Choose how each repeating subtask continues.');
      descendantRecurrence[child.line] = choice.recurrence;
    }
  }
  const archiveCompleted = shouldArchive();
  const result = closeRecordChange(collection, row, { ...availability, outcome, date: date(), descendants,
    cancelExclusive, recurrence, descendantRecurrence, archiveCompleted });
  const message = result.proof ? 'Completed · next occurrence created'
    : outcome === 'cancelled' ? 'Cancelled and archived' : archiveCompleted ? 'Completed and archived' : 'Completed';
  return { ...result, message };
}

export function archiveLegacyChange(collection: Collection, row: LocatedRecord) {
  return { collection: archiveClosedRecord(collection, row), message: 'Closed item archived' };
}

export function archiveListChange(collection: Collection, source: CollectionFile) {
  const result = archiveClosedList(collection, source);
  if (!result.count) return;
  return { collection: result.collection, message: `Archived ${result.count} ${result.count === 1 ? 'item' : 'items'}` };
}

/** Only dated archive slots exchange text. The BOM and each line ending stay in place. */
export function sortArchiveText(text: string): string {
  const document = parseDocument(text, 'done.txt');
  const dated = document.lines.flatMap((line, index) =>
    line.record?.closureDate ? [{ index, line, date: line.record.closureDate }] : []);
  const ordered = [...dated].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  for (const [position, { index }] of dated.entries()) {
    document.lines[index] = { ...ordered[position].line, ending: document.lines[index].ending };
  }
  return serializeDocument(document);
}

export function reopenClosedChange(collection: Collection, row: LocatedRecord, proof: OccurrenceProof | undefined,
  duplicate: boolean, date: () => string) {
  return {
    collection: reopenClosedRecord(collection, row, duplicate ? { duplicateOn: date() } : { proof }),
    message: duplicate ? 'Added as a new action' : 'Reopened',
  };
}

export function closeRecordChange(collection: Collection, selection: Selection, options: CloseOptions) {
  // The App keeps completed records in their list unless the setting asks for the archive.
  return closeWithArchive(collection, selection, { ...options, archiveCompleted: options.outcome !== 'completed' || !!options.archiveCompleted });
}

export function archiveClosedList(collection: Collection, source: CollectionFile) {
  if (source === 'done.txt') return { collection, count: 0 };
  const closed = readRecords(collection).filter((row) => row.file === source && row.record.status !== 'open');
  if (!closed.length) return { collection, count: 0 };

  const lines = closed.map(({ raw }) => {
    const withoutOrigin = omitMetadata(raw, originField);
    return source === 'todo.txt' ? withoutOrigin : `${withoutOrigin.trimEnd()} from:${source.slice(0, -4)}`;
  });
  const next = applyChanges(collection, new Map(closed.map((row) => [recordKey(row), null])));
  next['done.txt'] = appendLines(next['done.txt'], lines);
  return { collection: next, count: closed.length };
}

export function retainOccurrenceProof(records: readonly LocatedRecord[], proof: OccurrenceProof): boolean {
  const closed = records.filter((row) => (row.file === 'todo.txt' || row.file === 'done.txt') &&
    row.record.status === 'completed' && row.raw === proof.archived);
  if (closed.length !== 1) return false;
  if (closed[0].file === 'done.txt') return !!unchangedSuccessor(records, proof);

  // A retained action will have this same archive text. Validate the successor
  // with Core's existing identity and reference checks before keeping its proof.
  const archiveLine = records.reduce((line, row) => row.file === 'done.txt' ? Math.max(line, row.line + 1) : line, 0);
  const withArchive = records.map((row): LocatedRecord => row === closed[0] ? { ...row, file: 'done.txt', line: archiveLine } : row);
  return !!unchangedSuccessor(withArchive, proof);
}

export function canReopenAsDuplicate(row: LocatedRecord): boolean {
  return row.file === 'todo.txt' && row.record.status === 'completed' && metadataValues(row, 'rec').length > 0;
}

export function reopenClosedRecord(collection: Collection, selection: Selection, options?: Parameters<typeof restoreRecord>[2]): Collection {
  const archived = archiveClosedRecord(collection, selection);
  const lines = parseDocument(archived['done.txt'], 'done.txt').lines;
  const closed = { file: 'done.txt' as const, line: lines.length - 1, raw: lines.at(-1)!.raw };
  const reopened = restoreRecord(archived, closed, options);
  if (options?.duplicateOn) {
    const source = selection.file;
    const added = parseDocument(reopened[source].slice(archived[source].length), source).lines.filter((line) => line.raw);
    reopened[source] = appendLines(collection[source], added.map((line) => line.raw));
  }
  reopened['done.txt'] = collection['done.txt'];
  return reopened;
}
