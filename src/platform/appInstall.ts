// SPDX-License-Identifier: MIT
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useSyncExternalStore } from 'react';
import manifest from '../../package.json' with { type: 'json' };
import { openExternalLink } from './androidApp.ts';
import { downloadPage, useAppUpdate } from './appUpdate.ts';

/** `installs` is unknown until PlainDo has asked whether this copy can replace itself. The portable EXE cannot. */
type State = { installs?: boolean; step: 'available' | 'downloading' | 'ready' | 'starting'; percent: number; note: string };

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
const watch = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const current = () => state;
export const installState = current;
const reason = (error: unknown) => typeof error === 'string' ? error : '';

export const clearInstallNote = () => set({ note: '' });

/** Saved changes wait in the journal and survive a restart. Text in an open form does not. */
export function editingNow(root: ParentNode = document) {
  return [...root.querySelectorAll('form')].some((form) =>
    !form.matches('.desktop-search-form, .desktop-calendar-default, .desktop-filter-form') && form.getClientRects().length > 0);
}

export async function downloadUpdate(version: string) {
  set({ step: 'downloading', percent: 0, note: '' });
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
  set({ step: 'starting', note: '' });
  try {
    // PlainDo closes here. The answer arrives only when the installer did not start.
    await invoke('install_update');
    set({ step: 'ready' });
  } catch (error) {
    set({ step: 'ready', note: reason(error) === 'editing' ? editingNote : failedStart });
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

/** What the toolbar shows about a new version, or null. */
export function useUpdateButton() {
  const { automatic, result } = useAppUpdate();
  const { installs, step, percent, note } = useSyncExternalStore(watch, current);
  const version = automatic || step !== 'available' ? result?.version : undefined;
  useEffect(() => {
    if (!version || state.installs !== undefined || !isTauri()) return;
    invoke<boolean>('can_install_update').then((installs) => set({ installs }), () => set({ installs: false }));
  }, [version]);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(clearInstallNote, 8000);
    return () => window.clearTimeout(timer);
  }, [note]);
  if (!version || installs === undefined) return null;
  if (!installs) return { version, note, label: 'Download', external: true,
    run: () => { void openExternalLink(downloadPage).catch(() => set({ note: 'The download page could not open' })); } };
  if (step === 'downloading') return { version, note, label: `Downloading ${percent}%` };
  if (step === 'starting') return { version, note, label: 'Restarting…' };
  return step === 'ready' ? { version, note, label: 'Restart to update', run: () => void installUpdate() }
    : { version, note, label: 'Update', run: () => void downloadUpdate(version) };
}
