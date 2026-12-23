// SPDX-License-Identifier: MIT
/* Compatibility for the published DAV Core v0.1.4. Use the Core export after the next pin update. */
import { CalDavError } from '../sync/caldav/discovery.ts';

const imfDate = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/u;
const rfc850Date = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/u;
const asctimeDate = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Z][a-z]{2}) ( \d|\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/u;
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const latestDate = 8_640_000_000_000_000;

/** A future Retry-After deadline in Unix milliseconds. Invalid or elapsed advice has no deadline. */
export function parseCalDavRetryAt(value: string | undefined, now = Date.now()): number | undefined {
  if (!Number.isFinite(now)) return;
  const header = value?.trim() ?? '';
  if (/^\d+$/u.test(header)) {
    const deadline = Math.min(now + Number(header) * 1000, latestDate);
    return deadline > now ? deadline : undefined;
  }
  const asctime = asctimeDate.exec(header);
  const parts = imfDate.exec(header) ?? rfc850Date.exec(header) ?? (asctime && [header, asctime[2], asctime[1], asctime[4], asctime[3]]);
  if (!parts) return;
  const [, day, month, year, time] = parts;
  const dayOfMonth = Number(day);
  const monthIndex = months.indexOf(month);
  const [hours, minutes, seconds] = time.split(':').map(Number);
  if (monthIndex === -1 || hours > 23 || minutes > 59 || seconds > 60) return;
  const shortYear = year.length === 2;
  const currentYear = new Date(now).getUTCFullYear();
  const limitYear = currentYear + 50;
  let fullYear = shortYear ? Math.floor(limitYear / 100) * 100 + Number(year) : Number(year);
  if (shortYear && fullYear > limitYear) fullYear -= 100;
  const date = new Date(0);
  date.setUTCFullYear(fullYear, monthIndex, dayOfMonth);
  date.setUTCHours(hours, minutes, Math.min(seconds, 59), 0);
  if (shortYear) {
    // A two-digit year that is over 50 years in the future refers to the previous century.
    const limit = new Date(now);
    limit.setUTCFullYear(limitYear);
    if (date > limit) return;
  }
  if (date.getUTCDate() !== dayOfMonth) return;
  const deadline = date.getTime() + (seconds === 60 ? 1000 : 0);
  return deadline > now ? deadline : undefined;
}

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
