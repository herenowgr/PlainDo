// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ChevronRight, Folder, FolderOpen, Server } from 'lucide-react';
import { formatDateTime } from '../../design/timeFormat.ts';
import { FolderEntryButton, FolderLocation } from '../../design/FolderNavigation.tsx';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { nativeJournalStore } from '../../platform/journalStore.ts';
import { calendarCacheStore, pauseCalendarWrite, withCalendarCache } from '../../platform/calendarCacheStore.ts';
import { calendarEventTransport } from '../../platform/caldav.ts';
import { browseDavFolders, createDavFolder, davAttachments, davTransport, disconnectDavAccount, prepareDavAccount, savedDavAccount, saveDavAccount, selectDavFolder } from '../../platform/webdav.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { ensureWeeklyReviewTemplate } from '../../application/checklists.ts';
import { copyCollection, copyOf, destinationPlan, queueCopiedSettings } from '../../application/storageSwitch.ts';
import type { CollectionCopy, StorageProvider } from '../../application/storageSwitch.ts';
import { folderName, folderStamp, folderTransport, forgetFolder, pickFolder, savedFolder, saveFolder } from '../../platform/localFolder.ts';
import { readStorageMode, writeStorageMode } from '../../platform/storageMode.ts';
import { androidBackupAvailable } from '../../platform/androidBackup.ts';
import type { AndroidRestoredCollection } from '../../platform/androidBackup.ts';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { DavError, initializeCollection, inspectCollection, requireSuccess } from '../../sync/webdav/client.ts';
import { connectionProblemKind } from '../../sync/connectionStatus.ts';
import { CalDavError } from '../../sync/caldav/discovery.ts';
import { calendarCollectionKey, canWriteCalendar } from '../../calendar/calendars.ts';
import { isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import { syncAttachmentUploads } from '../../sync/webdav/attachments.ts';
import { syncAttachmentDeletions } from '../../sync/webdav/attachmentDeletions.ts';
import { syncCustomViews, viewsPending } from '../../sync/webdav/customViews.ts';
import { syncContexts } from '../../sync/webdav/contexts.ts';
import { syncChecklistChecks } from '../../sync/webdav/checklists.ts';
import { recordRemovedElsewhere, syncCalendarTransfers, verifyCalendarDestinations } from '../../sync/calendarTransfers.ts';
import { collectionTransferProjectLinks } from '../../platform/transferProjectLinks.ts';
import { reportConflictCopies } from '../../sync/conflictCopies.ts';
import { restorableLists, restoreDeletedList, withoutDeletedLists } from '../../application/deletedLists.ts';
import { cacheTransferReceipt, cancelQueuedTransferCreate } from '../../sync/caldav/offline.ts';
import type { CalendarTransfer } from '../../core/models/calendarTransfer.ts';
import { sameTransferAccount } from '../../core/models/calendarTransfer.ts';
import { reviewConflict, saveConflictResolution } from '../../sync/webdav/resolution.ts';
import type { ConflictChoice, ConflictReview } from '../../sync/webdav/resolution.ts';
import { checkCollectionPresent, CollectionListReadError, collectionSwitchBlocker, openDavJournal, sameAccount, syncCollection, WriteVerificationError } from '../../sync/webdav/sync.ts';
import { listNames } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import type { DavAccount, DavTransport } from '../../sync/webdav/types.ts';
import { CalendarHome } from '../calendar/CalendarHome.tsx';
import { CalendarProvider, useCalendar } from '../calendar/CalendarContext.tsx';
import { CollectionPreview } from '../inbox/PreviewApp.tsx';
import { BackupSettings } from '../desktop/BackupSettings.tsx';
import { AndroidBackupSettings } from '../settings/AndroidBackupSettings.tsx';
import { SettingsGroup } from '../settings/SettingsGroup.tsx';
import { DesktopSetup, DesktopSetupCalendar, DesktopSetupReset, desktopSetupPending, setDesktopSetupPending } from '../desktop/DesktopSetup.tsx';
import type { DesktopSetupStep } from '../desktop/DesktopSetup.tsx';
import { windowsDesktop } from '../../platform/windows.ts';
import { ConflictDialog } from './ConflictDialog.tsx';
import { CollectionDiagnostics } from './CollectionDiagnostics.tsx';
import { useBackgroundSync } from '../../platform/backgroundSync.ts';
import { checkTelegram, setTelegramHost } from '../telegram/telegramStore.ts';
import { usePullToRefresh } from './usePullToRefresh.ts';
import './webdav.css';

type Inspection = Awaited<ReturnType<typeof inspectCollection>>;
type Plan = ReturnType<typeof destinationPlan>;
const stores: Record<StorageProvider, JournalStore> = { webdav: nativeJournalStore('webdav'), folder: nativeJournalStore('local') };
let windowCollectionRestoreActive = false;
let activeDesktopFolderRefreshes = 0;
const otherProvider = (provider: StorageProvider): StorageProvider => provider === 'folder' ? 'webdav' : 'folder';
/** A transport bound to the collection of the saved lists: requests fail if the active connection is another one. */
async function transportFor(provider: StorageProvider, store: JournalStore) {
  const account = (await store.read())?.webdav?.account;
  if (!account) throw new Error('The saved collection could not be opened.');
  return provider === 'folder' ? folderTransport(undefined, account) : davTransport(false, account);
}
const plainAccount = ({ endpoint, username }: DavAccount): DavAccount => ({ endpoint, username });

function message(error: unknown) {
  return error instanceof Error ? error.message : 'The WebDAV connection could not be opened.';
}

/** Opens the collection from the storage chosen on this device, and asks for the choice on first launch. */
export function StorageApp() {
  return windowsDesktop ? <CalendarProvider><WebDavApp provider="folder" /></CalendarProvider> : <MobileStorageApp />;
}

function MobileStorageApp() {
  const [state, setState] = useState<{ mode: StorageProvider | null; initialWebDav?: JournalDocument | null;
    setup?: { provider: StorageProvider; source?: CollectionCopy; restoredCollection?: AndroidRestoredCollection } }>();
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let active = true;
    void Promise.all([readStorageMode(), stores.webdav.read()]).then(([mode, webdav]) => {
      if (!active) return;
      // Installs from before the storage choice already use WebDAV.
      const current = mode ?? (webdav ? 'webdav' : null);
      if (!mode && current) void writeStorageMode(current).catch(() => undefined);
      setState({ mode: current, initialWebDav: current === 'webdav' ? webdav : undefined });
    }).catch((failure) => { if (active) setProblem(message(failure)); });
    return () => { active = false; };
  }, []);

  async function switchStorage(journal: JournalDocument) {
    const mode = state!.mode!;
    const target = otherProvider(mode);
    // Storage used before on this device opens with its own lists; nothing is copied or merged.
    if (await stores[target].read()) {
      await writeStorageMode(target);
      setState({ mode: target });
    } else setState({ mode, setup: { provider: target, source: copyOf(journal) } });
  }

  if (!state) return (
    <main className="shell">
      <BrandHeading />
      {problem ? <><p className="error" role="alert">{problem}</p>
        <button className="primary" onClick={() => window.location.reload()}>Retry</button></>
        : <p role="status">Opening collection…</p>}
    </main>
  );
  if (state.setup) {
    const { provider, source, restoredCollection } = state.setup;
    return <WebDavApp key={`setup-${provider}`} provider={provider} source={source} initialRestoredCollection={restoredCollection}
      onLeave={() => setState({ mode: state.mode })}
      onReady={() => {
        setState({ mode: provider });
        return writeStorageMode(provider);
      }} />;
  }
  if (!state.mode) return <StorageChoice choose={(provider) => setState({ mode: null, setup: { provider } })}
    openRestoredCollection={(restoredCollection) => setState({ mode: null, setup: { provider: 'folder', restoredCollection } })} />;
  return <WebDavApp key={state.mode} provider={state.mode} initialJournal={state.initialWebDav} onSwitch={switchStorage} />;
}

