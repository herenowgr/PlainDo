// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';
import { localDate, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { indexIdentities, metadataValues } from '../core/rules/relationships.ts';

/** "Remind me" on a task. It lives only on this device, never in the lists or a calendar. `at` is a local date and time. */
export type TaskReminder = { key: string; collection: string; at: string; file?: LocatedRecord['file']; line: string; title: string; id?: string;
  /** The task is moving to a calendar, so its line will go without a word. */
  moving?: true };
type Saved = { items: TaskReminder[]; /** Taken away by the last change here. Undo brings them back. */ dropped: TaskReminder[] };

const taskFiles = new Set(['inbox.txt', 'todo.txt', 'waitingfor.txt', 'somedaymaybe.txt', 'ticklers.txt']);
/** A reminder that is over stays this long, so a phone that was off can still show it. */
const keptDays = 7;

const isOpen = (row: LocatedRecord) => row.file !== 'done.txt' && row.record.status === 'open';
const recordId = (row: LocatedRecord) => metadataValues(row, 'id')[0];
const sameTitle = (reminder: TaskReminder, row: LocatedRecord) => row.record.description === reminder.title;

export const canRemind = (row: LocatedRecord) => taskFiles.has(row.file) && isOpen(row) && !!row.record.description;

function moved(reminder: TaskReminder, row: LocatedRecord): TaskReminder {
  const next = { ...reminder, file: row.file, line: row.raw, title: row.record.description || row.raw };
  const id = recordId(row);
  if (id) next.id = id; else delete next.id;
  return next;
}

export function matchesReminder(reminder: TaskReminder, row: LocatedRecord) {
  return row.raw === reminder.line && (!reminder.file || row.file === reminder.file);
}

/** Lines of `rows` that `others` does not have, counting repeated lines. */
function added(rows: readonly LocatedRecord[], others: readonly LocatedRecord[]) {
  const left = new Map<string, number>();
  for (const row of others) {
    const key = row.file + ':' + row.raw;
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return rows.filter((row) => {
    const raw = row.file + ':' + row.raw;
    const count = left.get(raw) ?? 0;
    if (count) left.set(raw, count - 1);
    return !count;
  });
}

/** After a change made in PlainDo: the reminder follows an edited or moved task, and goes with a closed or deleted one. */
export function followChange(reminder: TaskReminder, before: readonly LocatedRecord[], after: readonly LocatedRecord[],
  identities?: ReturnType<typeof indexIdentities>) {
  if (reminder.id) {
    const next = findTask(reminder, after, identities);
    return typeof next === 'string' ? undefined : next;
  }
  const exact = after.filter((row) => matchesReminder(reminder, row) && isOpen(row));
  if (exact.length) {
    if (!reminder.file && exact.length > 1) {
      const original = before.filter((row) => matchesReminder(reminder, row) && isOpen(row));
      if (original.length === 1) return moved(reminder, original[0]);
    }
    return reminder;
  }
  const fresh = added(after, before);
  // The next occurrence of a repeating task is a new task without a reminder.
  if (fresh.some((row) => !isOpen(row) && sameTitle(reminder, row))) return;
  const open = fresh.filter(isOpen);
  const same = open.filter((row) => sameTitle(reminder, row));
  const [next] = same.length ? same : open.length === 1 ? open : [];
  return next && moved(reminder, next);
}

/** After a change from outside: only a task that is certainly the same keeps its reminder. */
export function findTask(reminder: TaskReminder, rows: readonly LocatedRecord[],
  identities?: ReturnType<typeof indexIdentities>): TaskReminder | 'closed' | 'lost' {
  if (reminder.id) {
    const row = (identities ?? indexIdentities(rows)).resolve(reminder.id);
    if (!row) return 'lost';
    if (!canRemind(row)) return 'closed';
    return matchesReminder(reminder, row) ? reminder : moved(reminder, row);
  }
  const open = rows.filter(isOpen);
  if (open.some((row) => matchesReminder(reminder, row))) return reminder;
  if (rows.some((row) => !isOpen(row) && sameTitle(reminder, row))) return 'closed';
  const same = open.filter((row) => sameTitle(reminder, row));
  return same.length === 1 ? moved(reminder, same[0]) : 'lost';
}

const storageKey = 'plaindo.taskReminders';
const listeners = new Set<() => void>();
let state: Saved | undefined;
let pending = false;

function read(): Saved {
  if (state) return state;
  state = { items: [], dropped: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Partial<Saved> | null;
    const valid = (value: unknown) => Array.isArray(value) ? value.filter((item: Partial<TaskReminder> | null) =>
      !!item && [item.key, item.collection, item.at, item.line, item.title].every((text) => typeof text === 'string')) as TaskReminder[] : [];
    state = { items: valid(saved?.items), dropped: valid(saved?.dropped) };
  } catch { /* Without readable reminders the list starts empty. */ }
  return state;
}

function save(next: Saved) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  pending = false;
}

export function retryTaskReminderSave() {
  if (pending) save(read());
}

function write(next: Saved, committed = false) {
  // A committed list change must update alarms and Undo even when device storage is full.
  if (committed) pending = true;
  else save(next);
  state = next;
  for (const listener of listeners) listener();
  retryTaskReminderSave();
}

const allReminders = () => read().items;
export function useTaskReminders() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, allReminders);
}

