// SPDX-License-Identifier: MIT
import { decodeLinkValue, fileLinkForPath, linkablePath } from '../core/models/attachments.ts';
import type { AttachmentUpload } from '../core/models/attachments.ts';
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { readRecords } from '../core/models/collection.ts';
import { collectionFiles } from '../core/models/document.ts';
import { parseDocument } from '../core/parser/parseDocument.ts';
import { encodeMetadataValue, metadataToken } from '../core/parser/tokens.ts';
import { rewriteTokens } from '../core/serializer/recordText.ts';
import { serializeDocument } from '../core/serializer/serializeDocument.ts';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, PendingOperation } from '../repository/localJournal.ts';
import type { PreviewState } from '../repository/previewCollection.ts';

export function fileLinks(raw: string): string[] {
  return parseDocument(raw).lines.flatMap(({ record }) => record?.metadata.flatMap(({ key, value }) => key === 'file' ? [value] : []) ?? []);
}

export function externalLocation(value: string) {
  const path = decodeLinkValue(value);
  if (!/^(?:\/|[a-z]:\/)/iu.test(path) || /[\\\u0000-\u001f\u007f]/u.test(path)) return;
  return path;
}

export function externalLocationLink(path: string) {
  const value = encodeMetadataValue('file', path.replace(/\\/gu, '/'));
  return externalLocation(value) === undefined ? undefined : value;
}

export function editExternalLocations(raw: string, removed: readonly number[], added: readonly string[]) {
  let index = 0;
  const updated = removed.length ? rewriteTokens(raw, (token) =>
    metadataToken(token)?.key === 'path' && removed.includes(index++) ? null : token,
  ) : raw;
  if (!added.length) return updated;
  const body = updated.trimEnd();
  return `${body} ${added.map((value) => `path:${value}`).join(' ')}${updated.slice(body.length)}`;
}

export function operationWaitsForFile(operation: PendingOperation, destinations: readonly { path: string }[]) {
  return linksPendingAttachments(operation.files.map(({ after }) => after), destinations);
}

export function linksPendingAttachments(texts: readonly string[], destinations: readonly { path: string }[]) {
  if (!destinations.length) return false;
  const paths = new Set(destinations.map(({ path }) => linkablePath(path)));
  return texts.some((text) => fileLinks(text).some((value) => paths.has(linkablePath(value))));
}

export function pendingFileDestinations(journal: JournalDocument) {
  const drafts = (journal.checklistChecks ?? []).flatMap((job) => {
    const path = job.create && fileLinkForPath(job.path);
    return path ? [{ path }] : [];
  });
  return [...journal.uploads ?? [], ...drafts];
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

export function referencedAttachmentPaths(journal: JournalDocument) {
  const paths = new Set<string>();
  const { plan, parked, resolution } = journal.webdav ?? {};
  const sources = [...Object.values(journal.snapshot.collection), ...Object.values(journal.snapshot.undo?.collection ?? {}),
    ...Object.values(journal.webdav?.files ?? {}).map(({ text }) => text),
    ...journal.pending.flatMap(({ files }) => files.flatMap(({ before, after }) => [before, after])),
    ...[plan, ...parked ?? [], resolution].flatMap((item) => item?.writes.flatMap(({ target, observed }) => [target, observed?.text ?? '']) ?? []),
    ...journal.calendarTransfers?.map(({ record }) => record.raw) ?? []];
  for (const text of sources) for (const value of fileLinks(text)) {
    const path = linkablePath(value);
    if (path) paths.add(path);
  }
  return paths;
}

export function occupiedAttachmentPaths(journal: JournalDocument) {
  return new Set([...referencedAttachmentPaths(journal), ...pendingFileDestinations(journal).map(({ path }) => linkablePath(path) ?? path)]);
}

export function redirectUpload(journal: JournalDocument, id: string, path: string): JournalDocument {
  const upload = journal.uploads?.find((item) => item.id === id);
  if (!upload || upload.state !== 'collision') throw new Error('The pending upload changed. Open it again.');
  if (linkablePath(path) !== path || occupiedAttachmentPaths(journal).has(path)) throw new Error('Choose a different destination for this file.');
  return advanceJournal(journal, { ...redirectLocalFileLinks(journal, linkablePath(upload.path) ?? upload.path, path),
    uploads: journal.uploads?.map((item) => item.id === id ? { id, path, state: 'queued' } : item) });
}

export function redirectLocalFileLinks(journal: JournalDocument, from: string, to: string) {
  const mentions = (text: string) => fileLinks(text).some((value) => linkablePath(value) === from);
  const remoteLinkedFiles = new Set(collectionFiles.filter((file) =>
    mentions(journal.webdav?.files[file].text ?? '')));
  if (journal.pending.some((operation) => operation.files.some(({ file, before, after }) =>
    remoteLinkedFiles.has(file) && [before, after].some(mentions)))) {
    throw new Error('This file is linked by both the server and pending edits in the same list. Resolve those changes before choosing a new filename.');
  }
  const { plan, parked, resolution } = journal.webdav ?? {};
  if ([plan, ...parked ?? [], resolution].some((item) => item?.writes.some(({ target, observed }) =>
    mentions(target) || mentions(observed?.text ?? ''))) || journal.calendarTransfers?.some(({ record }) => mentions(record.raw))) {
    throw new Error('This link is part of an in-progress sync or calendar transfer. Resolve that change before choosing a new filename.');
  }
  const rewriteLine = (raw: string) => rewriteTokens(raw, (token) =>
    token.startsWith('file:') && linkablePath(token.slice(5)) === from ? `file:${to}` : token);
  const rewrite = (text: string) => {
    const document = parseDocument(text);
    document.lines = document.lines.map((line) => line.record?.metadata.some(({ key, value }) => key === 'file' && linkablePath(value) === from)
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
  return { pending, snapshot };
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