function StorageChoice({ choose, openRestoredCollection }: {
  choose: (provider: StorageProvider) => void;
  openRestoredCollection: (restored: AndroidRestoredCollection) => void;
}) {
  return (
    <main className="shell">
      <BrandHeading />
      <section className="editor storage-choice" aria-labelledby="storage-choice">
        <h1 id="storage-choice">Where should PlainDo keep your lists?</h1>
        <ul className="storage-options">
          <li><button type="button" className="storage-option" onClick={() => choose('folder')}>
            <FolderOpen aria-hidden size={24} />
            <span><strong>A folder on this device</strong>
              <small>Plain text files in a folder you choose. No account needed, and other apps can use the same files.</small></span>
            <ChevronRight aria-hidden size={18} />
          </button></li>
          <li><button type="button" className="storage-option" onClick={() => choose('webdav')}>
            <Server aria-hidden size={24} />
            <span><strong>A WebDAV server</strong>
              <small>The same lists on all your devices, through a server such as Nextcloud.</small></span>
            <ChevronRight aria-hidden size={18} />
          </button></li>
        </ul>
        {androidBackupAvailable && <AndroidBackupSettings openRestoredCollection={openRestoredCollection} />}
        <p className="storage-hint">You can change this later in Settings.</p>
      </section>
    </main>
  );
}

export function WebDavApp({ provider = 'webdav', source, initialJournal, initialRestoredCollection, onLeave, onReady, onSwitch }: {
  provider?: StorageProvider;
  /** Lists to copy when the chosen destination has none (switching storage). */
  source?: CollectionCopy;
  initialJournal?: JournalDocument | null;
  initialRestoredCollection?: AndroidRestoredCollection;
  onLeave?: () => void;
  onReady?: () => Promise<void> | void;
  onSwitch?: (journal: JournalDocument) => Promise<void>;
}) {
  const store = stores[provider];
  const folder = provider === 'folder';
  const [journal, setJournal] = useState<JournalDocument | null | undefined>(initialJournal ?? undefined);
  const [account, setAccount] = useState<DavAccount | null>(null);
  const [openingConnection, setOpeningConnection] = useState(!folder);
  const [showSetup, setShowSetup] = useState(false);
  const [switching, setSwitching] = useState(!!initialRestoredCollection);
  const [restoredCollection, setRestoredCollection] = useState(initialRestoredCollection);
  const [problem, setProblem] = useState('');
  const [desktopSetup, setDesktopSetup] = useState<{ step: DesktopSetupStep; first: boolean; prefill: boolean }>();
  const setupOrigin = useRef<HTMLButtonElement>(null);
  const [workspaceRun, setWorkspaceRun] = useState(0);
  const savedAccount = journal?.webdav?.account;
  // WebDAV file access can serve private cached copies while disconnected.
  const attachments = useMemo(() => savedAccount ? davAttachments(savedAccount, !!account, folder) : undefined, [folder, savedAccount, account]);

  useEffect(() => {
    let active = true;
    const savedConnection = Promise.allSettled([folder ? savedFolder() : savedDavAccount()]);
    void (initialJournal === undefined ? store.read() : Promise.resolve(initialJournal)).then(async (local) => {
      if (!active) return;
      if (local && !folder) setJournal(local);
      const [saved] = await savedConnection;
      if (!active) return;
      if (!local || folder) setJournal(local);
      const matching = saved.status === 'fulfilled' && local?.webdav && saved.value &&
        sameAccount(local.webdav.account, saved.value) ? saved.value : null;
      setAccount(matching);
      setOpeningConnection(false);
      if (saved.status === 'rejected') setProblem(message(saved.reason));
      if (windowsDesktop && (!local || desktopSetupPending())) {
        setDesktopSetup({ step: matching ? 'calendar' : 'folder', first: true, prefill: !!matching });
      }
    }).catch((failure) => { if (active) setProblem(message(failure)); });
    return () => { active = false; };
  }, [store, folder, initialJournal]);

  if (journal === undefined) return (
    <main className="shell">
      <BrandHeading />
      {problem ? <><p className="error" role="alert">{problem}</p>
        <button className="primary" onClick={() => window.location.reload()}>Retry</button></>
        : <p role="status">Opening collection…</p>}
    </main>
  );
  const connected = (next: JournalDocument, saved: DavAccount) => {
    setProblem(''); setAccount(saved); setJournal(next); setShowSetup(false); setSwitching(false);
    setRestoredCollection(undefined);
    void Promise.resolve(onReady?.()).catch((failure) => setProblem(message(failure)));
  };
  const cancel = journal && !initialRestoredCollection ? () => {
    setShowSetup(false); setSwitching(false); setRestoredCollection(undefined);
  } : onLeave;
  const stored = (next: JournalDocument) => { setAccount(null); setJournal(next); };
  if (!desktopSetup && (!journal || showSetup || switching)) return folder
    ? <FolderSetup store={store} journal={switching ? null : journal} replace={switching && (!restoredCollection || !!journal)}
      source={journal ? undefined : source} restoredCollection={restoredCollection}
      initialError={switching ? '' : problem} onCancel={cancel} onConnect={connected} onStored={stored} />
    : <ConnectionForm store={store} journal={switching ? null : journal} replace={switching} source={journal ? undefined : source}
      initialError={switching ? '' : problem} onCancel={cancel} onConnect={connected} onStored={stored} />;

  const openDesktopSetup = (reset: boolean, trigger: HTMLButtonElement) => {
    setupOrigin.current = trigger;
    setDesktopSetup({ step: reset ? 'confirm' : 'folder', first: false, prefill: !reset });
  };
  const closeDesktopSetup = () => {
    setDesktopSetup(undefined);
    requestAnimationFrame(() => setupOrigin.current?.focus());
  };
  const workspace = journal && <CollectionPreview key={`${savedAccount?.endpoint ?? ''}:${workspaceRun}`} initial={journal} store={store} storage={provider} attachments={attachments} checklists={attachments}
    openDesktopSetup={windowsDesktop ? openDesktopSetup : undefined}
    desktopBackupSettings={windowsDesktop && account ? <BackupSettings key={account.endpoint}
      onActiveCollectionRestored={() => window.dispatchEvent(new Event('plaindo:collection-restored'))} /> : undefined}
    androidBackupSettings={androidBackupAvailable && folder && account ? <AndroidBackupSettings key={account.endpoint}
      collection={account.endpoint} backupBlocker={async () => collectionSwitchBlocker(await store.read())}
      openRestoredCollection={async (restored) => {
        const current = await store.read();
        if (!current?.webdav || !sameAccount(current.webdav.account, account)) {
          throw new Error('The stored collection changed. Return to your lists and try again.');
        }
        const blocker = collectionSwitchBlocker(current);
        if (blocker) throw new Error(blocker);
        setJournal(current);
        setRestoredCollection(restored);
        setSwitching(true);
      }} /> : undefined}
    calendar={(onSearch) => <CalendarHome onSearch={onSearch} />} calendarSettings={<CalendarHome settings />} syncPanel={(current, receive, surface, reportUnreadableList, list, openCalendarSettings) => (
    <SyncPanel provider={provider} journal={current} store={store} connected={!!account} openingConnection={openingConnection} surface={surface} receive={receive} attachments={attachments}
      list={list} openCalendarSettings={openCalendarSettings}
      reportUnreadableList={reportUnreadableList}
      initialError={problem}
      connect={() => { setJournal(current); setShowSetup(true); }}
      switchCollection={() => { setJournal(current); setSwitching(true); }}
      openWindowsFolder={windowsDesktop && folder ? async (selected, inspection) => {
        const blocker = collectionSwitchBlocker(await store.read());
        if (blocker) throw new Error(blocker);
        const next = await openDestination(store, selected, folderTransport(selected.endpoint), inspection,
          destinationPlan(inspection, undefined), undefined, true);
        let saved: DavAccount;
        try { saved = plainAccount(await saveFolder(selected.endpoint)); }
        catch (failure) { stored(next); throw failure; }
        connected(next, saved);
      } : undefined}
      switchStorage={onSwitch && (() => onSwitch(current))}
      disconnect={() => { setAccount(null); setProblem(''); }} />
  )} />;
  if (windowsDesktop) {
    const advance = () => desktopSetup && setDesktopSetup({ ...desktopSetup, step: 'calendar', prefill: true });
    return <>
      <div hidden={!!desktopSetup}>{workspace}</div>
      {desktopSetup && <DesktopSetup step={desktopSetup.step}>
        {desktopSetup.step === 'confirm' ? <DesktopSetupReset cancel={closeDesktopSetup}
          start={() => setDesktopSetup({ ...desktopSetup, step: 'folder' })} />
          : desktopSetup.step === 'calendar' ? <DesktopSetupCalendar
            back={() => setDesktopSetup({ ...desktopSetup, step: 'folder' })}
            finish={() => { setDesktopSetupPending(false); setDesktopSetup(undefined); setWorkspaceRun((run) => run + 1); }} />
            : <FolderSetup store={store} journal={account ? null : journal} replace={!!account && !!journal}
              initialError={problem} onStored={stored} onCancel={desktopSetup.first ? undefined : closeDesktopSetup}
              onConnect={(next, saved) => { connected(next, saved); advance(); }} wizard={{ account,
                showCurrent: desktopSetup.prefill, keep: advance,
                beforeOpen: desktopSetup.first ? () => setDesktopSetupPending(true) : undefined }} />}
      </DesktopSetup>}
    </>;
  }
  return <CalendarProvider>{workspace}</CalendarProvider>;
}

