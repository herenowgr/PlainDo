// SPDX-License-Identifier: MIT
import { useContext, useState } from 'react';
import type { ReactNode } from 'react';
import { Ellipsis, File, FileVideo, Folder, Image } from 'lucide-react';
import { describeExternalPath, externalPathName, externalPathText } from '../../application/externalPaths.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { openExternalLocation } from '../../platform/localFolder.ts';
import { windowsDesktop } from '../../platform/windows.ts';
import { AttachmentsContext } from './Attachments.tsx';

/** The name of a linked file. The full path is in its menu and, on Windows, under the pointer. */
export function FileName({ name, path, folder = false, muted = false, disabled, iconLabel, onOpen }: {
  name: string;
  path: string;
  folder?: boolean;
  muted?: boolean;
  disabled?: boolean;
  iconLabel?: string;
  onOpen?: () => void;
}) {
  const Icon = folder ? Folder
    : /\.(?:mp4|mov|webm|m4v|mkv)$/iu.test(name) ? FileVideo
    : /\.(?:avif|gif|heic|heif|jpe?g|png|tiff?|webp)$/iu.test(name) ? Image : File;
  const pdf = !folder && /\.pdf$/iu.test(name);
  const className = `file-name${muted ? ' file-name-unavailable' : ''}`;
  const content = <>{pdf ? <span className="file-pdf-icon" aria-hidden="true"><Icon size={18} /><span>PDF</span></span>
    : <Icon aria-hidden size={18} />}{!iconLabel && <span>{name}</span>}</>;
  return onOpen ? <button type="button" className={`text-button ${className}`} title={iconLabel ? undefined : path} aria-label={iconLabel} disabled={disabled} onClick={onOpen}>{content}</button>
    : <span className={className} title={path}>{content}</span>;
}

/** The menu of one linked file. It starts with the full path. */
export function FileMenu({ name, path, group, locked = false, children, dialogs }: {
  name: string;
  path: string;
  group?: string;
  /** A dialog that this menu opened handles Escape itself. */
  locked?: boolean;
  children?: ReactNode;
  dialogs?: ReactNode;
}) {
  const [copied, setCopied] = useState('');
  return <details className="attachment-actions" name={group} onToggle={(event) => { if (!event.currentTarget.open) setCopied(''); }}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || !event.currentTarget.open || locked) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector('summary')?.focus();
    }}>
    <summary aria-label={`File actions for ${name}`}><Ellipsis aria-hidden size={16} /></summary>
    <div className="record-controls">
      <p className="file-path">{path}</p>
      <button type="button" className="text-button" onClick={() => {
        void navigator.clipboard.writeText(path).then(() => setCopied('Path copied'), () => setCopied('Could not copy the path'));
      }}>Copy path</button>
      <small className="file-copied" role="status">{copied}</small>
      {children}
    </div>
    {dialogs}
  </details>;
}

const missing = 'Not found on this computer.';

// @design-system FC-3235
/** A file or folder outside the collection, from a `path:` field. */
export function ExternalFile({ row, index, value, path, group }: {
  row: LocatedRecord;
  index: number;
  value: string;
  path: ReturnType<typeof describeExternalPath>;
  group: string;
}) {
  const context = useContext(AttachmentsContext);
  const [problem, setProblem] = useState('');
  if (path.kind === 'invalid') return <small title={value}>Invalid external path: {value}</small>;
  const { kind, location } = path;
  const name = externalPathName(location);
  const text = externalPathText(location);
  const open = kind === 'open' ? () => {
    setProblem('');
    void openExternalLocation(location).catch((failure) => {
      if (failure instanceof Error) setProblem(failure.message);
    });
  } : undefined;
  return <div className="record-file">
    <div className="file-line">
      {/* A path does not say whether it is a folder. A name without an extension usually is. */}
      <FileName name={name} path={text} folder={!/[^.]\.[^.]+$/u.test(name)} muted={!open || problem === missing} onOpen={open} />
      <span className="file-external">External</span>
    </div>
    {!open ? <small>{windowsDesktop ? 'Not available on this computer.' : 'Not available on this device.'}</small>
      : problem && <small className={problem === missing ? undefined : 'error'} role="alert">{problem}</small>}
    <FileMenu name={name} path={text} group={group}>
      {context && <button type="button" className="text-button" onClick={() => void context.removeExternal(row, index)}>Remove link</button>}
    </FileMenu>
  </div>;
}
