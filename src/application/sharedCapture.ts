// SPDX-License-Identifier: MIT
import { attachmentPath, availableAttachmentPath, fileLinkForPath, filesFolder, importName } from '../core/models/attachments.ts';
import type { AttachmentUpload, StagedAttachment } from '../core/models/attachments.ts';
import { isContextToken, isProjectToken } from '../core/parser/tokens.ts';
import { draftRecordLine } from './recordEditor.ts';

/** Keeps text from elsewhere as a description: nothing in it becomes a tag or a field. */
export function plainDescription(value: string) {
  return value.trim().split(/\s+/u).filter(Boolean).map((token) => {
    if (isContextToken(token) || isProjectToken(token)) return `${token[0]} ${token.slice(1).replace(/:/gu, ': ')}`;
    return /:\/\//u.test(token) ? token : token.replace(/:(?=\S)/gu, ': ');
  }).join(' ');
}

export function sharedCaptureDraft(text: string, files: readonly StagedAttachment[], subject = '') {
  const links: string[] = [];
  const description = text.trim().split(/\s+/u).filter(Boolean).filter((token) => {
    if (!/^https?:\/\/[^\s]+$/iu.test(token)) return true;
    try { new URL(token); } catch { return true; }
    if (!links.includes(token)) links.push(token);
    return false;
  }).join(' ');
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
