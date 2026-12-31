// SPDX-License-Identifier: MIT
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { FolderEntryButton, FolderLocation } from '../../design/FolderNavigation.tsx';
import { attachmentPath, fileLinkForPath, filesFolder, importName, normalizeAttachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import type { AttachmentEntry, AttachmentUpload, StagedAttachment } from '@plaindo/gtdtxt-core/models/attachments';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentService } from '../../platform/webdav.ts';
import { isDesktop } from '../../platform/windows.ts';
import { useModalDialog } from '../useModalDialog.ts';
import { attachmentDestination, attachmentStaging } from '../../application/attachments.ts';

export type AttachmentActions = {
  service: AttachmentService;
  /** The collection is a folder on this device, so nothing is uploaded. */
  folder: boolean;
  uploads: readonly AttachmentUpload[];
  occupied: () => Set<string>;
  isServerRecord: (row: LocatedRecord) => boolean;
  relink: (row: LocatedRecord, index: number, path: string | null) => Promise<boolean>;
  /** Removes the link to a file outside the collection. The file stays. */
  removeExternal: (row: LocatedRecord, index: number) => Promise<boolean>;
  redirect: (id: string, path: string) => Promise<boolean>;
  /** Whether another item links to the file, and the version that may be deleted. */
  inspect: (row: LocatedRecord, path: string) => Promise<{ shared: boolean; version?: string }>;
  /** Deletes the file and its links in this record. The record stays. */
  remove: (row: LocatedRecord, path: string, version: string) => Promise<boolean>;
};

export const AttachmentsContext = createContext<AttachmentActions | null>(null);

const importFileHint = 'Copy small files into your collection. Full backups include those copies. For large files or folders, use the URLs field to add a link.';

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The file could not be accessed. Try again.';
}

function useFolderListing(service: AttachmentService, folder: string | undefined) {
  const [listed, setListed] = useState<{ folder: string; entries: AttachmentEntry[]; cached?: boolean; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (folder === undefined) return;
    let active = true;
    void service.list(folder).then((result) => {
      if (active) setListed({ folder, ...result });
    }).catch((failure) => {
      if (active) setListed({ folder, entries: [], error: errorText(failure) });
    });
    return () => { active = false; };
  }, [service, folder, attempt]);
  return {
    listing: listed?.folder === folder ? listed : undefined,
    retry: () => { setListed(undefined); setAttempt((value) => value + 1); },
  };
}

type BrowserChoice =
  | { kind: 'link'; linkedPaths?: ReadonlySet<string>; onLink: (path: string) => void | Promise<void>; onCopy?: (path: string) => Promise<void> }
  | { kind: 'destination'; onChoose: (folder: string) => void };

