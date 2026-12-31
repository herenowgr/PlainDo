// SPDX-License-Identifier: MIT
import { externalLocation, externalLocationLink } from '@plaindo/gtdtxt-core';
import { attachmentPath, availableAttachmentPath, fileLinkForPath, filesFolder, linkablePath } from '@plaindo/gtdtxt-core/models/attachments';
import type { AttachmentEntry, AttachmentUpload, StagedAttachment } from '@plaindo/gtdtxt-core/models/attachments';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { rewriteTokens } from '@plaindo/gtdtxt-core/serializer/recordText';
import { serializeDocument } from '@plaindo/gtdtxt-core/serializer/serializeDocument';
import { isWindows } from '../platform/windows.ts';
import { pickExternalLocation } from '../platform/localFolder.ts';
import type { AttachmentService } from '../platform/webdav.ts';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, PendingOperation } from '../repository/localJournal.ts';
import type { PreviewState } from '../repository/previewCollection.ts';

export { editExternalLocations } from '@plaindo/gtdtxt-core';
export { externalLocation, externalLocationLink };

export function discardEditorUploads(service: Pick<AttachmentService, 'discard'> | undefined,
  staged: readonly AttachmentUpload[], initialUploads?: readonly AttachmentUpload[]) {
  for (const { id } of staged) {
    if (!initialUploads?.some((upload) => upload.id === id)) void service?.discard(id).catch(() => undefined);
  }
}

export async function pickExternalLink(directory: boolean) {
  const path = await pickExternalLocation(directory);
  if (!path) return;
  const link = externalLocationLink(path);
  if (!link) throw new Error(isWindows ? 'Choose a file or folder with an absolute Windows path.'
    : 'Choose a file or folder with an absolute path.');
  return link;
}

export function addExternalLink(existing: readonly string[], previous: { removed: number[]; added: string[]; alreadyLinked?: boolean }, link: string) {
  const kept = existing.filter((_, index) => !previous.removed.includes(index));
  if ([...kept, ...previous.added].some((value) => externalLocation(value) === externalLocation(link))) {
    return { ...previous, alreadyLinked: true };
  }
  return { ...previous, added: [...previous.added, link], alreadyLinked: false };
}

export function fileLinks(raw: string): string[] {
  return parseDocument(raw).lines.flatMap(({ record }) => record?.metadata.flatMap(({ key, value }) => key === 'file' ? [value] : []) ?? []);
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

/** Removes every link of a record to one file, so the file can be deleted while the item stays. */
export function removeFileLinks(collection: Collection, row: LocatedRecord, path: string): Collection {
  const document = parseDocument(collection[row.file]);
  const line = document.lines[row.line];
  const key = linkablePath(path);
  if (!line || line.raw !== row.raw || !key || !fileLinks(line.raw).some((value) => linkablePath(value) === key)) {
    throw new Error('This link changed. Open the record again.');
  }
  document.lines[row.line] = { ...line, raw: rewriteTokens(line.raw, (token) =>
    token.startsWith('file:') && linkablePath(token.slice(5)) === key ? null : token) };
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
    ...(journal.quickVoice?.id === id && { quickVoice: { id, path } }),
    uploads: journal.uploads?.map((item) => item.id === id ? { id, path, state: 'queued' } : item) });
}

function assertLinkNotInUse(journal: JournalDocument, mentions: (text: string) => boolean, purpose: string) {
  const { plan, parked, resolution } = journal.webdav ?? {};
  if ([plan, ...parked ?? [], resolution].some((item) => item?.writes.some(({ target, observed }) =>
    mentions(target) || mentions(observed?.text ?? ''))) || journal.calendarTransfers?.some(({ record }) => mentions(record.raw))) {
    throw new Error(`This link is part of an in-progress sync or calendar transfer. Resolve that change before ${purpose}.`);
  }
}

/** Stands in for a server version when the file to delete has not left this device. */
export const waitingFile = 'waiting';

/** A file that only this device has. An attempted upload may already be in the collection, so it does not count. */
export function waitingUpload(journal: Pick<JournalDocument, 'uploads'>, path: string) {
  return journal.uploads?.find((upload) => upload.state !== 'attempted' && attachmentPath(upload.path) === path);
}

/**
 * Takes a waiting file's link out of the changes that have not been sent, so they no longer need the upload.
 * The collection must not link to the file any more. The upload itself stays while Undo can still bring the link back.
 */
