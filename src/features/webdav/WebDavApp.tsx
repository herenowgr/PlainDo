// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, FolderOpen, Server } from 'lucide-react';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { nativeJournalStore } from '../../platform/journalStore.ts';
import { davAttachments, savedDavAccount } from '../../platform/webdav.ts';
import type { CollectionCopy, StorageProvider } from '../../application/storageSwitch.ts';
import { savedFolder } from '../../platform/localFolder.ts';
import { writeStorageMode } from '../../platform/storageMode.ts';
import { androidBackupAvailable } from '../../platform/androidBackup.ts';
import type { AndroidRestoredCollection } from '../../platform/androidBackup.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import type { DavAccount } from '../../sync/webdav/types.ts';
import { CalendarHome } from '../calendar/CalendarHome.tsx';
import { CalendarProvider } from '../calendar/CalendarContext.tsx';
import { CollectionPreview } from '../inbox/PreviewApp.tsx';
import { BackupSettings } from '../desktop/BackupSettings.tsx';
import { AndroidBackupSettings } from '../settings/AndroidBackupSettings.tsx';
import { DesktopSetup, DesktopSetupCalendar, DesktopSetupReset, desktopSetupPending, setDesktopSetupPending } from '../desktop/DesktopSetup.tsx';
import type { DesktopSetupStep } from '../desktop/DesktopSetup.tsx';
import { desktopAdapter, isDesktop } from '../../platform/windows.ts';
import { checkRestoredCollection, matchingAccess, readInitialStorage, replaceWindowsFolder, savedCollectionBlocker, switchSavedStorage } from '../../application/storageSetup.ts';
import { storageErrorMessage } from './storageErrorMessage.ts';
import { OpeningCollection } from './OpeningCollection.tsx';
import { FolderSetup } from './FolderSetup.tsx';
import { ConnectionForm } from './ConnectionForm.tsx';
import { SyncPanel } from './SyncPanel.tsx';

const stores: Record<StorageProvider, JournalStore> = { webdav: nativeJournalStore('webdav'), folder: nativeJournalStore('local') };

/** Opens the collection from the storage chosen on this device, and asks for the choice on first launch. */
export function StorageApp() {
  if (isDesktop && !desktopAdapter) return <main className="shell"><p role="alert">The collection folder is unavailable.</p></main>;
  return isDesktop ? <CalendarProvider><WebDavApp provider="folder" /></CalendarProvider> : <MobileStorageApp />;
}

function MobileStorageApp() {
  const [state, setState] = useState<{ mode: StorageProvider | null; initialWebDav?: JournalDocument | null;
    setup?: { provider: StorageProvider; source?: CollectionCopy; restoredCollection?: AndroidRestoredCollection } }>();
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let active = true;
    void readInitialStorage(stores.webdav).then(({ mode, initialWebDav, legacy }) => {
      if (!active) return;
      if (legacy && mode) void writeStorageMode(mode).catch(() => undefined);
      setState({ mode, initialWebDav });
    }).catch((failure) => { if (active) setProblem(storageErrorMessage(failure)); });
    return () => { active = false; };
  }, []);

  async function switchStorage(journal: JournalDocument) {
    setState(await switchSavedStorage(state!.mode!, stores, journal));
  }

  if (!state) return <OpeningCollection problem={problem} />;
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
        <h1 id="storage-choice">Where to save your lists</h1>
        <ul className="storage-options">
          <li><button type="button" className="storage-option" onClick={() => choose('folder')}>
            <FolderOpen aria-hidden size={24} />
            <span><strong>A folder on this device</strong>
              <small>Save text files in a folder you choose. No account needed.</small></span>
            <ChevronRight aria-hidden size={18} />
          </button></li>
          <li><button type="button" className="storage-option" onClick={() => choose('webdav')}>
            <Server aria-hidden size={24} />
            <span><strong>A WebDAV server</strong>
              <small>Sync across devices with a server such as Nextcloud.</small></span>
            <ChevronRight aria-hidden size={18} />
          </button></li>
        </ul>
        {androidBackupAvailable && <AndroidBackupSettings openRestoredCollection={openRestoredCollection} />}
        <p className="storage-hint">You can change this later in Settings.</p>
      </section>
    </main>
  );
}

function WebDavApp({ provider = 'webdav', source, initialJournal, initialRestoredCollection, onLeave, onReady, onSwitch }: {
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
      const matching = saved.status === 'fulfilled' ? matchingAccess(local?.webdav?.account, saved.value) : null;
      setAccount(matching);
      setOpeningConnection(false);
      if (saved.status === 'rejected') setProblem(storageErrorMessage(saved.reason, provider));
      if (isDesktop && (!local || desktopSetupPending())) {
        setDesktopSetup({ step: matching ? 'calendar' : 'folder', first: true, prefill: !!matching });
      }
    }).catch((failure) => { if (active) setProblem(storageErrorMessage(failure, provider)); });
    return () => { active = false; };
  }, [store, provider, folder, initialJournal]);

  if (journal === undefined) return <OpeningCollection problem={problem} />;
  const connected = (next: JournalDocument, saved: DavAccount) => {
    setProblem(''); setAccount(saved); setJournal(next); setShowSetup(false); setSwitching(false);
    setRestoredCollection(undefined);
    void Promise.resolve(onReady?.()).catch((failure) => setProblem(storageErrorMessage(failure, provider)));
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
    openDesktopSetup={isDesktop ? openDesktopSetup : undefined}
    desktopBackupSettings={desktopAdapter?.backup && account ? <BackupSettings key={account.endpoint}
      onActiveCollectionRestored={() => window.dispatchEvent(new Event('plaindo:collection-restored'))} /> : undefined}
    androidBackupSettings={androidBackupAvailable && folder && account ? <AndroidBackupSettings key={account.endpoint}
      collection={account.endpoint} backupBlocker={() => savedCollectionBlocker(store)}
      openRestoredCollection={async (restored) => {
        setJournal(await checkRestoredCollection(store, account));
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
      openWindowsFolder={isDesktop && folder ? async (destination) => {
        const { next, saved } = await replaceWindowsFolder(store, destination, stored);
        connected(next, saved);
      } : undefined}
      switchStorage={onSwitch && (() => onSwitch(current))}
      disconnect={() => { setAccount(null); setProblem(''); }} />
  )} />;
  if (isDesktop) {
    const advance = () => desktopSetup && setDesktopSetup({ ...desktopSetup, step: 'calendar', prefill: true });
    return <>
      <div hidden={!!desktopSetup && desktopSetup.step !== 'confirm'}>{workspace}</div>
      {desktopSetup?.step === 'confirm' && <DesktopSetupReset cancel={closeDesktopSetup}
        start={() => setDesktopSetup({ ...desktopSetup, step: 'folder' })} />}
      {desktopSetup && desktopSetup.step !== 'confirm' && <DesktopSetup step={desktopSetup.step}>
        {desktopSetup.step === 'calendar' ? <DesktopSetupCalendar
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
