// SPDX-License-Identifier: MIT
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { operationWaitsForFile, pendingFileDestinations } from '../../application/attachments.ts';
import { collectionFiles } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore, PendingOperation } from '../../repository/localJournal.ts';
import { isStrongEtag } from '../etag.ts';
import { conditionalWriteProbe, DavError, fetchFile, rawLines, readListFiles, requireSuccess } from './client.ts';
import { fitsTextLimit } from './types.ts';
import { identity, mergeText } from './merge.ts';
import { connected, contents } from './openCollection.ts';
import type { ConnectedJournal } from './openCollection.ts';
import { checkCollectionPresent, deletedListNotice, pullCollection, removedOccurrences } from './pull.ts';
import type { DavConflict, DavPlan, DavTransport, DavWrite, RemoteCollection, ResolutionWrite } from './types.ts';

type SyncResult = { journal: ConnectedJournal; conflict?: DavConflict };

export class WriteVerificationError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'A pending change could not be verified.', { cause });
  }
}

async function update(
  store: JournalStore,
  journal: ConnectedJournal,
  change: (current: ConnectedJournal) => JournalDocument,
): Promise<ConnectedJournal> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const next = change(journal);
    if (next === journal) return journal;
    const result = await store.compareAndWrite(journal.revision, next);
    journal = connected(result.current);
    if (result.saved) return journal;
  }
  throw new Error('The collection changed while syncing. Try again.');
}

function singleId(raw: string): string | undefined {
  const ids = parseDocument(raw).lines[0]?.record?.metadata.filter(({ key }) => key === 'id') ?? [];
  return ids.length === 1 ? ids[0].value : undefined;
}

function mergePending(file: CollectionFile, before: string, after: string, server: string) {
  if (after === server && before !== after) {
    const lines = (text: string) => parseDocument(text).lines.map(({ raw }) => raw);
    const added = removedOccurrences(lines(after), lines(before));
    // Identical text could be two separate captures, so it waits for review. A line
    // with an id: that was not there before is the same record, already on the server (BF-14).
    const beforeIds = new Set(lines(before).map(singleId).filter(Boolean));
    const sameRecords = added.every((raw) => {
      const id = singleId(raw);
      return id && !beforeIds.has(id) && lines(server).filter((line) => singleId(line) === id).length === 1;
    });
    if (added.length && !sameRecords) return undefined;
  }
  return mergeText(before, after, server, file);
}

const occurrences = (lines: string[], raw: string) => lines.filter((line) => line === raw).length;
const recordKey = (raw: string) => { const id = identity(raw); return id ? `id:${id}` : `raw:${raw}`; };

/** What an operation did to the lines of each list. */
function lineChanges({ files }: PendingOperation) {
  return files.map(({ file, before, after }) => {
    const previous = rawLines(before), next = rawLines(after);
    return { file, before: previous, after: next,
      removed: removedOccurrences(previous, next), added: removedOccurrences(next, previous) };
  });
}

/**
 * The other device already made this exact change, such as activating the same Tickler. Every line that this change
 * takes away was one of a kind, so its disappearance identifies the record even when it has no id:.
 */
function alreadyMade(operation: PendingOperation, collection: Collection): boolean {
  const changes = lineChanges(operation);
  const some = (kind: 'removed' | 'added') => changes.some((change) => change[kind].some((raw) => raw.trim()));
  // A line that only disappeared could also have been edited elsewhere: the text merge decides that.
  return some('removed') && some('added') && changes.every(({ file, before, after, removed, added }) => {
    const server = rawLines(collection[file]);
    return removed.every((raw) => !raw.trim() || occurrences(before, raw) === 1 && !server.includes(raw)) &&
      added.every((raw) => !raw.trim() || occurrences(server, raw) === occurrences(after, raw));
  });
}

/** Every line that the change adds is on the server as often as this device expects. */
function additionsMade(operation: PendingOperation, collection: Collection): boolean {
  return lineChanges(operation).every(({ file, after, added }) => {
    const server = rawLines(collection[file]);
    return added.every((raw) => !raw.trim() || occurrences(server, raw) === occurrences(after, raw));
  });
}

