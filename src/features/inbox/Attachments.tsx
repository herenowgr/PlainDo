// SPDX-License-Identifier: MIT
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ListChecks } from 'lucide-react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { FolderEntryButton, FolderLocation } from '../../design/FolderNavigation.tsx';
import { attachmentPath, availableAttachmentPath, fileLinkForPath, filesFolder, importName, linkablePath, normalizeAttachmentPath } from '../../core/models/attachments.ts';
import { checklistName, isChecklistPath } from '../../core/models/checklists.ts';
import { ChecklistsContext } from '../checklists/Checklists.tsx';
import type { AttachmentEntry, AttachmentUpload, StagedAttachment } from '../../core/models/attachments.ts';
import type { LocatedRecord } from '../../core/models/collection.ts';
import { metadataValues } from '../../core/rules/relationships.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { windowsDesktop } from '../../platform/windows.ts';
import { useModalDialog } from '../useModalDialog.ts';
import { AudioPlayer, audioLength, isAudioPath } from './AudioPlayer.tsx';
import { FileMenu, FileName } from './FileRow.tsx';
import { PhotoThumbnail, isPhotoPath } from './PhotoThumbnail.tsx';
import { RowActions } from './RowActions.tsx';

type AttachmentActions = {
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

function errorText(error: unknown) {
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

function AttachmentBrowser({ service, initialFolder = filesFolder, trigger, onCancel, ...choice }: {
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

function ImportDestination({ service, initialName, initialFolder = filesFolder, occupied, trigger, resolving = false, onChoose, onCancel }: {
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
  const inFiles = directory === filesFolder || directory?.startsWith(`${filesFolder}/`);
  const path = !inFiles || !name || name.includes('/') || name === '.' || name === '..' ? undefined : fileLinkForPath(`${directory}/${name}`);
  const entries = listing?.entries.flatMap((entry) => fileLinkForPath(entry.path) ?? []) ?? [];
  const candidate = path && availableAttachmentPath(path, new Set([...occupied, ...entries]));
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
      {candidate ? <p>Save as <code>{attachmentPath(candidate)}</code></p> : <p className="error" role="status">Enter a valid filename and choose a folder inside files.</p>}
      <div className="record-controls attachment-destination-options">
        <button type="button" className="text-button" disabled={busy}
          onClick={(event) => setFolderTrigger(event.currentTarget)}>Change folder</button>
        <button type="button" className="text-button" disabled={busy} aria-expanded={renaming} aria-controls="attachment-rename"
          onClick={() => setRenaming((value) => !value)}>Rename</button>
      </div>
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
  const active = useRef(false);
  const unclaimed = useRef<() => void>(undefined);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; unclaimed.current?.(); };
  }, []);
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
      const result = await (path ? service.copy(path) : service.pick());
      if (result.file) {
        const { id } = result.file;
        const discard = () => { void service.discard(id).catch(() => undefined); };
        if (!active.current) { discard(); return; }
        unclaimed.current = discard;
        setFile(result.file);
        setLinkTrigger(undefined);
      }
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
    {context && <p id={importHintId} className="destination">{importFileHint}</p>}
    {windowsDesktop ? <div className="record-controls">
      <button type="button" ref={importTrigger} className="text-button" aria-haspopup="dialog" aria-disabled={busy || undefined}
        aria-describedby={context ? importHintId : undefined}
        onClick={(event) => {
          if (busy) return;
          event.currentTarget.focus();
          setChoosingMethod(true);
        }}>Link a file or folder</button>
    </div> : <div className="record-controls">
      <button type="button" className="text-button" disabled={busy} onClick={(event) => setLinkTrigger(event.currentTarget)}>Link existing file</button>
      <button type="button" ref={importTrigger} className="text-button" disabled={busy}
        aria-describedby={context ? importHintId : undefined} onClick={() => void pick()}>Import file</button>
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
      onChoose={(path) => { onAdd(path, file); unclaimed.current = undefined; setFile(undefined); }}
      onCancel={() => { unclaimed.current?.(); unclaimed.current = undefined; setFile(undefined); }} />}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

export function PendingFileDestinations() {
  const context = useContext(AttachmentsContext);
  const [editing, setEditing] = useState<{ id: string; trigger: HTMLButtonElement }>();
  if (!context) return null;
  const collisions = context.uploads.filter(({ state }) => state === 'collision');
  if (!collisions.length) return null;
  return <section aria-label="Files needing a destination">
    {collisions.map((upload) => {
      const currentPath = attachmentPath(upload.path) ?? upload.path;
      return <div key={upload.id} className="attachment-panel">
        <p><code>{currentPath}</code> is already occupied.</p>
        <button type="button" className="text-button" onClick={(event) => setEditing({ id: upload.id, trigger: event.currentTarget })}>Choose new destination</button>
        {editing?.id === upload.id && <ImportDestination service={context.service} initialName={currentPath.slice(currentPath.lastIndexOf('/') + 1)}
          initialFolder={currentPath.slice(0, Math.max(0, currentPath.lastIndexOf('/')))} occupied={context.occupied()}
          trigger={editing.trigger} resolving
          onChoose={async (path) => {
            if (!await context.redirect(upload.id, path)) throw new Error('The destination could not be saved. Check the path and try again.');
            setEditing(undefined);
          }}
          onCancel={() => setEditing(undefined)} />}
      </div>;
    })}
  </section>;
}

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function RecordFileLinks({ row, paths, checklistShortcut }: { row: LocatedRecord; paths: string[]; checklistShortcut?: string }) {
  const context = useContext(AttachmentsContext);
  const checklists = useContext(ChecklistsContext);
  const menuGroup = useId();
  if (!context) return <>{paths.map((path, index) => {
    const decoded = attachmentPath(path);
    return checklists && decoded && isChecklistPath(decoded)
      ? <div className="record-file" key={index}><ChecklistLink path={decoded} open={(path) => checklists.open(path, row)} /></div>
      : <small key={index} title={decoded}>{decoded ? fileName(decoded) : path}</small>;
  })}</>;
  const links = paths.map((path, index) => {
    const decoded = attachmentPath(path);
    const key = `${index}:${path}`;
    if (checklists && decoded && decoded === checklistShortcut) return { photo: false,
      link: <div className="record-file" key={key}><ChecklistLink path={decoded} open={() => checklists.open(decoded, row)} /></div> };
    return { photo: !!linkablePath(path) && isPhotoPath(decoded ?? ''),
      link: <RecordFileLink key={key} row={row} index={index} path={path} context={context} menuGroup={menuGroup} /> };
  });
  const photos = links.filter(({ photo }) => photo);
  if (photos.length < 2) return <>{links.map(({ link }) => link)}</>;
  return <>
    <div className="record-photos">{photos.map(({ link }) => link)}</div>
    {links.flatMap(({ photo, link }) => photo ? [] : [link])}
  </>;
}

/** A linked checklist opens in the app's checklist screen instead of another app. */
function ChecklistLink({ path, open }: { path: string; open: (path: string) => void }) {
  const name = checklistName(path);
  return <button type="button" className="text-button record-checklist-link"
    aria-label={`Open checklist ${name}`} onClick={() => open(path)}>
    <ListChecks aria-hidden size="1.125em" /><span>{name}</span>
  </button>;
}

export function singleMediaLink(row: LocatedRecord, paths: readonly string[], context: AttachmentActions) {
  if (paths.length !== 1) return;
  const [link] = paths;
  const path = attachmentPath(link);
  const normalized = linkablePath(link);
  if (!path || !normalized?.startsWith(`${filesFolder}/`)) return;
  if (!isAudioPath(path) && !isPhotoPath(path) && !/\.(?:pdf|mp4|mov|webm|m4v|mkv)$/iu.test(path)) return;
  if (!context.isServerRecord(row) && context.uploads.some((upload) => linkablePath(upload.path) === normalized &&
      (upload.state === 'attempted' || !capturedMediaPath(row)))) return;
  return link;
}

export function capturedMediaPath(row: LocatedRecord) {
  if (row.record.status !== 'open' || row.file === 'projects.txt' || row.file === 'done.txt' ||
      row.record.metadata.some(({ key }) => key === 'url' || key === 'path')) return;
  const links = metadataValues(row, 'file');
  const path = links.length === 1 ? attachmentPath(links[0]) : undefined;
  if (!path?.startsWith(`${filesFolder}/`)) return;
  const title = row.record.description;
  if (/^Voice note \d\d:\d\d(?: \([\d:]+\))?$/u.test(title) && isAudioPath(path) ||
      /^Photo \d\d:\d\d$/u.test(title) && isPhotoPath(path)) return path;
}

export function RecordFileLink({ row, index, path, context, menuGroup, inline }: {
  row: LocatedRecord;
  index: number;
  path: string;
  context: AttachmentActions;
  menuGroup?: string;
  inline?: { title: string; summary: ReactNode; edit: ReactNode; move: ReactNode; actions: ReactNode; completion?: ReactNode; deleteCapture?: () => void };
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [relinkTrigger, setRelinkTrigger] = useState<HTMLElement>();
  const [deleting, setDeleting] = useState(false);
  const [missingFile, setMissingFile] = useState<string>();
  const mediaRow = useRef<HTMLLIElement>(null);
  const decoded = attachmentPath(path);
  const normalized = linkablePath(path);
  const pending = !normalized || context.isServerRecord(row)
    ? undefined : context.uploads.find((upload) => linkablePath(upload.path) === normalized);

  // Nothing here waits for the user, so the text says what happens by itself.
  const waitingText = context.folder ? 'Saved. Moves to your folder automatically.' : 'Saved. Uploads automatically.';

  async function access(open: boolean) {
    if (!decoded || busy) return;
    setBusy(true);
    setMessage('');
    setMissingFile(undefined);
    try {
      const { status } = await context.service.access(decoded, pending?.id, open);
      const canChooseAgain = status === 'missing' && !pending && !inline?.deleteCapture && !await context.service.destinationExists(decoded);
      if (canChooseAgain) setMissingFile(decoded);
      setMessage(status === 'missing' ? canChooseAgain ? 'File unavailable. Choose it again from the file menu.' : 'File unavailable. Try again.'
        : status === 'removed' ? 'This file is no longer in the collection. Showing the copy saved on this device.'
        : status === 'cached' ? 'Cached copy on this device.'
        : status === 'pending' || open ? '' : 'Downloaded for offline use.');
    } catch (failure) { setMessage(errorText(failure)); }
    finally { setBusy(false); }
  }

  const checklists = useContext(ChecklistsContext);
  const checklist = checklists && decoded && isChecklistPath(decoded) ? decoded : undefined;
  const audio = decoded && normalized && isAudioPath(decoded) ? decoded : undefined;
  const photo = decoded && normalized && !checklist && isPhotoPath(decoded) ? decoded : undefined;
  const name = decoded && fileName(decoded);
  const openName = decoded && name && <FileName name={name} path={decoded} disabled={busy}
    iconLabel={inline && `Open ${inline.title}`} onOpen={() => void access(true)} />;
  const player = audio && <AudioPlayer path={audio} length={audioLength(row.record.description)}
    load={() => context.service.read(audio, pending?.id)} openElsewhere={() => void access(true)} />;
  const feedback = <>
    {pending && <small>{pending.state === 'collision' ? 'Choose a new destination on Home.' : waitingText}</small>}
    {message && <small role="status">{message}</small>}
  </>;

  function closeInlineMenu() {
    const trigger = mediaRow.current?.querySelector<HTMLElement>('.record-action-trigger, .record-action-menu > summary');
    const menu = trigger?.parentElement;
    if (menu instanceof HTMLDetailsElement) { menu.open = false; trigger?.focus({ preventScroll: true }); }
    return trigger;
  }

  const dialogs = <>
    {deleting && decoded && <DeleteFile row={row} link={path} path={decoded} waiting={!!pending} context={context}
      onClose={() => {
        setDeleting(false);
        if (inline) requestAnimationFrame(() => closeInlineMenu()?.focus({ preventScroll: true }));
      }} />}
    {relinkTrigger && <AttachmentBrowser kind="link" service={context.service} trigger={relinkTrigger}
      linkedPaths={new Set(metadataValues(row, 'file').flatMap((value) => linkablePath(value) ?? []))}
      onLink={async (next) => {
        if (!await context.relink(row, index, next)) throw new Error('The file link could not be updated. Try again.');
        setRelinkTrigger(undefined);
      }} onCancel={() => setRelinkTrigger(undefined)} />}
  </>;
  const fileActions = <>
    {inline && !inline.deleteCapture && decoded && <button type="button" className="text-button" onClick={() => {
      closeInlineMenu();
      void navigator.clipboard.writeText(decoded).then(() => setMessage('Path copied'), () => setMessage('Could not copy the path'));
    }}>Copy path</button>}
    {(audio || inline?.deleteCapture) && <button type="button" className="text-button" disabled={busy} onClick={() => {
      closeInlineMenu();
      void access(true);
    }}>Open in another app</button>}
    {normalized && <button type="button" className="text-button" disabled={busy} onClick={() => {
      closeInlineMenu();
      void access(false);
    }}>Download</button>}
    {!inline?.deleteCapture && (!normalized || missingFile !== undefined && missingFile === decoded) &&
      <button type="button" className="text-button" onClick={(event) => setRelinkTrigger(closeInlineMenu() ?? event.currentTarget)}>
        {normalized ? 'Choose file again' : 'Relink'}
      </button>}
    {!inline?.deleteCapture && <button type="button" className="text-button" onClick={() => {
      closeInlineMenu();
      void context.relink(row, index, null);
    }}>Remove link</button>}
    {!inline?.deleteCapture && normalized?.startsWith(`${filesFolder}/`) && pending?.state !== 'attempted' && <button type="button"
      className="text-button delete-record-button" onClick={() => { closeInlineMenu(); setDeleting(true); }}>Delete file</button>}
  </>;

  if (inline) return <li className={`record-row compact-single-attachment${inline.completion ? ' compact-attachment-task' : ''}`} ref={mediaRow}>
    {inline.completion}
    {player || openName}
    <div className="compact-attachment-title">{inline.summary}</div>
    <div className="record-summary">{inline.edit}</div>
    <div className="record-controls">{inline.move}<RowActions title={inline.title}>{fileActions}
      {inline.deleteCapture ? <button type="button" className="text-button destructive-action" onClick={inline.deleteCapture}>Delete item</button> : inline.actions}
    </RowActions></div>
    <div className="compact-attachment-feedback">{feedback}</div>
    {dialogs}
  </li>;

  return <div className={`record-file${audio ? ' record-file-audio' : ''}`}>
    {checklist ? <ChecklistLink path={checklist} open={(path) => checklists!.open(path, row)} />
      : audio ? player
      : photo && name ? <PhotoThumbnail collection={context.service} id={`${pending?.id ?? ''}:${photo}`} name={name} title={photo} busy={busy}
        load={() => context.service.read(photo, pending?.id)} onOpen={() => void access(true)} fallback={openName} />
      : openName ?? <span>{path}</span>}
    {feedback}
    <FileMenu name={name ?? path} path={decoded ?? path} group={menuGroup} locked={!!relinkTrigger || deleting} dialogs={dialogs}>
      {fileActions}
    </FileMenu>
  </div>;
}

function DeleteFile({ row, link, path, waiting, context, onClose }: {
  row: LocatedRecord;
  link: string;
  path: string;
  waiting: boolean;
  context: AttachmentActions;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const close = useRef<HTMLButtonElement>(null);
  const name = fileName(path);
  useEffect(() => {
    if (problem) close.current?.focus();
  }, [problem]);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      const { shared, version } = await context.inspect(row, path);
      if (shared) setProblem(`${name} will be kept because another item links to it. Use Remove link to take it off this item.`);
      else if (!version) setProblem('This file is no longer in the collection. Use Remove link to take it off this item.');
      else if (await context.remove(row, link, version)) onClose();
      else setProblem('The file was not deleted. Open the item again and retry.');
    } catch {
      setProblem('PlainDo could not check this file, so it was not deleted. Try again when the collection is available.');
    } finally { setBusy(false); }
  }
  return <CompactDialog title="Delete file?" busy={busy} onCancel={onClose}>
    <p className="delete-file-name">{name}</p>
    {problem ? <p className="error" role="alert">{problem}</p>
      : <p>{waiting ? 'The file is deleted.' : 'The file is deleted from your collection.'} The item stays.</p>}
    {busy && <p className="quiet-text" role="status">Checking the file…</p>}
    <div className="record-controls">
      <button ref={close} type="button" className="text-button" data-android-back autoFocus aria-disabled={busy || undefined}
        onClick={() => { if (!busy) onClose(); }}>{problem ? 'Close' : 'Cancel'}</button>
      {!problem && <button type="button" className="text-button delete-record-button" aria-disabled={busy || undefined} onClick={() => void confirm()}>Delete file</button>}
    </div>
  </CompactDialog>;
}
