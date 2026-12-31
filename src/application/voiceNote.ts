// SPDX-License-Identifier: MIT
import { attachmentPath, availableAttachmentPath, fileLinkForPath } from '@plaindo/gtdtxt-core/models/attachments';
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import { draftRecordLine } from './recordEditor.ts';
import { lengthLabel, sentAt, telegramAudioFolder } from './telegramMessages.ts';
import { occupiedAttachmentPaths } from './attachments.ts';
import { discardVoiceRecording as discardNativeRecording, savedVoiceRecordings } from '../platform/voiceRecorder.ts';
import type { VoiceRecording } from '../platform/voiceRecorder.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';

const opusRate = 48_000;

/** The length of an Ogg Opus file in seconds, from its last complete page. */
export function oggOpusSeconds(end: Uint8Array) {
  const view = new DataView(end.buffer, end.byteOffset, end.byteLength);
  for (let at = end.length - 27; at >= 0; at--) {
    // "OggS", version 0
    if (view.getUint32(at) !== 0x4f676753 || end[at + 4] !== 0) continue;
    const tableEnd = at + 27 + end[at + 26];
    if (tableEnd > end.length) continue;
    let pageEnd = tableEnd;
    for (let i = at + 27; i < tableEnd; i++) pageEnd += end[i];
    if (pageEnd > end.length) continue;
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

type VoiceNoteServices = {
  read: JournalStore['read'];
  stage: (name: string, account: NonNullable<JournalDocument['webdav']>['account']) => Promise<Uint8Array>;
  discardRecording: (name: string) => Promise<void>;
  discardStaged?: (id: string) => Promise<void>;
  save: (raw: string, upload: AttachmentUpload) => Promise<boolean>;
};

export function queueVoiceNotes() {
  let pending: Promise<unknown> = Promise.resolve();
  return (add: () => Promise<boolean>) => {
    const run = pending.then(add);
    pending = run.catch(() => undefined);
    return run;
  };
}

export async function addVoiceNote(name: string, { read, stage, discardRecording, discardStaged, save }: VoiceNoteServices) {
  const { id } = recordingParts(name);
  const before = await read();
  const account = before?.webdav?.account;
  if (!before || !account || !discardStaged) throw new Error('Could not open the collection.');
  if (!before.acceptedShares?.includes(id)) {
    const seconds = oggOpusSeconds(await stage(name, account));
    if (!seconds) {
      await discardRecording(name);
      void discardStaged(id).catch(() => undefined);
      return false;
    }
    const { raw, upload } = prepareVoiceNote(name, seconds, occupiedAttachmentPaths(before));
    if (!await save(raw, upload)) throw new Error('The voice note is still on this device. Try again.');
  }
  void discardRecording(name).catch(() => undefined);
  return true;
}

export async function recoverVoiceRecordings(save: (name: string) => Promise<boolean>) {
  const names = await savedVoiceRecordings();
  for (const name of names) await save(name);
}

export async function saveVoiceRecording(recording: VoiceRecording, save: (name: string) => Promise<boolean>) {
  await recording.stop();
  return save(recording.name);
}

export function discardVoiceRecording(recording: VoiceRecording) {
  return discardNativeRecording(recording.name);
}
