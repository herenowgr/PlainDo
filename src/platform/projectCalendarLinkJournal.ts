// SPDX-License-Identifier: MIT
import { invoke } from '@tauri-apps/api/core';
import { createLinkAddition, decodeLinkOperation, isLinkOperationId, linkIdentity, maxLinkOperations, projectCalendarLinks } from '../application/projectCalendarLinks.ts';
import type { EncodedLinkOperation, LinkAddition, LinkOperationRecord } from '../application/projectCalendarLinks.ts';
import type { DavAccount } from '../sync/webdav/types.ts';

const scope = 'project-calendar-links';

type History = { known: Record<string, string>; pending: Record<string, string> };
type Document = { format: 1; revision: number; collections: Record<string, History> };
type LinkJournal = {
  read(): Promise<Document | null>;
  compareAndWrite(expected: number | null, next: Document): Promise<boolean>;
};

type OperationTransport = {
  list(): Promise<{ status: number; ids: readonly string[]; complete: boolean }>;
  read(id: string): Promise<{ status: number; text?: string }>;
  create(id: string, text: string): Promise<{ status: number }>;
};

const nativeJournal: LinkJournal = {
  read: () => invoke<Document | null>('read_local_journal', { scope }),
  async compareAndWrite(expected, next) {
    return (await invoke<{ saved: boolean }>('commit_local_journal', { scope, expected, next })).saved;
  },
};

export function projectCalendarCollectionKey(account: DavAccount, local: boolean) {
  return JSON.stringify([local ? 'folder' : 'webdav', account.endpoint, account.username]);
}

function readHistory(document: Document | null, key: string): History {
  if (!document) return { known: {}, pending: {} };
  if (document.format !== 1 || !Number.isSafeInteger(document.revision) || !document.collections) {
    throw new Error('The saved calendar link history could not be read.');
  }
  return document.collections[key] ?? { known: {}, pending: {} };
}

async function update(journal: LinkJournal, key: string, change: (previous: History) => History) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const saved = await journal.read();
    const previous = readHistory(saved, key);
    const next = change(previous);
    if (next === previous) return next;
    const expected = saved?.revision ?? null;
    const document: Document = { format: 1, revision: (expected ?? -1) + 1, collections: { ...saved?.collections, [key]: next } };
    if (await journal.compareAndWrite(expected, document)) return next;
  }
  throw new Error('Calendar links changed while saving. Try again.');
}

function readOperation(id: string, text: string): LinkOperationRecord | undefined {
  const parsed = decodeLinkOperation(`${id}.json`, text);
  return parsed.ok ? { id, operation: parsed.operation } : undefined;
}

function summary(history: History, incomplete = false) {
  const records = Object.entries({ ...history.known, ...history.pending }).flatMap(([id, text]) => readOperation(id, text) ?? []);
  return { ...projectCalendarLinks(records), pending: Object.keys(history.pending).length, incomplete };
}

export async function savedProjectCalendarLinks(key: string, journal: LinkJournal = nativeJournal) {
  return summary(readHistory(await journal.read(), key));
}

/** Observe existing links without queuing a remote write while a transfer editor is open. */
export async function observeProjectCalendarLinks(key: string, transport: OperationTransport, journal: LinkJournal = nativeJournal) {
  const history = readHistory(await journal.read(), key);
  const listing = await transport.list();
  const ids = new Set(listing.ids.slice(0, maxLinkOperations).filter(isLinkOperationId));
  if (listing.status !== 200 || !listing.complete || ids.size !== listing.ids.length ||
    Object.keys(history.known).some((id) => !ids.has(id))) {
    throw new Error('Refresh project calendar links before moving this event.');
  }
  const observed = { ...history.known, ...history.pending };
  for (const id of ids) {
    if (Object.hasOwn(history.known, id)) continue;
    const result = await transport.read(id);
    if (result.status !== 200 || result.text === undefined || !readOperation(id, result.text) ||
      observed[id] !== undefined && observed[id] !== result.text) {
      throw new Error('Refresh project calendar links before moving this event.');
    }
    observed[id] = result.text;
  }
  return summary({ known: observed, pending: {} });
}

