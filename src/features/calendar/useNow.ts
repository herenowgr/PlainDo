// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';

export const deviceTimeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

const listeners = new Set<() => void>();
const minute = 60_000;
let timer: number | undefined;
let snapshot: ReturnType<typeof readClock> | undefined;

function readClock() {
  return { now: new Date(), zone: deviceTimeZone() };
}

function tick() {
  window.clearTimeout(timer);
  if (document.hidden) return;
  snapshot = readClock();
  timer = window.setTimeout(tick, minute - snapshot.now.getTime() % minute);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    document.addEventListener('visibilitychange', tick);
    tick();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener('visibilitychange', tick);
      window.clearTimeout(timer);
      snapshot = undefined;
    }
  };
}

const current = () => snapshot ??= readClock();

/** The current time, renewed every minute and when PlainDo returns to the screen. */
export function useNow() {
  return useSyncExternalStore(subscribe, () => current().now);
}

/** The device's time zone, checked every minute and when PlainDo returns to the screen. */
export function useTimeZone() {
  return useSyncExternalStore(subscribe, () => current().zone);
}