const madeElsewhere = (operation: PendingOperation, collection: Collection) =>
  alreadyMade(operation, collection) || !!operation.sourceGone && additionsMade(operation, collection);

/**
 * The list from which this change moves a record that the server had there and no longer does. Another device moved,
 * edited or deleted it. A record with an id: that is already in the list it goes to is left to the text merge.
 */
function goneSource(operation: PendingOperation, earlier: readonly PendingOperation[], known: RemoteCollection, server: Partial<Collection>) {
  const changes = lineChanges(operation);
  const adds = ({ added }: typeof changes[number]) => added.some((raw) => raw.trim());
  const keysOf = (text: string | undefined) => rawLines(text ?? '').map(recordKey);
  const arrived = new Set(changes.filter(adds).flatMap(({ file }) => keysOf(server[file])).filter((key) => key.startsWith('id:')));
  return changes.find((change) => {
    const { file, removed } = change;
    if (server[file] === undefined || adds(change) || !changes.some(adds)) return false;
    // This device added the record itself, so the server is not expected to have it yet.
    const own = new Set(earlier.flatMap((previous) => lineChanges(previous)
      .flatMap((entry) => entry.file === file ? entry.added.map(recordKey) : [])));
    const now = keysOf(server[file]), before = keysOf(known[file].text);
    return removed.some((raw) => {
      const key = recordKey(raw);
      return raw.trim() && !own.has(key) && !arrived.has(key) && occurrences(now, key) < occurrences(before, key);
    });
  })?.file;
}

function rebase(journal: ConnectedJournal, files: RemoteCollection, acknowledged: readonly number[] = []): SyncResult {
  const collection = contents(files);
  const server = { ...collection };
  const pending: PendingOperation[] = [];
  for (const [index, operation] of journal.pending.entries()) {
    if (acknowledged.includes(operation.revision)) continue;
    const planned = [journal.webdav.plan, ...journal.webdav.parked ?? []].some((plan) => plan?.operation === operation.revision);
    if (!planned && madeElsewhere(operation, collection)) continue;
    const sourceGone = operation.sourceGone ||
      !planned && !!goneSource(operation, journal.pending.slice(0, index), journal.webdav.files, server);
    const changes: PendingOperation['files'] = [];
    for (const { file, before, after } of operation.files) {
      const current = collection[file];
      const merged = mergePending(file, before, after, current);
      if (merged === undefined) {
        return { journal, conflict: { file, base: before, local: after, server: current } };
      }
      if (merged !== current) changes.push({ file, before: current, after: merged });
      collection[file] = merged;
    }
    if (changes.length) pending.push({ ...operation, files: changes, ...(sourceGone && { sourceGone }) });
  }
  const { snapshot, webdav } = journal;
  let undo = snapshot.undo;
  if (undo) {
    const collectionBeforeUndo = { ...undo.collection };
    for (const file of collectionFiles) {
      const merged = mergeText(snapshot.collection[file], undo.collection[file], collection[file], file);
      if (merged === undefined) {
        undo = null;
        break;
      }
      collectionBeforeUndo[file] = merged;
    }
    if (undo) undo = { ...undo, collection: collectionBeforeUndo };
  }
  return { journal: {
    ...journal, pending, snapshot: { ...snapshot, collection, undo },
    webdav: {
      ...webdav, files,
      plan: webdav.plan && !acknowledged.includes(webdav.plan.operation) ? webdav.plan : undefined,
      parked: webdav.parked?.filter(({ operation }) => !acknowledged.includes(operation)),
    },
  } };
}

function saveConflict(current: ConnectedJournal, conflict?: DavConflict): JournalDocument {
  if (JSON.stringify(current.webdav.conflict) === JSON.stringify(conflict)) return current;
  return advanceJournal(current, { webdav: { ...current.webdav, conflict } });
}

export function additionFirst(write: ResolutionWrite): number {
  return writeRank(write.observed?.text ?? '', write.target);
}

export { removedOccurrences };

function writeRank(beforeText: string, afterText: string): number {
  const before = parseDocument(beforeText).lines.map(({ raw }) => raw);
  const after = parseDocument(afterText).lines.map(({ raw }) => raw);
  if (removedOccurrences(before, after).length) return 2;
  return after.length > before.length ? 0 : 1;
}

