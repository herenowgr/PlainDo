// SPDX-License-Identifier: MIT
import { createRoot } from 'react-dom/client';
import { AppLockGate } from '../src/features/app-lock/AppLockGate.tsx';
import { startAppLock } from '../src/features/app-lock/appLockStore.ts';

let rejection;
window.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (command, args) => {
    if (command === 'plugin:event|listen') return 1;
    if (command === 'app_lock_native') {
      if (args.payload.action === 'unlock') throw rejection;
      if (args.payload.action === 'status') return { supported: true, enabled: true, locked: true };
    }
    throw new Error('Unexpected native call');
  },
};

window.fixture = {
  mount: label => {
    window.__TAURI_INTERNALS__.metadata = { currentWindow: { label }, currentWebview: { label } };
    createRoot(document.querySelector('main')).render(<AppLockGate>Workspace</AppLockGate>);
  },
  rejectUnlockWith: value => { rejection = value; },
};
startAppLock();
