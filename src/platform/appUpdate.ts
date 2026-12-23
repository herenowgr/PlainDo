// SPDX-License-Identifier: MIT
import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useSyncExternalStore } from 'react';
import manifest from '../../package.json' with { type: 'json' };

const installed = manifest.version;

/** `version` is the newer release found by the last completed check. `installed` is the version that ran it. */
type Result = { installed: string; checkedAt: number; version: string | null };
type State = { automatic: boolean; result?: Result };

export const downloadPage = 'https://github.com/herenowgr/PlainDo/releases';
const automaticKey = 'plaindo.updateCheck';
const resultKey = 'plaindo.updateResult';
const day = 24 * 60 * 60 * 1000;
const hour = 60 * 60 * 1000;
const listeners = new Set<() => void>();
let state: State | undefined;
let attemptedAt = -Infinity;

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };

/** A result from another installed version says nothing about this one, so it is ignored after an update. */
export function parseUpdateResult(saved: string | null, current = installed): Result | undefined {
  try {
    const value = JSON.parse(saved ?? 'null') as Partial<Result> | null;
    if (value?.installed === current && Number.isFinite(value.checkedAt) && (value.version === null || typeof value.version === 'string')) return value as Result;
  } catch { /* A damaged entry counts as never checked. */ }
}

const current = () => state ??= { automatic: read(automaticKey) !== 'off', result: parseUpdateResult(read(resultKey)) };
function update(patch: Partial<State>) {
  state = { ...current(), ...patch };
  for (const listener of listeners) listener();
}
const watch = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useAppUpdate = () => useSyncExternalStore(watch, current);

/** The dot on Settings follows the switch: with automatic checks off, PlainDo does not point at a new version. */
export function useNewVersionDot() {
  const { automatic, result } = useAppUpdate();
  return automatic && !!result?.version;
}

export const readAutomaticUpdateCheck = () => current().automatic;

export function saveAutomaticUpdateCheck(automatic: boolean) {
  localStorage.setItem(automaticKey, automatic ? 'on' : 'off');
  attemptedAt = -Infinity;
  update({ automatic });
}

export async function checkAppUpdate(now = Date.now()) {
  const version = await invoke<string | null>('check_app_update');
  const result = { installed, checkedAt: now, version };
  try { localStorage.setItem(resultKey, JSON.stringify(result)); } catch { /* The result still applies until PlainDo closes. */ }
  update({ result });
  return version;
}

/** Due once a day. After a failed attempt, such as without a connection, the next one waits an hour. */
export function automaticCheckDue(now: number, { automatic, result }: State, lastAttempt: number) {
  const elapsed = result ? now - result.checkedAt : Infinity;
  return automatic && now - lastAttempt >= hour && (elapsed >= day || elapsed < 0);
}

export async function checkAutomatically(now = Date.now()) {
  if (!automaticCheckDue(now, current(), attemptedAt)) return;
  attemptedAt = now;
  await checkAppUpdate(now).catch(() => undefined);
}

/** Runs quietly while PlainDo is open. A failed check shows nothing. */
export function useAutomaticUpdateCheck() {
  const { automatic } = useAppUpdate();
  useEffect(() => {
    if (!automatic || !isTauri()) return;
    const check = () => { if (document.visibilityState === 'visible') void checkAutomatically(); };
    // The first check waits until the lists are on screen.
    const start = window.setTimeout(check, 5000);
    const timer = window.setInterval(check, hour);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(start);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [automatic]);
}
