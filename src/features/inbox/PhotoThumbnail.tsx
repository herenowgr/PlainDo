// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ReactNode } from 'react';

/** Formats that the WebView shows. HEIC and TIFF photos keep their file name. */
export const isPhotoPath = (path: string) => /\.(?:jpe?g|png|webp|gif|avif|bmp)$/iu.test(path);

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

function thumbnail(collection: object, key: string, load: () => Promise<Blob>) {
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

/** A small view of a photo in the collection. Shows `fallback` when the photo cannot be read or decoded. */
export function PhotoThumbnail({ collection, id, name, title, busy, load, onOpen, fallback }: {
  collection: object;
  id: string;
  name: string;
  title: string;
  busy: boolean;
  load: () => Promise<Blob>;
  onOpen: () => void;
  fallback: ReactNode;
}) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const read = useEffectEvent(load);
  useEffect(() => {
    const element = button.current;
    if (!element) return;
    let active = true;
    // Photos outside the visible part of the list are not read.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      observer.disconnect();
      void thumbnail(collection, id, () => read()).then((next) => { if (active) setUrl(next); }, () => { if (active) setFailed(true); });
    }, { rootMargin: '200px' });
    observer.observe(element);
    return () => { active = false; observer.disconnect(); };
  }, [collection, id]);
  if (failed) return fallback;
  return <button ref={button} type="button" className="photo-thumbnail" aria-label={`Open photo ${name}`} title={title}
    disabled={busy} onClick={onOpen}>
    {url && <img src={url} alt="" draggable={false} onError={() => setFailed(true)} />}
  </button>;
}
