// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { linkablePath } from '../core/models/attachments.ts';
import type { AttachmentUpload } from '../core/models/attachments.ts';
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { readRecords } from '../core/models/collection.ts';
import { collectionFiles } from '../core/models/document.ts';
import { parseDocument } from '../core/parser/parseDocument.ts';
import { rewriteTokens } from '../core/serializer/recordText.ts';
import { serializeDocument } from '../core/serializer/serializeDocument.ts';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, PendingOperation } from '../repository/localJournal.ts';
import type { PreviewState } from '../repository/previewCollection.ts';

export function fileLinks(raw: string): string[] {
  return parseDocument(raw).lines.flatMap(({ record }) => record?.metadata.flatMap(({ key, value }) => key === 'file' ? [value] : []) ?? []);
}

export function operationWaitsForFile(operation: PendingOperation, uploads: readonly AttachmentUpload[]) {
  return linksPendingAttachments(operation.files.map(({ after }) => after), uploads);
}

export function linksPendingAttachments(texts: readonly string[], uploads: readonly AttachmentUpload[]) {
  if (!uploads.length) return false;
  const paths = new Set(uploads.map(({ path }) => linkablePath(path)));
  return texts.some((text) => fileLinks(text).some((value) => paths.has(linkablePath(value))));
}

export function replaceFileLink(collection: Collection, row: LocatedRecord, index: number, path: string | null): Collection {
  if (path !== null && !linkablePath(path)) throw new Error('Choose a file inside the collection.');
  const document = parseDocument(collection[row.file]);
  const line = document.lines[row.line];
  if (!line || line.raw !== row.raw || fileLinks(line.raw)[index] === undefined) throw new Error('This link changed. Open the record again.');
  let position = 0;
  document.lines[row.line] = { ...line, raw: rewriteTokens(line.raw, (token) =>
    token.startsWith('file:') && token.length > 5 && position++ === index ? path === null ? null : `file:${path}` : token) };
  return { ...collection, [row.file]: serializeDocument(document) };
}

export function occupiedAttachmentPaths(journal: JournalDocument) {
  const paths = new Set(journal.uploads?.map(({ path }) => linkablePath(path) ?? path) ?? []);
  const sources = [...Object.values(journal.snapshot.collection), ...Object.values(journal.snapshot.undo?.collection ?? {}),
    ...Object.values(journal.webdav?.files ?? {}).map(({ text }) => text),
    ...journal.pending.flatMap(({ files }) => files.flatMap(({ before, after }) => [before, after]))];
  for (const text of sources) for (const value of fileLinks(text)) {
    const path = linkablePath(value);
    if (path) paths.add(path);
  }
  return paths;
}

export function redirectUpload(journal: JournalDocument, id: string, path: string): JournalDocument {
  const upload = journal.uploads?.find((item) => item.id === id);
  if (!upload || upload.state !== 'collision') throw new Error('The pending upload changed. Open it again.');
  if (linkablePath(path) !== path || occupiedAttachmentPaths(journal).has(path)) throw new Error('Choose a different destination for this file.');
  const remoteLinkedFiles = new Set(collectionFiles.filter((file) =>
    fileLinks(journal.webdav?.files[file].text ?? '').includes(upload.path)));
  if (journal.pending.some((operation) => operation.files.some(({ file, before, after }) =>
    remoteLinkedFiles.has(file) && [before, after].some((text) => fileLinks(text).includes(upload.path))))) {
    throw new Error('This file is linked by both the server and pending edits in the same list. Resolve those changes before choosing a new filename.');
  }
  const rewriteLine = (raw: string) => rewriteTokens(raw, (token) => token === `file:${upload.path}` ? `file:${path}` : token);
  const rewrite = (text: string) => {
    const document = parseDocument(text);
    document.lines = document.lines.map((line) => line.record?.metadata.some(({ key, value }) => key === 'file' && value === upload.path)
      ? { ...line, raw: rewriteLine(line.raw) } : line);
    return serializeDocument(document);
  };
  function rewriteSnapshot<T extends Pick<PreviewState, 'collection' | 'occurrences'>>(snapshot: T): T {
    return { ...snapshot, collection: Object.fromEntries(collectionFiles.map((file) => [file, remoteLinkedFiles.has(file) ? snapshot.collection[file] : rewrite(snapshot.collection[file])])) as Collection,
      occurrences: snapshot.occurrences?.map(({ archived, next }) => ({ archived: rewriteLine(archived), next: next.map(rewriteLine) })) };
  }
  const pending = journal.pending.map((operation) => ({ ...operation, files: operation.files.map((file) => ({
    ...file, before: rewrite(file.before), after: rewrite(file.after),
  })) }));
  const snapshot = rewriteSnapshot(journal.snapshot);
  if (snapshot.undo) snapshot.undo = rewriteSnapshot(snapshot.undo);
  return advanceJournal(journal, { pending, snapshot,
    uploads: journal.uploads?.map((item) => item.id === id ? { id, path, state: 'queued' } : item) });
}

export function addStagedUploads(journal: JournalDocument, collection: Collection, staged: AttachmentUpload[]) {
  if (!staged.length) return journal.uploads;
  const occupied = occupiedAttachmentPaths(journal);
  const linked = new Set(readRecords(collection).flatMap(({ record }) => record.metadata.flatMap(({ key, value }) => key === 'file' ? [value] : [])));
  const added = staged.filter(({ path }) => linked.has(path));
  for (const upload of added) {
    if (occupied.has(upload.path)) throw new Error('A file already uses this destination. Choose another filename.');
    occupied.add(upload.path);
  }
  return [...journal.uploads ?? [], ...added];
}

export function unusedQueuedUploads(journal: JournalDocument) {
  if (!journal.uploads?.length) return [];
  const snapshots = [...Object.values(journal.snapshot.collection), ...Object.values(journal.snapshot.undo?.collection ?? {})];
  const paths = new Set(snapshots.flatMap((text) => fileLinks(text).map((value) => linkablePath(value))));
  return journal.uploads.filter((upload) => upload.state === 'queued' && !paths.has(linkablePath(upload.path)) &&
    !journal.pending.some((operation) => operationWaitsForFile(operation, [upload])));
}
