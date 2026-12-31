// SPDX-License-Identifier: MIT
import { useContext, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ListChecks } from 'lucide-react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { attachmentPath, filesFolder, linkablePath } from '@plaindo/gtdtxt-core/models/attachments';
import { checklistName, isChecklistPath } from '@plaindo/gtdtxt-core/models/checklists';
import { ChecklistsContext } from '../checklists/Checklists.tsx';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { metadataValues } from '../../core/rules/relationships.ts';
import { AudioPlayer, audioLength, isAudioPath } from './AudioPlayer.tsx';
import { FileMenu, FileName } from './FileRow.tsx';
import { PhotoThumbnail, isPhotoPath } from './PhotoThumbnail.tsx';
import { accessAttachment } from '../../application/attachments.ts';
import { deleteLinkedAttachment } from '../../application/attachmentDeletion.ts';
import { RowActions } from './RowActions.tsx';
import { recordKey } from '../../core/rules/relationships.ts';
import { AttachmentBrowser,AttachmentsContext,errorText } from './Attachments.tsx';
import type { AttachmentActions } from './Attachments.tsx';

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function RecordFileLinks({ row, paths, checklistShortcut }: { row: LocatedRecord; paths: string[]; checklistShortcut?: string }) {
  const context = useContext(AttachmentsContext);
  const checklists = useContext(ChecklistsContext);
  const menuGroup = useId();
  if (!context) return <>{paths.map((path, index) => {
    const decoded = attachmentPath(path);
    return checklists && decoded && isChecklistPath(decoded)
      ? <div className="record-file" key={index}><ChecklistLink path={decoded} open={(path) => checklists.open(path, row)} /></div>
      : <small className="record-file-label" key={index} title={decoded}>{decoded ? fileName(decoded) : path}</small>;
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
  const progress = useContext(ChecklistsContext)?.progress.counts?.get(path);
  return <button type="button" className="text-button record-checklist-link"
    aria-label={`Open checklist ${name}${progress ? ', ' + progress : ''}`} onClick={() => open(path)}>
    <ListChecks aria-hidden size="1.125em" /><span>{name}{progress && <small className="quiet-text"> · {progress}</small>}</span>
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
  inline?: { title: string; summary: ReactNode; edit: ReactNode; move: ReactNode; menuMove: ReactNode; actions: ReactNode; completion?: ReactNode; deleteCapture?: () => void };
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
      const { status, canChooseAgain } = await accessAttachment(context.service, decoded, open, pending, !!inline?.deleteCapture);
      if (canChooseAgain) setMissingFile(decoded);
      setMessage(status === 'missing' ? canChooseAgain ? 'File unavailable.' : 'File unavailable. Try again.'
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
    {missingFile && missingFile === decoded && !inline?.deleteCapture &&
      <button type="button" className="text-button" onClick={(event) => setRelinkTrigger(event.currentTarget)}>Relink</button>}
  </>;

  function closeInlineMenu() {
    const trigger = mediaRow.current?.querySelector<HTMLElement>('.record-action-menu > summary');
    const menu = trigger?.parentElement;
    if (menu instanceof HTMLDetailsElement) { menu.open = false; trigger?.focus({ preventScroll: true }); }
    return trigger;
  }

  const dialogs = <>
    {deleting && decoded && <DeleteFile index={index} row={row} link={path} path={decoded} waiting={!!pending} context={context}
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
        Relink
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
    <button type="button" className="compact-attachment-title" disabled={!player && busy}
      onClick={() => player ? mediaRow.current?.querySelector<HTMLButtonElement>('.audio-toggle')?.click() : void access(true)}>
      {inline.summary}
    </button>
    {inline.edit && <div className="record-summary">{inline.edit}</div>}
    <div className="record-controls">{inline.move}<RowActions title={inline.title} record={recordKey(row)}>{inline.menuMove}{fileActions}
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

function DeleteFile({ index, row, link, path, waiting, context, onClose }: {
  index: number;
  row: LocatedRecord;
  link: string;
  path: string;
  waiting: boolean;
  context: AttachmentActions;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [shared, setShared] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const name = fileName(path);
  useEffect(() => {
    if (problem || shared) close.current?.focus();
  }, [problem, shared]);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      if (shared) {
        if (await context.relink(row, index, null)) onClose();
        else setProblem('The link could not be removed. Open the item again and retry.');
        return;
      }
      const result = await deleteLinkedAttachment(context, row, link, path);
      if (result === 'shared') setShared(true);
      else if (result === 'missing') setProblem('This file is no longer in the collection. Use Remove link to take it off this item.');
      else if (result === 'deleted') onClose();
      else setProblem('The file was not deleted. Open the item again and retry.');
    } catch {
      setProblem('PlainDo could not check this file, so it was not deleted. Try again when the collection is available.');
    } finally { setBusy(false); }
  }
  return <CompactDialog title={shared ? 'Remove link?' : 'Delete file?'} busy={busy} onCancel={onClose}>
    <p className="delete-file-name">{name}</p>
    {problem ? <p className="error" role="alert">{problem}</p>
      : shared ? <p className="settings-import-warning" role="alert">Another item links to this file. Removing this link keeps the file and all other links.</p>
      : <p>{waiting ? 'The file is deleted.' : 'The file is deleted from your collection.'} The item stays.</p>}
    {busy && <p className="quiet-text" role="status">Checking the file…</p>}
    <div className="record-controls">
      <button ref={close} type="button" className="text-button" data-android-back autoFocus aria-disabled={busy || undefined}
        onClick={() => { if (!busy) onClose(); }}>{problem ? 'Close' : 'Cancel'}</button>
      {!problem && <button type="button" className={shared ? 'primary' : 'primary danger-button'} disabled={busy}
        onClick={() => void confirm()}>{shared ? 'Remove link' : 'Delete file'}</button>}
    </div>
  </CompactDialog>;
}
