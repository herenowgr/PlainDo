import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { collectionFiles } from '../src/core/models/document.ts';
import { startAppLock } from '../src/features/app-lock/appLockStore.ts';
import { AppLockGate } from '../src/features/app-lock/AppLockGate.tsx';
import { QuickCapture } from '../src/features/desktop/QuickCapture.tsx';
import { nativeJournalStore } from '../src/platform/journalStore.ts';
import { folderTransport } from '../src/platform/localFolder.ts';
import { advanceJournal, journalChange } from '../src/repository/localJournal.ts';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';
import { syncCollection } from '../src/sync/webdav/sync.ts';

const account = { endpoint: 'file:///C:/InventedCollection/', username: '' };
const store = nativeJournalStore('local');

async function start(fault, restored) {
  let journal = restored ?? null;
  let locked = fault === 'locked';
  let version = 0;
  let root;
  let pendingFault = fault;
  let listWrites = 0;
  let fileWrites = 0;
  let rawRecording;
  const closes = [];
  const recordings = new Map();
  const staged = new Map();
  const audio = new Map();
  const lists = Object.fromEntries(collectionFiles.map(file => [file, { text: '', etag: '"0"' }]));
  function inject(name) {
    if (pendingFault !== name) return false;
    pendingFault = undefined;
    return true;
  }
  window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async (command, args = {}) => {
    const { payload = {}, expected, next, saved } = args;
    const { action, method, file, path, id, name, position, data, recovering } = payload;
    switch (command) {
      case 'plugin:event|listen': return 1;
      case 'app_lock_native':
        if (action === 'unlock') locked = false;
        return { supported: true, enabled: fault === 'locked', locked };
      case 'read_local_journal':
        if (inject('journal unavailable')) throw Error('Journal temporarily unavailable');
        return structuredClone(journal);
      case 'commit_local_journal':
        if (journal && next.pending.length > journal.pending.length) {
          if (inject('journal changed')) journal = advanceJournal(journal, {});
          if (inject('echo draft')) throw Error(next.snapshot.collection['inbox.txt']);
          if (inject('failed save')) throw Error('Journal write failed');
        }
        if ((journal?.revision ?? null) !== expected) return { saved: false, current: structuredClone(journal) };
        const capture = journal && next.pending.length > journal.pending.length;
        journal = structuredClone(next);
        if (capture && inject('lost journal answer')) throw Error('Journal answer lost');
        return { saved: true, current: structuredClone(journal) };
      case 'close_quick_capture': closes.push(saved); return;
      case 'fit_quick_capture': return;
      case 'voice_recorder_native':
        if (action === 'write') {
          const chunk = Uint8Array.from(atob(data), byte => byte.charCodeAt(0));
          const previous = recordings.get(name) ?? [];
          const bytes = new Uint8Array(Math.max(previous.length, position + chunk.length));
          bytes.set(previous);
          bytes.set(chunk, position);
          recordings.set(name, bytes);
          return;
        }
        if (action === 'stage') {
          rawRecording = recordings.get(name);
          staged.set(name.split('_')[1], rawRecording);
          return { tail: btoa(String.fromCharCode(...rawRecording.slice(-4096))) };
        }
        if (action === 'discard') { recordings.delete(name); return; }
        break;
      case 'windows_folder_native':
        if (action === 'folder_preflight') return;
        if (action === 'attachment_exists') return { exists: audio.has(path) };
        if (action === 'attachment_discard') { staged.delete(id); return; }
        if (action === 'attachment_upload') {
          if (audio.has(path)) return { result: recovering && audio.get(path) === staged.get(id) ? 'saved' : 'collision' };
          if (!staged.has(id)) throw Error('Recording is missing');
          audio.set(path, staged.get(id));
          fileWrites++;
          if (inject('lost upload answer')) throw Error('Upload answer lost');
          return { result: 'saved' };
        }
        if (action !== 'folder_request') break;
        if (method === 'PROPFIND') return { status: 207, collection: true };
        if (method === 'GET') {
          if (!lists[file]) return { status: 404 };
          return payload.etag === lists[file].etag ? { status: 304 } : { status: 200, ...lists[file] };
        }
        if (method === 'PUT') {
          if (payload.create ? lists[file] : payload.etag !== lists[file]?.etag) return { status: 412 };
          if (file === 'inbox.txt' && (pendingFault === 'offline' || inject('Inbox write failed'))) return { status: 500 };
          const etag = '"' + ++version + '"';
          lists[file] = { etag, text: payload.body };
          if (file === 'inbox.txt') {
            listWrites++;
            if (inject('lost Inbox answer')) throw Error('Inbox answer lost');
          }
          return { status: 204, etag };
        }
        break;
    }
    throw Error('Unexpected native call ' + command + ' ' + action + ' ' + method);
  } };
  startAppLock();
  if (!restored) await openDavJournal(store, account, lists);
  const open = () => {
    root = createRoot(document.querySelector('main'));
    flushSync(() => root.render(<AppLockGate><QuickCapture /></AppLockGate>));
  };
  open();
  Object.assign(window.fixture, {
    journal: () => journal,
    completeRemotely: () => {
      lists['inbox.txt'] = { etag: '"' + ++version + '"', text: 'x 2026-12-27 ' + lists['inbox.txt'].text };
    },
    moveInbox: async () => {
      const current = await store.read();
      const collection = { ...current.snapshot.collection, 'inbox.txt': '', 'todo.txt': current.snapshot.collection['inbox.txt'] };
      const next = journalChange(current, { ...current.snapshot, collection }, 'edit');
      if (!(await store.compareAndWrite(current.revision, next)).saved) throw Error('Could not move the item');
    },
    reopen: () => { flushSync(() => root.unmount()); open(); },
    reconnect: () => { pendingFault = undefined; return window.fixture.sync(); },
    sync: () => syncCollection(store, folderTransport(undefined, account)),
    editOtherList: async () => {
      const current = await store.read();
      const collection = { ...current.snapshot.collection, 'todo.txt': 'Pack a telescope\n' };
      const next = journalChange(current, { ...current.snapshot, collection }, 'edit');
      if (!(await store.compareAndWrite(current.revision, next)).saved) throw Error('Could not edit the other list');
    },
    state: () => ({
      closes, listWrites, fileWrites, pendingFault, pending: journal.pending.length, uploads: journal.uploads?.length ?? 0,
      local: journal.snapshot.collection['inbox.txt'], inbox: lists['inbox.txt'].text, todo: lists['todo.txt'].text,
      audio: [...audio].map(([path, bytes]) => ({ path, bytes: bytes.length, unchanged: bytes === rawRecording })),
      drafts: recordings.size,
    }),
  });
}
window.fixture = { start };
