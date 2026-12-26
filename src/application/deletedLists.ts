// SPDX-License-Identifier: MIT
import { collectionFiles } from '../core/models/document.ts';
import type { CollectionFile } from '../core/models/document.ts';
import { parseDocument } from '../core/parser/parseDocument.ts';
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
  const idsOf = (raw: string) => parseDocument(raw).lines[0]?.record?.metadata
    .filter(({ key }) => key === 'id').map(({ value }) => value) ?? [];
  const existingIds = new Set(collectionFiles.flatMap((name) => parseDocument(collection[name]).lines.flatMap(({ raw }) => idsOf(raw))));
  const current = parseDocument(collection[file]);
  const existing = new Set(current.lines.map(({ raw }) => raw));
  const restored = copies.flatMap(({ text }) => {
    const lines = parseDocument(text).lines.filter(({ raw }) => !existing.has(raw) && !idsOf(raw).some((id) => existingIds.has(id)));
    for (const { raw } of lines) { existing.add(raw); for (const id of idsOf(raw)) existingIds.add(id); }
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
