// SPDX-License-Identifier: MIT
/// <reference types="vite/client" />

import '@fontsource-variable/inter';
import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { loadAppearance } from './design/appearance.ts';
import { desktopAdapter, isDesktop, isWindows } from './platform/windows.ts';
import { AppLockGate } from './features/app-lock/AppLockGate.tsx';
import { startAppLock } from './features/app-lock/appLockStore.ts';
import { OpeningCollection } from './features/webdav/OpeningCollection.tsx';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Missing application root');
}

const app = createRoot(root);
const desktopWindow = desktopAdapter?.capture && isTauri() ? getCurrentWebviewWindow().label : undefined;
if (isWindows && desktopWindow === 'main') {
  // The empty App Lock privacy cover is not a contentful paint.
  const paint = new PerformanceObserver((entries) => {
    if (!entries.getEntriesByName('first-contentful-paint').length) return;
    paint.disconnect();
    void emit('plaindo-main-painted').catch(() => undefined);
  });
  paint.observe({ type: 'paint', buffered: true });
}
loadAppearance();
// Android enlarges letters for the system font size but keeps every em, so icons need the factor (DS-ICON-01).
root.style.fontSize = '100px';
document.documentElement.style.setProperty('--text-zoom', String(parseFloat(getComputedStyle(root).fontSize) / 100));
root.style.fontSize = '';

if (desktopWindow === 'quick-capture-receipt') {
  void import('./features/desktop/QuickCapture.tsx').then(({ CaptureReceipt }) => {
    app.render(<CaptureReceipt />);
  });
} else {
  // App Lock subscribes to native changes and reads its status before any interface mounts.
  startAppLock();
  // BF-13: web and mail links open in the system browser, so the app keeps its screen.
  if (isTauri()) {
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || !/^(https?|mailto):/iu.test(link.href)) return;
      event.preventDefault();
      void import('./platform/androidApp.ts').then(({ openExternalLink }) => openExternalLink(link.href)).catch(() => undefined);
    });
  }
  const render = (content: ReactNode, onCancel?: () => void) =>
    app.render(<StrictMode><AppLockGate onCancel={onCancel}>{content}</AppLockGate></StrictMode>);
  // Show the gate while the interface code loads.
  render(null);

  if (desktopWindow === 'quick-capture') {
    // Cancelling the unlock closes Quick Capture without saving; PlainDo stays locked.
    const cancel = () => void invoke<void>('close_quick_capture').catch(() => undefined);
    void import('./features/desktop/QuickCapture.tsx').then(({ QuickCapture }) => {
      render(<QuickCapture />, cancel);
    });
  } else if (import.meta.env.DEV && (!isDesktop || !isTauri() && !!desktopAdapter) ||
    !isDesktop && import.meta.env.MODE === 'android-preview') {
    void import('./features/inbox/PreviewApp.tsx').then(({ PreviewApp }) => {
      render(<PreviewApp />);
    });
  } else {
    void import('./features/webdav/WebDavApp.tsx').then(
      ({ StorageApp }) => render(<StorageApp />),
      () => render(<OpeningCollection problem="PlainDo could not load." />),
    );
  }
}
