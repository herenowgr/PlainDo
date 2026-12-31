// SPDX-License-Identifier: MIT
import { attachmentInUse, attachmentLinks } from '../../application/attachmentDeletion.ts';
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../../core/models/document.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { readListFiles } from './client.ts';
import type { DavTransport } from './types.ts';

export async function syncAttachmentDeletions(store: JournalStore, transport: DavTransport,
  files: Pick<AttachmentService, 'deleteAttachment' | 'sameFile' | 'recoverDeletion'>, folder: boolean, receive: (journal: JournalDocument) => void) {
  const initial = await store.read();
  const queued = initial?.attachmentDeletions?.filter(({ ready }) => ready);
  if (!initial?.webdav || !queued?.length || initial.pending.length || initial.webdav.conflict) return '';

  const collection: Collection = { ...initial.snapshot.collection };
  for await (const { file, result } of readListFiles(transport, collectionFiles, initial.webdav.files)) {
    if (result.status === 'rejected') throw result.reason;
    if (!result.value) throw new Error('All lists must be available before deleting files.');
    collection[file] = result.value.text;
  }
  const root = folder ? initial.webdav.account.endpoint : undefined;
  const links = attachmentLinks(collection, root);
  const kept: string[] = [];

  for (const job of queued) {
    const current = await store.read();
    const active = current?.attachmentDeletions?.find(({ path, version, ready }) => path === job.path && version === job.version && ready);
    if (!current?.webdav || !active || current.pending.length || current.webdav.conflict ||
      current.webdav.account.endpoint !== initial.webdav.account.endpoint ||
      current.webdav.account.username !== initial.webdav.account.username) break;
    // An external edit can relink the original during a crash. Restore it
    // before deciding that a shared file needs no further work.
    if (files.recoverDeletion) await files.recoverDeletion(job.path);
    const allLinks = new Set([...links, ...attachmentLinks(current.snapshot.collection, root)]);
    const shared = await attachmentInUse(allLinks, job.path, files.sameFile).catch(() => true);
    // A native identity check can yield while another window adds a link.
    if ((files.sameFile || files.recoverDeletion) && (await store.read())?.token !== current.token) break;
    if (shared || !await files.deleteAttachment(job.path, job.version)) kept.push(job.path);

    for (let attempt = 0; attempt < 8; attempt++) {
      const latest = await store.read();
      if (!latest?.attachmentDeletions?.some(({ path, version }) => path === job.path && version === job.version)) break;
      const attachmentDeletions = latest.attachmentDeletions.filter(({ path, version }) => path !== job.path || version !== job.version);
      const result = await store.compareAndWrite(latest.revision, { ...advanceJournal(latest, {}), attachmentDeletions });
      if (result.saved && result.current) {
        receive(result.current);
        break;
      }
      if (attempt === 7) throw new Error('Could not update the file deletion queue. Try syncing again.');
    }
  }
  return kept.length ? `Kept ${kept.join(', ')} because the file or its links changed.` : '';
}