export const reminderTime = ({ at }: Pick<TaskReminder, 'at'>) => new Date(`${at}:00`).getTime();
export const reminderFor = (reminders: readonly TaskReminder[], row: LocatedRecord) =>
  isOpen(row) ? reminders.find((item) => matchesReminder(item, row)) : undefined;

/** Sets, changes or (without a time) removes the reminder of a task. */
export function setTaskReminder(collection: string, row: LocatedRecord, at?: string) {
  const { items, dropped } = read();
  const rest = items.filter((item) => item.collection !== collection || !matchesReminder(item, row));
  if (at) rest.push(moved({ key: crypto.randomUUID(), collection, at, line: row.raw, title: '' }, row));
  write({ items: rest, dropped });
}

/** Call after PlainDo saved its own change. */
export function followTaskReminders(collection: string, before: Collection, after: Collection, undo = false) {
  const saved = read();
  if (before === after || (!saved.items.length && !saved.dropped.length)) return;
  const old = readRecords(before);
  const now = readRecords(after);
  const hasId = (item: TaskReminder) => item.collection === collection && item.id;
  const identities = saved.items.some(hasId) || (undo && saved.dropped.some(hasId)) ? indexIdentities(now) : undefined;
  const dropped: TaskReminder[] = [];
  const items = saved.items.flatMap((item) => {
    if (item.collection !== collection) return [item];
    const next = followChange(item, old, now, identities);
    if (!next) dropped.push(item);
    return next ? [next] : [];
  });
  if (undo) items.push(...saved.dropped.filter((item) => item.collection === collection &&
    reminderTime(item) > Date.now() &&
    now.some((row) => matchesReminder(item, row) && canRemind(row) && (!item.id || identities?.resolve(item.id) === row)) &&
    !items.some(({ key }) => key === item.key)));
  write({ items, dropped }, true);
}

/** Compares the reminders with lists that may have changed elsewhere. Returns the titles of tasks it cannot find any more. */
export function checkTaskReminders(collection: string, rows: readonly LocatedRecord[], moving: (row: LocatedRecord) => boolean) {
  const saved = read();
  const oldest = new Date();
  oldest.setDate(oldest.getDate() - keptDays);
  const limit = localDate(oldest);
  const lost: string[] = [];
  const identities = saved.items.some((item) => item.collection === collection && item.id) ? indexIdentities(rows) : undefined;
  const items = saved.items.flatMap((item) => {
    if (item.collection !== collection) return [item];
    if (item.at.slice(0, 10) < limit) return [];
    const found = findTask(item, rows, identities);
    if (found === 'lost' && !item.moving && reminderTime(item) > Date.now()) lost.push(item.title);
    if (typeof found === 'string') return [];
    const isMoving = rows.some((row) => matchesReminder(found, row) && moving(row));
    if (isMoving === !!found.moving) return [found];
    const next = { ...found };
    if (isMoving) next.moving = true; else delete next.moving;
    return [next];
  });
  if (items.length !== saved.items.length || items.some((item, index) => item !== saved.items[index])) write({ ...saved, items }, true);
  return lost;
}
