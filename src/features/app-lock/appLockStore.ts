// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { windowsDesktop } from '../../platform/windows.ts';
import { appLockChangedEvent, callAppLock, parseAppLockStatus } from './appLockNative.ts';
import type { AppLockAction, AppLockStatus } from './appLockNative.ts';

/**
 * App Lock state for this window. Each PlainDo window (main and Quick Capture) loads its own copy,
 * so every window subscribes and checks the status on its own.
 *
 * - `browser`: web preview without the native runtime. No gate.
 * - `checking`: the first native status is pending. Nothing is mounted yet.
 * - `failed`: the native lock could not be read. The gate stays closed.
 * - `ready`: the native status is known; `status.locked` decides the gate.
 */
export type AppLockState =
  | { phase: 'browser' }
  | { phase: 'checking' }
  | { phase: 'failed'; status?: AppLockStatus }
  | { phase: 'ready'; status: AppLockStatus };

let state: AppLockState = isTauri() ? { phase: 'checking' } : { phase: 'browser' };
const listeners = new Set<() => void>();
let started = false;
let nativeSubscribed = false;
// Changes reported by native events are newer than any reply to a request sent before them.
let eventCount = 0;

function set(next: AppLockState) {
  state = next;
  for (const listener of listeners) listener();
}

function knownStatus() {
  return state.phase === 'ready' || state.phase === 'failed' ? state.status : undefined;
}

function apply(status: AppLockStatus) {
  set({ phase: 'ready', status });
}

function failClosed() {
  set({ phase: 'failed', status: knownStatus() });
}

/** A newer native event supersedes replies to requests already in flight. */
function settle(sentAfter: number, status: AppLockStatus) {
  if (sentAfter === eventCount) apply(status);
}

function fromNativeEvent(detail: unknown) {
  eventCount += 1;
  const status = parseAppLockStatus(detail);
  if (status) apply(status);
  else failClosed();
}

/** Android: commit the gate synchronously, then acknowledge so native can reveal the WebView. */
function onAndroidEvent(event: Event) {
  flushSync(() => fromNativeEvent((event as CustomEvent<unknown>).detail));
  if (event.cancelable) event.preventDefault();
}

async function subscribeNative() {
  if (nativeSubscribed) return;
  // Windows reports session locks and other windows' changes through a Tauri event.
  if (windowsDesktop) await listen<unknown>(appLockChangedEvent, ({ payload }) => {
    const status = parseAppLockStatus(payload);
    eventCount += 1;
    if (!status || status.locked) {
      if (status) apply(status);
      else failClosed();
    }
    void readStatus();
  });
  nativeSubscribed = true;
}

async function readStatus() {
  const sentAfter = eventCount;
  try {
    await subscribeNative();
    settle(sentAfter, await callAppLock('status'));
  } catch {
    if (sentAfter === eventCount) failClosed();
  }
}

/** Call once per window before rendering. Subscribes first, then asks for the current status. */
export function startAppLock() {
  if (started || state.phase === 'browser') return;
  started = true;
  window.addEventListener(appLockChangedEvent, onAndroidEvent);
  void readStatus();
}

/** Retry after a failed status check. The gate stays closed unless native reports it unlocked. */
export function checkAppLockAgain() {
  return readStatus();
}

/**
 * Runs a native App Lock action and applies the returned status.
 * A rejected request leaves the current state as it is, so a failed unlock keeps PlainDo locked.
 */
export async function appLockAction(action: Exclude<AppLockAction, 'status' | 'lock'>, passcode?: string) {
  const sentAfter = eventCount;
  const status = await callAppLock(action, passcode);
  settle(sentAfter, status);
  return status;
}

/** Conceals the interface immediately, then asks native to lock. */
export async function lockNow() {
  const current = knownStatus();
  if (current) apply({ ...current, locked: true });
  const sentAfter = eventCount;
  try {
    settle(sentAfter, await callAppLock('lock'));
  } catch {
    if (sentAfter === eventCount) failClosed();
  }
}

export function isCovered(current: AppLockState) {
  return current.phase === 'checking' || current.phase === 'failed' || (current.phase === 'ready' && current.status.locked);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAppLock() {
  return useSyncExternalStore(subscribe, () => state);
}
