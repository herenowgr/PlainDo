// SPDX-License-Identifier: MIT
import type { Collection } from '../core/models/collection.ts';
import { collectionFiles } from '../core/models/document.ts';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';
import { DavError, fetchFile, requireSuccess } from '../sync/webdav/client.ts';
import type { inspectCollection } from '../sync/webdav/client.ts';
import type { DavTransport, RemoteCollection } from '../sync/webdav/types.ts';
import { reusableContextNames } from './contextCatalog.ts';

/** Where this device keeps its GTD.txt collection. */
export type StorageProvider = 'folder' | 'webdav';
type Inspection = Awaited<ReturnType<typeof inspectCollection>>;

/** The lists, views and saved contexts that move with a collection to new storage. */
export type CollectionCopy = { collection: Collection; views: JournalDocument['views']; contexts: string[] };

export function copyOf(journal: JournalDocument): CollectionCopy {
  return {
    collection: journal.snapshot.collection,
    views: journal.views,
    contexts: reusableContextNames(journal.contexts),
  };
}

const blank = (text: string) => text.trim() === '';

export function hasRecords(collection: Partial<Record<string, string>>) {
  return Object.values(collection).some((text) => text !== undefined && !blank(text));
}

/**
 * What choosing a destination folder does.
 * - `copy`: the destination has no records, so the current lists are written to it.
 * - `open`: the destination already has records; it opens as it is and nothing is merged.
 * - `empty`: there is nothing to copy; missing files are created empty.
 * A file that already holds exactly the copied text counts as empty, so an interrupted copy can resume.
 */
export function destinationPlan(inspection: Inspection, source: CollectionCopy | undefined): 'copy' | 'open' | 'empty' {
  const copying = !!source && hasRecords(source.collection);
  const occupied = collectionFiles.some((file) => {
    const text = inspection.files[file]?.text;
    return text !== undefined && !blank(text) && (!copying || text !== source!.collection[file]);
  });
  if (occupied) return 'open';
  return copying ? 'copy' : 'empty';
}

/** Writes the source lists into a destination without records. Each write is conditional on what was inspected. */
export async function copyCollection(transport: DavTransport, inspection: Inspection, source: CollectionCopy): Promise<RemoteCollection> {
  if (destinationPlan(inspection, source) !== 'copy') throw new DavError('The destination already has lists. Nothing was copied.');
  const files: Partial<RemoteCollection> = {};
  for (const file of collectionFiles) {
    const body = source.collection[file];
    const found = inspection.files[file];
    if (!found || found.text !== body) {
      const result = await transport(found ? { method: 'PUT', file, etag: found.etag, body } : { method: 'PUT', file, create: true, body });
      if (result.status === 412) throw new DavError(`${file} changed while the lists were being copied. Nothing else was changed; try again.`, 412);
      requireSuccess(result);
    }
    const saved = await fetchFile(transport, file);
    if (!saved || saved.text !== body) throw new DavError(`The destination did not confirm ${file}.`);
    files[file] = saved;
  }
  return files as RemoteCollection;
}

/** Queues the copied views and saved contexts, so the next sync writes them next to the lists. */
export async function queueCopiedSettings(store: JournalStore, journal: JournalDocument, source: CollectionCopy): Promise<JournalDocument> {
  const views = source.views?.items ?? [];
  if (!views.length && !source.contexts.length) return journal;
  const next = advanceJournal(journal, {
    ...(views.length && { views: { base: [], items: views } }),
    ...(source.contexts.length && { contexts: { saved: [], pending: [...new Set(source.contexts)] } }),
  });
  const result = await store.compareAndWrite(journal.revision, next);
  if (!result.current) throw new Error('The copied collection could not be opened.');
  return result.current;
}
