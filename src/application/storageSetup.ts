// SPDX-License-Identifier: MIT
import { folderName, folderTransport, pickFolder, saveFolder } from '../platform/localFolder.ts';
import { readStorageMode, writeStorageMode } from '../platform/storageMode.ts';
import { davTransport, saveDavAccount } from '../platform/webdav.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';
import { initializeCollection, inspectCollection, requireSuccess } from '../sync/webdav/client.ts';
import { collectionSwitchBlocker, openDavJournal, sameAccount } from '../sync/webdav/openCollection.ts';
import type { DavAccount, DavTransport } from '../sync/webdav/types.ts';
import { copiedSettings, copyCollection, copyOf, destinationPlan } from './storageSwitch.ts';
import type { CollectionCopy, StorageProvider } from './storageSwitch.ts';

const plainAccount = ({ endpoint, username }: DavAccount): DavAccount => ({ endpoint, username });

export type Destination = Awaited<ReturnType<typeof inspectDestination>>;

export async function inspectDestination(account: DavAccount, transport: DavTransport, source: CollectionCopy | undefined,
  options?: Parameters<typeof inspectCollection>[1]) {
  const inspection = await inspectCollection(transport, options);
  return { account, inspection, plan: destinationPlan(inspection, source) };
}

export async function openDestination(store: JournalStore, transport: DavTransport, { account, inspection, plan }: Destination,
  source: CollectionCopy | undefined, replace: boolean) {
  const files = plan === 'copy' ? await copyCollection(transport, inspection, source!) : await initializeCollection(transport, inspection, true);
  const settings = plan === 'copy' ? copiedSettings(source!) : undefined;
  return openDavJournal(store, plainAccount(account), files, replace, settings);
}

export async function saveSetupAccess(next: JournalDocument, previous: JournalDocument | null, save: () => Promise<DavAccount>,
  onStored: (journal: JournalDocument) => void) {
  try { return plainAccount(await save()); }
  catch (failure) {
    // The new lists need to stay visible if their connection could not be saved.
    if (next !== previous) onStored(next);
    throw failure;
  }
}

export async function connectFolder(store: JournalStore, account: DavAccount, journal: JournalDocument | null,
  destination: Destination | undefined, source: CollectionCopy | undefined, replace: boolean, onStored: (journal: JournalDocument) => void) {
  const next = destination ? await openDestination(store, folderTransport(account.endpoint), destination, source, replace) : journal!;
  const saved = await saveSetupAccess(next, journal, () => saveFolder(account.endpoint), onStored);
  return { next, saved };
}

export async function connectDav(store: JournalStore, journal: JournalDocument | null, destination: Destination | undefined,
  source: CollectionCopy | undefined, replace: boolean, onStored: (journal: JournalDocument) => void) {
  const next = journal ?? await openDestination(store, davTransport(true, destination!.account), destination!, source, replace);
  const saved = await saveSetupAccess(next, journal, saveDavAccount, onStored);
  return { next, saved };
}

export function matchingAccess(expected: DavAccount | null | undefined, saved: DavAccount | null) {
  return expected && saved && sameAccount(expected, saved) ? saved : null;
}

export async function verifyDavReconnect(journal: JournalDocument, account: DavAccount, transport: DavTransport) {
  if (journal.webdav && !sameAccount(account, journal.webdav.account)) throw new Error('Connect to the collection already saved on this device.');
  const response = await transport({ method: 'PROPFIND' });
  requireSuccess(response);
  if (response.status !== 207 || !response.collection) throw new Error('The selected URL is not a WebDAV collection.');
}

export function verifyFolderReconnect(existing: DavAccount, picked: DavAccount) {
  if (!sameAccount(existing, picked)) throw new Error(`Choose the same folder as before: ${folderName(existing)}.`);
}

export async function savedCollectionBlocker(store: JournalStore) {
  return collectionSwitchBlocker(await store.read());
}

export async function checkCollectionSwitch(store: JournalStore) {
  const blocker = await savedCollectionBlocker(store);
  if (blocker) throw new Error(blocker);
}

export async function checkRestoredCollection(store: JournalStore, account: DavAccount) {
  const current = await store.read();
  if (!current?.webdav || !sameAccount(current.webdav.account, account)) {
    throw new Error('The stored collection changed. Return to your lists and try again.');
  }
  const blocker = collectionSwitchBlocker(current);
  if (blocker) throw new Error(blocker);
  return current;
}

export async function selectWindowsFolder(store: JournalStore) {
  await checkCollectionSwitch(store);
  const selected = await pickFolder();
  return selected ? inspectDestination(selected, folderTransport(selected.endpoint), undefined) : null;
}

export async function replaceWindowsFolder(store: JournalStore, destination: Destination, onStored: (journal: JournalDocument) => void) {
  await checkCollectionSwitch(store);
  return connectFolder(store, destination.account, null, destination, undefined, true, onStored);
}

export async function transportFor(provider: StorageProvider, store: JournalStore) {
  const account = (await store.read())?.webdav?.account;
  if (!account) throw new Error('The saved collection could not be opened.');
  return provider === 'folder' ? folderTransport(undefined, account) : davTransport(false, account);
}

export async function readInitialStorage(webdavStore: JournalStore) {
  const [mode, webdav] = await Promise.all([readStorageMode(), webdavStore.read()]);
  // Installs from before the storage choice already use WebDAV.
  const current = mode ?? (webdav ? 'webdav' : null);
  return { mode: current, legacy: !mode, initialWebDav: current === 'webdav' ? webdav : undefined };
}

export async function switchSavedStorage(mode: StorageProvider, stores: Record<StorageProvider, JournalStore>, journal: JournalDocument) {
  const provider: StorageProvider = mode === 'folder' ? 'webdav' : 'folder';
  // A device that used this storage before keeps the lists it already has there.
  if (await stores[provider].read()) {
    await writeStorageMode(provider);
    return { mode: provider };
  }
  return { mode, setup: { provider, source: copyOf(journal) } };
}

const pendingKey = 'plaindo-windows-first-setup';

export function desktopSetupPending() {
  try { return localStorage.getItem(pendingKey) === 'pending'; }
  catch { return false; }
}

export function setDesktopSetupPending(pending: boolean) {
  try {
    if (pending) localStorage.setItem(pendingKey, 'pending');
    else localStorage.removeItem(pendingKey);
  } catch { /* The active setup can still finish if preferences are unavailable. */ }
}
