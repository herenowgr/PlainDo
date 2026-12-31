// SPDX-License-Identifier: MIT
const shortSide = 216;
const kept = 200;
/** Small copies for this session, separately for each collection. */
const collections = new WeakMap<object, Map<string, Promise<string>>>();
let queue: Promise<unknown> = Promise.resolve();

async function reduce(photo: Blob) {
  const bitmap = await createImageBitmap(photo);
  const scale = Math.min(1, shortSide / Math.min(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85));
  if (!small) throw new Error('The photo could not be reduced.');
  return URL.createObjectURL(small);
}

export function thumbnail(collection: object, key: string, load: () => Promise<Blob>) {
  let photos = collections.get(collection);
  if (!photos) collections.set(collection, photos = new Map());
  const known = photos.get(key);
  if (known) return known;
  // One at a time, so a long list does not download or decode many photos together.
  const next = queue.then(async () => reduce(await load()));
  queue = next.catch(() => undefined);
  photos.set(key, next);
  next.catch(() => photos.delete(key));
  if (photos.size > kept) {
    const [oldest, url] = photos.entries().next().value!;
    photos.delete(oldest);
    void url.then(URL.revokeObjectURL, () => undefined);
  }
  return next;
}
