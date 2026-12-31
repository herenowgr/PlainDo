// SPDX-License-Identifier: MIT
import { createRoot } from 'react-dom/client';
import { StorageApp } from '../src/features/webdav/WebDavApp.tsx';
import { DesktopSettingsCategories } from '../src/features/desktop/DesktopSettings.tsx';

import { emptyCollection } from '@plaindo/gtdtxt-core/models/collection';
import { openDavJournal } from '../src/sync/webdav/openCollection.ts';

const calls = [];
const callbacks = [];
const events = new Map();
const account = { endpoint: '/collection', username: '' };
let journal;
if (sessionStorage.getItem('connected')) {
  const lists = { ...emptyCollection(), 'inbox.txt': 'Test attachment file:files/test.txt\n' };
  const files = Object.fromEntries(Object.entries(lists).map(([file, text]) => [file, { text, etag: '"1"' }]));
  await openDavJournal({ compareAndWrite: async (_, next) => {
    journal = next;
    return { current: next, saved: true };
  } }, account, files);
}
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  transformCallback: callback => callbacks.push(callback) - 1,
  invoke: async (command, args) => {
    calls.push([command, args?.payload?.action ?? args?.scope ?? args?.version]);
    if (command === 'app_lock_native') return { supported: import.meta.env.TAURI_ENV_PLATFORM === 'windows', enabled: false, locked: false };
    if (command === 'plugin:event|listen') {
      events.set(args.event, callbacks[args.handler]);
      return args.handler;
    }
    if (command === 'read_local_journal') return args.scope === 'local' ? journal ?? null : null;
    if (command.endsWith('_folder_native') && args.payload.action === 'folder_account' && journal) return account;
    if (import.meta.env.TAURI_ENV_PLATFORM === 'linux') {
      if (command === 'linux_folder_native') return {};
      if (command === 'can_install_update') return true;
      if (command === 'check_app_update') return window.fixture.version ?? '9.0.0';
      if (command === 'download_update' && window.fixture.retired === args.version) throw 'manual';
      if (command === 'download_update' || command === 'install_update') return;
      if (command === 'capture_shortcut_status') return { label: null, unavailable: false, supported: false };
      if (command === 'open_quick_capture') return;
    }
    if (command === 'caldav_native') return { accounts: [] };
    if (command === 'windows_backup_native' && args.payload.action === 'status') return { daily: false };
    if (command === 'fixture_folder_native' || command === 'windows_folder_native') return {};
    throw new Error('Unsupported command');
  },
};
window.fixture = { calls, events };
if (import.meta.env.TAURI_ENV_PLATFORM !== 'android') {
  document.body.appendChild(document.createElement('div')).id = 'root';
  await import('../src/main.tsx');
  const { checkUpdateInstall } = await import('../src/platform/appInstall.ts');
  window.fixture.recheck = async () => (await import('../src/platform/appUpdate.ts')).checkAppUpdate();
  if (!window.__PLAINDO_APPIMAGE__) checkUpdateInstall('9.0.0');
}
createRoot(document.querySelector('main')).render(<>
  {import.meta.env.TAURI_ENV_PLATFORM === 'android' && <StorageApp />}
  <DesktopSettingsCategories active="Storage" open={() => {}} />
</>);
