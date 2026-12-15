// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
/// <reference types="vite/client" />

import '@fontsource-variable/inter';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { loadAppearance } from './design/appearance.ts';
import { windowsDesktop } from './platform/windows.ts';

loadAppearance();

// BF-13: web and mail links open in the system browser, so the app keeps its screen.
if (isTauri()) {
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!link || !/^(https?|mailto):/iu.test(link.href)) return;
    event.preventDefault();
    void import('./platform/androidApp.ts').then(({ openExternalLink }) => openExternalLink(link.href)).catch(() => undefined);
  });
}

const root = document.getElementById('root');

if (!root) {
  throw new Error('Missing application root');
}

const app = createRoot(root);

if (windowsDesktop && isTauri() && getCurrentWebviewWindow().label === 'quick-capture') {
  void import('./features/desktop/QuickCapture.tsx').then(({ QuickCapture }) => {
    app.render(<StrictMode><QuickCapture /></StrictMode>);
  });
} else if (import.meta.env.DEV && !(isTauri() && windowsDesktop) || import.meta.env.MODE === 'android-preview') {
  void import('./features/inbox/PreviewApp.tsx').then(({ PreviewApp }) => {
    app.render(<StrictMode><PreviewApp /></StrictMode>);
  });
} else {
  void import('./features/webdav/WebDavApp.tsx').then(({ StorageApp }) => {
    app.render(<StrictMode><StorageApp /></StrictMode>);
  });
}
