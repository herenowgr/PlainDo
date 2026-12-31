// SPDX-License-Identifier: MIT
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { metadataValues } from '@plaindo/gtdtxt-core/rules/nextActions';
import type { AttachmentService } from '../platform/webdav.ts';
import { preflightFolderWrite, stageDesktopFile } from '../platform/localFolder.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { occupiedAttachmentPaths } from './attachments.ts';
import { saveRecord } from './recordEditor.ts';
import { prepareSharedRecord } from './sharedCapture.ts';

export async function importDesktopFiles(paths: string[] | undefined, journal: JournalDocument, folder: string,
  attachments: Pick<AttachmentService, 'pick' | 'upload' | 'discard'>, today: string, onStart: () => void,
  save: (change: (current: JournalDocument) => Collection) => Promise<boolean>, preflight = preflightFolderWrite) {
  const occupied = occupiedAttachmentPaths(journal);
  const chosen = paths ? undefined : await attachments.pick().then(
    ({ file }) => ({ file }),
    (error: unknown) => ({ error }),
  );
  if (chosen && 'error' in chosen) return { pickerFailed: true, pickerError: chosen.error, failures: [] };
  const sources = paths ?? (chosen?.file ? [undefined] : []);
  if (!sources.length) return { failures: [] };
  onStart();
  const copied: { raw: string; link: string }[] = [];
  const failures: string[] = [];
  for (const source of sources) {
    let stagedId: string | undefined;
    try {
      const file = source ? (await stageDesktopFile(source)).file : chosen?.file;
      if (!file) continue;
      stagedId = file.id;
      await preflight(folder, ['inbox.txt']);
      let imported = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const { raw, uploads } = prepareSharedRecord(file.name, [], [file], occupied, today);
        const link = uploads[0].path;
        const path = attachmentPath(link);
        if (!path) throw new Error('The imported file name is invalid.');
        if (await attachments.upload(file.id, path, false) === 'collision') continue;
        copied.push({ raw, link });
        imported = true;
        break;
      }
      if (!imported) throw new Error('A free file name could not be found.');
    } catch (failure) {
      failures.push(failure instanceof Error ? failure.message : 'A file could not be imported.');
    } finally {
      if (stagedId) await attachments.discard(stagedId).catch(() => undefined);
    }
  }
  if (!copied.length) return { failures };
  let focusItem: LocatedRecord | undefined;
  const findInboxLink = (collection: Collection, link: string) => readRecords(collection)
    .find((row) => row.file === 'inbox.txt' && metadataValues(row, 'file').includes(link));
  const saved = await save((current) => {
    if (current.webdav?.account.endpoint !== folder) throw new Error('The active collection folder changed.');
    let collection = current.snapshot.collection;
    // A refresh may already have registered these paths while the picker was open.
    for (const { raw, link } of copied) {
      if (!findInboxLink(collection, link)) collection = saveRecord(collection, { destination: 'inbox.txt', raw });
    }
    focusItem = findInboxLink(collection, copied[copied.length - 1].link);
    return collection;
  });
  return { failures, saved, focusItem };
}
