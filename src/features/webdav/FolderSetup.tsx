// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Folder } from 'lucide-react';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { davAttachments } from '../../platform/webdav.ts';
import { ensureWeeklyReviewTemplate } from '../../application/checklists.ts';
import type { CollectionCopy } from '../../application/storageSwitch.ts';
import { folderName, folderTransport, pickFolder } from '../../platform/localFolder.ts';
import type { AndroidRestoredCollection } from '../../platform/androidBackup.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import type { DavAccount } from '../../sync/webdav/types.ts';
import { isDesktop } from '../../platform/windows.ts';
import { CollectionDiagnostics } from './CollectionDiagnostics.tsx';
import { checkCollectionSwitch, connectFolder, inspectDestination, matchingAccess, verifyFolderReconnect } from '../../application/storageSetup.ts';
import type { Destination } from '../../application/storageSetup.ts';
import { storageErrorMessage } from './storageErrorMessage.ts';
import { DestinationConfirmation } from './DestinationConfirmation.tsx';

export function FolderSetup({ store, journal, replace = false, source, restoredCollection, initialError, onCancel, onConnect, onStored, wizard }: {
  store: JournalStore;
  journal: JournalDocument | null;
  replace?: boolean;
  source?: CollectionCopy;
  restoredCollection?: AndroidRestoredCollection;
  initialError: string;
  onCancel?: () => void;
  onConnect: (journal: JournalDocument, account: DavAccount) => void;
  /** The new collection's lists were saved on this device but its connection was not: they belong together now. */
  onStored: (journal: JournalDocument) => void;
  wizard?: { account: DavAccount | null; showCurrent: boolean; keep: () => void; beforeOpen?: () => void };
}) {
  const existing = journal?.webdav?.account;
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Destination>();
  const [pickedCurrent, setPickedCurrent] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const cancelledPickerTrigger = useRef<HTMLButtonElement | null>(null);
  const chooseFolderButton = useRef<HTMLButtonElement>(null);
  const startedRestorePicker = useRef<AndroidRestoredCollection>(undefined);
  const openRestorePicker = useEffectEvent(() => void choose(chooseFolderButton.current ?? undefined));

  useEffect(() => {
    if (!restoredCollection || startedRestorePicker.current === restoredCollection) return;
    startedRestorePicker.current = restoredCollection;
    openRestorePicker();
  }, [restoredCollection]);

  useEffect(() => heading.current?.focus(), [confirmation]);
  useEffect(() => {
    if (busy) return;
    const trigger = cancelledPickerTrigger.current;
    cancelledPickerTrigger.current = null;
    trigger?.focus();
  }, [busy]);
  useEffect(() => {
    window.plainDoBack = () => {
      if (busy) return true;
      if (confirmation) { setConfirmation(undefined); return true; }
      if (onCancel) { onCancel(); return true; }
      return false;
    };
    return () => { delete window.plainDoBack; };
  }, [busy, confirmation, onCancel]);

  async function finish(account: DavAccount, destination?: Destination) {
    const { next, saved } = await connectFolder(store, account, journal, destination, source, replace, onStored);
    if (next !== journal && !isDesktop) {
      // Checklists retries provisioning if the optional template could not be written during setup.
      await ensureWeeklyReviewTemplate(davAttachments(saved, true, true)).catch(() => undefined);
    }
    onConnect(next, saved);
  }

  async function choose(trigger?: HTMLButtonElement) {
    setBusy(true);
    setError('');
    try {
      const picked = await pickFolder();
      if (!picked) {
        cancelledPickerTrigger.current = trigger ?? null;
        return;
      }
      if (restoredCollection && folderName(picked) !== restoredCollection.collectionName) {
        throw new Error(`Choose the restored folder: ${restoredCollection.destination}.`);
      }
      if (wizard) {
        setConfirmation(undefined);
        const same = !!matchingAccess(wizard.account, picked);
        setPickedCurrent(same);
        if (same) return;
      }
      if (wizard && replace) await checkCollectionSwitch(store);
      if (existing) {
        verifyFolderReconnect(existing, picked);
        await finish(picked);
        return;
      }
      const transport = folderTransport(picked.endpoint);
      const destination = await inspectDestination(picked, transport, source);
      const { inspection, plan } = destination;
      if (restoredCollection && inspection.missing.length) throw new Error('The restored folder is missing list files.');
      if (wizard || inspection.missing.length || (inspection.warnings.length && !restoredCollection) || (source && plan !== 'empty')) {
        setConfirmation(destination);
      }
      else await finish(picked, destination);
    } catch (failure) { setError(storageErrorMessage(failure)); }
    finally { setBusy(false); }
  }

  async function confirm() {
    if (!confirmation) return;
    const { account } = confirmation;
    setBusy(true);
    setError('');
    try {
      if (wizard && replace) await checkCollectionSwitch(store);
      wizard?.beforeOpen?.();
      await finish(account, confirmation);
    }
    catch (failure) {
      setConfirmation(undefined);
      setError(storageErrorMessage(failure));
    } finally { setBusy(false); }
  }

  if (wizard) {
    const current = (wizard.showCurrent || pickedCurrent) && wizard.account;
    const selected = confirmation?.account ?? current;
    const missing = confirmation?.inspection.missing ?? [];
    return <>
      <h1 id="desktop-setup-title" ref={heading} tabIndex={-1}>{existing ? 'Reconnect your lists folder' : 'Choose your lists folder'}</h1>
      <p>{existing ? 'Choose the saved folder to keep using its lists.' : 'Open a folder with GTD.txt lists or start with an empty folder.'}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {selected && <div className="desktop-setup-folder">
        <span className="list-name"><Folder aria-hidden size={18} /><span title={selected.endpoint}>{selected.endpoint}</span></span>
        <button type="button" className="text-button" disabled={busy} onClick={(event) => void choose(event.currentTarget)}>Change</button>
      </div>}
      {missing.length > 0 && <details><summary>{missing.length === 1 ? '1 missing list file' : `${missing.length} missing list files`}</summary>
        <ul>{missing.map((file) => <li key={file}><code>{file}</code></li>)}</ul></details>}
      {!!confirmation?.inspection.warnings.length && <CollectionDiagnostics problems={confirmation.inspection.warnings} />}
      <footer className="desktop-setup-actions" aria-busy={busy}>
        {onCancel && <button type="button" className="text-button" disabled={busy} onClick={onCancel}>Cancel</button>}
        <button type="button" className="primary" disabled={busy} onClick={confirmation ? () => void confirm() : current ? wizard.keep : (event) => void choose(event.currentTarget)}>
          {busy ? 'Opening folder…' : !selected ? 'Choose folder' : missing.length ? 'Create missing files and continue' : 'Continue'}
        </button>
      </footer>
    </>;
  }

  const setup = (
    <main className="shell">
      {!isDesktop && <BrandHeading />}
      <section className="editor" aria-labelledby="folder-setup">
        <h1 id="folder-setup" ref={heading} tabIndex={-1}>{existing ? 'Allow access to your folder' : confirmation ? 'Set up this folder' : isDesktop ? 'Home' : 'Choose a folder for your lists'}</h1>
        {error && <p className="error" role="alert">{error}</p>}
        {confirmation ? <DestinationConfirmation name={folderName(confirmation.account)} plan={confirmation.plan}
          inspection={confirmation.inspection} busy={busy} reviewRecords={!restoredCollection}
          confirm={() => void confirm()} back={() => { setError(''); setConfirmation(undefined); }} />
          : <>
            <p>{restoredCollection ? <>In the folder picker, select <strong>{restoredCollection.destination}</strong>.</> : existing
              ? `PlainDo can no longer open ${folderName(existing)}. Choose the same folder again to keep using it.`
              : isDesktop ? 'Choose the folder that holds your GTD.txt lists.'
                : 'PlainDo keeps the nine GTD.txt lists as plain text files in the folder you choose. Choose an empty folder to start, or a folder that already has your lists.'}</p>
            <button ref={chooseFolderButton} className="primary" type="button" disabled={busy} onClick={(event) => void choose(event.currentTarget)}>
              {busy ? 'Checking folder…' : 'Choose folder'}</button>
          </>}
        {onCancel && !confirmation && <button className="text-button" type="button" disabled={busy} onClick={onCancel}>
          {journal || replace ? 'Back to your lists' : 'Back'}</button>}
      </section>
    </main>
  );
  return setup;
}