function moveIdentities(text: string) {
  return parseDocument(text).lines.map(({ raw, record }) => {
    const ids = record?.metadata.filter(({ key }) => key === 'id');
    return ids?.length === 1 ? `id:${ids[0].value}` : `raw:${raw}`;
  });
}

function sourceDisappeared(write: ResolutionWrite, server: RemoteCollection[CollectionFile] | null): boolean {
  const before = moveIdentities(write.observed?.text ?? '');
  const removals = new Set(removedOccurrences(before, moveIdentities(write.target)));
  return removedOccurrences(before, moveIdentities(server?.text ?? '')).some((key) => removals.has(key));
}

/**
 * After a lost response, the source may already hold exactly our target. That proves the write was ours
 * only when every removed record has an ID and each ID now appears once, in a destination this plan wrote.
 * Records without an ID, or an ID found elsewhere (another client moved it), stay an uncertain move.
 */
async function ownsMove(transport: DavTransport, write: ResolutionWrite, writes: readonly ResolutionWrite[]) {
  const removed = removedOccurrences(moveIdentities(write.observed?.text ?? ''), moveIdentities(write.target));
  if (!removed.length || removed.some((key) => !key.startsWith('id:'))) return false;
  const destinations = new Map(writes.filter((other) => other.file !== write.file).map((other) => [other.file, other.target]));
  for (const file of collectionFiles) {
    const server = await fetchFile(transport, file);
    if (destinations.has(file) && server?.text !== destinations.get(file)) return false;
    if (!destinations.has(file) && moveIdentities(server?.text ?? '').some((key) => removed.includes(key))) return false;
  }
  const total = new Map<string, number>();
  for (const target of destinations.values()) {
    for (const key of moveIdentities(target)) if (removed.includes(key)) total.set(key, (total.get(key) ?? 0) + 1);
  }
  return removed.every((key) => total.get(key) === 1);
}

/** A list whose record this device takes out of the collection, although another device moved it to a different list. */
async function movedElsewhere(transport: DavTransport, operations: readonly PendingOperation[],
  observed: ReadonlyMap<CollectionFile, RemoteCollection[CollectionFile] | null>, known: RemoteCollection) {
  const keysOf = (text: string) => rawLines(text).map(recordKey);
  const gone = operations.flatMap((operation) => {
    const changes = lineChanges(operation);
    const added = new Set(changes.flatMap((change) => change.added.map(recordKey)));
    return changes.flatMap(({ file, removed }) => {
      const text = observed.get(file)?.text;
      if (text === undefined) return [];
      const server = new Set(keysOf(text));
      return removed.filter((raw) => raw.trim() && !added.has(recordKey(raw)) && !server.has(recordKey(raw)))
        .map((raw) => ({ operation, file, key: recordKey(raw) }));
    });
  });
  if (!gone.length) return;
  for await (const { file, result } of readListFiles(transport, collectionFiles, known, observed)) {
    if (result.status === 'rejected') throw result.reason;
    const text = result.value?.text ?? '';
    if (text === known[file].text) continue;
    const before = keysOf(known[file].text), now = keysOf(text);
    const found = gone.find(({ key }) => occurrences(now, key) > occurrences(before, key));
    if (found) return found;
  }
}

/**
 * Plan an interrupted or outdated change again from the current lists, keeping what already reached the server.
 * Undefined when it is unclear which device removed a record, so the user decides.
 */
