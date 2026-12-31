// SPDX-License-Identifier: MIT
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import { attachmentPath, legacyUploadPath } from '@plaindo/gtdtxt-core/models/attachments';
import { uploadNeeded } from '../../application/attachments.ts';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';

export type AttachmentTransport = {
  destinationExists(path: string): Promise<boolean>;
  upload(id: string, path: string, recovering: boolean): Promise<'saved' | 'collision'>;
  discard?(id: string): Promise<unknown>;
};

export async function syncAttachmentUploads(
  store: JournalStore, transport: AttachmentTransport, receive: (journal: JournalDocument) => void,
) {
  async function update(from: AttachmentUpload, state?: AttachmentUpload['state']) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await store.read();
      const match = current?.uploads?.find(({ id }) => id === from.id);
      if (!current || match?.path !== from.path || match.state !== from.state) return false;
      // The file may have been deleted on this device while its destination was being checked.
      if (state === 'attempted' && !uploadNeeded(current, from)) return false;
      const uploads = current.uploads!.flatMap((item) => item.id !== from.id ? [item] : state ? [{ ...item, state }] : []);
      const result = await store.compareAndWrite(current.revision, advanceJournal(current, { uploads }));
      if (result.saved && result.current) {
        receive(result.current);
        return true;
      }
    }
    throw new Error('Pending files changed while syncing. Try again.');
  }

  for (const upload of (await store.read())?.uploads ?? []) {
    if (upload.state === 'collision') continue;
    const path = attachmentPath(upload.path) ?? legacyUploadPath(upload.path);
    if (!path) throw new Error('The pending upload has an invalid destination.');
    if (upload.state === 'queued') {
      const current = await store.read();
      if (!current || !uploadNeeded(current, upload)) continue;
      if (await transport.destinationExists(path)) {
        await update(upload, 'collision');
        continue;
      }
      if (!await update(upload, 'attempted')) continue;
    }
    const result = await transport.upload(upload.id, path, upload.state === 'attempted');
    const updated = await update({ ...upload, state: 'attempted' }, result === 'collision' ? 'collision' : undefined);
    if (updated && result === 'saved') await transport.discard?.(upload.id).catch(() => undefined);
  }
}
