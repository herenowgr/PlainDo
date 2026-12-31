import assert from 'node:assert/strict';
import test from 'node:test';
import { oggOpusSeconds, prepareVoiceNote, recordingParts } from '../src/application/voiceNote.ts';

const id = 'daabced0-2eb2-4729-82bf-45c1f1f507c3';
const started = new Date(2026, 11, 22, 10, 42, 7, 350).getTime();
const name = `${started}_${id}`;

function page(position) {
  const bytes = new Uint8Array(27 + 2 + 255 + 40);
  bytes.set([0x4f, 0x67, 0x67, 0x53]);
  bytes.set([2, 255, 40], 26);
  new DataView(bytes.buffer).setBigInt64(6, BigInt(position), true);
  return bytes;
}
const join = (...parts) => Uint8Array.from(parts.flatMap((part) => [...part]));

test('A recording becomes an Inbox line with its file in files/audio', () => {
  assert.equal(recordingParts(name).id, id);
  const { raw, upload } = prepareVoiceNote(name, 14.2, new Set());
  assert.equal(raw, '2026-12-22 Voice note 10:42 (0:14) file:files/audio/2026-12-22-104207.ogg');
  assert.deepEqual(upload, { id, path: 'files/audio/2026-12-22-104207.ogg', state: 'queued' });
  const second = prepareVoiceNote(name, 3725, new Set([upload.path]));
  assert.equal(second.upload.path, 'files/audio/2026-12-22-104207-2.ogg');
  assert.match(second.raw, /Voice note 10:42 \(1:02:05\) file:files\/audio\/2026-12-22-104207-2\.ogg$/u);
});

test('The length comes from the last complete position in the file', () => {
  assert.equal(oggOpusSeconds(join(page(0), page(48_000), page(48_000 * 14))), 14);
  // A page on which no packet ends, and a page cut short when PlainDo was closed.
  assert.equal(oggOpusSeconds(join(page(48_000 * 3), page(-1))), 3);
  const last = page(48_000 * 4);
  for (const cut of [12, 27, 28, 29, last.length - 1]) {
    assert.equal(oggOpusSeconds(join(page(48_000 * 3), last.subarray(0, cut))), 3);
  }
  assert.equal(oggOpusSeconds(join(page(0), page(0))), 0);
  assert.equal(oggOpusSeconds(new Uint8Array()), 0);
  assert.equal(oggOpusSeconds(new Uint8Array(500)), 0);
});
