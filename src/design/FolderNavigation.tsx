// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { ArrowLeft, ArrowUp, ChevronRight, File, Folder } from 'lucide-react';
import type { Ref } from 'react';
import './folder-navigation.css';

export function FolderLocation({ path, canGoUp, busy, onBack, locationRef, androidBack }: {
  path: string;
  canGoUp: boolean;
  busy?: boolean;
  onBack: () => void;
  locationRef?: Ref<HTMLParagraphElement>;
  androidBack?: boolean;
}) {
  const Icon = canGoUp ? ArrowUp : ArrowLeft;
  return <div className="folder-location">
    <button type="button" className="text-button" disabled={busy} onClick={onBack}
      data-android-back={androidBack || undefined} aria-label={canGoUp ? 'Up one folder' : 'Back'}>
      <Icon aria-hidden size="1.25em" />
    </button>
    <p ref={locationRef} tabIndex={-1}>{path}</p>
  </div>;
}

export function FolderEntryButton({ name, directory = false, busy, status, onClick }: {
  name: string;
  directory?: boolean;
  busy?: boolean;
  status?: string;
  onClick: () => void;
}) {
  const Icon = directory ? Folder : File;
  return <button type="button" className="list-link folder-entry" disabled={busy}
    aria-disabled={status ? true : undefined} onClick={status ? undefined : onClick}>
    <Icon aria-hidden size="1.125em" />
    <span>{name}{status && <small className="folder-entry-status">{status}</small>}</span>
    {directory && <ChevronRight aria-hidden size="1.125em" />}
  </button>;
}