export function AttachmentBrowser({ service, initialFolder = filesFolder, trigger, onCancel, ...choice }: {
  service: AttachmentService;
  initialFolder?: string;
  trigger: HTMLElement;
  onCancel: () => void;
} & BrowserChoice) {
  const [folder, setFolder] = useState(() => initialFolder.startsWith(`${filesFolder}/`) ? initialFolder : filesFolder);
  const [newName, setNewName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const choosing = useRef(false);
  const location = useRef<HTMLParagraphElement>(null);
  const dialog = useModalDialog(trigger);
  const { listing, retry } = useFolderListing(service, folder);
  const destination = choice.kind === 'destination';
  const canGoUp = folder !== filesFolder;
  const newFolder = newName?.trim() ? `${folder}/${importName(newName)}` : undefined;
  const validNewFolder = !!newFolder && normalizeAttachmentPath(newFolder, true) === newFolder;

  useEffect(() => { location.current?.focus(); }, [folder]);

  function navigate(next: string) {
    setProblem('');
    setFolder(next);
  }

  function back() {
    if (choosing.current) return;
    if (newName !== undefined) { setNewName(undefined); location.current?.focus(); }
    else if (canGoUp) navigate(folder.slice(0, folder.lastIndexOf('/')));
    else onCancel();
  }

  function useNewFolder() {
    if (choice.kind === 'destination' && validNewFolder) choice.onChoose(newFolder);
  }

  async function select(action: () => void | Promise<void>) {
    if (choosing.current) return;
    choosing.current = true;
    setBusy(true);
    setProblem('');
    try { await action(); }
    catch (error) { setProblem(errorText(error)); }
    finally { choosing.current = false; setBusy(false); }
  }

  const rows = listing?.entries.flatMap<{ path: string; name: string; directory: boolean; action: () => void; status?: string }>(({ path, directory }) => {
    if (!path.startsWith(`${folder}/`)) return [];
    const name = path.slice(folder.length + 1);
    if (!name || name.includes('/') || name === '.' || name === '..') return [];
    if (directory) return [{ path, name, directory, action: () => navigate(path) }];
    if (choice.kind !== 'link') return [];
    const link = fileLinkForPath(path);
    if (link?.startsWith(`${filesFolder}/`)) return [{
      path, name, directory,
      status: choice.linkedPaths?.has(link) ? 'Already linked' : undefined,
      action: () => void select(() => choice.onLink(link)),
    }];
    const copy = choice.onCopy;
    return copy ? [{ path, name: `Import a copy of ${name}`, directory, action: () => void select(() => copy(path)) }] : [];
  }) ?? [];

  return <dialog ref={dialog} className="attachment-picker" aria-labelledby="attachment-picker-title"
    onCancel={(event) => { event.preventDefault(); back(); }}>
    <div className="attachment-picker-content" aria-busy={busy}>
      <header className="page-header">
        <h1 id="attachment-picker-title">{newName !== undefined ? 'New folder' : destination ? 'Choose a destination folder' : 'Choose an existing file'}</h1>
      </header>
      <div className="folder-navigation-header">
        <FolderLocation path={folder} canGoUp={canGoUp && newName === undefined}
          busy={busy} onBack={back} locationRef={location} androidBack />
        {choice.kind === 'destination' && (newName === undefined ? <div className="record-controls">
          <button type="button" className="primary" onClick={() => choice.onChoose(folder)}>Use this folder</button>
          <button type="button" className="text-button" onClick={() => setNewName('')}>New folder</button>
        </div> : <div className="editor">
          <label>Folder name<input value={newName} onChange={(event) => setNewName(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); useNewFolder(); } }} autoFocus /></label>
          {newFolder && !validNewFolder && <p className="error" role="alert">Enter a valid folder name.</p>}
          <button type="button" className="primary" disabled={!validNewFolder} onClick={useNewFolder}>Use new folder</button>
        </div>)}
      </div>
      {newName === undefined && <>
        {!listing && <p className="quiet-text" role="status">Loading {destination ? 'folders' : 'files'}…</p>}
        {listing?.cached && <p className="quiet-text">Showing files saved on this device.</p>}
        {listing?.error && <div><p className="error" role="alert">{listing.error}</p>
          <button type="button" className="text-button" onClick={retry}>Retry folder</button></div>}
        {problem && <p className="error" role="alert">{problem}</p>}
        {rows.length ? <ul className="records">
          {rows.map(({ path, name, directory, action, status }) => <li key={path}>
            <FolderEntryButton name={name} directory={directory} busy={busy} status={status} onClick={action} />
          </li>)}
        </ul> : listing && !listing.error && <p className="empty">{destination ? 'No subfolders.' : 'No files or folders here.'}</p>}
      </>}
    </div>
  </dialog>;
}

export function ImportDestination({ service, initialName, initialFolder = filesFolder, occupied, trigger, resolving = false, onChoose, onCancel }: {
  service: AttachmentService;
  initialName: string;
  initialFolder?: string;
  occupied: ReadonlySet<string>;
  trigger: HTMLElement | null;
  resolving?: boolean;
  onChoose: (path: string) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(importName(initialName));
  const [folder, setFolder] = useState(() => initialFolder.startsWith(`${filesFolder}/`) ? initialFolder : filesFolder);
  const [renaming, setRenaming] = useState(false);
  const [folderTrigger, setFolderTrigger] = useState<HTMLButtonElement>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const saving = useRef(false);
  const dialog = useModalDialog(trigger);
  const directory = normalizeAttachmentPath(folder, true);
  const { listing } = useFolderListing(service, directory);
  const candidate = attachmentDestination(directory, name, occupied, listing?.entries);
  const filename = candidate && attachmentPath(candidate)?.split('/').at(-1);
  async function choose() {
    if (!candidate || saving.current) return;
    saving.current = true;
    setBusy(true);
    setProblem('');
    try { await onChoose(candidate); }
    catch (error) { setProblem(errorText(error)); }
    finally { saving.current = false; setBusy(false); }
  }
  return <><dialog ref={dialog} className="compact-dialog attachment-destination" aria-labelledby="file-destination-title"
    aria-busy={busy} onCancel={(event) => { event.preventDefault(); if (!saving.current) onCancel(); }}>
    <h2 id="file-destination-title">{resolving ? 'Choose destination' : 'Add file'}</h2>
    <div className="attachment-destination-body">
      <div className="attachment-destination-options">
        <p>Folder<br /><code>{folder}</code></p>
        <button type="button" className="text-button" disabled={busy}
          onClick={(event) => setFolderTrigger(event.currentTarget)}>Change folder</button>
        <p>Filename<br /><code>{filename || name}</code></p>
        <button type="button" className="text-button" disabled={busy} aria-expanded={renaming} aria-controls="attachment-rename"
          onClick={() => setRenaming((value) => !value)}>Rename</button>
      </div>
      {!candidate && <p className="error" role="status">Enter a valid filename and choose a folder inside files.</p>}
      {filename && filename !== importName(name) && <p className="settings-import-warning" role="status">A file with this name already exists. The new file will be saved as {filename}.</p>}
      <div id="attachment-rename" hidden={!renaming}>
        {renaming && <div className="editor">
          <label>Filename<input autoFocus value={name} readOnly={busy} onChange={(event) => setName(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void choose(); } }} /></label>
        </div>}
      </div>
    </div>
    <footer>
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className="primary" disabled={!candidate || busy} onClick={() => void choose()}>
          {busy ? 'Saving…' : resolving ? 'Use destination' : 'Add file'}
        </button>
      </div>
    </footer>
  </dialog>
  {folderTrigger && <AttachmentBrowser kind="destination" service={service} initialFolder={directory} trigger={folderTrigger}
    onCancel={() => setFolderTrigger(undefined)} onChoose={(path) => { setFolder(path); setFolderTrigger(undefined); }} />}
  </>;
}

