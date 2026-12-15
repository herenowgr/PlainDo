// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import type { AttachmentUpload } from '../../core/models/attachments.ts';
import { attachmentPath, legacyUploadPath } from '../../core/models/attachments.ts';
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
