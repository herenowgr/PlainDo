// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { thumbnail } from '../../platform/photoThumbnail.ts';

/** Formats that the WebView shows. HEIC and TIFF photos keep their file name. */
export const isPhotoPath = (path: string) => /\.(?:jpe?g|png|webp|gif|avif|bmp)$/iu.test(path);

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
