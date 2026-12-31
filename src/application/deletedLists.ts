// SPDX-License-Identifier: MIT
import { collectionFiles } from '../core/models/document.ts';
import type { CollectionFile } from '../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { advanceJournal, journalChange } from '../repository/localJournal.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import type { DavState } from '../sync/webdav/types.ts';

/** The kept copies whose list is known to have been replaced by a new empty file. */
export function restorableLists(webdav?: DavState) {
  return webdav?.deletedLists?.filter(({ creating }) => !creating) ?? [];
}

/** Put back the last copy of a deleted list, above anything added since, without repeating records that exist elsewhere. */
export function restoreDeletedList(journal: JournalDocument, file: CollectionFile): JournalDocument {
  const { collection } = journal.snapshot;
  const copies = restorableLists(journal.webdav).filter((list) => list.file === file);
  if (!copies.length) throw new Error('This list was already restored.');
  const current = parseDocument(collection[file]);
  const existing = new Map<string, number>();
  const existingIds = new Set<string>();
  for (const name of collectionFiles) {
    for (const { raw, record } of (name === file ? current : parseDocument(collection[name])).lines) {
      if (!record && name !== file) continue;
      existing.set(raw, (existing.get(raw) ?? 0) + 1);
      for (const { key, value } of record?.metadata ?? []) if (key === 'id') existingIds.add(value);
    }
  }
  const restored = copies.flatMap(({ text }) => {
    // Match each occurrence once per saved copy. Later copies may overlap.
    const seen = new Map<string, number>();
    const lines = parseDocument(text).lines.filter(({ raw, record }) => {
      if (record?.metadata.some(({ key, value }) => key === 'id' && existingIds.has(value))) return false;
      const count = (seen.get(raw) ?? 0) + 1;
      seen.set(raw, count);
      if (count <= (existing.get(raw) ?? 0)) return false;
      existing.set(raw, count);
      return true;
    });
    for (const { record } of lines) {
      for (const { key, value } of record?.metadata ?? []) if (key === 'id') existingIds.add(value);
    }
    return lines;
  });
  const lines = [...restored, ...current.lines];
  const eol = lines.find(({ ending }) => ending)?.ending ?? '\n';
  const text = (current.bom || parseDocument(copies[0].text).bom) +
    lines.map(({ raw, ending }, index) => raw + (ending || (index < lines.length - 1 ? eol : ''))).join('');
  const next = journalChange(journal, { ...journal.snapshot, collection: { ...collection, [file]: text },
    undo: { collection, message: 'List restored' } }, 'edit');
  return { ...next, webdav: forget(journal.webdav!, file) };
}

function forget(webdav: DavState, file?: CollectionFile): DavState {
  // A copy that is still being confirmed belongs to the sync, not to the notice that is being answered.
  const remaining = webdav.deletedLists?.filter((list) => list.creating || (file && list.file !== file));
  const notices = file ? webdav.notices?.filter((notice) => !notice.includes(`(${file})`)) : undefined;
  return { ...webdav, deletedLists: remaining?.length ? remaining : undefined, notices: notices?.length ? notices : undefined };
}

/** Dismiss every notice and forget the kept copies: the lists stay empty. */
export function withoutDeletedLists(journal: JournalDocument): JournalDocument {
  return advanceJournal(journal, { webdav: forget(journal.webdav!) });
}
