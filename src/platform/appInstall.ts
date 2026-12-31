// SPDX-License-Identifier: MIT
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import manifest from '../../package.json' with { type: 'json' };
import { desktopAdapter } from './windows.ts';
import { openExternalLink } from './androidApp.ts';
import { releasePage } from './appUpdate.ts';

/** `installs` is unknown until PlainDo has asked whether this copy can replace itself. The portable EXE cannot. */
type State = { installs?: boolean; version?: string; step: 'available' | 'downloading' | 'ready' | 'starting'; percent: number; note: string };

const lastVersionKey = 'plaindo.lastVersion';
const failedDownload = 'The update could not be downloaded';
const failedStart = 'The update could not start';
const editingNote = 'Save or close your edit first';
const listeners = new Set<() => void>();
let state: State = { step: 'available', percent: 0, note: '' };

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}
export const watchInstallState = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const installState = () => state;
const reason = (error: unknown) => typeof error === 'string' ? error : '';

export const clearInstallNote = () => set({ note: '' });

/** Saved changes wait in the journal and survive a restart. Text in an open form does not. */
export function editingNow(root: ParentNode = document) {
  return [...root.querySelectorAll('form')].some((form) =>
    !form.matches('.desktop-search-form, .desktop-filter-form') && form.getClientRects().length > 0);
}

export async function downloadUpdate(version: string) {
  set({ step: 'downloading', version, percent: 0, note: '' });
  const progress = new Channel<number>();
  progress.onmessage = (percent) => { if (state.step === 'downloading') set({ percent }); };
  try {
    await invoke('download_update', { version, progress });
    set({ step: 'ready' });
  } catch (error) {
    // Without a package this copy can verify, only the download page is left.
    set(reason(error) === 'manual' ? { step: 'available', installs: false } : { step: 'available', note: failedDownload });
  }
}

export async function installUpdate(editing = editingNow()) {
  if (editing) { set({ note: editingNote }); return; }
  const body = globalThis.window?.__PLAINDO_APPIMAGE__ ? document.body : undefined;
  if (body) body.inert = true;
  set({ step: 'starting', note: '' });
  try {
    // PlainDo closes here. The answer arrives only when the installer did not start.
    await invoke('install_update', { version: state.version });
    set({ step: 'ready' });
  } catch (error) {
    if (reason(error) === 'manual') {
      set({ step: 'available', installs: false, note: '' });
      return;
    }
    set({ step: 'ready', note: reason(error) === 'editing' ? editingNote : failedStart });
  } finally {
    if (body) body.inert = false;
  }
}

/** The version that runs now, once after it replaced another one. The first start of PlainDo has nothing to say. */
export function finishedUpdate(installed = manifest.version) {
  try {
    const last = localStorage.getItem(lastVersionKey);
    if (last !== installed) localStorage.setItem(lastVersionKey, installed);
    return last !== null && last !== installed ? installed : null;
  } catch { return null; }
}

export function checkUpdateInstall(version: string) {
  if (!desktopAdapter?.updates || !isTauri() || state.step !== 'available' || state.version === version) return;
  // A missing package only rules out installation for that release.
  set({ version, installs: undefined, note: '' });
  const apply = (installs: boolean) => { if (state.version === version) set({ installs }); };
  invoke<boolean>('can_install_update').then(apply, () => apply(false));
}

export function openUpdateDownload(version: string) {
  void openExternalLink(releasePage(version)).catch(() => set({ note: 'The download page could not open' }));
}
