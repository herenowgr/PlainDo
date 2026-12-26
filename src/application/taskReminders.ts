// SPDX-License-Identifier: MIT
import { useSyncExternalStore } from 'react';
import { localDate, readRecords } from '../core/models/collection.ts';
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { metadataValues } from '../core/rules/relationships.ts';

/** "Remind me" on a task. It lives only on this device, never in the lists or a calendar. `at` is a local date and time. */
export type TaskReminder = { key: string; collection: string; at: string; line: string; title: string; id?: string;
  /** The task is moving to a calendar, so its line will go without a word. */
  moving?: true };
type Saved = { items: TaskReminder[]; /** Taken away by the last change here. Undo brings them back. */ dropped: TaskReminder[] };

const taskFiles = new Set(['inbox.txt', 'todo.txt', 'waitingfor.txt', 'somedaymaybe.txt', 'ticklers.txt']);
/** A reminder that is over stays this long, so a phone that was off can still show it. */
const keptDays = 7;

const isOpen = (row: LocatedRecord) => row.file !== 'done.txt' && row.record.status === 'open';
const recordId = (row: LocatedRecord) => metadataValues(row, 'id')[0];
const sameTask = (reminder: TaskReminder, row: LocatedRecord) =>
  (!!reminder.id && recordId(row) === reminder.id) || row.record.description === reminder.title;

export const canRemind = (row: LocatedRecord) => taskFiles.has(row.file) && isOpen(row) && !!row.record.description;

function moved(reminder: TaskReminder, row: LocatedRecord): TaskReminder {
  const next = { ...reminder, line: row.raw, title: row.record.description || row.raw };
  const id = recordId(row);
  if (id) next.id = id; else delete next.id;
  return next;
}

/** Lines of `rows` that `others` does not have, counting repeated lines. */
function added(rows: readonly LocatedRecord[], others: readonly LocatedRecord[]) {
  const left = new Map<string, number>();
  for (const { raw } of others) left.set(raw, (left.get(raw) ?? 0) + 1);
  return rows.filter(({ raw }) => {
    const count = left.get(raw) ?? 0;
    if (count) left.set(raw, count - 1);
    return !count;
  });
}

/** After a change made in PlainDo: the reminder follows an edited or moved task, and goes with a closed or deleted one. */
export function followChange(reminder: TaskReminder, before: readonly LocatedRecord[], after: readonly LocatedRecord[]) {
  if (after.some((row) => row.raw === reminder.line && isOpen(row))) return reminder;
  const fresh = added(after, before);
  // The next occurrence of a repeating task is a new task without a reminder.
  if (fresh.some((row) => !isOpen(row) && sameTask(reminder, row))) return;
  const open = fresh.filter(isOpen);
  const same = open.filter((row) => sameTask(reminder, row));
  const [next] = same.length ? same : open.length === 1 ? open : [];
  return next && moved(reminder, next);
}

/** After a change from outside: only a task that is certainly the same keeps its reminder. */
export function findTask(reminder: TaskReminder, rows: readonly LocatedRecord[]): TaskReminder | 'closed' | 'lost' {
  const open = rows.filter(isOpen);
  if (open.some(({ raw }) => raw === reminder.line)) return reminder;
  const byId = reminder.id ? open.find((row) => recordId(row) === reminder.id) : undefined;
  if (byId) return moved(reminder, byId);
  if (rows.some((row) => !isOpen(row) && sameTask(reminder, row))) return 'closed';
  const same = open.filter((row) => row.record.description === reminder.title);
  return same.length === 1 ? moved(reminder, same[0]) : 'lost';
}

const storageKey = 'plaindo.taskReminders';
const listeners = new Set<() => void>();
let state: Saved | undefined;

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

function write(next: Saved) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  state = next;
  for (const listener of listeners) listener();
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
  isOpen(row) ? reminders.find(({ line }) => line === row.raw) : undefined;

/** Sets, changes or (without a time) removes the reminder of a task. */
export function setTaskReminder(collection: string, row: LocatedRecord, at?: string) {
  const { items, dropped } = read();
  const rest = items.filter((item) => item.collection !== collection || item.line !== row.raw);
  if (at) rest.push(moved({ key: crypto.randomUUID(), collection, at, line: row.raw, title: '' }, row));
  write({ items: rest, dropped });
}

/** Call after PlainDo saved its own change. */
export function followTaskReminders(collection: string, before: Collection, after: Collection, undo = false) {
  const saved = read();
  if (before === after || (!saved.items.length && !saved.dropped.length)) return;
  const old = readRecords(before);
  const now = readRecords(after);
  const dropped: TaskReminder[] = [];
  const items = saved.items.flatMap((item) => {
    if (item.collection !== collection) return [item];
    const next = followChange(item, old, now);
    if (!next) dropped.push(item);
    return next ? [next] : [];
  });
  if (undo) items.push(...saved.dropped.filter((item) => item.collection === collection &&
    reminderTime(item) > Date.now() &&
    now.some((row) => row.raw === item.line && isOpen(row)) && !items.some(({ key }) => key === item.key)));
  write({ items, dropped });
}

/** Compares the reminders with lists that may have changed elsewhere. Returns the titles of tasks it cannot find any more. */
export function checkTaskReminders(collection: string, rows: readonly LocatedRecord[], moving: (row: LocatedRecord) => boolean) {
  const saved = read();
  const oldest = new Date();
  oldest.setDate(oldest.getDate() - keptDays);
  const limit = localDate(oldest);
  const lost: string[] = [];
  const items = saved.items.flatMap((item) => {
    if (item.collection !== collection) return [item];
    if (item.at.slice(0, 10) < limit) return [];
    const found = findTask(item, rows);
    if (found === 'lost' && !item.moving && reminderTime(item) > Date.now()) lost.push(item.title);
    if (typeof found === 'string') return [];
    const isMoving = rows.some((row) => row.raw === found.line && moving(row));
    if (isMoving === !!found.moving) return [found];
    const next = { ...found };
    if (isMoving) next.moving = true; else delete next.moving;
    return [next];
  });
  if (items.length !== saved.items.length || items.some((item, index) => item !== saved.items[index])) write({ ...saved, items });
  return lost;
}