/** Replays an exact transfer operation and verifies its immutable remote bytes. */
export async function verifyTransferLinkOperations(key: string, transport: OperationTransport,
  entries: readonly { id: string; text: string }[], write: boolean, journal: LinkJournal = nativeJournal) {
  for (const { id, text } of entries) {
    if (!readOperation(id, text)) throw new Error('A saved transfer project link is invalid.');
    const history = readHistory(await journal.read(), key);
    const known = history.known[id] ?? history.pending[id];
    if (known !== undefined && known !== text) throw new Error('A different calendar link already uses this identity.');
    if (known === undefined && Object.keys(history.known).length + Object.keys(history.pending).length >= maxLinkOperations) {
      throw new Error('The collection has reached the calendar link history limit.');
    }
    let remote = await transport.read(id);
    if (remote.status === 404 && write) {
      const { status } = await transport.create(id, text);
      if (status !== 201 && status !== 412) throw new Error('The transfer’s project links could not sync.');
      remote = await transport.read(id);
    }
    if (remote.status !== 200 || remote.text !== text) throw new Error('The transfer’s project links could not be verified.');
    await update(journal, key, (history) => {
      const existing = history.known[id] ?? history.pending[id];
      if (existing !== undefined && existing !== text) throw new Error('A different calendar link already uses this identity.');
      if (history.known[id] === text) return history;
      const pending = { ...history.pending };
      delete pending[id];
      return { known: { ...history.known, [id]: text }, pending };
    });
  }
}

export async function queueProjectCalendarLink(key: string, entry: EncodedLinkOperation, journal: LinkJournal = nativeJournal) {
  return queueProjectCalendarLinks(key, [entry], journal);
}

export async function queueProjectCalendarLinks(key: string, entries: readonly EncodedLinkOperation[], journal: LinkJournal = nativeJournal) {
  if (entries.some(({ id, text }) => !readOperation(id, text))) throw new Error('A project calendar link is invalid.');
  const updated = await update(journal, key, (history) => append(history, entries));
  return summary(updated);
}

export async function queueProjectCalendarAddition(key: string, project: string, addition: LinkAddition, journal: LinkJournal = nativeJournal) {
  const entry = createLinkAddition(project, addition);
  const identity = linkIdentity(project, addition);
  const updated = await update(journal, key, (history) => summary(history).links.some((link) => link.identity === identity)
    ? history : append(history, [entry]));
  const saved = summary(updated);
  return { saved, additionId: saved.links.some(({ additions }) => additions.includes(entry.id)) ? entry.id : undefined };
}

function append(history: History, entries: readonly EncodedLinkOperation[]): History {
  let count = Object.keys(history.known).length + Object.keys(history.pending).length;
  const pending = { ...history.pending };
  for (const entry of entries) {
    const existing = history.known[entry.id] ?? pending[entry.id];
    if (existing === entry.text) continue;
    if (existing !== undefined) throw new Error('A different calendar link already uses this identity.');
    if (count >= maxLinkOperations) throw new Error('The collection has reached the calendar link history limit.');
    pending[entry.id] = entry.text;
    count++;
  }
  return { ...history, pending };
}

export async function syncProjectCalendarLinks(
  key: string, transport: OperationTransport, projectIsDurable: (project: string) => Promise<boolean>,
  journal: LinkJournal = nativeJournal,
) {
  const local = readHistory(await journal.read(), key);
  const listing = await transport.list();
  const ids = new Set(listing.ids.slice(0, maxLinkOperations).filter(isLinkOperationId));
  let incomplete = listing.status !== 200 || !listing.complete || ids.size !== listing.ids.length ||
    Object.keys(local.known).some((id) => !ids.has(id));
  const received = Object.create(null) as Record<string, string>;
  for (const id of ids) {
    if (Object.hasOwn(local.known, id)) continue;
    const result = await transport.read(id);
    if (result.status !== 200 || result.text === undefined || !readOperation(id, result.text)) {
      incomplete = true;
      continue;
    }
    received[id] = result.text;
  }
  const changes = Object.entries(received);
  let current = changes.length === 0 ? local : await update(journal, key, (history) => {
    const known = { ...history.known };
    const pending = { ...history.pending };
    for (const [id, text] of changes) {
      const saved = known[id] ?? pending[id];
      if (saved !== undefined && saved !== text) {
        incomplete = true;
        continue;
      }
      known[id] = text;
      delete pending[id];
    }
    return { known, pending };
  });
  if (incomplete) return summary(current, true);

  for (const [id, text] of Object.entries(current.pending)) {
    const operation = readOperation(id, text);
    if (!operation || !await projectIsDurable(operation.operation.project)) continue;
    if ((await transport.create(id, text)).status !== 201) {
      incomplete = true;
      continue;
    }
    current = await update(journal, key, (history) => {
      if (history.pending[id] !== text) return history;
      const pending = { ...history.pending };
      delete pending[id];
      return { known: { ...history.known, [id]: text }, pending };
    });
  }
  return summary(current, incomplete);
}