/** Explains what choosing a destination does before anything is written. */
function DestinationConfirmation({ name, plan, inspection, busy, confirm, back, reviewRecords = false }: {
  name: string; plan: Plan; inspection: Inspection; busy: boolean; confirm: () => void; back: () => void; reviewRecords?: boolean;
}) {
  const missing = inspection.missing.length;
  return (
    <div className="folder-navigation-header webdav-folder-confirmation" aria-busy={busy}>
      <p className="webdav-confirmation-path">
        <Folder aria-hidden size={20} /> <span>{name}</span>
      </p>
      {plan === 'copy' && <p>This folder has no lists yet. PlainDo will copy your current lists, views and contexts here.</p>}
      {plan === 'open' && <p>This folder already has lists. PlainDo will open them as they are. Nothing is merged, and your current lists stay saved on this device.</p>}
      {reviewRecords && inspection.warnings.length > 0 && <>
        <p>These lists can be opened as written. Review the diagnostics here or correct the items from Home after opening.</p>
        <CollectionDiagnostics problems={inspection.warnings} />
      </>}
      {plan !== 'copy' && missing > 0 && <details>
        <summary>{missing === 1 ? '1 missing file' : `${missing} missing files`}</summary>
        <ul>{inspection.missing.map((file) => <li key={file}><code>{file}</code></li>)}</ul>
      </details>}
      <div className="webdav-folder-actions">
        <button type="button" className="primary" disabled={busy} onClick={confirm}>
          {plan === 'copy' ? busy ? 'Copying lists…' : 'Copy lists here'
            : plan === 'open' ? busy ? 'Opening lists…' : 'Open these lists'
            : busy ? 'Creating files…' : 'Create missing files'}
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={back}>Back</button>
      </div>
    </div>
  );
}

/** Opens or creates a collection in destination storage, copying the source lists when it is empty. */
async function openDestination(store: JournalStore, account: DavAccount, transport: ReturnType<typeof davTransport>,
  inspection: Inspection, plan: Plan, source: CollectionCopy | undefined, replace: boolean) {
  const files = plan === 'copy' ? await copyCollection(transport, inspection, source!) : await initializeCollection(transport, inspection, true);
  const journal = await openDavJournal(store, plainAccount(account), files, replace);
  return plan === 'copy' ? queueCopiedSettings(store, journal, source!) : journal;
}

