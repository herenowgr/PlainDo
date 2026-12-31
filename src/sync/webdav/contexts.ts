// SPDX-License-Identifier: MIT
import { contextNames, readContexts, uniqueContexts, updateContextsText as updateContextLines } from '@plaindo/gtdtxt-core/models/contexts';
import { collectionFiles } from '../../core/models/document.ts';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalStore } from '../../repository/localJournal.ts';
import { checkSettingsWrite, conditionalWriteProbe, fetchFile, requireSuccess } from './client.ts';
import { contextsPath } from './types.ts';
import type { DavTransport } from './types.ts';

function updateContextsText(text: string, add: readonly string[], remove: ReadonlySet<string>) {
  // Preserve the outer byte-order mark separately because Core handles only one.
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  return bom + updateContextLines(text.slice(bom.length), add, remove);
}

export async function syncContexts(store: JournalStore, transport: DavTransport, probe = conditionalWriteProbe(transport)) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const snapshot = await store.read();
    if (!snapshot?.webdav) return snapshot;
    const { files } = snapshot.webdav;
    const resource = await fetchFile(transport, contextsPath);
    const remote = resource ? readContexts(resource.text) : [];
    // Only contexts the user added are written; contexts.txt is not created just because lists use contexts.
    const additions = snapshot.contexts?.pending ?? [];
    const retired = snapshot.contexts?.removed ?? [];
    const inUse = retired.length ? new Set([
      ...Object.values(snapshot.snapshot.collection).flatMap(contextNames),
      ...collectionFiles.flatMap((file) => contextNames(files[file].text)),
    ]) : new Set<string>();
    // Let the list journal finish the rename before removing the old catalog entry.
    const pendingRemovals = snapshot.pending.length ? retired : [];
    const catalogRemoved = snapshot.contexts?.catalogRemoved ?? [];
    const deleting = new Set([...catalogRemoved, ...(snapshot.pending.length ? [] : retired.filter((name) => !inUse.has(name)))]);
    const savedNames = uniqueContexts([...remote, ...additions]).filter((name) => !deleting.has(name));
    let revision = snapshot.revision;
    if (savedNames.length !== remote.length || savedNames.some((name) => !remote.includes(name))) {
      const checked = await checkSettingsWrite(store, snapshot, probe);
      if (checked === undefined || (await store.read())?.revision !== checked) continue;
      revision = checked;
      const body = updateContextsText(resource?.text ?? '', savedNames.filter((name) => !remote.includes(name)), deleting);
      const response = await transport(resource
        ? { method: 'PUT', file: contextsPath, etag: resource.etag, body }
        : { method: 'PUT', file: contextsPath, create: true, body });
      if (response.status === 409 || response.status === 412) continue;
      requireSuccess(response);
    }

    const current = await store.read();
    if (!current) return current;
    if (current.revision !== revision) continue;
    const pending = current.contexts?.pending.filter((name) => !savedNames.includes(name) && !deleting.has(name)) ?? [];
    const previous = current.contexts?.saved ?? [];
    if (savedNames.length === previous.length && savedNames.every((name, index) => name === previous[index]) &&
      pending.length === (current.contexts?.pending.length ?? 0) && pendingRemovals.length === retired.length && !catalogRemoved.length) return current;
    const next = advanceJournal(current, { contexts: { saved: savedNames, pending, ...(pendingRemovals.length && { removed: pendingRemovals }) } });
    const result = await store.compareAndWrite(current.revision, next);
    if (result.saved) return result.current;
  }
  throw new Error('Saved contexts changed during sync. Try again.');
}