export function AttachmentEditorControls({ paths, staged, onAdd, onExternalLocation }: {
  paths: readonly string[];
  staged: readonly AttachmentUpload[];
  onAdd: (path: string, file?: StagedAttachment) => void;
  onExternalLocation?: (directory: boolean) => Promise<void>;
}) {
  const context = useContext(AttachmentsContext);
  const importHintId = useId();
  const copyHintId = useId();
  const [choosingMethod, setChoosingMethod] = useState(false);
  const [linkTrigger, setLinkTrigger] = useState<HTMLButtonElement>();
  const [file, setFile] = useState<StagedAttachment>();
  const importTrigger = useRef<HTMLButtonElement>(null);
  const [staging] = useState(attachmentStaging);
  useEffect(() => staging.activate(), [staging]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!context && !onExternalLocation) return null;
  const linkedPaths = new Set(paths.flatMap((path) => fileLinkForPath(path) ?? []));
  async function pick(path?: string) {
    if (!context) return;
    const { service } = context;
    setBusy(true);
    setError('');
    try {
      await staging.pick(service, path, (file) => {
        setFile(file);
        setLinkTrigger(undefined);
      });
    } catch (failure) {
      if (path) throw failure;
      setError(errorText(failure));
    }
    finally { setBusy(false); }
  }
  async function linkExternal(directory: boolean) {
    if (!onExternalLocation) return;
    setChoosingMethod(false);
    setBusy(true);
    setError('');
    try { await onExternalLocation(directory); }
    finally { setBusy(false); }
  }
  return <div className="attachment-controls">
    {isDesktop && context && <p id={importHintId} className="destination">{importFileHint}</p>}
    {isDesktop ? <div className="record-controls">
      <button type="button" ref={importTrigger} className="text-button" aria-haspopup="dialog" aria-disabled={busy || undefined}
        aria-describedby={context ? importHintId : undefined}
        onClick={(event) => {
          if (busy) return;
          event.currentTarget.focus();
          setChoosingMethod(true);
        }}>Link a file or folder</button>
    </div> : <div className="attachment-link-actions">
      <button type="button" className="text-button" disabled={busy} onClick={(event) => setLinkTrigger(event.currentTarget)}>Link existing file</button>
      <button type="button" ref={importTrigger} className="text-button" disabled={busy}
        onClick={() => void pick()}>Import file</button>
    </div>}
    {choosingMethod && <CompactDialog title="Link a file or folder" onCancel={() => setChoosingMethod(false)}>
      {context && <p id={copyHintId} className="destination">{importFileHint}</p>}
      <ul className="records">
        {context && <>
          <li><button type="button" className="list-link" aria-describedby={copyHintId} onClick={() => {
            setChoosingMethod(false);
            void pick();
          }}>Copy a file into the collection</button></li>
          <li><button type="button" className="list-link" onClick={() => {
            setChoosingMethod(false);
            setLinkTrigger(importTrigger.current ?? undefined);
          }}>Link an existing collection file</button></li>
        </>}
        {onExternalLocation && <>
          <li><button type="button" className="list-link" onClick={() => void linkExternal(false)}>Link external file</button></li>
          <li><button type="button" className="list-link" onClick={() => void linkExternal(true)}>Link external folder</button></li>
        </>}
      </ul>
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back onClick={() => setChoosingMethod(false)}>Cancel</button>
      </div>
    </CompactDialog>}
    {context && linkTrigger && <AttachmentBrowser kind="link" service={context.service} trigger={linkTrigger} linkedPaths={linkedPaths}
      onLink={(path) => { onAdd(path); setLinkTrigger(undefined); }} onCopy={pick} onCancel={() => setLinkTrigger(undefined)} />}
    {context && file && <ImportDestination service={context.service} initialName={file.name} trigger={importTrigger.current}
      occupied={new Set([...context.occupied(), ...linkedPaths, ...staged.map(({ path }) => path)])}
      onChoose={(path) => { onAdd(path, file); staging.claim(); setFile(undefined); }}
      onCancel={() => { staging.discard(); setFile(undefined); }} />}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

export { PendingFileDestinations } from './PendingFileDestinations.tsx';
export { RecordFileLink, RecordFileLinks, capturedMediaPath, singleMediaLink } from './RecordFileLinks.tsx';
