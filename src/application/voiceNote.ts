// SPDX-License-Identifier: MIT
import { attachmentPath, availableAttachmentPath, fileLinkForPath } from '../core/models/attachments.ts';
import type { AttachmentUpload } from '../core/models/attachments.ts';
import { draftRecordLine } from './recordEditor.ts';
import { lengthLabel, sentAt, telegramAudioFolder } from './telegramMessages.ts';

const opusRate = 48_000;

/** The length of an Ogg Opus file in seconds, from the position written in its last page. */
export function oggOpusSeconds(end: Uint8Array) {
  const view = new DataView(end.buffer, end.byteOffset, end.byteLength);
  for (let at = end.length - 27; at >= 0; at--) {
    // "OggS", version 0
    if (view.getUint32(at) !== 0x4f676753 || end[at + 4] !== 0) continue;
    const position = view.getBigInt64(at + 6, true);
    // -1 marks a page on which no packet ends.
    if (position >= 0n) return Number(position) / opusRate;
  }
  return 0;
}

/** The parts of a recording's name on this device: `<start in milliseconds>_<UUID>`. */
export function recordingParts(name: string) {
  const [started, id] = name.split('_');
  return { started: Number(started) / 1000, id };
}

/** The Inbox line of a voice note recorded in PlainDo, and the file that waits for the collection. */
export function prepareVoiceNote(name: string, seconds: number, occupied: Set<string>): { raw: string; upload: AttachmentUpload } {
  const { started, id } = recordingParts(name);
  const { day, clock, stamp } = sentAt(started);
  const path = availableAttachmentPath(fileLinkForPath(`${telegramAudioFolder}/${stamp}.ogg`)!, occupied);
  return {
    raw: draftRecordLine('', `Voice note ${clock}${lengthLabel(seconds)}`, { file: attachmentPath(path)! }, day),
    upload: { id, path, state: 'queued' },
  };
}
