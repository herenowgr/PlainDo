// SPDX-License-Identifier: MIT
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentService } from '../platform/webdav.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { attachmentInUse, attachmentLinks, taskAttachments } from './attachmentDeletion.ts';
import { removeFileLinks, replaceFileLink, waitingFile, waitingUpload } from './attachments.ts';
import { removeExternalPath } from './externalPaths.ts';
import { transferLock } from './recordDeletion.ts';

type LinkChange = { kind: 'file'; path: string | null } | { kind: 'external' };

export function prepareFileLinkChange(collection: Collection, row: LocatedRecord, index: number, change: LinkChange) {
  const next = change.kind === 'file' ? replaceFileLink(collection, row, index, change.path)
    : removeExternalPath(collection, row, index);
  if (next[row.file] === collection[row.file]) return;
  return { collection: next, message: change.kind === 'file' && change.path ? 'File link updated' : 'File link removed' };
}

export async function inspectFile(journal: JournalDocument, row: LocatedRecord, path: string,
  root: string | undefined, files: Pick<AttachmentService, 'attachmentVersion' | 'sameFile'>) {
  const shared = await attachmentInUse(attachmentLinks(journal.snapshot.collection, root, row), path, files.sameFile);
  return { shared, version: shared ? undefined : waitingUpload(journal, path) ? waitingFile : await files.attachmentVersion(path) ?? undefined };
}

export async function prepareFileDelete(collection: Collection, row: LocatedRecord, link: string, version: string,
  root: string | undefined, inTransfer: boolean, sameFile?: AttachmentService['sameFile']) {
  if (inTransfer) throw new Error(transferLock);
  const path = attachmentPath(link);
  // Another item may have received a link while the question was open.
  const shared = path && (sameFile ? await attachmentInUse(attachmentLinks(collection, root, row), path, sameFile)
    : taskAttachments(collection, row, root).find((file) => file.path === path)?.shared);
  if (!path || shared) {
    throw new Error('Another item links to this file. It was not deleted.');
  }
  return { collection: removeFileLinks(collection, row, link), message: 'File deleted', jobs: [{ path, version, ready: false }] };
}