async function replan(transport: DavTransport, operation: PendingOperation, plan: DavPlan, attempted: boolean): Promise<DavPlan | undefined> {
  const files = {} as RemoteCollection;
  for await (const { file, result } of readListFiles(transport, collectionFiles)) {
    if (result.status === 'rejected') throw result.reason;
    if (!result.value) return;
    files[file] = result.value;
  }
  const changes = lineChanges(operation);
  const lines = Object.fromEntries(collectionFiles.map((file) => [file, rawLines(files[file].text)])) as Record<CollectionFile, string[]>;
  const holds = (file: CollectionFile, key: string) => lines[file].filter((raw) => recordKey(raw) === key).length;
  const participants = new Set(changes.map(({ file }) => file));
  for (const { file, before, removed, added } of changes) {
    const kept = new Set(added.map(recordKey));
    for (const raw of removed) {
      const key = recordKey(raw);
      if (!raw.trim() || kept.has(key)) continue;
      const moved = changes.filter((change) => change.file !== file && change.added.some((line) => recordKey(line) === key));
      if (key.startsWith('raw:')) {
        // Without an id: only a line that is still in place shows that no other device moved it.
        if (occurrences(before, raw) !== 1 || holds(file, key) !== 1) return;
      } else {
        if (collectionFiles.some((other) => !participants.has(other) && holds(other, key))) return;
        if (!holds(file, key) && moved.reduce((total, change) => total + holds(change.file, key), 0) !== 1) return;
      }
    }
  }
  const writes: DavWrite[] = [];
  for (const { file, before, after, added } of changes) {
    const change = operation.files.find((entry) => entry.file === file)!;
    const inPlace = new Set(before.map(recordKey));
    const present = new Set<string>();
    for (const raw of added) {
      const key = recordKey(raw);
      if (!raw.trim() || inPlace.has(key) || !holds(file, key)) continue;
      if (key.startsWith('raw:') && (!attempted || holds(file, key) !== occurrences(after, raw))) return;
      if (key.startsWith('id:') && (holds(file, key) !== 1 || !lines[file].includes(raw))) return;
      present.add(key);
    }
    // Leave out the additions that the server already has, then merge the rest.
    const remaining = parseDocument(change.after).lines.filter(({ raw }) => !present.has(recordKey(raw)));
    const local = !present.size ? change.after
      : JSON.stringify(remaining.map(({ raw }) => raw)) === JSON.stringify(before) ? change.before
      : parseDocument(change.after).bom + remaining.map(({ raw, ending }) => raw + ending).join('');
    const target = mergeText(change.before, local, files[file].text, file);
    if (target === undefined) return;
    writes.push({ file, observed: files[file], target });
  }
  return { operation: plan.operation, writes: writes.sort((a, b) => additionFirst(a) - additionFirst(b)),
    ...(attempted && { resumed: true as const }) };
}

async function prepare(transport: DavTransport, operation: PendingOperation, journal: ConnectedJournal) {
  const observedFiles = {} as Collection;
  const writes: DavWrite[] = [];
  const observations = new Map<CollectionFile, RemoteCollection[CollectionFile] | null>();
  for await (const { file, result } of readListFiles(transport, operation.files.map(({ file }) => file))) {
    if (result.status === 'rejected') throw result.reason;
    const observed = result.value;
    observations.set(file, observed);
    if (observed) observedFiles[file] = observed.text;
  }
  // Sending one change also settles the later changes to the same lists, so check those too.
  const moved = await movedElsewhere(transport, journal.pending.filter(({ revision }) => revision >= operation.revision),
    observations, journal.webdav.files);
  if (moved) {
    const { before, after } = moved.operation.files.find(({ file }) => file === moved.file)!;
    return { conflict: { file: moved.file, base: before, local: after, server: observedFiles[moved.file], uncertainMove: true as const } };
  }
  if ([...observations.values()].every(Boolean) && madeElsewhere(operation, observedFiles)) {
    return { plan: { operation: operation.revision, writes: operation.files.map(({ file }) => {
      const observed = observations.get(file)!;
      return { file, observed, target: observed.text };
    }) } satisfies DavPlan };
  }
  const source = operation.sourceGone ? operation.files[0].file : goneSource(operation,
    journal.pending.filter(({ revision }) => revision < operation.revision), journal.webdav.files, observedFiles);
  if (source) {
    const { before, after } = operation.files.find(({ file }) => file === source)!;
    return { conflict: { file: source, base: before, local: after, server: observedFiles[source] ?? null, uncertainMove: true as const } };
  }
  for (const { file, before, after } of operation.files) {
    const observed = observations.get(file)!;
    const target = observed && mergePending(file, before, after, observed.text);
    if (!observed || target === undefined || target === null) {
      return { conflict: { file, base: before, local: after, server: observed?.text ?? null } };
    }
    writes.push({ file, observed, target });
  }
  const targetsMissing = writes.some((write) => additionFirst(write) === 0);
  if (writes.length > 1 && targetsMissing) {
    for (const { file, before, after } of operation.files) {
      const { observed } = writes.find((write) => write.file === file)!;
      const localLines = parseDocument(after).lines.map(({ raw }) => raw);
      const beforeLines = parseDocument(before).lines.map(({ raw }) => raw);
      const expectedRemoved = new Set(removedOccurrences(beforeLines, localLines));
      const serverLines = parseDocument(observed.text).lines.map(({ raw }) => raw);
      if (removedOccurrences(beforeLines, serverLines).some((raw) => expectedRemoved.has(raw))) {
        // A different client may already have moved the source to another list.
        return { conflict: { file, base: before, local: after, server: observed.text } };
      }
    }
  }
  const plan: DavPlan = { operation: operation.revision, writes: writes.sort((a, b) => additionFirst(a) - additionFirst(b)) };
  return { plan };
}

