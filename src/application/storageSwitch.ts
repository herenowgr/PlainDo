// SPDX-License-Identifier: MIT
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../core/models/document.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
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

function hasRecords(collection: Partial<Record<string, string>>) {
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

export function copiedSettings(source: CollectionCopy): Pick<JournalDocument, 'views' | 'contexts'> {
  const views = source.views?.items ?? [];
  return {
    ...(views.length && { views: { base: [], items: views } }),
    ...(source.contexts.length && { contexts: { saved: [], pending: [...new Set(source.contexts)] } }),
  };
}
