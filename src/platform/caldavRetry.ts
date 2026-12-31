// SPDX-License-Identifier: MIT
import { parseCalDavRetryAt } from '@plaindo/dav-core';
import { CalDavError } from '../sync/caldav/discovery.ts';

const latestDate = 8_640_000_000_000_000;
const deadlines = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
const activeRequests = new Map<string, { count: number }>();
const storageKey = (id: string) => 'plaindo.caldav.retry.' + id;
const maxTimerDelay = 2_147_483_647;
export const calDavRetryMessage = 'CalDAV asked to wait before syncing again. Your saved events and changes are kept.';

export function clearCalDavRetry(id: string) {
  deadlines.delete(id);
  activeRequests.delete(id);
  try { globalThis.localStorage?.removeItem(storageKey(id)); } catch { /* Continue without durable preferences. */ }
  listeners.get(id)?.forEach((notify) => notify());
}

export function calDavRetryDeadline(id: string): number | undefined {
  let deadline = deadlines.get(id);
  if (deadline === undefined) {
    try { deadline = Number(globalThis.localStorage?.getItem(storageKey(id))) || undefined; } catch { /* Use session state. */ }
  }
  if (deadline === undefined) return;
  if (Number.isSafeInteger(deadline) && deadline > Date.now() && deadline <= latestDate) return deadline;
  deadlines.delete(id);
  try { globalThis.localStorage?.removeItem(storageKey(id)); } catch { /* Use session state. */ }
}

export async function withCalDavRetry<T extends { status: number; retryAfter?: string }>(id: string | undefined, request: () => Promise<T>): Promise<T> {
  if (!id) return request();
  if (calDavRetryDeadline(id) !== undefined) throw new CalDavError(calDavRetryMessage, 429);
  const active = activeRequests.get(id) ?? { count: 0 };
  active.count++;
  activeRequests.set(id, active);
  try {
    const response = await request();
    if (response.status === 429 || response.status === 503) {
      const deadline = parseCalDavRetryAt(response.retryAfter);
      if (deadline !== undefined) {
        const current = calDavRetryDeadline(id);
        if (activeRequests.get(id) === active && (current === undefined || deadline > current)) {
          deadlines.set(id, deadline);
          try { globalThis.localStorage?.setItem(storageKey(id), String(deadline)); } catch { /* Keep the session deadline. */ }
          listeners.get(id)?.forEach((notify) => notify());
        }
        throw new CalDavError(calDavRetryMessage, response.status);
      }
    }
    return response;
  } finally {
    active.count--;
    if (active.count === 0 && activeRequests.get(id) === active) activeRequests.delete(id);
  }
}

export function watchCalDavRetry(id: string, resume: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    const deadline = calDavRetryDeadline(id);
    if (deadline === undefined) return;
    timer = setTimeout(() => {
      if (calDavRetryDeadline(id) !== undefined) schedule();
      else resume();
    }, Math.min(maxTimerDelay, Math.max(0, deadline - Date.now())));
  };
  const subscribers = listeners.get(id) ?? new Set();
  subscribers.add(schedule);
  listeners.set(id, subscribers);
  schedule();
  return () => {
    clearTimeout(timer);
    subscribers.delete(schedule);
    if (!subscribers.size) listeners.delete(id);
  };
}