function checkWriteSizes(transport: DavTransport, writes: readonly ResolutionWrite[]) {
  if (transport.localFolder) return;
  const oversized = writes.find(({ target }) => !fitsTextLimit(target));
  if (oversized) throw new DavError(`${oversized.file} exceeds the 10 MB limit. Your changes are still on this device. Undo the change or shorten the server list, then sync again.`);
}

async function sendWrites(transport: DavTransport, writes: readonly ResolutionWrite[],
  { hasMove = false, fresh = false, reuseObservation = false, verifyCapture = false, verifyAll = false } = {},
) {
  const files: Partial<RemoteCollection> = {};
  let attempted = !fresh;
  // Recovered plans and conflict resolutions may not have passed the size check.
  if (!fresh) checkWriteSizes(transport, writes);
  const removesFrom = new Set(hasMove || writes.some((write) => additionFirst(write) === 0)
    ? writes.filter((write) => additionFirst(write) === 2).map(({ file }) => file) : []);
  // Verify all participants before deleting a source or trying any writes on a retry.
  for (const write of writes) {
    const { file, observed, target } = write;
    const server = reuseObservation ? observed : await fetchFile(transport, file);
    const matchesObserved = server?.etag === observed?.etag && server?.text === observed?.text;
    if (removesFrom.has(file) && !matchesObserved && sourceDisappeared(write, server) &&
        !(server?.text === target && await ownsMove(transport, write, writes))) {
      // Matching source bytes alone do not prove which client removed the record.
      return { attempted, conflict: { file, base: observed?.text ?? '', local: target, server: server?.text ?? null, uncertainMove: true as const } };
    }
    // After an interrupted upload, an identical ID-less capture could belong to another device.
    const ambiguous = verifyCapture && server?.text === target && additionFirst(write) === 0 &&
      mergePending(file, observed?.text ?? '', target, target) === undefined;
    if (!matchesObserved && (server?.text !== target || fresh || ambiguous)) {
      return { attempted, retryable: fresh || ambiguous, conflict: { file, base: observed?.text ?? '', local: target, server: server?.text ?? null } };
    }
    if (server) files[file] = server;
  }
  // One protected list must not leave the others half changed, such as a Tickler that is in Inbox and in Ticklers.
  const replacing = writes.filter(({ file, target }) => files[file] && files[file].text !== target).map(({ file }) => file);
  if (writes.length > 1 && replacing.length) await transport.checkWritable?.(replacing);
  for (const write of writes) {
    const { file, observed, target } = write;
    if (files[file]?.text === target) continue;
    const response = await transport({
      method: 'PUT', file, body: target, ...(observed ? { etag: observed.etag } : { create: true }),
    });
    if (response.status === 423) {
      const current = await fetchFile(transport, file).catch(() => null);
      if (reuseObservation && current?.text === target) {
        // A locked write cannot attribute bytes that first appeared after preparation to this device.
        return { attempted, retryable: true, conflict: { file, base: observed?.text ?? '', local: target, server: current.text } };
      }
      if (current?.text !== target || (removesFrom.has(file) && !await ownsMove(transport, write, writes))) {
        throw new DavError(`The WebDAV server locked ${file} (HTTP 423). The change is still pending. Try Sync now when the file is unlocked.`, 423);
      }
      files[file] = current;
      attempted = true;
      continue;
    }
    if (response.status !== 412) requireSuccess(response);
    const server = await fetchFile(transport, file);
    if (response.status === 412 && removesFrom.has(file) && sourceDisappeared(write, server) &&
        !(server?.text === target && await ownsMove(transport, write, writes))) {
      return { attempted, conflict: { file, base: observed?.text ?? '', local: target, server: server?.text ?? null, uncertainMove: true as const } };
    }
    if (!server || server.text !== target || (fresh && response.status === 412)) {
      return { attempted, retryable: response.status === 412, conflict: { file, base: observed?.text ?? '', local: target, server: server?.text ?? null } };
    }
    files[file] = server;
    attempted = true;
  }
  if (verifyAll || removesFrom.size) {
    // A resolution can keep either side unchanged. Check it after the other
    // writes, even when there was no addition to identify a move.
    for (const write of writes) {
      if (!verifyAll && removesFrom.has(write.file)) continue;
      const server = await fetchFile(transport, write.file);
      if (server?.text !== write.target) {
        return { attempted, conflict: { file: write.file, base: write.observed?.text ?? '', local: write.target, server: server?.text ?? null } };
      }
      files[write.file] = server;
    }
  }
  return { attempted, files };
}

