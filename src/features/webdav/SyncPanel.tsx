// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { formatDateTime } from '../../design/timeFormat.ts';
import { calendarCacheStore, withCalendarCache } from '../../platform/calendarCacheStore.ts';
import { calendarEventTransport } from '../../platform/caldav.ts';
import { disconnectDavAccount } from '../../platform/webdav.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { cancelCollectionTransfer, classifyCollectionSyncFailure, dismissNotices, restoreList, runCollectionSync, stageAndSyncConflict } from '../../application/collectionSync.ts';
import type { TransferFailure } from '../../application/collectionSync.ts';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import { folderName, folderStamp, forgetFolder } from '../../platform/localFolder.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { DavError } from '../../sync/webdav/client.ts';
import { recordRemovedElsewhere } from '../../sync/calendarTransfers.ts';
import { connectionProblemKind } from '../../sync/connectionStatus.ts';
import { calendarCollectionKey, canWriteCalendar } from '../../calendar/calendars.ts';
import { isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import { viewsPending } from '../../sync/webdav/customViews.ts';
import { restorableLists } from '../../application/deletedLists.ts';
import { cacheTransferReceipt } from '../../sync/caldav/offline.ts';
import type { CalendarTransfer } from '../../core/models/calendarTransfer.ts';
import { sameTransferAccount } from '../../core/models/calendarTransfer.ts';
import { reviewConflict } from '../../sync/webdav/resolution.ts';
import type { ConflictChoice, ConflictReview } from '../../sync/webdav/resolution.ts';
import { collectionSwitchBlocker, sameAccount } from '../../sync/webdav/openCollection.ts';
import { listNames } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import type { DavAccount } from '../../sync/webdav/types.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { SettingsGroup } from '../settings/SettingsGroup.tsx';
import { isDesktop } from '../../platform/windows.ts';
import { ConflictDialog } from './ConflictDialog.tsx';
import { useBackgroundSync } from '../../platform/backgroundSync.ts';
import { checkTelegram, setTelegramHost } from '../telegram/telegramStore.ts';
import { usePullToRefresh } from './usePullToRefresh.ts';
import { listSyncRequest, shouldRunQueuedPull } from './listPullSync.ts';
import type { ListSyncPhase, ListSyncRequest } from './listPullSync.ts';
import { selectWindowsFolder, transportFor } from '../../application/storageSetup.ts';
import type { Destination } from '../../application/storageSetup.ts';
import { storageErrorMessage } from './storageErrorMessage.ts';
import './webdav.css';

let windowCollectionRestoreActive = false;
let activeDesktopFolderRefreshes = 0;

export function SyncPanel({ provider, journal, surface, list, openCalendarSettings, connected, openingConnection, store, receive, reportUnreadableList, connect, switchCollection, openWindowsFolder, switchStorage, disconnect, initialError, attachments }: {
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
  openWindowsFolder?: (destination: Destination) => Promise<void>;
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
  const [pickedFolder, setPickedFolder] = useState<Destination>();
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
  const syncPhase = useRef<ListSyncPhase>('idle');
  const reconnectPending = useRef(false);
  const [lastRefresh, setLastRefresh] = useState<{ account: DavAccount; at: string }>();
  const run = useRef<(request?: ListSyncRequest) => boolean>(() => false);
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
      const selected = await selectWindowsFolder(store);
      if (selected) setPickedFolder(selected);
      else closeWindowsFolderSelection();
    } catch (failure) {
      returnWindowsFolderFocus.current = true;
      setStorageProblem(storageErrorMessage(failure));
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
      readCache: cache.read, refresh: side.sync.refresh,
      storeReceipt: (url: string, remote: Parameters<typeof cacheTransferReceipt>[2]) => cacheTransferReceipt(cache, url, remote),
      serialize: (task: () => Promise<void>) => withCalendarCache(account, task),
    };
  };
  const syncScope = {
    store, folder, transportFor: () => transportFor(provider, store), calendarSide, receive,
    listRefreshed: (at: string) => {
      setLastRefresh({ account: journal.webdav!.account, at });
      reportUnreadableList(undefined);
    },
  };
  const receiveTelegram = useEffectEvent(receive);
  useEffect(() => {
    if (!connected || !attachments) return;
    let open = true;
    const release = setTelegramHost({ store, files: attachments, receive: (next) => { if (open) receiveTelegram(next); },
      active: () => open && !(isDesktop && folder && windowCollectionRestoreActive) });
    return () => { open = false; release(); };
  }, [attachments, connected, folder, store]);
  run.current = (request = 'automatic') => {
    const desktopFolder = isDesktop && folder;
    if (reviewing.current || desktopFolder && windowCollectionRestoreActive || !connected || needsCredentials) return false;
    if (running.current && syncPhase.current === 'idle') return false;
    const nextPhase = listSyncRequest(syncPhase.current, request);
    if (running.current) {
      if (nextPhase === 'queued' && syncPhase.current !== 'queued') {
        syncPhase.current = nextPhase;
        setManualSync(true);
      }
      return false;
    }
    syncPhase.current = nextPhase;
    reconnectPending.current = false;
    running.current = true;
    if (desktopFolder) activeDesktopFolderRefreshes += 1;
    setBusy(true);
    setManualSync(nextPhase === 'manual');
    setProblem('');
    let signInFailed = false;
    void runCollectionSync({
      ...syncScope, journal, isDesktop, attachments, message: storageErrorMessage, setChecklistProblem, setFilesProblem, setTransferFailures,
      setViewsProblem, setContextsProblem,
      startTelegram: () => {
        if (desktopFolder) activeDesktopFolderRefreshes += 1;
        void checkTelegram().finally(() => { if (desktopFolder) activeDesktopFolderRefreshes -= 1; });
      },
    }).catch((failure) => {
      const result = classifyCollectionSyncFailure(failure, folder, isDesktop);
      if (result.unreadableList) reportUnreadableList(result.unreadableList);
      if (result.needsCredentials) {
        signInFailed = true;
        setNeedsCredentials(true);
      }
      setProblem(result.folderUnavailable
        ? isDesktop ? 'The collection folder is unavailable. Reconnect it to keep saving changes.'
          : 'PlainDo can no longer open the folder. Allow access to it again.'
        : storageErrorMessage(failure));
    }).finally(() => {
      const followUp = shouldRunQueuedPull(syncPhase.current, signInFailed);
      syncPhase.current = 'idle';
      running.current = false;
      if (desktopFolder) activeDesktopFolderRefreshes -= 1;
      if (followUp && run.current('manual')) return;
      setBusy(false);
      setManualSync(false);
    });
    return true;
  };

  useBackgroundSync(connected, () => run.current(), () => running.current);

  const canRefresh = !!surface && connected && !needsCredentials &&
    (!busy || syncPhase.current !== 'idle');
  const { marker, gesture } = usePullToRefresh(canRefresh, surface,
    () => run.current('pull'));

  useEffect(() => {
    if (!isDesktop || !folder || surface !== 'settings') return;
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
      if (running.current || reviewing.current || isDesktop && folder && windowCollectionRestoreActive) reconnectPending.current = true;
      else start();
    };
    start();
    window.addEventListener('focus', start);
    window.addEventListener('online', online);
    if (isDesktop && folder) window.addEventListener('plaindo:collection-restored', online);
    document.addEventListener('visibilitychange', start);
    // See changes from other devices while the app stays open, and retry after a failed sync.
    const timer = window.setInterval(start, 60_000);
    return () => {
      if (syncPhase.current === 'queued') syncPhase.current = 'automatic';
      window.removeEventListener('focus', start);
      window.removeEventListener('online', online);
      if (isDesktop && folder) window.removeEventListener('plaindo:collection-restored', online);
      document.removeEventListener('visibilitychange', start);
      window.clearInterval(timer);
    };
  }, [connected, folder]);

  const folderPath = folder ? journal.webdav?.account.endpoint : undefined;
  useEffect(() => {
    if (!isDesktop || !connected || !folderPath) return;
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
    return cancelCollectionTransfer(syncScope, id, {
      cancelled: () => setTransferFailures((current) => { const next = new Map(current); next.delete(id); return next; }),
      failed: (failure) => setTransferFailures((current) => new Map(current).set(id, { message: storageErrorMessage(failure) })),
      finished: () => { running.current = false; setBusy(false); },
    });
  }

  async function removeCredentials() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await (folder ? forgetFolder() : disconnectDavAccount()); disconnect(); setProblem(''); }
    catch (failure) { setProblem(storageErrorMessage(failure)); }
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
      setProblem(storageErrorMessage(failure));
    } finally { setBusy(false); }
  }

  async function resolve(choice: ConflictChoice) {
    if (running.current || !review) return;
    running.current = true;
    setBusy(true);
    setReviewError('');
    return stageAndSyncConflict(syncScope, review, choice, transferFailures, {
      staged: (next) => {
        receive(next);
        closeReview();
      },
      reportFailures: setTransferFailures,
      failed: (failure, staged) => {
        if (failure instanceof DavError && failure.status === 401) setNeedsCredentials(true);
        if (staged) setProblem(storageErrorMessage(failure));
        else setReviewError(storageErrorMessage(failure));
      },
      finished: () => { running.current = false; setBusy(false); },
    });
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
  const showOfflineDetails = offline && !folder && !busy && !reconnect && !conflict && !filesProblem &&
    !journal.uploads?.some(({ state }) => state === 'collision');
  const status = openingConnection ? 'Opening connection…' : busy ? syncingLabel : !connected ? folder ? 'No folder access' : 'Disconnected' : needsCredentials ? 'Sign-in required' : conflict ? 'Conflict'
    : problem ? offline && !folder ? 'Offline' : folder ? 'Folder unavailable' : 'Sync unavailable'
    : filesProblem ? folder ? 'File not saved' : 'File upload unavailable'
      : viewsProblem ? folder ? 'Views not saved to folder' : 'View sync unavailable'
      : contextsProblem ? folder ? 'Contexts not saved to folder' : 'Context sync unavailable'
      : transferProblem ? 'Calendar transfer needs attention'
      : pendingChecklists.some(({ conflict }) => conflict) ? 'Checklist changes need review'
      : pending || pendingViews || pendingContexts || pendingFiles || pendingDeletions || activeTransfers || pendingChecklists.length ? folder ? 'Waiting to save' : 'Pending sync'
      : folder ? 'Up to date' : 'Synced';
  const homeProblem = reconnect || conflict || problem || initialError || filesProblem || viewsProblem || contextsProblem ||
    transferProblem || (pendingChecklists.length > 0 && checklistProblem) || pendingChecklists.some(({ conflict }) => conflict) || !!notices?.length;
  const homeAlreadyShowsOffline = surface === 'home' && !isDesktop && !folder && status === 'Offline';
  const displayedProblem = (homeAlreadyShowsOffline ? '' : problem) || initialError;
  // Android keeps the storage choice and its sync status in one group of Settings.
  const groupedSettings = surface === 'settings' && !desktopStorage;
  const storageChoice = switchStorage && <>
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
            <button className="text-button" type="button" onClick={() => void switchStorage().catch((failure) => setStorageProblem(storageErrorMessage(failure)))}>
              Continue</button>
          </div>
        </>}
        {storageProblem && <p className="error" role="alert">{storageProblem}</p>}
      </div>;
    })()}
  </>;
  const syncAction = connected && !needsCredentials
        // Hidden but still in the layout: a first touch can start a sync, and the controls below must not move under it.
        ? <button className={isDesktop && folder && surface === 'settings' ? 'text-button desktop-secondary-button' : groupedSettings ? 'text-button section-action' : 'text-button'}
          type="button" disabled={busy} style={busy ? { visibility: 'hidden' } : undefined} onClick={() => run.current('manual')}>{syncLabel}</button>
        : reconnect && <button className="text-button" type="button" onClick={connect}>{reconnectLabel}</button>;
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
          try { await openWindowsFolder(pickedFolder); closeWindowsFolderSelection(); }
          catch (failure) { setStorageProblem(storageErrorMessage(failure)); }
          finally { setPickingFolder(false); }
        }}>{pickedFolder.inspection.missing.length ? 'Create list files' : 'Open folder'}</button>
      </div>
    </div>}
    {desktopStorage && storageProblem && <p className="error" role="alert">{storageProblem}</p>}
    {desktopStorage && <h3>Folder status</h3>}
    <div className="sync-row">
      <span role="status">{groupedSettings && `${folder ? 'Folder' : 'WebDAV'} · `}{status}{pending > 0 && ` · ${pending} pending`}</span>
      {!groupedSettings && syncAction}
    </div>
    {displayedProblem && <p className="error" role="alert">{displayedProblem}</p>}
    {!!notices?.length && <div className={restorable.length ? 'notice notice-choices' : 'notice'}>
      {notices.map((notice) => <p key={notice} role="alert">{notice}</p>)}
      <div className="record-controls">
        {restorable.map((file) => <button key={file} className="text-button" type="button"
          onClick={() => void restoreList(store, receive, file).catch((failure) => setProblem(storageErrorMessage(failure)))}>Restore {listNames[file]}</button>)}
        <button className="text-button" type="button" onClick={() => void dismissNotices(store, receive).catch((failure) => setProblem(storageErrorMessage(failure)))}>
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
        {!isDesktop && <p className="sync-endpoint">{folder ? folderName(account) : account.endpoint}</p>}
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
        {!canStop && <p role="status">Event saved to Calendar. The original list item will be removed on the next successful sync.</p>}
        {inbox ? <p role="status">{reconnect ? <>Reconnect your calendar to finish moving “{item.title}”.</> : reason}</p>
          : <p className="error" role="alert">{item.title} · {reason}</p>}
        <div className={inbox ? 'transfer-inbox-actions' : 'record-controls'}>
          {inbox && reconnect && openCalendarSettings && <button className="text-button" type="button"
            onClick={openCalendarSettings}>Calendar settings</button>}
          {canStop && <button type="button" className={inbox ? 'text-button transfer-inbox-stop' : 'text-button'} disabled={busy}
            onClick={() => void stopTransfer(item.id)}>Stop transfer and keep copies</button>}
        </div>
      </div>;
    })}
    {surface === 'list' && (
      <div className="list-sync">
        <p role="status">{showOfflineDetails ? <>WebDAV offline · {pending} pending
          {lastSync && <><br />Last sync <time dateTime={lastSync}>{formatDateTime(new Date(lastSync))}</time></>}</> : listStatus}</p>
        {reconnect ? <button className="text-button" type="button" onClick={connect}>{reconnectLabel}</button>
          : connected && (conflict ? <button ref={reviewTrigger} className="text-button" type="button" disabled={busy}
            onClick={() => void beginReview()}>Resolve conflict</button> : !busy && (
          <button type="button" className="text-button" data-idle={!listProblem ? '' : undefined}
            onClick={() => run.current('manual')}>{shortSyncLabel}</button>
        ))}
      </div>
    )}
    {surface === 'views' && <div className="list-sync">
      <p role="status">{busy ? '' : reconnect ? `${reconnectLabel} from Home to ${folder ? 'save' : 'sync'} views.`
          : viewsProblem || (problem && (folder ? 'Could not refresh from the folder.' : `Could not sync with ${place}.`))}</p>
      {connected && !needsCredentials && !busy && <button type="button" className="text-button"
        data-idle={!viewsProblem && !problem ? '' : undefined} onClick={() => run.current('manual')}>{shortSyncLabel}</button>}
    </div>}
    {groupedSettings ? <SettingsGroup title="Storage" id="storage-settings" className="storage-settings" action={syncAction}>
      {switchStorage && <p>{folder ? 'Your lists are kept in a folder on this device.' : 'Your lists are kept on a WebDAV server.'}</p>}
      {syncPanel}
      {storageChoice}
    </SettingsGroup> : syncPanel}
    {review && <ConflictDialog review={review} folder={folder} saving={busy} error={reviewError} close={closeReview}
      trigger={reviewTrigger.current} apply={(choice) => void resolve(choice)} />}
    </>
  );
}