function FolderSetup({ store, journal, replace = false, source, restoredCollection, initialError, onCancel, onConnect, onStored, wizard }: {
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
  const [confirmation, setConfirmation] = useState<{ account: DavAccount; inspection: Inspection; plan: Plan }>();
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

  async function finish(account: DavAccount, next: JournalDocument) {
    let saved: DavAccount;
    try { saved = plainAccount(await saveFolder(account.endpoint)); }
    catch (failure) {
      // The new lists are already on this device: show them, not connected, instead of the previous collection.
      if (next !== journal) onStored(next);
      throw failure;
    }
    if (next !== journal && !windowsDesktop) {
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
        const same = !!wizard.account && sameAccount(wizard.account, plainAccount(picked));
        setPickedCurrent(same);
        if (same) return;
      }
      if (wizard && replace) {
        const blocker = collectionSwitchBlocker(await store.read());
        if (blocker) throw new Error(blocker);
      }
      if (existing) {
        if (!sameAccount(existing, plainAccount(picked))) throw new Error(`Choose the same folder as before: ${folderName(existing)}.`);
        await finish(picked, journal!);
        return;
      }
      const inspection = await inspectCollection(folderTransport(picked.endpoint));
      if (restoredCollection && inspection.missing.length) throw new Error('The restored folder is missing list files.');
      const plan = destinationPlan(inspection, source);
      if (wizard || inspection.missing.length || (inspection.warnings.length && !restoredCollection) || (source && plan !== 'empty')) {
        setConfirmation({ account: picked, inspection, plan });
      }
      else await finish(picked, await openDestination(store, picked, folderTransport(picked.endpoint), inspection, plan, source, replace));
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  async function confirm() {
    if (!confirmation) return;
    const { account, inspection, plan } = confirmation;
    setBusy(true);
    setError('');
    try {
      if (wizard && replace) {
        const blocker = collectionSwitchBlocker(await store.read());
        if (blocker) throw new Error(blocker);
      }
      wizard?.beforeOpen?.();
      await finish(account, await openDestination(store, account, folderTransport(account.endpoint), inspection, plan, source, replace));
    }
    catch (failure) {
      setConfirmation(undefined);
      setError(message(failure));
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
      {!windowsDesktop && <BrandHeading />}
      <section className="editor" aria-labelledby="folder-setup">
        <h1 id="folder-setup" ref={heading} tabIndex={-1}>{existing ? 'Allow access to your folder' : confirmation ? 'Set up this folder' : windowsDesktop ? 'Home' : 'Choose a folder for your lists'}</h1>
        {error && <p className="error" role="alert">{error}</p>}
        {confirmation ? <DestinationConfirmation name={folderName(confirmation.account)} plan={confirmation.plan}
          inspection={confirmation.inspection} busy={busy} reviewRecords={!restoredCollection}
          confirm={() => void confirm()} back={() => { setError(''); setConfirmation(undefined); }} />
          : <>
            <p>{restoredCollection ? <>In the folder picker, select <strong>{restoredCollection.destination}</strong>.</> : existing
              ? `PlainDo can no longer open ${folderName(existing)}. Choose the same folder again to keep using it.`
              : windowsDesktop ? 'Choose the folder that holds your GTD.txt lists.'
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

function ConnectionForm({ store, journal, replace = false, source, initialError, onCancel, onConnect, onStored }: {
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
  const [confirmation, setConfirmation] = useState<{ account: DavAccount; inspection: Inspection; plan: Plan }>();
  const [browse, setBrowse] = useState<{ path: string; folders: string[] }>();
  const [creatingFolder, setCreatingFolder] = useState(false);
  const folderAction = useRef<HTMLButtonElement>(null);
  const folderLocation = useRef<HTMLParagraphElement>(null);
  const folderPath = browse?.path;
  const parentPath = browse?.path.split('/').slice(0, -1).join('/') ?? '';
  const credentialsError = error?.field === 'credentials';
  const authErrorId = error?.field ? 'webdav-password-error' : undefined;

  useEffect(() => {
    if (folderPath !== undefined) folderLocation.current?.focus();
  }, [folderPath]);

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
    catch (failure) { setError({ text: message(failure) }); }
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
    } catch (failure) { setError({ text: message(failure) }); }
    finally { setBusy(false); }
  }

  async function chooseFolder() {
    if (!browse) return;
    setBusy(true);
    setError(null);
    try {
      const account = await selectDavFolder(browse.path);
      const inspection = await inspectCollection(davTransport(true, account), { allowRecordProblems: true });
      const plan = destinationPlan(inspection, source);
      if (inspection.missing.length || inspection.warnings.length || (source && plan !== 'empty')) setConfirmation({ account, inspection, plan });
      else await connect(account, inspection, plan);
    } catch (failure) { setError({ text: message(failure) }); }
    finally { setBusy(false); }
  }

  async function connect(account: DavAccount, inspection?: Inspection, plan: Plan = 'empty') {
    const next = journal ?? await openDestination(store, account, davTransport(true, account), inspection!, plan, source, replace);
    let saved: DavAccount;
    try { saved = await saveDavAccount(); }
    catch (failure) {
      // The new lists are already on this device: show them, not connected, instead of the previous collection.
      if (!journal) onStored(next);
      throw failure;
    }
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
      if (existing && !sameAccount(account, existing)) throw new Error('Connect to the collection already saved on this device.');
      if (journal) {
        const response = await davTransport(true, account)({ method: 'PROPFIND' });
        requireSuccess(response);
        if (response.status !== 207 || !response.collection) throw new Error('The selected URL is not a WebDAV collection.');
        await connect(account);
      } else await loadFolders('');
      (form.elements.namedItem('password') as HTMLInputElement).value = '';
    } catch (failure) {
      if (existing && failure instanceof DavError && failure.status === 401) {
        setError({ text: 'Check your WebDAV password and try again.', field: 'password' });
      } else if (failure instanceof DavError && failure.status === 401) {
        setError({ text: message(failure), field: 'credentials' });
      } else {
        setError({ text: message(failure) });
      }
    } finally { setBusy(false); }
  }

  async function confirm() {
    if (!confirmation) return;
    setBusy(true);
    setError(null);
    try { await connect(confirmation.account, confirmation.inspection, confirmation.plan); }
    catch (failure) {
      setConfirmation(undefined);
      setError({ text: message(failure) });
    }
    finally { setBusy(false); }
  }

  return (
    <main className="shell">
      <BrandHeading />
      <section className="editor" aria-labelledby="webdav-connect">
        <h1 id="webdav-connect">{existing ? 'Reconnect to WebDAV' : creatingFolder ? 'New folder' : confirmation ? 'Set up this folder' : browse ? 'Choose a WebDAV folder' : 'Connect a WebDAV collection'}</h1>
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
                  <button className="primary" type="submit" disabled={busy}>{busy ? 'Creating folder…' : 'Create folder'}</button>
                  <button className="text-button" type="button" disabled={busy} onClick={goBack}>Cancel</button>
                </div>
              </form>
            ) : <>
              <div className="folder-navigation-header">
                <FolderLocation path={browse.path || 'Starting folder'} canGoUp={!!browse.path}
                  busy={busy} onBack={goBack} locationRef={folderLocation} />
                <div className="webdav-folder-actions">
                  <button type="button" className="primary" disabled={busy} onClick={() => void chooseFolder()}>Use this folder</button>
                  <button type="button" className="text-button" ref={folderAction} disabled={busy}
                    onClick={() => { setError(null); setCreatingFolder(true); }}>New folder</button>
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
              <input name="password" type="password" autoComplete="current-password" required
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

type TransferFailure = { message: string; reconnect?: boolean; revision?: string };

function SyncPanel({ provider, journal, surface, list, openCalendarSettings, connected, openingConnection, store, receive, reportUnreadableList, connect, switchCollection, openWindowsFolder, switchStorage, disconnect, initialError, attachments }: {
  provider: StorageProvider;
  journal: JournalDocument;
  surface: 'home' | 'list' | 'views' | 'settings' | null;
  list?: string;
  openCalendarSettings?: () => void;
  connected: boolean;
  openingConnection: boolean;
  store: JournalStore;
  receive: (journal: JournalDocument) => void;
  reportUnreadableList: (file: CollectionFile | undefined) => void;
  connect: () => void;
  switchCollection: () => void;
  openWindowsFolder?: (account: DavAccount, inspection: Inspection) => Promise<void>;
  switchStorage?: () => Promise<void>;
  disconnect: () => void;
  initialError: string;
  attachments?: AttachmentService;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [viewsProblem, setViewsProblem] = useState('');
  const [manualSync, setManualSync] = useState(false);
  const [contextsProblem, setContextsProblem] = useState('');
  const [filesProblem, setFilesProblem] = useState('');
  const [checklistProblem, setChecklistProblem] = useState('');
  const [transferFailures, setTransferFailures] = useState(new Map<string, TransferFailure>());
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [confirmStorage, setConfirmStorage] = useState(false);
  // This panel stays mounted across screens. A choice left open must not be waiting on the next visit.
  useEffect(() => { if (surface !== 'settings') { setConfirmStorage(false); setStorageProblem(''); } }, [surface]);
  const [storageProblem, setStorageProblem] = useState('');
  const [pickedFolder, setPickedFolder] = useState<{ account: DavAccount; inspection: Inspection }>();
  const [pickingFolder, setPickingFolder] = useState(false);
  const chooseFolderTrigger = useRef<HTMLButtonElement>(null);
  const openFolderAction = useRef<HTMLButtonElement>(null);
  const returnWindowsFolderFocus = useRef(false);
  const folder = provider === 'folder';
  const desktopStorage = !!openWindowsFolder && surface === 'settings';
  const place = folder ? 'the folder' : 'WebDAV';
  const reconnectLabel = folder ? 'Allow access' : 'Reconnect';
  // A device folder has no server: "sync" there means saving to the folder and reading changes other apps made.
  const syncLabel = folder ? 'Refresh from folder' : 'Sync now';
  const shortSyncLabel = folder ? 'Refresh' : 'Sync now';
  const syncingLabel = folder ? 'Refreshing…' : 'Syncing…';
  const switchLabel = folder ? 'Choose a different folder' : 'Use a different collection';
  const [needsCredentials, setNeedsCredentials] = useState(false);
  const running = useRef(false);
  const reconnectPending = useRef(false);
  const [lastRefresh, setLastRefresh] = useState<{ account: DavAccount; at: string }>();
  const run = useRef<(manual?: boolean) => void>(() => {});
  const [review, setReview] = useState<ConflictReview>();
  const [reviewError, setReviewError] = useState('');
  const reviewing = useRef(false);
  const reviewTrigger = useRef<HTMLButtonElement>(null);

  function closeWindowsFolderSelection() {
    returnWindowsFolderFocus.current = true;
    setPickedFolder(undefined);
    setStorageProblem('');
  }

  async function chooseWindowsFolder() {
    setStorageProblem('');
    setPickedFolder(undefined);
    setPickingFolder(true);
    try {
      const blocker = collectionSwitchBlocker(await store.read());
      if (blocker) throw new Error(blocker);
      const selected = await pickFolder();
      if (selected) {
        const inspection = await inspectCollection(folderTransport(selected.endpoint));
        setPickedFolder({ account: selected, inspection });
      } else closeWindowsFolderSelection();
    } catch (failure) {
      returnWindowsFolderFocus.current = true;
      setStorageProblem(message(failure));
    } finally { setPickingFolder(false); }
  }

  useEffect(() => {
    if (!desktopStorage) {
      returnWindowsFolderFocus.current = false;
      setPickedFolder(undefined);
    }
  }, [desktopStorage]);

  useEffect(() => {
    if (!desktopStorage || pickingFolder || busy) return;
    if (pickedFolder) {
      openFolderAction.current?.focus({ preventScroll: true });
    } else if (returnWindowsFolderFocus.current) {
      returnWindowsFolderFocus.current = false;
      chooseFolderTrigger.current?.focus({ preventScroll: true });
    }
  }, [desktopStorage, pickedFolder, pickingFolder, busy]);
  const calendar = useCalendar();
  const activeTransfers = journal.calendarTransfers?.length ?? 0;
  const transferKey = journal.calendarTransfers?.map((job) => job.id).join(',') ?? '';
  const transferWake = useRef<{ key: string; revision?: string; cache: unknown } | undefined>(undefined);
  const calendarRevision = calendar?.account?.revision;
  const calendarCache = calendar?.sync.cache;
  const pendingViews = viewsPending(journal);
  const pendingContexts = (journal.contexts?.pending.length ?? 0) + (journal.contexts?.removed?.length ?? 0) +
    (journal.contexts?.catalogRemoved?.length ?? 0);
  const pendingFiles = journal.uploads?.length ?? 0;
  const pendingDeletions = journal.attachmentDeletions?.length ?? 0;
  const readyDeletions = journal.attachmentDeletions?.filter(({ ready }) => ready).map(({ path, version }) => [path, version]) ?? [];
  const pendingChecklists = journal.checklistChecks ?? [];
  const checklistKey = pendingChecklists.map(({ id }) => id);
  const uploadDestinations = journal.uploads?.filter(({ state }) => state !== 'collision').map(({ id, path }) => [id, path]) ?? [];
  const lastRecordEdit = journal.pending.at(-1)?.revision;
  const latestEdit = lastRecordEdit !== undefined || pendingViews || pendingContexts || uploadDestinations.length || checklistKey.length || readyDeletions.length
    ? JSON.stringify([lastRecordEdit, pendingViews ? journal.views?.items : undefined, journal.contexts?.pending,
      journal.contexts?.removed, journal.contexts?.catalogRemoved, uploadDestinations, checklistKey, readyDeletions]) : undefined;
  const observedEdit = useRef(latestEdit);
  const transferOwner = (transfer: CalendarTransfer) => calendar?.sources.find(({ account }) =>
    account && sameTransferAccount(transfer.account, account));
  const calendarSide = (transfer: CalendarTransfer) => {
    const side = transferOwner(transfer);
    if (!side?.account?.calendars.some(({ url }) => calendarCollectionKey(url) === calendarCollectionKey(transfer.event.calendar))) return undefined;
    const { account } = side;
    const cache = calendarCacheStore(account);
    return {
      account, transport: calendarEventTransport(account),
      readCache: cache.read, refresh: side.sync.sync,
      storeReceipt: (url: string, remote: Parameters<typeof cacheTransferReceipt>[2]) => cacheTransferReceipt(cache, url, remote),
      serialize: (task: () => Promise<void>) => withCalendarCache(account, task),
    };
  };
  const reportTransferFailure = (failures: Map<string, TransferFailure>, item: CalendarTransfer, failure: unknown) => {
    const side = calendarSide(item);
    if (!side) return;
    const reason = failure instanceof Error ? failure.message : 'A calendar transfer could not sync.';
    const status = failure instanceof CalDavError || failure instanceof DavError ? failure.status : undefined;
    if (failure instanceof DavError && status === 401 || status === 408 || status === 423 || status === 429 || (status ?? 0) >= 500 ||
      connectionProblemKind(reason) === 'offline' || /could not reach|network error|fetch failed|timed? out|response lost/iu.test(reason)) return;
    failures.set(item.id, { message: reason, reconnect: failure instanceof CalDavError && status === 401,
      revision: side.account.revision });
  };
  const syncLists = (transport: DavTransport, failures: Map<string, TransferFailure>) => syncCollection(
    store, transport, receive, (current, operations) => verifyCalendarDestinations(current, operations, calendarSide, transport,
      (item, failure) => reportTransferFailure(failures, item, failure), current.webdav &&
        collectionTransferProjectLinks(current.webdav.account, folder, store, transport)),
    (at) => {
      setLastRefresh({ account: journal.webdav!.account, at });
      reportUnreadableList(undefined);
    },
  );
  const receiveTelegram = useEffectEvent(receive);
  useEffect(() => {
    if (!connected || !attachments) return;
    let open = true;
    const release = setTelegramHost({ store, files: attachments, receive: (next) => { if (open) receiveTelegram(next); },
      active: () => open && !(windowsDesktop && folder && windowCollectionRestoreActive) });
    return () => { open = false; release(); };
  }, [attachments, connected, folder, store]);
  run.current = (manual = false) => {
    const desktopFolder = windowsDesktop && folder;
    if (running.current || reviewing.current || desktopFolder && windowCollectionRestoreActive || !connected || needsCredentials) return;
    reconnectPending.current = false;
    running.current = true;
    if (desktopFolder) activeDesktopFolderRefreshes += 1;
    setBusy(true);
    setManualSync(manual);
    setProblem('');
    const account = journal.webdav?.account;
    // Telegram never delays the lists. Its new records reach the collection with the next sync.
    if (desktopFolder) activeDesktopFolderRefreshes += 1;
    void checkTelegram().finally(() => { if (desktopFolder) activeDesktopFolderRefreshes -= 1; });
    if (!folder && account && attachments && pendingChecklists.length) {
      void syncChecklistChecks(store, account, attachments, receive).then(
        () => setChecklistProblem(''),
        (failure) => setChecklistProblem(message(failure)),
      );
    }
    void (async () => {
      const transport = await transportFor(provider, store);
      try {
        if (attachments && pendingFiles) {
          await checkCollectionPresent(store, transport);
          await syncAttachmentUploads(store, attachments, receive);
        }
        setFilesProblem('');
      } catch (failure) { setFilesProblem(message(failure)); }
      const failures = new Map<string, TransferFailure>();
      let verificationProblem = false;
      try { await syncLists(transport, failures); }
      catch (failure) {
        if (!(failure instanceof WriteVerificationError)) throw failure;
        if (failure.cause instanceof DavError && failure.cause.status === 401) throw failure.cause;
        verificationProblem = true;
      }
      if (attachments && pendingDeletions && !verificationProblem) {
        try {
          const warning = await syncAttachmentDeletions(store, transport, attachments, folder, receive);
          if (warning) setFilesProblem(warning);
        } catch (failure) { setFilesProblem(message(failure)); }
      }
      if (folder && windowsDesktop && attachments) {
        // A failed listing never blocks the lists: the next refresh looks again.
        const listing = await attachments.list('').catch(() => undefined);
        const next = listing && await reportConflictCopies(store, listing.entries.flatMap(({ path, directory }) => directory ? [] : [path]));
        if (next) receive(next);
      }
      await syncCalendarTransfers(store, transport, calendarSide, receive,
        (item, failure) => reportTransferFailure(failures, item, failure),
        account && collectionTransferProjectLinks(account, folder, store, transport));
      setTransferFailures(failures);
      try {
        const next = await syncCustomViews(store, transport);
        if (next) receive(next);
        setViewsProblem('');
      } catch (failure) {
        if (failure instanceof DavError && failure.status === 401) throw failure;
        setViewsProblem(message(failure));
      }
      try {
        const next = await syncContexts(store, transport);
        if (next) receive(next);
        setContextsProblem('');
      } catch (failure) {
        if (failure instanceof DavError && failure.status === 401) throw failure;
        setContextsProblem(message(failure));
      }
    })().catch((failure) => {
      if (failure instanceof CollectionListReadError) reportUnreadableList(failure.file);
      if (failure instanceof DavError && failure.status === 401) setNeedsCredentials(true);
      if (folder && failure instanceof DavError && failure.status === 403) {
        if (!windowsDesktop) setNeedsCredentials(true);
        setProblem(windowsDesktop ? 'The collection folder is unavailable. Reconnect it to keep saving changes.'
          : 'PlainDo can no longer open the folder. Allow access to it again.');
        return;
      }
      setProblem(message(failure));
    }).finally(() => {
      running.current = false;
      if (desktopFolder) activeDesktopFolderRefreshes -= 1;
      setBusy(false);
      setManualSync(false);
    });
  };

  useBackgroundSync(connected, () => run.current(), () => running.current);

  const canRefresh = !!surface && connected && !needsCredentials && !busy;
  const { marker, gesture } = usePullToRefresh(canRefresh, surface, () => run.current(true));

  useEffect(() => {
    if (!windowsDesktop || !folder || surface !== 'settings') return;
    const startRestore = (event: Event) => {
      const { detail } = event as CustomEvent<{ allowed: boolean; problem?: string }>;
      if (!detail) return;
      detail.problem = collectionSwitchBlocker(journal);
      if (detail.problem || activeDesktopFolderRefreshes || reviewing.current || windowCollectionRestoreActive) {
        return;
      }
      windowCollectionRestoreActive = true;
      detail.allowed = true;
    };
    const endRestore = () => {
      windowCollectionRestoreActive = false;
      if (reconnectPending.current && !document.hidden) run.current();
    };
    window.addEventListener('plaindo:collection-restore-start', startRestore);
    window.addEventListener('plaindo:collection-restore-end', endRestore);
    return () => {
      window.removeEventListener('plaindo:collection-restore-start', startRestore);
      window.removeEventListener('plaindo:collection-restore-end', endRestore);
    };
  }, [folder, surface, journal]);

  useEffect(() => {
    if (!connected) return;
    const start = () => { if (document.visibilityState !== 'hidden') run.current(); };
    const online = () => {
      if (running.current || reviewing.current || windowsDesktop && folder && windowCollectionRestoreActive) reconnectPending.current = true;
      else start();
    };
    start();
    window.addEventListener('focus', start);
    window.addEventListener('online', online);
    if (windowsDesktop && folder) window.addEventListener('plaindo:collection-restored', online);
    document.addEventListener('visibilitychange', start);
    // BF-45: see changes from other devices while the app stays open, and retry after a failed sync.
    const timer = window.setInterval(start, 60_000);
    return () => {
      window.removeEventListener('focus', start);
      window.removeEventListener('online', online);
      if (windowsDesktop && folder) window.removeEventListener('plaindo:collection-restored', online);
      document.removeEventListener('visibilitychange', start);
      window.clearInterval(timer);
    };
  }, [connected, folder]);

  const folderPath = folder ? journal.webdav?.account.endpoint : undefined;
  useEffect(() => {
    if (!windowsDesktop || !connected || !folderPath) return;
    let active = true;
    let checking = false;
    let previous: string | undefined;
    const check = () => {
      if (!active || checking || document.hidden) return;
      checking = true;
      void folderStamp(folderPath).catch(() => 'unavailable').then((current) => {
        if (!active || current === previous) return;
        if (previous !== undefined) {
          if (running.current || reviewing.current) reconnectPending.current = true;
          else run.current();
        }
        previous = current;
      }).finally(() => { checking = false; });
    };
    check();
    const timer = window.setInterval(check, 1_500);
    return () => { active = false; window.clearInterval(timer); };
  }, [connected, folderPath]);

  useEffect(() => {
    if (reconnectPending.current && connected && !needsCredentials && !busy && !review &&
      document.visibilityState !== 'hidden') run.current();
  }, [busy, connected, needsCredentials, review]);

  useEffect(() => {
    if (!connected || latestEdit === observedEdit.current) return;
    if (latestEdit === undefined) {
      observedEdit.current = latestEdit;
      return;
    }
    if (busy) return;
    const timeout = window.setTimeout(() => {
      observedEdit.current = latestEdit;
      run.current();
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [busy, connected, latestEdit]);

  useEffect(() => {
    if (!activeTransfers || !connected || busy) return;
    const previous = transferWake.current;
    if (previous?.key === transferKey && previous.revision === calendarRevision && previous.cache === calendarCache) return;
    const timer = window.setTimeout(() => {
      transferWake.current = { key: transferKey, revision: calendarRevision, cache: calendarCache };
      run.current();
    }, previous?.key === transferKey ? 850 : 250);
    return () => window.clearTimeout(timer);
  }, [activeTransfers, busy, calendarCache, calendarRevision, connected, transferKey]);

  async function stopTransfer(id: string) {
    if (running.current || reviewing.current) return;
    running.current = true;
    setBusy(true);
    try {
      const current = await store.read();
      const transfer = current?.calendarTransfers?.find((item) => item.id === id);
      if (!current || !transfer || (transfer.direction === 'to-calendar' && transfer.removal !== undefined && !recordRemovedElsewhere(current, transfer))) {
        throw new Error('The transfer changed. Sync and try again.');
      }
      const { account, event } = transfer;
      const release = pauseCalendarWrite(account, event.url);
      try {
        await withCalendarCache(account, async () => {
          const latest = await store.read();
          const active = latest?.calendarTransfers?.find((item) => item.id === id);
          if (!latest || !active || (active.direction === 'to-calendar' && active.removal !== undefined && !recordRemovedElsewhere(latest, active))) {
            throw new Error('The transfer changed. Sync and try again.');
          }
          if (transfer.direction === 'to-calendar') {
            await cancelQueuedTransferCreate(calendarCacheStore(account), event.url, event.calendar, event.data);
          }
          const result = await store.compareAndWrite(latest.revision, advanceJournal(latest, {
            calendarTransfers: latest.calendarTransfers?.filter((item) => item.id !== id),
          }));
          if (result.current) receive(result.current);
          if (!result.saved) throw new Error('The collection changed. Try again.');
        });
      } finally { release(); }
      calendarSide(transfer)?.refresh();
      setTransferFailures((current) => { const next = new Map(current); next.delete(id); return next; });
    } catch (failure) {
      setTransferFailures((current) => new Map(current).set(id, { message: message(failure) }));
    }
    finally { running.current = false; setBusy(false); }
  }

  async function dismissNotices() {
    const current = await store.read();
    if (!current?.webdav?.notices?.length) return;
    const result = await store.compareAndWrite(current.revision, withoutDeletedLists(current));
    if (result.current) receive(result.current);
  }

  async function restoreList(file: CollectionFile) {
    const current = await store.read();
    if (!current?.webdav) return;
    const result = await store.compareAndWrite(current.revision, restoreDeletedList(current, file));
    if (result.current) receive(result.current);
    if (!result.saved) throw new Error('The collection changed. Try again.');
  }

  async function removeCredentials() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await (folder ? forgetFolder() : disconnectDavAccount()); disconnect(); setProblem(''); }
    catch (failure) { setProblem(message(failure)); }
    finally { running.current = false; setBusy(false); }
  }

  function closeReview() {
    reviewing.current = false;
    setReview(undefined);
  }

  async function beginReview() {
    if (running.current || reviewing.current) return;
    reviewing.current = true;
    setBusy(true);
    setProblem('');
    setReviewError('');
    try { setReview(await reviewConflict(journal, await transportFor(provider, store))); }
    catch (failure) {
      reviewing.current = false;
      if (failure instanceof DavError && failure.status === 401) setNeedsCredentials(true);
      setProblem(message(failure));
    } finally { setBusy(false); }
  }

  async function resolve(choice: ConflictChoice) {
    if (running.current || !review) return;
    running.current = true;
    setBusy(true);
    setReviewError('');
    let staged = false;
    try {
      const transport = await transportFor(provider, store);
      const next = await saveConflictResolution(store, transport, review, choice);
      staged = true;
      receive(next);
      closeReview();
      const failures = new Map(transferFailures);
      try { await syncLists(transport, failures); }
      finally { setTransferFailures(failures); }
    } catch (failure) {
      if (failure instanceof DavError && failure.status === 401) setNeedsCredentials(true);
      if (staged) setProblem(message(failure));
      else setReviewError(message(failure));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const { conflict, account, notices } = journal.webdav!;
  const restorable = [...new Set(restorableLists(journal.webdav).map(({ file }) => file))];
  const lastSync = lastRefresh && sameAccount(lastRefresh.account, account) ? lastRefresh.at : journal.webdav!.lastSync;
  const pending = journal.pending.length;
  const transferNotices = (journal.calendarTransfers ?? []).flatMap((item) => {
    if (surface === 'list' && list !== item.record.file) return [];
    const source = transferOwner(item);
    const owner = source?.account;
    const failure = transferFailures.get(item.id);
    if (!calendar?.loaded) return [];
    if (!owner) {
      const canIdentifyOwner = isAndroidCalendarAddress(item.event.calendar) ? calendar.androidLoaded : !calendar.caldav.broken.length;
      return canIdentifyOwner ? [{ item, reconnect: true, reason: 'Reconnect the calendar account used by the transfer.' }] : [];
    }
    const target = owner.calendars.find(({ url }) => calendarCollectionKey(url) === calendarCollectionKey(item.event.calendar));
    if (!target || !canWriteCalendar(target)) {
      return [{ item, reconnect: false, reason: 'The calendar must be writable to finish this transfer.' }];
    }
    if (!failure || failure.revision !== undefined && failure.revision !== owner.revision || failure.reconnect && !source.sync.ready) return [];
    return [{ item, reconnect: !!failure.reconnect, reason: failure.message }];
  });
  const transferProblem = transferNotices.length > 0;
  const offline = !!problem && connectionProblemKind(problem) === 'offline';
  const reconnect = !openingConnection && (!connected || needsCredentials);
  const listProblem = reconnect ? folder ? 'Allow access to the folder again to keep saving changes.' : 'Reconnect to WebDAV to resume sync.'
    : conflict ? problem && !offline ? problem : folder ? 'A list changed both in the folder and on this device. Review the conflict.' : 'A WebDAV sync conflict needs review.'
    : journal.uploads?.some(({ state }) => state === 'collision') ? folder ? 'Choose a new destination for a file on Home.' : 'Choose a new upload destination on Home.'
    : filesProblem ? folder ? 'Some files could not be saved to the folder.' : 'Some files could not be uploaded.'
    : problem ? offline && !folder ? 'WebDAV is offline.' : problem : '';
  // Home, lists and My Views show progress for manual sync and text for problems that need attention.
  const listStatus = busy ? '' : listProblem;
  const status = openingConnection ? 'Opening connection…' : busy ? syncingLabel : !connected ? folder ? 'No folder access' : 'Disconnected' : needsCredentials ? 'Sign-in required' : conflict ? 'Conflict'
    : problem ? offline && !folder ? 'Offline' : folder ? 'Folder unavailable' : 'Sync unavailable'
    : filesProblem ? folder ? 'File not saved' : 'File upload unavailable'
      : viewsProblem ? folder ? 'Views not saved to folder' : 'View sync unavailable'
      : contextsProblem ? folder ? 'Contexts not saved to folder' : 'Context sync unavailable'
      : transferProblem ? 'Calendar transfer needs attention'
      : pendingChecklists.some(({ conflict }) => conflict) ? 'Checklist changes need review'
      : pending || pendingViews || pendingContexts || pendingFiles || pendingDeletions || activeTransfers || pendingChecklists.length ? folder ? 'Waiting to save' : 'Pending sync'
      : folder ? 'Up to date' : 'Synced';
  // BF-15: a failing calendar transfer is a sync problem too.
  const homeProblem = reconnect || conflict || problem || initialError || filesProblem || viewsProblem || contextsProblem ||
    transferProblem || (pendingChecklists.length > 0 && checklistProblem) || pendingChecklists.some(({ conflict }) => conflict) || !!notices?.length;
  const homeAlreadyShowsOffline = surface === 'home' && !windowsDesktop && !folder && status === 'Offline';
  const displayedProblem = (homeAlreadyShowsOffline ? '' : problem) || initialError;
  // Android keeps the storage choice and its sync status in one group of Settings.
  const groupedSettings = surface === 'settings' && !desktopStorage;
  const storageChoice = switchStorage && <>
    <p>{folder ? 'Your lists are kept in a folder on this device.' : 'Your lists are kept on a WebDAV server.'}</p>
    <button className="text-button" type="button" disabled={busy} aria-expanded={confirmStorage}
      onClick={() => { setStorageProblem(''); setConfirmStorage((value) => !value); }}>
      {folder ? 'Switch to WebDAV' : 'Switch to a folder on this device'}</button>
    {confirmStorage && (() => {
      const blocker = collectionSwitchBlocker(journal);
      return <div className="notice storage-switch" role="group" aria-label="Switch storage">
        {blocker ? <p role="alert">{blocker}</p> : <>
          <p>Nothing is deleted. These lists stay saved here, and you can switch back at any time.
            If the new storage has no lists yet, PlainDo copies these lists there. If it already has lists, they open as they are.</p>
          <div className="record-controls">
            <button className="text-button" type="button" onClick={() => setConfirmStorage(false)}>Cancel</button>
            <button className="text-button" type="button" onClick={() => void switchStorage().catch((failure) => setStorageProblem(message(failure)))}>
              Continue</button>
          </div>
        </>}
        {storageProblem && <p className="error" role="alert">{storageProblem}</p>}
      </div>;
    })()}
  </>;
  const syncPanel = <section className={desktopStorage ? 'sync-panel desktop-storage-panel' : 'sync-panel'} aria-label={folder ? 'Folder' : 'WebDAV sync'}
    hidden={surface !== 'settings' && (surface !== 'home' || !homeProblem)}>
    {desktopStorage && account && <div className="desktop-storage-folder">
      <h3>Collection folder</h3>
      <div>
        <span className="desktop-storage-folder-name">{account.endpoint}</span>
        <button ref={chooseFolderTrigger} className="text-button" type="button" disabled={!connected}
          aria-disabled={busy || pickingFolder || undefined}
          onClick={() => { if (!busy && !pickingFolder) void chooseWindowsFolder(); }}>Choose folder</button>
      </div>
    </div>}
    {desktopStorage && pickedFolder && <div className="desktop-preference-row">
      <div><h3>{folderName(pickedFolder.account)}</h3><p>{pickedFolder.inspection.missing.length
        ? 'PlainDo will create the missing list files in this folder.' : 'Open the existing lists in this folder.'}</p></div>
      <div className="record-controls">
        <button type="button" className="text-button" disabled={pickingFolder} onClick={closeWindowsFolderSelection}>Cancel</button>
        <button ref={openFolderAction} type="button" className="primary" disabled={pickingFolder} onClick={async () => {
          setStorageProblem('');
          setPickingFolder(true);
          try { await openWindowsFolder(pickedFolder.account, pickedFolder.inspection); closeWindowsFolderSelection(); }
          catch (failure) { setStorageProblem(message(failure)); }
          finally { setPickingFolder(false); }
        }}>{pickedFolder.inspection.missing.length ? 'Create list files' : 'Open folder'}</button>
      </div>
    </div>}
    {desktopStorage && storageProblem && <p className="error" role="alert">{storageProblem}</p>}
    {desktopStorage && <h3>Folder status</h3>}
    <div className="sync-row">
      <span role="status">{groupedSettings && `${folder ? 'Folder' : 'WebDAV'} · `}{status}{pending > 0 && ` · ${pending} pending`}</span>
      {connected && !needsCredentials
        // Hidden but still in the layout: a first touch can start a sync, and the controls below must not move under it.
        ? <button className={windowsDesktop && folder && surface === 'settings' ? 'text-button desktop-secondary-button' : 'text-button'}
          type="button" disabled={busy} style={busy ? { visibility: 'hidden' } : undefined} onClick={() => run.current(true)}>{syncLabel}</button>
        : reconnect && <button className="text-button" type="button" onClick={connect}>{reconnectLabel}</button>}
    </div>
    {displayedProblem && <p className="error" role="alert">{displayedProblem}</p>}
    {!!notices?.length && <div className={restorable.length ? 'notice notice-choices' : 'notice'}>
      {notices.map((notice) => <p key={notice} role="alert">{notice}</p>)}
      <div className="record-controls">
        {restorable.map((file) => <button key={file} className="text-button" type="button"
          onClick={() => void restoreList(file).catch((failure) => setProblem(message(failure)))}>Restore {listNames[file]}</button>)}
        <button className="text-button" type="button" onClick={() => void dismissNotices().catch((failure) => setProblem(message(failure)))}>
          {restorable.length ? 'Keep empty' : 'Dismiss'}</button>
      </div>
    </div>}
    {pendingDeletions > 0 && <p role="status">{pendingDeletions === 1 ? 'One file waiting to be deleted.' : `${pendingDeletions} files waiting to be deleted.`}</p>}
    {pendingFiles > 0 && <p role="status">{folder ? pendingFiles === 1 ? 'One file waiting to save.' : `${pendingFiles} files waiting to save.`
      : pendingFiles === 1 ? 'One file waiting to upload.' : `${pendingFiles} files waiting to upload.`}</p>}
    {filesProblem && <p className="error" role="alert">{filesProblem}</p>}
    {!!pendingChecklists.length && checklistProblem && <p className="error" role="alert">{checklistProblem}</p>}
    {viewsProblem && <p className="error" role="alert">{viewsProblem}</p>}
    {contextsProblem && <p className="error" role="alert">{contextsProblem}</p>}
    {conflict && <>
      {surface !== 'list' && connected && !needsCredentials && <button ref={reviewTrigger} className="primary" type="button" disabled={busy}
        onClick={() => void beginReview()}>
        {journal.webdav?.resolution ? 'Review pending resolution' : 'Resolve conflict'}
      </button>}
      <details>
        <summary>Saved versions of {conflict.file}</summary>
        <dl className="sync-versions">
          <dt>This device</dt><dd><pre>{conflict.local || '(empty)'}</pre></dd>
          <dt>{folder ? 'Folder' : 'Server'}</dt><dd><pre>{conflict.server === null ? '(file missing)' : conflict.server || '(empty)'}</pre></dd>
          <dt>Last common version</dt><dd><pre>{conflict.base || '(empty)'}</pre></dd>
        </dl>
      </details>
    </>}
    {surface === 'settings' && !desktopStorage && <details className="connection-details">
      <summary>{folder ? 'Folder details' : 'Connection details'}</summary>
      <div className="connection-info">
        {!windowsDesktop && <p className="sync-endpoint">{folder ? folderName(account) : account.endpoint}</p>}
        {account.username && <p>Username · {account.username}</p>}
        {lastSync && <p>{folder ? 'Last refreshed' : 'Last sync'} <time dateTime={lastSync}>{formatDateTime(new Date(lastSync))}</time></p>}
        {connected && <div className="connection-actions">
          {!needsCredentials && !folder && <button className="text-button" type="button" disabled={busy} onClick={connect}>Update WebDAV credentials</button>}
          {!folder && <button className="text-button" type="button" disabled={busy} onClick={() => void removeCredentials()}>
            Disconnect WebDAV
          </button>}
          <button className="text-button" type="button" disabled={busy} aria-expanded={confirmSwitch}
            onClick={() => setConfirmSwitch((value) => !value)}>{switchLabel}</button>
        </div>}
        {confirmSwitch && (() => {
          const blocker = collectionSwitchBlocker(journal);
          return <div className="notice" role="group" aria-label={switchLabel}>
            {blocker ? <p role="alert">{blocker}</p> : <>
              <p>{folder
                ? 'This device will show the lists in the folder you choose next. Nothing changes in the current folder, and its files stay as they are.'
                : 'This device will show the collection you choose next. Nothing changes on the server, and the current collection stays as it is.'}</p>
              <div className="record-controls">
                <button className="primary" type="button" onClick={() => { setConfirmSwitch(false); switchCollection(); }}>
                  {folder ? 'Choose folder' : 'Choose collection'}</button>
                <button className="text-button" type="button" onClick={() => setConfirmSwitch(false)}>
                  {folder ? 'Keep this folder' : 'Keep this collection'}</button>
              </div>
            </>}
          </div>;
        })()}
      </div>
    </details>}
  </section>;

  return (
    <>
    <span ref={marker} data-pull-refresh={canRefresh ? '' : undefined} hidden />
    {gesture && <div className="pull-feedback" aria-hidden="true">
      {gesture === 'ready' ? folder ? 'Release to refresh' : 'Release to sync' : folder ? 'Pull to refresh' : 'Pull to sync'}
    </div>}
    {(surface === 'home' || surface === 'list' || surface === 'views') && manualSync &&
      <progress className="home-sync-progress" aria-label={folder ? 'Refreshing from the folder' : `Syncing ${place}`} />}
    {surface === 'home' && pendingChecklists.some(({ conflict }) => conflict) &&
      <p role="status">A checklist changed on the server. Your checklist changes are still pending.</p>}
    {surface && transferNotices.map(({ item, reconnect, reason }) => {
      const inbox = surface === 'list' && list === 'inbox.txt';
      const canStop = item.direction === 'to-list' || item.removal === undefined || recordRemovedElsewhere(journal, item);
      return <div key={item.id} className={inbox ? 'transfer-inbox-feedback' : 'notice'}>
        {inbox ? <p role="status">{reconnect ? <>Reconnect your calendar to finish moving “{item.title}”.</> : reason}</p>
          : <p className="error" role="alert">{item.title} · {reason}</p>}
        <div className={inbox ? 'transfer-inbox-actions' : 'record-controls'}>
          {inbox && reconnect && openCalendarSettings && <button className="text-button" type="button"
            onClick={openCalendarSettings}>Calendar settings</button>}
          {canStop && <button type="button" className={inbox ? 'text-button transfer-inbox-stop' : 'text-button'} disabled={busy}
            onClick={() => void stopTransfer(item.id)}>Stop transfer and keep copies</button>}
        </div>
        {!canStop && <small>The calendar has the event. The list item is removed at the next successful sync.</small>}
      </div>;
    })}
    {surface === 'list' && (
      <div className="list-sync">
        <p role="status">{listStatus}</p>
        {reconnect ? <button className="text-button" type="button" onClick={connect}>{reconnectLabel}</button>
          : connected && (conflict ? <button ref={reviewTrigger} className="text-button" type="button" disabled={busy}
            onClick={() => void beginReview()}>Resolve conflict</button> : !busy && (
          <button type="button" className="text-button" data-idle={!listProblem ? '' : undefined}
            onClick={() => run.current(true)}>{shortSyncLabel}</button>
        ))}
      </div>
    )}
    {surface === 'views' && <div className="list-sync">
      <p role="status">{busy ? '' : reconnect ? `${reconnectLabel} from Home to ${folder ? 'save' : 'sync'} views.`
          : viewsProblem || (problem && (folder ? 'Could not refresh from the folder.' : `Could not sync with ${place}.`))}</p>
      {connected && !needsCredentials && !busy && <button type="button" className="text-button"
        data-idle={!viewsProblem && !problem ? '' : undefined} onClick={() => run.current(true)}>{shortSyncLabel}</button>}
    </div>}
    {groupedSettings ? <SettingsGroup title="Storage" id="storage-settings" className="storage-settings">{storageChoice}{syncPanel}</SettingsGroup> : syncPanel}
    {review && <ConflictDialog review={review} folder={folder} saving={busy} error={reviewError} close={closeReview}
      trigger={reviewTrigger.current} apply={(choice) => void resolve(choice)} />}
    </>
  );
}
