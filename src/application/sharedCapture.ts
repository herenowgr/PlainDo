// SPDX-License-Identifier: MIT
import { attachmentPath, availableAttachmentPath, fileLinkForPath, filesFolder, importName } from '@plaindo/gtdtxt-core/models/attachments';
import type { AttachmentUpload, StagedAttachment } from '@plaindo/gtdtxt-core/models/attachments';
import { isDescriptionToken, metadataToken } from '@plaindo/gtdtxt-core/parser/tokens';
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { draftRecordLine, saveRecord } from './recordEditor.ts';
import type { EditableFile } from './recordEditor.ts';
import { occupiedAttachmentPaths } from './attachments.ts';
import type { SharedDraft } from '../platform/androidApp.ts';
import type { AttachmentService } from '../platform/webdav.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';

/** Keeps text from elsewhere as a description: nothing in it becomes a tag or a field. */
export function plainDescription(value: string) {
  const words: string[] = [];
  for (let word of value.trim().split(/\s+/u)) {
    // Splitting a field or tag can expose another one. Even an empty after: is a field.
    while (!isDescriptionToken(word)) {
      const field = metadataToken(word);
      const prefix = field ? field.key + (field.key === 'after' ? '' : ':') : word[0];
      words.push(prefix);
      word = word.slice(prefix.length);
    }
    words.push(word);
  }
  return words.join(' ');
}

export function sharedCaptureDraft(text: string, files: readonly StagedAttachment[], subject = '') {
  const links: string[] = [];
  const description = text.trim().split(/\s+/u).map((token) => {
    const link = /(?:^|:)(https?:\/\/\S+)$/iu.exec(token)?.[1];
    if (!link) return token;
    try { new URL(link); } catch { return token; }
    if (!links.includes(link)) links.push(link);
    return token.slice(0, -link.length);
  }).filter(Boolean).join(' ');
  const title = subject.trim().replace(/\s+/gu, ' ');
  const firstLine = text.trim().split(/\r\n?|\n/u, 1)[0].replace(/\s+/gu, ' ');
  const includesTitle = description === title || description.startsWith(`${title} — `) ||
    (title === firstLine && description.startsWith(`${title} `));
  const summary = title && !includesTitle ? [title, description].filter(Boolean).join(' — ') : description;
  return { description: summary || files.map(({ name }) => name).join(', ') || (links.length ? 'Shared link' : ''), links };
}

export function prepareSharedRecord(
  description: string, links: string[], files: readonly StagedAttachment[], occupied: Set<string>, today: string,
) {
  const uploads: AttachmentUpload[] = files.map(({ id, name }) => {
    const path = availableAttachmentPath(fileLinkForPath(`${filesFolder}/${importName(name)}`)!, occupied);
    occupied.add(path);
    return { id, path, state: 'queued' };
  });
  const raw = draftRecordLine('', plainDescription(description), {
    url: links.join('\n'), file: uploads.map(({ path }) => attachmentPath(path)!).join('\n'),
  }, today);
  return { raw, uploads };
}

export type ShareProgress = {
  staged: Map<string, StagedAttachment>;
  report: (id: string, state: string) => void;
};

export async function stageSharedCapture(draft: SharedDraft, description: string, links: string[], journal: JournalDocument,
  attachments: Pick<AttachmentService, 'stageSharedFile'> | undefined, today: () => string, progress?: ShareProgress) {
  if (draft.files.length && !attachments) throw new Error('Shared files cannot be saved in the test collection. Discard this share and share the text alone.');
  const files = [];
  for (const { id } of draft.files) {
    const ready = progress?.staged.get(id);
    if (ready) { files.push(ready); continue; }
    progress?.report(id, 'Importing…');
    try {
      const { file } = await attachments!.stageSharedFile(draft.id, id);
      files.push(file);
      progress?.staged.set(id, file);
      progress?.report(id, 'Ready');
    } catch (error) {
      progress?.report(id, 'Import failed');
      throw error;
    }
  }
  return prepareSharedRecord(description, links, files, occupiedAttachmentPaths(journal), today());
}

export async function saveSharedCapture(draft: SharedDraft, description: string, links: string[], destination: EditableFile,
  { read, journal, attachments, today, commit, onAccepted, finish, progress }: {
    progress?: ShareProgress;
    read: JournalStore['read'];
    journal: JournalDocument;
    attachments?: Pick<AttachmentService, 'stageSharedFile'>;
    today: () => string;
    commit: (collection: Collection, uploads: AttachmentUpload[], id: string) => Promise<boolean | undefined>;
    onAccepted: (saved: JournalDocument) => void;
    finish: (id: string) => Promise<void>;
  }) {
  const saved = await read();
  if (saved?.acceptedShares?.includes(draft.id)) {
    onAccepted(saved);
    void finish(draft.id).catch(() => undefined);
    return { kind: 'accepted' } as const;
  }
  const staged = await stageSharedCapture(draft, description, links, journal, attachments, today, progress);
  if (destination !== 'inbox.txt') return { kind: 'editor', ...staged } as const;

  const collection = saveRecord(journal.snapshot.collection, { destination, raw: staged.raw });
  if (!await commit(collection, staged.uploads, draft.id)) throw new Error('The shared item is still on this device. Try again.');
  void finish(draft.id).catch(() => undefined);
  return { kind: 'saved' } as const;
}

export async function discardSharedCapture(draft: SharedDraft, remove: (id: string) => Promise<void>,
  discard?: (id: string) => Promise<void>) {
  await remove(draft.id);
  for (const { id } of draft.files) void discard?.(id).catch(() => undefined);
}