export async function syncCollection(store: JournalStore, transport: DavTransport, onChange: (journal: JournalDocument) => void = () => {},
  beforeWrite: (journal: JournalDocument, operations: readonly number[]) => Promise<void> = async (journal, operations) => {
    if (journal.calendarTransfers?.some((transfer) =>
      transfer.direction === 'to-calendar' && transfer.removal !== undefined && operations.includes(transfer.removal))) {
      throw new Error('Calendar verification is required before removing the original list record.');
    }
  }, onRefresh: (at: string) => void = () => {}, probe = conditionalWriteProbe(transport),
) {
  let journal = connected(await store.read());
  const conditionalWritesVerified = journal.webdav.conditionalWrites === true;
  if (journal.pending.length || journal.webdav.plan || journal.webdav.resolution) await checkCollectionPresent(store, transport);
  const throughRevision = journal.revision;
  const blocked = new Set<CollectionFile>();
  let conflict: DavConflict | undefined;
  let resolutionBlocked = false;
  let verificationFailure: WriteVerificationError | undefined;
  let freshPlan: number | undefined;
  let deferredRetry = false;
  const retried = new Set<number>();
  const replanned = new Map<number, number>();

  async function commit(change: (current: ConnectedJournal) => JournalDocument) {
    const previous = journal.revision;
    journal = await update(store, journal, change);
    if (journal.revision !== previous) onChange(journal);
  }

  if ((journal.pending.length || journal.webdav.resolution) && !journal.webdav.conditionalWrites && await probe()) {
    await commit((current) => advanceJournal(current, { webdav: { ...current.webdav, conditionalWrites: true } }));
  }

  async function park(plan: DavPlan, issue?: DavConflict) {
    const saved = journal.webdav.conflict;
    const parked = issue?.uncertainMove ? { ...plan, uncertainSource: issue.file } : plan;
    if (issue?.uncertainMove && !conflict?.uncertainMove) conflict = issue;
    else conflict ??= issue ?? saved;
    for (const { file } of plan.writes) blocked.add(file);
    await commit((current) => current.webdav.plan?.operation === plan.operation ? advanceJournal(current, {
      webdav: { ...current.webdav, conflict, plan: undefined, parked: [...current.webdav.parked ?? [], parked] },
    }) : current);
  }

  /** At most twice for each change in one sync: a busy list is tried again at the next sync. */
  async function planAgain(plan: DavPlan, attempted: boolean) {
    const operation = journal.pending.find(({ revision }) => revision === plan.operation);
    const count = replanned.get(plan.operation) ?? 0;
    if (!operation || count === 2) return false;
    replanned.set(plan.operation, count + 1);
    const next = await replan(transport, operation, plan, attempted || !!plan.resumed);
    if (!next) return false;
    let saved = false;
    await commit((current) => {
      saved = !current.webdav.plan || current.webdav.plan.operation === plan.operation;
      return saved ? advanceJournal(current, { webdav: {
        ...current.webdav, plan: next, parked: current.webdav.parked?.filter(({ operation }) => operation !== plan.operation),
      } }) : current;
    });
    return saved;
  }

  async function verify(operations: readonly number[]) {
    try {
      await beforeWrite(journal, operations);
      return true;
    } catch (error) {
      verificationFailure ??= new WriteVerificationError(error);
      return false;
    }
  }

  while (true) {
    const resolution = journal.webdav.resolution;
    if (resolution && !resolutionBlocked) {
      if (!await verify(resolution.operations)) {
        resolutionBlocked = true;
        conflict ??= journal.webdav.conflict;
        for (const { file } of resolution.writes) blocked.add(file);
        continue;
      }
      const sent = await sendWrites(transport, resolution.writes, { verifyAll: resolution.writes.length > 1 });
      if (sent.conflict) {
        conflict = journal.webdav.conflict?.uncertainMove ? { ...sent.conflict, uncertainMove: true } : sent.conflict;
        await commit((current) => saveConflict(current, conflict));
      } else {
        await commit((current) => {
          if (JSON.stringify(current.webdav.resolution) !== JSON.stringify(resolution)) return current;
          const merged = rebase(current, { ...current.webdav.files, ...sent.files }, resolution.operations);
          conflict = merged.conflict;
          return conflict ? saveConflict(current, conflict) : advanceJournal(merged.journal, {
            webdav: { ...merged.journal.webdav, conflict: undefined, resolution: undefined },
          });
        });
      }
      if (journal.webdav.resolution) {
        resolutionBlocked = true;
        for (const { file } of resolution.writes) blocked.add(file);
      }
      continue;
    }
    const active = journal.webdav.plan;
    if (active) {
      if (!await verify([active.operation])) {
        await park(active);
        continue;
      }
      const operation = journal.pending.find(({ revision }) => revision === active.operation);
      const hasMove = !!operation?.files.some(({ before, after }) => writeRank(before, after) === 0);
      const fresh = freshPlan === active.operation;
      const [write] = active.writes;
      // If-Match checks this single fresh observation at the write. A resumed or reviewed plan needs a new read.
      const reuseObservation = fresh && conditionalWritesVerified && !active.resumed && !journal.webdav.conflict && !conflict &&
        !retried.has(active.operation) && active.writes.length === 1 && isStrongEtag(write.observed.etag) &&
        write.observed.text !== write.target && (!hasMove || additionFirst(write) !== 2) &&
        (await store.read())?.token === journal.token;
      const verifyCapture = !transport.localFolder && !fresh && active.writes.length === 1 &&
        !journal.calendarTransfers?.some((transfer) => transfer.direction === 'to-list' && transfer.addition === active.operation);
      const sent = await sendWrites(transport, active.writes, { hasMove, fresh, reuseObservation, verifyCapture });
      freshPlan = undefined;
      if (sent.conflict) {
        // A single-file operation can be replanned when this client knows its write did not happen.
        // Keep interrupted and multi-file plans intact until their effects have been verified.
        if (sent.retryable && active.writes.length === 1) {
          await commit((current) => current.webdav.plan?.operation === active.operation
            ? advanceJournal(current, { webdav: { ...current.webdav, plan: undefined } }) : current);
          if (retried.has(active.operation)) {
            blocked.add(active.writes[0].file);
            deferredRetry = true;
          } else {
            retried.add(active.operation);
          }
          continue;
        }
        if (await planAgain(active, sent.attempted)) continue;
        await park(active, sent.conflict);
        continue;
      }
      let failed: DavConflict | undefined;
      await commit((current) => {
        if (current.webdav.plan?.operation !== active.operation) return current;
        const merged = rebase(current, { ...current.webdav.files, ...sent.files }, [active.operation]);
        failed = merged.conflict;
        return failed ? current : advanceJournal(merged.journal, {
          webdav: { ...merged.journal.webdav, conflict },
        });
      });
      if (failed) await park(active, failed);
      continue;
    }

    const destinations = pendingFileDestinations(journal);
    const operation = journal.pending.find((candidate) => {
      if (candidate.revision > throughRevision) return false;
      if (!candidate.files.some(({ file }) => blocked.has(file)) && !operationWaitsForFile(candidate, destinations)) return true;
      for (const { file } of candidate.files) blocked.add(file);
      return false;
    });
    if (!operation) break;
    const parked = journal.webdav.parked?.find((plan) => plan.operation === operation.revision);
    if (parked?.uncertainSource) {
      if (await planAgain(parked, true)) continue;
      const source = parked.writes.find(({ file }) => file === parked.uncertainSource)!;
      const server = await fetchFile(transport, source.file);
      if (!conflict?.uncertainMove) {
        conflict = { file: source.file, base: source.observed.text, local: source.target, server: server?.text ?? null, uncertainMove: true };
      }
      for (const { file } of parked.writes) blocked.add(file);
      await commit((current) => saveConflict(current, conflict));
      continue;
    }
    if (parked) {
      await commit((current) => current.webdav.plan || !current.webdav.parked?.some(({ operation }) => operation === parked.operation)
        ? current : advanceJournal(current, {
          webdav: {
            ...current.webdav, plan: parked,
            parked: current.webdav.parked.filter(({ operation }) => operation !== parked.operation),
          },
        }));
      continue;
    }
    const prepared = await prepare(transport, operation, journal);
    if (prepared.conflict) {
      conflict ??= prepared.conflict;
      for (const { file } of operation.files) blocked.add(file);
      await commit((current) => saveConflict(current, conflict));
      continue;
    }
    // An unsent change remains undoable until its plan is recorded.
    checkWriteSizes(transport, prepared.plan.writes);
    let preparedToken: string | undefined;
    await commit((current) => {
      const candidate = current.pending.find(({ revision }) => revision === operation.revision);
      if (current.webdav.plan || !candidate || candidate.kind !== operation.kind ||
        candidate.files.length !== operation.files.length || candidate.files.some(({ file, before, after }, index) => {
          const previous = operation.files[index];
          return file !== previous.file || before !== previous.before || after !== previous.after;
        }) ||
        operationWaitsForFile(candidate, pendingFileDestinations(current))) return current;
      const next = advanceJournal(current, { webdav: { ...current.webdav, plan: prepared.plan, conflict } });
      preparedToken = next.token;
      return next;
    });
    if (journal.token === preparedToken) freshPlan = operation.revision;
  }

  const baseline = journal.webdav.files;
  const { pulled, replaced, kept } = await pullCollection(transport, journal, async (change) => {
    await commit(change);
    return journal;
  });
  const refreshedAt = conflict || verificationFailure || deferredRetry ? undefined : new Date().toISOString();
  await commit((current) => {
    const files = { ...current.webdav.files };
    for (const file of collectionFiles) {
      // A retry can see a newer pull committed by another window.
      if (files[file].etag !== baseline[file].etag || files[file].text !== baseline[file].text) continue;
      if (pulled[file] && !current.pending.some((operation) => operation.files.some((change) => change.file === file))) {
        files[file] = pulled[file];
      }
    }
    const changed = collectionFiles.some((file) => files[file] !== current.webdav.files[file]);
    const deletedLists = current.webdav.deletedLists?.flatMap((list) => !list.creating ? [list]
      : replaced.has(list.file) ? [{ file: list.file, text: list.text }] : kept.has(list.file) ? [] : [list]);
    const settled = JSON.stringify(deletedLists) !== JSON.stringify(current.webdav.deletedLists);
    if (!changed && !settled && !replaced.size && JSON.stringify(current.webdav.conflict) === JSON.stringify(conflict)) return current;
    const merged = changed ? rebase(current, files).journal : current;
    const notices = Array.from(replaced, ([file, { previous, recreated }]) =>
      deletedListNotice(merged.snapshot.collection, file, previous, recreated));
    return advanceJournal(merged, {
      webdav: {
        ...merged.webdav, conflict,
        ...(notices.length ? { notices: [...new Set([...merged.webdav.notices ?? [], ...notices])] } : {}),
        deletedLists: deletedLists?.length ? deletedLists : undefined,
        lastSync: refreshedAt ?? merged.webdav.lastSync,
      },
    });
  });
  if (verificationFailure) throw verificationFailure;
  if (refreshedAt) onRefresh(refreshedAt);
  return journal;
}
