// SPDX-License-Identifier: MIT
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { readRecords } from '../core/models/collection.ts';
import type { CollectionFile } from '../core/models/document.ts';
import { parseDocument } from '../core/parser/parseDocument.ts';
import { metadataValues, recordKey } from '../core/rules/relationships.ts';
import { omitMetadata } from '../core/serializer/recordText.ts';
import {
  archiveClosedRecord, archiveOrigin, closeRecordChange as closeWithArchive, restoreRecord,
} from '@plaindo/gtdtxt-core/writing/recordLifecycle';
import { appendLines, applyChanges } from './collectionEdits.ts';
import { unchangedSuccessor } from './recurringActions.ts';
import type { OccurrenceProof } from './recurringActions.ts';

export * from '@plaindo/gtdtxt-core/writing/recordLifecycle';

type CloseOptions = Parameters<typeof closeWithArchive>[2] & { archiveCompleted?: boolean };
type Selection = Parameters<typeof closeWithArchive>[1];
const originField = new Set(['from']);

function appendRetainedLines(text: string, original: string, lines: readonly string[]): string {
  if (/[\r\n]/u.test(text)) return appendLines(text, lines);
  // Closing the last record can remove the very line that carried the list's ending style.
  const document = parseDocument(original);
  const ending = document.lines.find((line) => line.ending)?.ending;
  if (!ending) return appendLines(text, lines);
  const separator = text.length > document.bom.length ? ending : '';
  return text + separator + lines.join(ending) + (document.lines.at(-1)?.ending ? ending : '');
}

export function closeRecordChange(collection: Collection, selection: Selection, options: CloseOptions) {
  const closed = closeWithArchive(collection, selection, options);
  if (options.outcome !== 'completed' || options.archiveCompleted) return closed;

  // Core plans the whole closure, including cancelled members, dependencies and successors.
  // Put only its newly completed rows in their original lists before persisting the result.
  const next = { ...closed.collection };
  const archive = collection['done.txt'];
  const archived: string[] = [];
  const completed = new Map<CollectionFile, string[]>();
  const additions = parseDocument(next['done.txt'].slice(archive.length), 'done.txt').lines;
  for (const [line, { raw, record }] of additions.entries()) {
    if (!raw) continue;
    const source = record?.status === 'completed' ? archiveOrigin({ file: 'done.txt', line, raw, record }) : undefined;
    if (!source) {
      archived.push(raw);
      continue;
    }
    const rows = completed.get(source) ?? [];
    rows.push(omitMetadata(raw, originField));
    completed.set(source, rows);
  }
  for (const [file, rows] of completed) next[file] = appendRetainedLines(next[file], collection[file], rows);
  next['done.txt'] = appendLines(archive, archived);
  return { ...closed, collection: next };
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
