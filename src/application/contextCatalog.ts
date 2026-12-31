// SPDX-License-Identifier: MIT
import { applyChanges, replaceContextTag } from './collectionEdits.ts';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { isSavedContext, uniqueContexts } from '@plaindo/gtdtxt-core/models/contexts';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { recordKey } from '../core/rules/relationships.ts';
import { advanceJournal, journalChange } from '../repository/localJournal.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { readContextIcon, withContextIcon } from './contextIcons.ts';

export function reusableContextNames(catalog: JournalDocument['contexts']) {
  return uniqueContexts([...catalog?.saved ?? [], ...catalog?.pending ?? []])
    .filter((name) => !catalog?.removed?.includes(name) && !catalog?.catalogRemoved?.includes(name));
}

export function contextCatalog(catalog: JournalDocument['contexts'], records: readonly LocatedRecord[]) {
  const counts = new Map<string, number>();
  for (const { record } of records) {
    for (const name of new Set(record.contexts)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const stored = reusableContextNames(catalog);
  return uniqueContexts([...stored, ...counts.keys()]).sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, count: counts.get(name) ?? 0 }));
}

export function addContext(journal: JournalDocument, input: string) {
  const name = input.trim().replace(/^@/u, '');
  if (!isSavedContext(name)) throw new Error('Enter a single context name without spaces.');
  if (reusableContextNames(journal.contexts).includes(name)) {
    throw new Error('That context already exists.');
  }
  const { saved = [], pending = [], removed = [], catalogRemoved = [] } = journal.contexts ?? {};
  const stillRemoving = catalogRemoved.filter((entry) => entry !== name);
  return advanceJournal(journal, {
    contexts: { saved, pending: uniqueContexts([...pending, name]), removed: removed.filter((entry) => entry !== name),
      ...(stillRemoving.length && { catalogRemoved: stillRemoving }) },
  });
}

export function removeReusableContext(journal: JournalDocument, name: string) {
  if (!journal.contexts || !reusableContextNames(journal.contexts).includes(name)) {
    throw new Error('This context is no longer in the reusable catalog.');
  }
  return advanceJournal(journal, {
    contexts: { ...journal.contexts, pending: journal.contexts.pending.filter((entry) => entry !== name),
      catalogRemoved: uniqueContexts([...journal.contexts.catalogRemoved ?? [], name]) },
  });
}

export function changeContext(journal: JournalDocument, name: string, replacement: string | null, confirmedCount?: number) {
  const { snapshot } = journal;
  const records = readRecords(snapshot.collection);
  const catalog = contextCatalog(journal.contexts, records);
  const context = catalog.find((entry) => entry.name === name);
  if (!context) throw new Error('This context has changed. Choose it again.');
  if (replacement === null && (confirmedCount ?? 0) !== context.count) {
    throw new Error('Confirm the current number of records that use this context before deleting it.');
  }
  const nextName = replacement?.trim().replace(/^@/u, '');
  if (nextName === name) return journal;
  if (replacement !== null && !isSavedContext(nextName)) throw new Error('Enter a single context name without spaces.');
  if (catalog.some((entry) => entry.name === nextName)) throw new Error('That context already exists.');
  if (journal.calendarTransfers?.some(({ record }) => parseRecord(record.raw)?.contexts.includes(name))) {
    throw new Error('Wait for the calendar transfer to finish before changing this context.');
  }

  const rewrite = (raw: string) => nextName
    ? replaceContextTag(raw, name, nextName)
    : raw.replace(/\S+/gu, (token) => token === `@${name}` ? '' : token);
  const changes = new Map(records.filter(({ record }) => record.contexts.includes(name)).map((row) => {
    const raw = rewrite(row.raw);
    if (!nextName) {
      const expected = { ...row.record, contexts: row.record.contexts.filter((entry) => entry !== name) };
      if (JSON.stringify(parseRecord(raw)) !== JSON.stringify(expected)) {
        throw new Error('One record needs a description or a formatting correction before this context can be removed.');
      }
    }
    return [recordKey(row), raw] as const;
  }));
  const proposed = journalChange(journal, {
    ...snapshot,
    collection: applyChanges(snapshot.collection, changes),
    undo: null,
    occurrences: snapshot.occurrences?.map(({ archived, next }) => ({ archived: rewrite(archived), next: next.map(rewrite) })),
    ticklerHold: snapshot.ticklerHold
      ? { ...snapshot.ticklerHold, lines: snapshot.ticklerHold.lines.map(rewrite) } : snapshot.ticklerHold,
  }, 'edit');
  const saved = proposed.contexts?.saved ?? [];
  const pending = (proposed.contexts?.pending ?? []).filter((entry) => entry !== name);
  if (nextName && !reusableContextNames(proposed.contexts).includes(nextName)) pending.push(nextName);
  const removed = (proposed.contexts?.removed ?? []).filter((entry) => entry !== nextName);
  const catalogRemoved = (proposed.contexts?.catalogRemoved ?? []).filter((entry) => entry !== nextName);
  const icon = readContextIcon(proposed.contextIcons, name);
  const icons = icon === 'default' ? proposed.contextIcons : withContextIcon(proposed.contextIcons, name, 'default');
  return { ...proposed, contexts: { saved, pending: uniqueContexts(pending), removed: uniqueContexts([...removed, name]),
    ...(catalogRemoved.length && { catalogRemoved }) },
    contextIcons: nextName ? withContextIcon(icons, nextName, icon) : icons };
}