export function cancelWaitingUpload(journal: JournalDocument, path: string): JournalDocument {
  const upload = waitingUpload(journal, path);
  if (!upload) throw new Error('The file was saved in the meantime. Try again.');
  const from = linkablePath(upload.path) ?? upload.path;
  const mentions = (text: string) => fileLinks(text).some((value) => linkablePath(value) === from);
  if ([...Object.values(journal.snapshot.collection), ...Object.values(journal.webdav?.files ?? {}).map(({ text }) => text)].some(mentions)) {
    throw new Error('Another item links to this file. It was not deleted.');
  }
  assertLinkNotInUse(journal, mentions, 'deleting the file');
  const withoutLink = (text: string) => {
    const document = parseDocument(text);
    document.lines = document.lines.map((line) => line.record?.metadata.some(({ key, value }) => key === 'file' && linkablePath(value) === from)
      ? { ...line, raw: rewriteTokens(line.raw, (token) => token.startsWith('file:') && linkablePath(token.slice(5)) === from ? null : token) }
      : line);
    return serializeDocument(document);
  };
  const { plan, parked, resolution } = journal.webdav ?? {};
  const inUse = new Set([plan?.operation, ...parked?.map(({ operation }) => operation) ?? [], ...resolution?.operations ?? [],
    ...journal.calendarTransfers?.map((transfer) => transfer.direction === 'to-calendar' ? transfer.removal : undefined) ?? []]);
  const pending = journal.pending.flatMap((operation) => {
    const files = operation.files.map((change) => ({ ...change, before: withoutLink(change.before), after: withoutLink(change.after) }))
      .filter(({ before, after }) => before !== after);
    if (files.length !== operation.files.length && inUse.has(operation.revision)) {
      throw new Error('This item is being synced. Try again after the sync.');
    }
    return files.length ? [{ ...operation, files }] : [];
  });
  return { ...journal, pending };
}

export function redirectLocalFileLinks(journal: JournalDocument, from: string, to: string) {
  const mentions = (text: string) => fileLinks(text).some((value) => linkablePath(value) === from);
  const remoteLinkedFiles = new Set(collectionFiles.filter((file) =>
    mentions(journal.webdav?.files[file].text ?? '')));
  if (journal.pending.some((operation) => operation.files.some(({ file, before, after }) =>
    remoteLinkedFiles.has(file) && [before, after].some(mentions)))) {
    throw new Error('This file is linked by both the server and pending edits in the same list. Resolve those changes before choosing a new filename.');
  }
  assertLinkNotInUse(journal, mentions, 'choosing a new filename');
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

/** Whether a change on this device still needs the file. A deleted file is only kept for Undo and must not be uploaded. */
export function uploadNeeded(journal: JournalDocument, upload: AttachmentUpload) {
  return linksPendingAttachments(Object.values(journal.snapshot.collection), [upload]) ||
    journal.pending.some((operation) => operationWaitsForFile(operation, [upload]));
}

export function unusedQueuedUploads(journal: JournalDocument) {
  if (!journal.uploads?.length) return [];
  const snapshots = [...Object.values(journal.snapshot.collection), ...Object.values(journal.snapshot.undo?.collection ?? {})];
  const paths = new Set(snapshots.flatMap((text) => fileLinks(text).map((value) => linkablePath(value))));
  return journal.uploads.filter((upload) => upload.state !== 'attempted' && !paths.has(linkablePath(upload.path)) &&
    !journal.pending.some((operation) => operationWaitsForFile(operation, [upload])));
}

export function attachmentDestination(directory: string | undefined, name: string, occupied: ReadonlySet<string>,
  listed: readonly AttachmentEntry[] = []) {
  const inFiles = directory === filesFolder || directory?.startsWith(`${filesFolder}/`);
  if (!inFiles || !name || name.includes('/') || name === '.' || name === '..') return;
  const path = fileLinkForPath(`${directory}/${name}`);
  const entries = listed.flatMap((entry) => fileLinkForPath(entry.path) ?? []);
  return path && availableAttachmentPath(path, new Set([...occupied, ...entries]));
}

export function attachmentStaging() {
  let active = false;
  let unclaimed: (() => void) | undefined;
  return {
    activate() {
      active = true;
      return () => { active = false; unclaimed?.(); };
    },
    async pick(service: AttachmentService, path: string | undefined, selected: (file: StagedAttachment) => void) {
      const { file } = await (path ? service.copy(path) : service.pick());
      if (!file) return;
      const discard = () => { void service.discard(file.id).catch(() => undefined); };
      if (!active) { discard(); return; }
      unclaimed = discard;
      selected(file);
    },
    claim() { unclaimed = undefined; },
    discard() { unclaimed?.(); unclaimed = undefined; },
  };
}

export async function accessAttachment(service: AttachmentService, path: string, open: boolean,
  pending: AttachmentUpload | undefined, capture: boolean) {
  const { status } = await service.access(path, pending?.id, open);
  const canChooseAgain = status === 'missing' && !pending && !capture && !await service.destinationExists(path);
  return { status, canChooseAgain };
}
