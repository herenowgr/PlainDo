// SPDX-License-Identifier: MIT
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles, listNames } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { DavError, fetchFile, rawLines, readListFiles, requireSuccess } from './client.ts';
import { connected } from './openCollection.ts';
import type { ConnectedJournal } from './openCollection.ts';
import type { DavTransport, DeletedList, RemoteCollection } from './types.ts';

export class CollectionListReadError extends DavError {
  readonly file: CollectionFile;

  constructor(file: CollectionFile, cause: unknown) {
    super(cause instanceof Error ? cause.message : `Could not read ${file}.`, cause instanceof DavError ? cause.status : undefined);
    this.file = file;
  }
}

/** The notice for a list deleted outside the app, naming records elsewhere that depended on its records. */
export function deletedListNotice(collection: Collection, file: CollectionFile, previous: string, recreated: boolean) {
  const ids = new Set(parseDocument(previous).lines.flatMap(({ record }) =>
    record?.metadata.filter(({ key }) => key === 'id').map(({ value }) => value) ?? []));
  const rows = readRecords(collection);
  for (const { record } of rows) {
    for (const { key, value } of record.metadata) if (key === 'id') ids.delete(value);
  }
  const affected = rows.flatMap(({ file: other, record, raw }) => other !== file && record.metadata.some(({ key, value }) =>
    (key === 'after' && value.split(',').some((id) => ids.has(id))) || (key === 'parent' && ids.has(value)))
    ? [`“${record.description || raw}”`] : []);
  const name = listNames[file];
  return `${name} (${file}) was deleted outside PlainDo. ` +
    (recreated ? `PlainDo created a new empty ${file} in its place.` : 'The list reappeared with missing items. You can restore the saved copy.') +
    (affected.length ? ` ${affected.join(', ')} ${affected.length === 1 ? 'now shows' : 'now show'} a warning because a linked item is missing.` : '');
}

export function removedOccurrences(before: string[], after: string[]): string[] {
  const remaining = new Map<string, number>();
  for (const line of after) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  return before.filter((line) => {
    const count = remaining.get(line) ?? 0;
    if (!count) return true;
    remaining.set(line, count - 1);
    return false;
  });
}

/**
 * Whether a list whose copy was saved before an interrupted sync was really replaced. It was not when this device
 * already continued from another version, or when the server still has every line of the copy.
 */
function wasReplaced(copy: DeletedList, known: string, server: string) {
  return known === copy.text && removedOccurrences(rawLines(copy.text), rawLines(server)).some((raw) => raw.trim());
}

/**
 * One missing list is recreated empty. More than one at once, or a folder that is gone, means the folder was
 * moved, renamed or emptied: nothing is written and the device keeps its lists.
 */
class MissingCollectionError extends DavError {}

async function confirmCollection(transport: DavTransport, missing: readonly CollectionFile[]) {
  const names = missing.join(', ');
  const stop = () => new MissingCollectionError(
    `${missing.length === 1 ? `${names} is` : `${missing.length} lists are`} missing from the lists folder` +
    `${missing.length === 1 ? ', and the folder itself could not be found' : ` (${names})`}. PlainDo changed nothing on this device or in the folder. ` +
    'Restore the files or the folder, or choose a different folder in the connection details.');
  if (missing.length > 1) throw stop();
  const response = await transport({ method: 'PROPFIND' });
  if (response.status === 404) throw stop();
  requireSuccess(response);
  if (response.status !== 207 || !response.collection) throw stop();
}

/**
 * When several lists or the folder are gone, stop before sending a list change or a file.
 * Lists with pending changes count too. A single missing list in a folder that still exists is handled by the sync.
 */
export async function checkCollectionPresent(store: JournalStore, transport: DavTransport) {
  const journal = connected(await store.read());
  const missing: CollectionFile[] = [];
  for await (const { file, result } of readListFiles(transport, collectionFiles, journal.webdav.files)) {
    if (result.status === 'rejected') throw new CollectionListReadError(file, result.reason);
    if (result.value === null) missing.push(file);
  }
  if (missing.length) await confirmCollection(transport, missing);
}

export async function pullCollection(transport: DavTransport, journal: ConnectedJournal,
  commit: (change: (current: ConnectedJournal) => JournalDocument) => Promise<ConnectedJournal>,
) {
  const pendingFiles = new Set([
    ...journal.pending.flatMap(({ files }) => files.map(({ file }) => file)),
    ...journal.webdav.resolution?.writes.map(({ file }) => file) ?? [],
  ]);
  const pulled: Partial<RemoteCollection> = {};
  const replaced = new Map<CollectionFile, { previous: string; recreated: boolean }>();
  const kept = new Set<CollectionFile>();
  const fetched: Partial<Record<CollectionFile, RemoteCollection[CollectionFile] | null>> = {};
  // These files have no pending writes. Read a few at a time without advancing to writes on a partial batch.
  const reads = collectionFiles.filter((file) => !pendingFiles.has(file));
  for await (const { file, result } of readListFiles(transport, reads, journal.webdav.files)) {
    if (result.status === 'rejected') throw new CollectionListReadError(file, result.reason);
    fetched[file] = result.value;
  }
  const missing = collectionFiles.filter((file) => fetched[file] === null);
  if (missing.length) await confirmCollection(transport, missing);
  for (const file of collectionFiles) {
    if (pendingFiles.has(file)) continue;
    const known = journal.webdav.files[file];
    let server = fetched[file];
    let copy = journal.webdav.deletedLists?.find((list) => list.creating && list.file === file);
    // Another program may have been replacing the file during the first read.
    if (!server) server = await fetchFile(transport, file);
    if (!server) {
      // A list without pending changes was deleted outside the app: say so and put a new empty file in its place.
      // A list with pending changes still goes to conflict review.
      // The copy is saved first: an interruption after the new file exists must not lose the way back.
      if (known.text.trim() && !copy) {
        journal = await commit((current) => advanceJournal(current, { webdav: { ...current.webdav,
          deletedLists: [...current.webdav.deletedLists ?? [], { file, text: known.text, creating: true }] } }));
      }
      const created = await transport({ method: 'PUT', file, create: true, body: '' });
      if (created.status !== 412) requireSuccess(created);
      server = await fetchFile(transport, file);
      if (!server) throw new Error(`The server did not confirm the new ${file}.`);
      if (created.status !== 412) {
        replaced.set(file, { previous: known.text, recreated: true });
      } else {
        copy = journal.webdav.deletedLists?.find((list) => list.creating && list.file === file);
      }
    }
    if (copy && !replaced.has(file)) {
      if (wasReplaced(copy, known.text, server.text)) {
        replaced.set(file, { previous: copy.text, recreated: false });
      } else kept.add(file);
    }
    if (server.etag !== known.etag) pulled[file] = server;
  }
  return { pulled, replaced, kept };
}
