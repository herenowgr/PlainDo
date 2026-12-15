// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke, isTauri } from '@tauri-apps/api/core';
import { decodeJournal } from '../repository/localJournal.ts';
import type { CommitResult, JournalDocument, JournalStore } from '../repository/localJournal.ts';

const objectStore = 'collection';
const headKey = 'head';

function openBrowserDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // The old NineLists name stays on purpose: renaming the database would lose the
    // browser preview's saved collection on existing installs.
    const request = indexedDB.open('ninelists-preview', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(objectStore);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

async function browserTransaction<T>(
  mode: IDBTransactionMode, action: (store: IDBObjectStore, result: (value: T) => void, abort: (error: unknown) => void) => void,
): Promise<T> {
  const database = await openBrowserDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(objectStore, mode, { durability: 'strict' });
      let output: T;
      transaction.onabort = () => reject(transaction.error ?? new Error('Collection transaction was interrupted.'));
      transaction.oncomplete = () => resolve(output);
      action(transaction.objectStore(objectStore), (value) => { output = value; }, (error) => {
        reject(error);
        transaction.abort();
      });
    });
  } finally {
    database.close();
  }
}

function readHead(store: IDBObjectStore, onRead: (current: JournalDocument | null) => void, abort: (error: unknown) => void) {
  const request = store.get(headKey);
  request.onsuccess = () => {
    try { onRead(decodeJournal(request.result)); }
    catch (error) { abort(error); }
  };
}

const browserStore: JournalStore = {
  read: () => browserTransaction<JournalDocument | null>('readonly', readHead),
  compareAndWrite: (expected, next) => browserTransaction<CommitResult>('readwrite', (store, result, abort) =>
    readHead(store, (current) => {
      if ((current?.revision ?? null) !== expected) {
        result({ saved: current?.token === next.token, current });
        return;
      }
      decodeJournal(next);
      store.put(next, headKey);
      result({ saved: true, current: next });
    }, abort)),
};

export function nativeJournalStore(scope: 'preview' | 'webdav' | 'local'): JournalStore {
  return {
    read: async () => decodeJournal(await invoke('read_local_journal', { scope })),
    compareAndWrite: async (expected, next) => {
      decodeJournal(next);
      const answer = await invoke<{ saved: boolean; current: unknown }>('commit_local_journal', { scope, expected, next });
      return { saved: answer.saved, current: decodeJournal(answer.current) };
    },
  };
}

export function previewJournalStore(): JournalStore {
  return isTauri() ? nativeJournalStore('preview') : browserStore;
}
