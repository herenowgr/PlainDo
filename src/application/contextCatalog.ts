// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { renameContextTag, replaceContextTag } from './collectionEdits.ts';
import { readRecords } from '../core/models/collection.ts';
import type { LocatedRecord } from '../core/models/collection.ts';
import { isSavedContext, uniqueContexts } from '../core/models/contexts.ts';
import { parseRecord } from '../core/parser/parseDocument.ts';
import { advanceJournal, journalChange } from '../repository/localJournal.ts';
import type { JournalDocument } from '../repository/localJournal.ts';

export function contextCatalog(catalog: JournalDocument['contexts'], records: readonly LocatedRecord[]) {
  const counts = new Map<string, number>();
  for (const { record } of records) {
    for (const name of new Set(record.contexts)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const stored = [...catalog?.saved ?? [], ...catalog?.pending ?? []].filter((name) => !catalog?.removed?.includes(name));
  return uniqueContexts([...stored, ...counts.keys()]).sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, count: counts.get(name) ?? 0 }));
}

export function addContext(journal: JournalDocument, input: string) {
  const name = input.trim().replace(/^@/u, '');
  if (!isSavedContext(name)) throw new Error('Enter a single context name without spaces.');
  if (contextCatalog(journal.contexts, readRecords(journal.snapshot.collection)).some((entry) => entry.name === name)) {
    throw new Error('That context already exists.');
  }
  const { saved = [], pending = [], removed = [] } = journal.contexts ?? {};
  return advanceJournal(journal, {
    contexts: { saved, pending: uniqueContexts([...pending, name]), removed: removed.filter((entry) => entry !== name) },
  });
}

export function changeContext(journal: JournalDocument, name: string, replacement: string | null) {
  const { snapshot } = journal;
  const records = readRecords(snapshot.collection);
  const catalog = contextCatalog(journal.contexts, records);
  const context = catalog.find((entry) => entry.name === name);
  if (!context) throw new Error('This context has changed. Choose it again.');
  if (replacement === null && context.count) throw new Error('Remove this context from its records before deleting it.');
  const nextName = replacement?.trim().replace(/^@/u, '');
  if (nextName === name) return journal;
  if (replacement !== null && !isSavedContext(nextName)) throw new Error('Enter a single context name without spaces.');
  if (catalog.some((entry) => entry.name === nextName)) throw new Error('That context already exists.');
  if (journal.calendarTransfers?.some(({ record }) => parseRecord(record.raw)?.contexts.includes(name))) {
    throw new Error('Wait for the calendar transfer to finish before changing this context.');
  }

  const rename = (raw: string) => nextName ? replaceContextTag(raw, name, nextName) : raw;
  const proposed = journalChange(journal, {
    ...snapshot,
    collection: nextName ? renameContextTag(snapshot.collection, name, nextName) : snapshot.collection,
    undo: null,
    occurrences: nextName ? snapshot.occurrences?.map(({ archived, next }) => ({ archived: rename(archived), next: next.map(rename) })) : snapshot.occurrences,
    ticklerHold: nextName && snapshot.ticklerHold
      ? { ...snapshot.ticklerHold, lines: snapshot.ticklerHold.lines.map(rename) } : snapshot.ticklerHold,
  }, 'edit');
  const saved = proposed.contexts?.saved ?? [];
  const pending = (proposed.contexts?.pending ?? []).filter((entry) => entry !== name);
  if (nextName && !saved.includes(nextName)) pending.push(nextName);
  const removed = (proposed.contexts?.removed ?? []).filter((entry) => entry !== nextName);
  return { ...proposed, contexts: { saved, pending: uniqueContexts(pending), removed: uniqueContexts([...removed, name]) } };
}
