// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { FolderEntryButton, FolderLocation } from '../../design/FolderNavigation.tsx';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { browseDavFolders, createDavFolder, davAttachments, davTransport, prepareDavAccount, selectDavFolder } from '../../platform/webdav.ts';
import { ensureWeeklyReviewTemplate } from '../../application/checklists.ts';
import type { CollectionCopy } from '../../application/storageSwitch.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { DavError, requireSuccess } from '../../sync/webdav/client.ts';
import type { DavAccount } from '../../sync/webdav/types.ts';
import { connectDav, inspectDestination, verifyDavReconnect } from '../../application/storageSetup.ts';
import type { Destination } from '../../application/storageSetup.ts';
import { storageErrorMessage } from './storageErrorMessage.ts';
import { DestinationConfirmation } from './DestinationConfirmation.tsx';

export function ConnectionForm({ store, journal, replace = false, source, initialError, onCancel, onConnect, onStored }: {
  store: JournalStore;
  journal: JournalDocument | null;
  replace?: boolean;
  source?: CollectionCopy;
  initialError: string;
  onCancel?: () => void;
  onConnect: (journal: JournalDocument, account: DavAccount) => void;
  /** The new collection's lists were saved on this device but its connection was not: they belong together now. */
  onStored: (journal: JournalDocument) => void;
}) {
  const existing = journal?.webdav?.account;
  const [error, setError] = useState<{ text: string; field?: 'password' | 'credentials' } | null>(
    initialError ? { text: initialError } : null,
  );
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Destination>();
  const [browse, setBrowse] = useState<{ path: string; folders: string[] }>();
  const [creatingFolder, setCreatingFolder] = useState(false);
  const folderAction = useRef<HTMLButtonElement>(null);
  const folderLocation = useRef<HTMLParagraphElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const folderPath = browse?.path;
  const parentPath = browse?.path.split('/').slice(0, -1).join('/') ?? '';
  const credentialsError = error?.field === 'credentials';
  const authErrorId = error?.field ? 'webdav-password-error' : undefined;

  useEffect(() => {
    if (folderPath !== undefined) folderLocation.current?.focus();
  }, [folderPath]);

  useEffect(() => {
    if (error?.field) password.current?.focus();
  }, [error]);

  useEffect(() => {
    window.plainDoBack = () => {
      if (busy) return true;
      if (confirmation || browse) { goBack(); return true; }
      if (onCancel) { onCancel(); return true; }
      return false;
    };
    return () => { delete window.plainDoBack; };
  }, [busy, confirmation, browse, parentPath, creatingFolder, onCancel]);

  function goBack() {
    setError(null);
    if (confirmation) setConfirmation(undefined);
    else if (creatingFolder) {
      setCreatingFolder(false);
      requestAnimationFrame(() => folderAction.current?.focus());
    } else if (browse?.path) void browseFolder(parentPath);
    else setBrowse(undefined);
  }

  async function loadFolders(path: string) {
    const response = await browseDavFolders(path);
    requireSuccess(response);
    if (response.status !== 207 || !response.folders) throw new Error('The server did not return a list of WebDAV folders.');
    setBrowse({ path, folders: response.folders });
  }

  async function browseFolder(path: string) {
    setBusy(true);
    setError(null);
    try { await loadFolders(path); }
    catch (failure) { setError({ text: storageErrorMessage(failure) }); }
    finally { setBusy(false); }
  }

  async function createFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!browse || busy) return;
    const name = String(new FormData(event.currentTarget).get('folderName') ?? '').trim();
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      setError({ text: 'Enter a single folder name without slashes.' });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await createDavFolder(browse.path, name);
      if (response.status === 405 || response.status === 412) {
        await loadFolders(browse.path).catch(() => undefined);
        throw new Error('This name is already in use or the server does not allow creating a folder here.');
      }
      if (response.status === 403) throw new Error('You do not have permission to create a folder here.');
      requireSuccess(response);
      if (![200, 201, 204].includes(response.status)) throw new Error('The server did not confirm the new folder.');
      setBrowse({ path: response.path, folders: [] });
      setCreatingFolder(false);
    } catch (failure) { setError({ text: storageErrorMessage(failure) }); }
    finally { setBusy(false); }
  }

  async function chooseFolder() {
    if (!browse) return;
    setBusy(true);
    setError(null);
    try {
      const account = await selectDavFolder(browse.path);
      const destination = await inspectDestination(account, davTransport(true, account), source, { allowRecordProblems: true });
      const { inspection, plan } = destination;
      if (inspection.missing.length || inspection.warnings.length || (source && plan !== 'empty')) setConfirmation(destination);
      else await connect(destination);
    } catch (failure) { setError({ text: storageErrorMessage(failure) }); }
    finally { setBusy(false); }
  }

  async function connect(destination?: Destination) {
    const { next, saved } = await connectDav(store, journal, destination, source, replace, onStored);
    onConnect(next, saved);
    if (!journal) void ensureWeeklyReviewTemplate(davAttachments(saved, true)).catch(() => undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = (name: string) => String(fields.get(name) ?? '');
    setBusy(true);
    setError(null);
    try {
      const account = await prepareDavAccount({
        url: value('url'), folder: '', username: value('username'), password: value('password'),
      });
      if (journal) {
        await verifyDavReconnect(journal, account, davTransport(true, account));
        await connect();
      } else await loadFolders('');
      (form.elements.namedItem('password') as HTMLInputElement).value = '';
    } catch (failure) {
      if (existing && failure instanceof DavError && failure.status === 401) {
        setError({ text: 'Check your WebDAV password and try again.', field: 'password' });
      } else if (failure instanceof DavError && failure.status === 401) {
        setError({ text: storageErrorMessage(failure), field: 'credentials' });
      } else {
        setError({ text: storageErrorMessage(failure) });
      }
    } finally { setBusy(false); }
  }

  async function confirm() {
    if (!confirmation) return;
    setBusy(true);
    setError(null);
    try { await connect(confirmation); }
    catch (failure) {
      setConfirmation(undefined);
      setError({ text: storageErrorMessage(failure) });
    }
    finally { setBusy(false); }
  }

  return (
    <main className="shell">
      <BrandHeading />
      <section className="editor" aria-labelledby="webdav-connect">
        <h1 id="webdav-connect">{existing ? 'Reconnect to WebDAV' : creatingFolder ? 'New folder' : confirmation?.plan === 'open' ? 'Lists found in this folder' : confirmation ? 'Set up this folder' : browse ? 'Choose a WebDAV folder' : 'Connect a WebDAV collection'}</h1>
        {error && !error.field && !creatingFolder && <p className="error" role="alert">{error.text}</p>}
        {confirmation ? (
          <DestinationConfirmation name={folderPath || 'Starting folder'} plan={confirmation.plan} inspection={confirmation.inspection} reviewRecords
            busy={busy} confirm={() => void confirm()} back={goBack} />
        ) : browse && (
          <div className="webdav-folders" aria-busy={busy}>
            {creatingFolder ? (
              <form className="editor" onSubmit={(event) => void createFolder(event)}>
                <p className="destination">{browse.path || 'Starting folder'}</p>
                <label>Folder name<input name="folderName" required autoFocus readOnly={busy}
                  aria-describedby={error ? 'webdav-folder-error' : undefined}
                  onChange={() => { if (error) setError(null); }} /></label>
                {error && <p id="webdav-folder-error" className="error" role="alert">{error.text}</p>}
                <div className="webdav-folder-actions">
                  <button className="text-button" type="button" disabled={busy} onClick={goBack}>Cancel</button>
                  <button className="primary" type="submit" disabled={busy}>{busy ? 'Creating folder…' : 'Create folder'}</button>
                </div>
              </form>
            ) : <>
              <div className="folder-navigation-header">
                <FolderLocation path={browse.path || 'Starting folder'} canGoUp={!!browse.path}
                  busy={busy} onBack={goBack} locationRef={folderLocation} />
                <div className="webdav-folder-actions">
                  <button type="button" className="text-button" ref={folderAction} disabled={busy}
                    onClick={() => { setError(null); setCreatingFolder(true); }}>New folder</button>
                  <button type="button" className="primary" disabled={busy} onClick={() => void chooseFolder()}>Use this folder</button>
                </div>
                {busy && <p className="webdav-folder-status" role="status">Checking WebDAV…</p>}
              </div>
              {browse.folders.length > 0 ? <ul className="records">
                {browse.folders.map((path) => <li key={path}>
                  <FolderEntryButton directory name={path.slice(path.lastIndexOf('/') + 1)}
                    busy={busy} onClick={() => void browseFolder(path)} />
                </li>)}
              </ul> : <p className="empty">No subfolders.</p>}
            </>}
          </div>
        )}
        <div className="webdav-credentials" hidden={!!browse}>
          <form className="editor" onSubmit={(event) => void submit(event)}>
            <label>WebDAV URL<input name="url" type="url" placeholder="https://example.com/webdav/" defaultValue={existing?.endpoint} readOnly={!!existing} required /></label>
            <label>Username
              <input name="username" autoComplete="username" autoCapitalize="none" defaultValue={existing?.username} readOnly={!!existing} required
                aria-invalid={credentialsError || undefined}
                aria-describedby={credentialsError ? authErrorId : undefined}
                onChange={() => { if (credentialsError) setError(null); }} />
            </label>
            <label>Password
              <input ref={password} name="password" type="password" autoComplete="current-password" required
                aria-invalid={!!authErrorId || undefined}
                aria-describedby={authErrorId}
                onChange={() => { if (authErrorId) setError(null); }} />
            </label>
            {error?.field && <p id={authErrorId} className="error" role="alert">{error.text}</p>}
            <button className="primary" type="submit" disabled={busy}>{busy ? 'Checking connection…' : existing ? 'Connect' : 'Browse folders'}</button>
          </form>
        </div>
        {onCancel && <button className="text-button" type="button" disabled={busy} onClick={onCancel}>{journal || replace ? 'Back to collection' : 'Back'}</button>}
      </section>
    </main>
  );
}
