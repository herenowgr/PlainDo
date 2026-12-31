// SPDX-License-Identifier: MIT
import { isCustomViews } from '@plaindo/gtdtxt-core/rules/views';
import type { CustomView } from '@plaindo/gtdtxt-core/rules/views';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { checkSettingsWrite, conditionalWriteProbe, fetchFile, requireSuccess } from './client.ts';
import { customViewsPath } from './types.ts';
import type { DavTransport } from './types.ts';

const empty: CustomView[] = [];

function equal(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mergeFields<T extends object>(before: T, local: T, remote: T): T {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(local), ...Object.keys(remote)])] as (keyof T)[];
  return Object.fromEntries(keys.map((key) => [key, equal(before[key], local[key]) ? remote[key] : local[key]])) as T;
}

export function viewsPending(journal: JournalDocument) {
  return !!journal.views && !equal(journal.views.base, journal.views.items);
}

/** Both devices gave one view a different name or filter. */
function overlappingEdits(before: CustomView, local: CustomView, remote: CustomView) {
  const both = <T extends object>(first: T, second: T, third: T, keys: string[]) => keys.some((name) => {
    const key = name as keyof T;
    return !equal(first[key], second[key]) && !equal(first[key], third[key]) && !equal(second[key], third[key]);
  });
  return both(before, local, remote, ['name']) ||
    both(before.filters, local.filters, remote.filters, [...new Set([before, local, remote].flatMap(({ filters }) => Object.keys(filters)))]);
}

function mergeViews(base: CustomView[], local: CustomView[], remote: CustomView[], copies?: Map<string, CustomView[]>) {
  if (equal(base, local)) return remote;
  if (equal(base, remote)) return local;

  const before = new Map(base.map((view) => [view.id, view]));
  const device = new Map(local.map((view) => [view.id, view]));
  const server = new Map(remote.map((view) => [view.id, view]));
  const shared = (views: CustomView[]) => views.map(({ id }) => id).filter((id) => before.has(id) && device.has(id));
  const ordered = equal(shared(base), shared(local)) ? [...server.keys(), ...device.keys()] : [...device.keys(), ...server.keys()];

  return [...new Set(ordered)].flatMap((id) => {
    const original = before.get(id);
    const localView = device.get(id);
    const remoteView = server.get(id);
    if (original && localView && remoteView && overlappingEdits(original, localView, remoteView)) {
      // Keep both: the server's view, and this device's view as a separate one.
      const copy = { ...localView, id: crypto.randomUUID(),
        name: localView.name === remoteView.name ? `${localView.name} (copy)` : localView.name };
      copies?.set(id, [original, copy]);
      return [remoteView, copy];
    }
    const result = original && localView && remoteView ? {
      ...mergeFields(original, localView, remoteView),
      filters: mergeFields(original.filters, localView.filters, remoteView.filters),
    } : equal(original, localView) ? remoteView : equal(original, remoteView) ? localView : localView ?? remoteView;
    return result ? [result] : [];
  });
}

function readViews(text: string): CustomView[] {
  let document: { version?: unknown; views?: unknown } | undefined;
  try { document = JSON.parse(text); }
  catch { /* Leave invalid remote settings available for recovery. */ }
  if (document?.version !== 1 || !isCustomViews(document.views)) {
    throw new Error('The saved views on WebDAV could not be read. Local views are still available.');
  }
  return document.views;
}

export async function syncCustomViews(store: JournalStore, transport: DavTransport, probe = conditionalWriteProbe(transport)) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let snapshot = await store.read();
    if (!snapshot?.webdav) return snapshot;
    let local = snapshot.views?.items ?? empty;
    const base = snapshot.views?.base ?? empty;
    const resource = await fetchFile(transport, customViewsPath);
    const remote = resource ? readViews(resource.text) : empty;
    const copies = new Map<string, CustomView[]>();
    const merged = mergeViews(base, local, remote, copies);
    if (copies.size) {
      // Journal the new IDs before PUT so a lost response retries the same copies.
      const items = local.flatMap((view) => copies.get(view.id) ?? [view]);
      const staged = advanceJournal(snapshot, { views: { base, items } });
      if (!(await store.compareAndWrite(snapshot.revision, staged)).saved) continue;
      snapshot = staged;
      local = items;
    }
    if (!equal(merged, remote)) {
      if (await checkSettingsWrite(store, snapshot, probe) === undefined) continue;
      if (!resource) {
        const directory = await transport({ method: 'MKCOL', file: '.gtd' });
        if (directory.status !== 405) requireSuccess(directory);
      }
      const body = JSON.stringify({ version: 1, views: merged }, null, 2) + '\n';
      const written = await transport(resource
        ? { method: 'PUT', file: customViewsPath, etag: resource.etag, body }
        : { method: 'PUT', file: customViewsPath, create: true, body });
      if (written.status === 412 || written.status === 409) continue;
      requireSuccess(written);
    }

    const current = await store.read();
    if (!current) return current;
    const items = mergeViews(local, current.views?.items ?? empty, merged);
    if (equal(current.views?.base ?? empty, merged) && equal(current.views?.items ?? empty, items)) return current;
    const next = advanceJournal(current, { views: { base: merged, items } });
    const saved = await store.compareAndWrite(current.revision, next);
    if (saved.saved) return saved.current;
  }
  throw new Error('Saved views changed during sync. Try again.');
}
