// SPDX-License-Identifier: MIT
type Chunk = { status?: string; size?: number; data?: string };

export async function playbackBlob(read: (offset: number) => Promise<Chunk>): Promise<Blob> {
  const playbackLimit = 64 * 1024 * 1024;
  const parts: BlobPart[] = [];
  let offset = 0;
  for (;;) {
    const { status, size = 0, data = '' } = await read(offset);
    if (status === 'missing') throw new Error('File unavailable. Retry or relink it.');
    if (size > playbackLimit) throw new Error('This file is too large to play here.');
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    parts.push(bytes);
    offset += bytes.length;
    if (offset >= size) return new Blob(parts);
    if (!bytes.length) throw new Error('The file changed while it was read. Try again.');
  }
}
