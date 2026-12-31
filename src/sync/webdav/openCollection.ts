// SPDX-License-Identifier: MIT
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { collectionFiles } from '../../core/models/document.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import type { DavAccount, DavState, RemoteCollection } from './types.ts';

export type ConnectedJournal = JournalDocument & { webdav: DavState };

export function connected(journal: JournalDocument | null): ConnectedJournal {
  if (!journal?.webdav) throw new Error('The saved WebDAV collection could not be opened.');
  return { ...journal, webdav: journal.webdav };
}

export function contents(files: RemoteCollection): Collection {
  return Object.fromEntries(collectionFiles.map((file) => [file, files[file].text])) as Collection;
}

export function sameAccount(a: DavAccount, b: DavAccount): boolean {
  return a.endpoint === b.endpoint && a.username === b.username;
}

// Replacing the journal would discard pending work and recovery copies.
export function collectionSwitchBlocker(journal: JournalDocument | null): string | undefined {
  if (!journal) return;
  if (journal.pending.length) return 'Sync the changes saved on this device first.';
  const webdav = journal.webdav;
  if (webdav?.conflict || webdav?.resolution || webdav?.plan || webdav?.parked?.length) return 'Resolve the sync conflict first.';
  if (webdav?.deletedLists?.length) return 'Restore or dismiss the deleted list first.';
  if (journal.calendarTransfers?.length) return 'Finish or stop the calendar transfers first.';
  if (journal.checklistChecks?.length) return 'Sync the checklist changes first.';
  if (journal.weeklyReviewRequest) return 'Open or cancel the pending Weekly Review first.';
  if (journal.uploads?.length) return 'Wait until the files waiting to upload are saved first.';
  if (journal.telegram?.items.length) return 'Wait until the Telegram messages on this device are saved first.';
  if (journal.attachmentDeletions?.length) return 'Wait until the pending file deletions finish.';
  if (journal.contexts?.pending.length || journal.contexts?.removed?.length ||
    journal.contexts?.catalogRemoved?.length) return 'Sync the context changes first.';
  if (journal.views && JSON.stringify(journal.views.base) !== JSON.stringify(journal.views.items)) return 'Sync the saved views first.';
}

export async function openDavJournal(store: JournalStore, account: DavAccount, files: RemoteCollection, replace = false,
  settings?: Pick<JournalDocument, 'views' | 'contexts'>) {
  const current = replace ? await store.read() : null;
  if (replace) {
    const blocker = collectionSwitchBlocker(current);
    if (blocker) throw new Error(blocker);
  }
  const iconScope = ({ endpoint, username }: DavAccount) => JSON.stringify([endpoint, username]);
  const inactiveContextIcons = new Map(Object.entries(current?.inactiveContextIcons ?? {}));
  if (current?.webdav && current.contextIcons) {
    inactiveContextIcons.set(iconScope(current.webdav.account), current.contextIcons);
  }
  const key = iconScope(account);
  const contextIcons = inactiveContextIcons.get(key);
  inactiveContextIcons.delete(key);
  const seed: ConnectedJournal = {
    ...settings,
    format: 1, revision: current ? current.revision + 1 : 0, token: crypto.randomUUID(), pending: [],
    snapshot: { collection: contents(files), undo: null }, webdav: { account, files, lastSync: new Date().toISOString() },
    ...(contextIcons && { contextIcons }),
    ...(inactiveContextIcons.size && { inactiveContextIcons: Object.fromEntries(inactiveContextIcons) }),
  };
  const result = await store.compareAndWrite(current?.revision ?? null, seed);
  if (replace && !result.saved) throw new Error('The collection on this device changed. Try again.');
  const journal = connected(result.current);
  if (!sameAccount(journal.webdav.account, account)) throw new Error('Connect to the collection already saved on this device.');
  return journal;
}
