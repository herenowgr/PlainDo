// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { attachmentPath, fileLinkForPath } from '../../core/models/attachments.ts';
import type { Collection } from '../../core/models/collection.ts';
import { collectionFiles } from '../../core/models/document.ts';
import { parseDocument } from '../../core/parser/parseDocument.ts';
import { rewriteTokens } from '../../core/serializer/recordText.ts';
import { serializeDocument } from '../../core/serializer/serializeDocument.ts';
import { finishDesktopFileMove, folderTransport, preflightFolderWrite } from '../../platform/localFolder.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { journalChange } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { fileLinks } from '../../application/attachments.ts';
import { syncCollection } from '../../sync/webdav/sync.ts';

type Relocation = { from: string; to: string; id: string; copied: boolean };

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
  if (destination) {
    if (operation && (source !== operation.from || destination !== operation.to)) {
      throw new Error('Finish the previous file move first. Choose the original record links or retry that move.');
    }
    if (!operation) {
      const { file } = await service.copy(source);
      operation = { from: source, to: destination, id: file.id, copied: false };
      localStorage.setItem(key, JSON.stringify(operation));
    }
  }
  if (!operation) return;
  const move = operation;
  const link = fileLinkForPath(move.to);
  if (!link || attachmentPath(link) !== move.to) throw new Error('Choose a file path inside the collection.');
  if (!move.copied) {
    const upload = await service.upload(move.id, move.to, false);
    if (upload === 'collision') {
      localStorage.removeItem(key);
      await service.discard(move.id).catch(() => undefined);
      throw new Error('A file already exists at the new path. Both files were kept.');
    }
    move.copied = true;
    localStorage.setItem(key, JSON.stringify(move));
  }

  const current = await store.read();
  if (current?.webdav?.account.endpoint !== endpoint) throw new Error('Open the original collection before finishing the file move.');
  const sourceCollection = current.snapshot.collection;
  const rewritten: Collection = { ...sourceCollection };
  for (const file of collectionFiles) {
    if (!fileLinks(sourceCollection[file]).some((path) => attachmentPath(path) === move.from)) continue;
    const document = parseDocument(sourceCollection[file]);
    document.lines = document.lines.map((line) => !line.record ? line : { ...line, raw: rewriteTokens(line.raw, (token) =>
      token.startsWith('file:') && attachmentPath(token.slice(5)) === move.from ? `file:${link}` : token) });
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
  if (collectionFiles.some((file) => fileLinks(synchronized.webdav.files[file].text).some((path) => attachmentPath(path) === move.from))) {
    throw new Error('Some records still link to the original. Resolve the collection conflict before finishing the move.');
  }
  await finishDesktopFileMove(endpoint, move);
  localStorage.removeItem(key);
  await service.discard(move.id).catch(() => undefined);
}
