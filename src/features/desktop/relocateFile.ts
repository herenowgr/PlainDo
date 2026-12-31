// SPDX-License-Identifier: MIT
import { attachmentPath, fileLinkForPath } from '@plaindo/gtdtxt-core/models/attachments';
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { rewriteTokens } from '@plaindo/gtdtxt-core/serializer/recordText';
import { serializeDocument } from '@plaindo/gtdtxt-core/serializer/serializeDocument';
import { finishDesktopFileMove, folderTransport, preflightFolderWrite, sameDesktopFile } from '../../platform/localFolder.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { journalChange } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { externalLocationLink } from '../../application/attachments.ts';
import { originEntry, pathOriginField } from '../../application/externalPaths.ts';
import { attachmentKey, collectionAttachment } from '../../application/attachmentDeletion.ts';
import { syncCollection } from '../../sync/webdav/sync.ts';

type Relocation = { from: string; to: string; id: string; copied: boolean };
const collision = 'A file already exists at the new path. Both files were kept.';

function destinationLink(path: string) {
  const link = fileLinkForPath(path);
  return link && path.startsWith('files/') && attachmentPath(link) === path ? link : undefined;
}

export async function relocateDesktopFile({ endpoint, source, destination, store, service, receive }: {
  endpoint: string;
  source: string;
  destination?: string;
  store: JournalStore;
  service: AttachmentService;
  receive: (journal: JournalDocument) => void;
}) {
  const key = `plaindo.reference-move.${endpoint}`;
  const serialized = localStorage.getItem(key);
  let operation = serialized ? JSON.parse(serialized) as Relocation : undefined;
  // Never discard a recovery copy because the folder temporarily disappeared.
  async function invalidTarget(path: string) {
    if (!destinationLink(path)) return true;
    try { await service.destinationExists(path); }
    catch (error) {
      if (error instanceof Error && error.message === 'Invalid file or folder name.') return true;
      throw error;
    }
    return false;
  }
  if (operation && operation.copied === false && await invalidTarget(operation.to)) {
    localStorage.removeItem(key);
    await service.discard(operation.id).catch(() => undefined);
    operation = undefined;
  }
  if (destination && operation && (source !== operation.from || destination !== operation.to)) {
    throw new Error('Finish the previous file move first. Choose the original record links or retry that move.');
  }
  const to = operation?.to ?? destination;
  if (to === undefined) return;
  const link = destinationLink(to);
  if (!link) throw new Error('Choose a file path inside the collection.');
  const recovering = !!operation;
  if (!operation) {
    if (await service.destinationExists(to)) throw new Error(collision);
    const { file } = await service.copy(source);
    operation = { from: source, to, id: file.id, copied: false };
    localStorage.setItem(key, JSON.stringify(operation));
  }
  const move = operation;
  // A retry can find the destination missing even after the links were saved.
  // Recovery accepts identical bytes and never replaces an unrelated file.
  const upload = await service.upload(move.id, move.to, recovering, move.from);
  if (move.copied && upload === 'collision') {
    throw new Error('The destination file changed. Both files were kept.');
  }
  if (!move.copied) {
    if (upload === 'collision') {
      localStorage.removeItem(key);
      await service.discard(move.id).catch(() => undefined);
      throw new Error(collision);
    }
    move.copied = true;
    localStorage.setItem(key, JSON.stringify(move));
  }

  const current = await store.read();
  if (current?.webdav?.account.endpoint !== endpoint) throw new Error('Open the original collection before finishing the file move.');
  const sourceCollection = current.snapshot.collection;
  async function sourceLinks(texts: string[]) {
    const matches = new Map<string, string>();
    for (const text of texts) for (const { record } of parseDocument(text).lines) {
      for (const { key, value } of record?.metadata ?? []) {
        const path = collectionAttachment(key, value, endpoint);
        if (!path || path === move.to || attachmentKey(path) !== attachmentKey(move.from)) continue;
        const token = `${key}:${value}`;
        if (matches.has(token) || (path !== move.from && !await sameDesktopFile(endpoint, move.from, path))) continue;
        const replacement = key === 'file' ? link : externalLocationLink(endpoint.replace(/[\\/]+$/u, '') + '/' + move.to);
        if (!replacement) throw new Error('Could not update the absolute file link. Both files were kept.');
        matches.set(token, `${key}:${replacement}`);
      }
    }
    return matches;
  }
  const links = await sourceLinks(Object.values(sourceCollection));
  const rewritten: Collection = { ...sourceCollection };
  for (const file of collectionFiles) {
    const document = parseDocument(sourceCollection[file]);
    document.lines = document.lines.map((line) => {
      if (!line.record) return line;
      const origins = new Map<string, string>();
      for (const token of line.record.metadata) {
        const entry = originEntry(token);
        if (!entry || !line.record.metadata.some(({ key, value }) => key === 'path' && value === entry.path)) continue;
        const path = links.get('path:' + entry.path);
        if (path) origins.set(pathOriginField + ':' + token.value, pathOriginField + ':1:' + entry.system + ':' + path.slice('path:'.length));
      }
      return { ...line, raw: rewriteTokens(line.raw, (token) => links.get(token) ?? origins.get(token) ?? token) };
    });
    rewritten[file] = serializeDocument(document);
  }
  const changed = collectionFiles.filter((file) => rewritten[file] !== sourceCollection[file]);
  if (changed.length) {
    await preflightFolderWrite(endpoint, changed);
    const proposed = journalChange(current, { ...current.snapshot, collection: rewritten, undo: null }, 'edit');
    const result = await store.compareAndWrite(current.revision, proposed);
    if (!result.saved) throw new Error('The collection changed. Both files were kept.');
    if (result.current) receive(result.current);
  }
  const synchronized = await syncCollection(store, folderTransport(undefined, current.webdav.account), receive);
  if ((await sourceLinks(collectionFiles.map((file) => synchronized.webdav.files[file].text))).size) {
    throw new Error('Some records still link to the original. Resolve the collection conflict before finishing the move.');
  }
  await finishDesktopFileMove(endpoint, move);
  localStorage.removeItem(key);
  await service.discard(move.id).catch(() => undefined);
}
