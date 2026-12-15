// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { attachmentPath, availableAttachmentPath, fileLinkForPath, filesFolder, importName } from '../core/models/attachments.ts';
import type { AttachmentUpload, StagedAttachment } from '../core/models/attachments.ts';
import { draftRecordLine } from './recordEditor.ts';

function descriptionText(value: string) {
  return value.trim().split(/\s+/u).filter(Boolean).map((token) => {
    if (/^[@+]\S/u.test(token)) return `${token[0]} ${token.slice(1).replace(/:/gu, ': ')}`;
    return /:\/\//u.test(token) ? token : token.replace(/:(?=\S)/gu, ': ');
  }).join(' ');
}

export function sharedCaptureDraft(text: string, files: readonly StagedAttachment[]) {
  const links: string[] = [];
  const description = text.trim().split(/\s+/u).filter(Boolean).filter((token) => {
    if (!/^https?:\/\/[^\s]+$/iu.test(token)) return true;
    try { new URL(token); } catch { return true; }
    if (!links.includes(token)) links.push(token);
    return false;
  }).join(' ');
  return { description: description || files.map(({ name }) => name).join(', ') || (links.length ? 'Shared link' : ''), links };
}

export function prepareSharedRecord(
  description: string, links: string[], files: readonly StagedAttachment[], occupied: Set<string>, today: string,
) {
  const uploads: AttachmentUpload[] = files.map(({ id, name }) => {
    const path = availableAttachmentPath(fileLinkForPath(`${filesFolder}/${importName(name)}`)!, occupied);
    occupied.add(path);
    return { id, path, state: 'queued' };
  });
  const raw = draftRecordLine('', descriptionText(description), {
    url: links.join('\n'), file: uploads.map(({ path }) => attachmentPath(path)!).join('\n'),
  }, today);
  return { raw, uploads };
}
