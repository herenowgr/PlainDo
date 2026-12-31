// SPDX-License-Identifier: MIT
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { horizonLevel, recordKey } from '../core/rules/relationships.ts';
import { horizonNodes } from './horizonsView.ts';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentService } from '../platform/webdav.ts';
import { sameCollectionSnapshot } from '../repository/localJournal.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { isStrongEtag } from '../sync/etag.ts';
import { attachmentInUse, attachmentKey, attachmentLinks, taskFilePaths } from './attachmentDeletion.ts';
import { waitingFile, waitingUpload } from './attachments.ts';
import { deleteRecord, deletionImpact } from './recordLifecycle.ts';

type Versions = Pick<AttachmentService, 'attachmentVersion' | 'sameFile'>;
type ReviewedFile = { path: string; shared: boolean; version?: string; unchecked?: boolean; waitingId?: string };
export type DeleteRequest = ReturnType<typeof deletionImpact> & {
  kind: 'delete'; areaLinks?: number; capturePath?: string; captureBusy?: boolean; attachments?: ReviewedFile[];
};

export function recordDeleteQuestion(collection: Collection, row: LocatedRecord, capturePath?: string): DeleteRequest {
  const request: DeleteRequest = { kind: 'delete', ...deletionImpact(collection, row), capturePath };
  if (row.file === 'horizons.txt' && horizonLevel(row) === 2) {
    const area = recordKey(row);
    request.areaLinks = horizonNodes(readRecords(collection), new Map())
      .filter((node) => node.level === 'project' && node.parent === area).length;
  }
  return request;
}

export function reviewRecordFiles(journal: JournalDocument, row: LocatedRecord, root: string | undefined, files?: Versions) {
  if (row.file === 'projects.txt' || !files || !journal.webdav) return;
  const paths = taskFilePaths(row);
  if (!paths.length) return;
  const links = attachmentLinks(journal.snapshot.collection, root, row);
  return Promise.all(paths.map(async (path): Promise<ReviewedFile> => {
    try {
      if (await attachmentInUse(links, path, files.sameFile)) return { path, shared: true };
      const version = waitingUpload(journal, path) ? waitingFile : await files.attachmentVersion(path) ?? undefined;
      return { path, shared: false, version };
    } catch { return { path, shared: false, unchecked: true }; }
  }));
}

export function prepareRecordDelete(collection: Collection, row: LocatedRecord,
  files: ReviewedFile[] | undefined, selected: readonly string[]) {
  const jobs = files?.flatMap(({ path, version }) =>
    version && selected.includes(path) ? [{ path, version, ready: false }] : []);
  return { collection: deleteRecord(collection, row, true), message: row.file === 'projects.txt' ? 'Project deleted' : 'Item deleted', jobs };
}

function matchingUploads(journal: JournalDocument, path: string) {
  return journal.uploads?.filter((upload) => attachmentKey(attachmentPath(upload.path) ?? '') === attachmentKey(path)) ?? [];
}

export const transferLock = 'This item is part of a calendar transfer. Wait for it to finish.';

export function transferKey(row: Pick<LocatedRecord, 'file' | 'raw'>) {
  return `${row.file}\n${row.raw}`;
}

export async function checkCaptureFile(current: JournalDocument, row: LocatedRecord, path: string,
  root: string | undefined, files?: Versions): Promise<ReviewedFile> {
  if (!files || !current.webdav || !taskFilePaths(row).includes(path)) throw new Error('The capture has changed. Open it again and try deleting it.');
  const links = attachmentLinks(current.snapshot.collection, root, row);
  const candidate = { path, shared: await attachmentInUse(links, path, files.sameFile) };
  if (candidate.shared) return candidate;
  const waiting = waitingUpload(current, path);
  const matching = matchingUploads(current, path);
  if (waiting && matching.length === 1) return { ...candidate, version: waitingFile, waitingId: waiting.id };
  if (matching.length) throw new Error('Wait for the file to finish uploading before deleting the capture.');
  const version = await files.attachmentVersion(path);
  if (version === null) return candidate;
  if (!isStrongEtag(version)) throw new Error('PlainDo could not verify the file version.');
  return { ...candidate, version };
}

export const captureChanged = 'The capture or file changed. Review it and try again.';

export function verifyCaptureDelete(base: JournalDocument | undefined, current: JournalDocument | null | undefined,
  row: LocatedRecord, reviewed: ReviewedFile) {
  const { path } = reviewed;
  const verify = (current: JournalDocument) => {
    const uploads = matchingUploads(current, path);
    if (!base || !sameCollectionSnapshot(base, current) ||
        current.calendarTransfers?.some(({ record }) => transferKey(record) === transferKey(row)) ||
        !reviewed.shared && (reviewed.waitingId
          ? uploads.length !== 1 || waitingUpload(current, path)?.id !== reviewed.waitingId
          : uploads.length !== 0)) throw new Error(captureChanged);
  };
  if (!current) throw new Error(captureChanged);
  verify(current);
  return { current, verify };
}

export function prepareCaptureDelete(current: JournalDocument, row: LocatedRecord, reviewed: ReviewedFile, file: ReviewedFile) {
  if (file.shared !== reviewed.shared || file.version !== reviewed.version || file.waitingId !== reviewed.waitingId) {
    throw new Error(captureChanged);
  }
  const collection = deleteRecord(current.snapshot.collection, row, true);
  const jobs = reviewed.version ? [{ path: reviewed.path, version: reviewed.version, ready: false }] : undefined;
  return { collection, message: 'Item deleted', jobs };
}
