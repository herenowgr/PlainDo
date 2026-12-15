// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { readRecords } from '../../core/models/collection.ts';
import { linksPendingAttachments } from '../../application/attachments.ts';
import type { Collection, LocatedRecord } from '../../core/models/collection.ts';
import { collectionFiles } from '../../core/models/document.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { parseDocument } from '../../core/parser/parseDocument.ts';
import { dependencyIds, indexIdentities, metadataValues, newRecordId } from '../../core/rules/relationships.ts';
import { rewriteTokens } from '../../core/serializer/recordText.ts';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { readListFiles } from './client.ts';
import { mergeText, replacesSameFields } from './merge.ts';
import { additionFirst, removedOccurrences } from './sync.ts';
import type { DavTransport, RemoteFile, ResolutionWrite } from './types.ts';

type Version = { file: CollectionFile; base: string; local: string; server: RemoteFile | null; deviceTarget?: string };
export type ConflictReview = {
  token: string;
  operations: number[];
  versions: Version[];
  remote: Record<CollectionFile, RemoteFile | null>;
  uncertainMove?: true;
  moveIds?: string[];
  serverTargets?: Partial<Collection>;
  duplicate?: { file: CollectionFile; raw: string; id: string; newId: string };
};
export type ConflictChoice =
  | { kind: 'device' | 'server' | 'both' }
  | { kind: 'edit'; contents: Partial<Collection> };

function collectionText(files: ConflictReview['remote']): Collection {
  return Object.fromEntries(collectionFiles.map((file) => [file, files[file]?.text ?? ''])) as Collection;
}

function replacement(original: string, modified: string): number | undefined {
  const before = parseDocument(original);
  const after = parseDocument(modified);
  if (before.bom !== after.bom || before.lines.length !== after.lines.length) return;
  const changes = before.lines.flatMap((line, index) =>
    line.raw === after.lines[index].raw && line.ending === after.lines[index].ending ? [] : [index]);
  return changes.length === 1 ? changes[0] : undefined;
}

function deviceVersion(base: string, local: string, server: string): string | undefined {
  const merged = mergeText(base, local, server);
  if (merged !== undefined) return merged;
  const original = parseDocument(base);
  const device = parseDocument(local);
  const remote = parseDocument(server);
  if (original.lines.length !== device.lines.length || original.lines.length !== remote.lines.length) return;
  // When every position still has its original identity, preserve edits to other records.
  const ids = original.lines.map(({ record }) => record?.metadata.filter(({ key }) => key === 'id'));
  const unique = new Set(ids.flatMap((fields) => fields?.length === 1 ? [fields[0].value] : []));
  if (original.lines.length > 1 && (unique.size !== ids.length || ![device, remote].every(({ lines }) => lines.every((line, index) => {
    const fields = line.record?.metadata.filter(({ key }) => key === 'id');
    return fields?.length === 1 && fields[0].value === ids[index]?.[0].value;
  })))) return;
  const bom = device.bom === original.bom ? remote.bom : device.bom;
  const lines = original.lines.map((line, index) => {
    const mine = device.lines[index];
    const theirs = remote.lines[index];
    const text = ({ raw, ending }: typeof line) => raw + ending;
    return mergeText(text(line), text(mine), text(theirs)) ??
      (replacesSameFields(line.raw, mine.raw, theirs.raw)
        ? mine.raw + (mine.ending === line.ending ? theirs.ending : mine.ending)
        : undefined);
  });
  if (lines.every((line) => line !== undefined)) return bom + lines.join('');
}

function duplicateCandidate(versions: Version[], remote: Collection, local: Collection): ConflictReview['duplicate'] {
  const [version] = versions;
  if (versions.length !== 1 || version.file !== 'todo.txt' || !version.server) return;
  const line = replacement(version.base, version.local);
  if (line === undefined || replacement(version.base, version.server.text) !== line) return;
  const atLine = (rows: LocatedRecord[]) => rows.find((row) => row.file === version.file && row.line === line);
  const remoteRows = readRecords(remote);
  const localRows = readRecords(local);
  const original = parseDocument(version.base).lines[line].record;
  const server = atLine(remoteRows);
  const device = atLine(localRows);
  if (!original || !server || !device) return;
  const [id, ...otherIds] = metadataValues(device, 'id');
  if (!id || otherIds.length || !original.metadata.some((field) => field.key === 'id' && field.value === id) ||
      indexIdentities(remoteRows).resolve(id) !== server || indexIdentities(localRows).resolve(id) !== device) return;
  const safeFields = new Set(['id', 'due', 't', 'est']);
  if ([original, server.record, device.record].some((record) => record.status !== 'open' || record.projects.length ||
    record.metadata.some(({ key }) => !safeFields.has(key)))) return;
  if ([...remoteRows, ...localRows].some((row) => metadataValues(row, 'parent').includes(id) || dependencyIds(row).includes(id))) return;
  const taken = new Set([...remoteRows, ...localRows].flatMap((row) => metadataValues(row, 'id')));
  return { file: version.file, id, raw: device.raw, newId: newRecordId((candidate) => taken.has(candidate)) };
}

export async function reviewConflict(journal: JournalDocument, transport: DavTransport): Promise<ConflictReview> {
  const state = journal.webdav;
  if (!state?.conflict) throw new Error('This conflict has already changed. Sync again.');
  const { conflict, resolution, plan } = state;
  const affected = new Set<CollectionFile>([conflict.file, ...(resolution?.writes.map(({ file }) => file) ?? [])]);
  const operations = new Set<number>(resolution?.operations);
  const remote = {} as ConflictReview['remote'];
  for await (const { file, result } of readListFiles(transport, collectionFiles)) {
    if (result.status === 'rejected') throw result.reason;
    remote[file] = result.value;
  }
  const remoteText = collectionText(remote);
  const moveIds = new Set<string>();
  const ambiguousFiles = new Set<CollectionFile>();
  if (conflict.uncertainMove) {
    const changedLines = new Set<string>();
    for (const operation of journal.pending.filter(({ revision, files }) =>
      operations.has(revision) || files.some(({ file }) => file === conflict.file))) {
      for (const { before, after } of operation.files) {
        const previous = parseDocument(before).lines.map(({ raw }) => raw);
        const next = parseDocument(after).lines.map(({ raw }) => raw);
        for (const raw of removedOccurrences(previous, next)) changedLines.add(raw);
        for (const raw of removedOccurrences(next, previous)) changedLines.add(raw);
      }
    }
    for (const row of parseDocument([...changedLines].join('\n')).lines) {
      for (const { key, value } of row.record?.metadata ?? []) if (key === 'id') moveIds.add(value);
    }
    const rawMatches = new Map<string, LocatedRecord[]>();
    for (const row of readRecords(remoteText)) {
      if (changedLines.has(row.raw) || metadataValues(row, 'id').some((id) => moveIds.has(id))) affected.add(row.file);
      if (changedLines.has(row.raw) && !metadataValues(row, 'id').length) {
        const matches = rawMatches.get(row.raw) ?? [];
        matches.push(row);
        rawMatches.set(row.raw, matches);
      }
    }
    for (const matches of rawMatches.values()) {
      if (matches.length > 1) for (const { file } of matches) ambiguousFiles.add(file);
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const operation of journal.pending) {
      if (!operations.has(operation.revision) && !operation.files.some(({ file }) => affected.has(file))) continue;
      operations.add(operation.revision);
      for (const { file } of operation.files) {
        if (affected.has(file)) continue;
        affected.add(file);
        grew = true;
      }
    }
  }
  const versions = collectionFiles.filter((file) => affected.has(file)).map((file): Version => {
    const staged = resolution?.writes.find((write) => write.file === file);
    const base = staged ? staged.observed?.text ?? '' : state.files[file].text;
    const local = staged?.target ?? journal.snapshot.collection[file];
    const server = remote[file];
    const deviceTarget = ambiguousFiles.has(file) ? undefined : server ? deviceVersion(base, local, server.text) : local;
    return { file, base, local, server, deviceTarget };
  });

  const normalPlans = [...(plan ? [plan] : []), ...state.parked ?? []]
    .filter(({ operation }) => operations.has(operation));
  const resolutionApplied = resolution?.writes.every(({ file, target }) => remote[file]?.text === target);
  const interruptedWrites = resolutionApplied ? [] : [...(resolution ? [resolution] : []), ...normalPlans]
    .filter(({ writes }) => writes.some(({ file, target }) => remote[file]?.text !== target))
    .flatMap(({ writes }) => writes);
  const serverTargets: Partial<Collection> = {};
  let allowServer = !conflict.uncertainMove && versions.every((version) => version.server !== null);
  for (const { file, server } of versions) {
    if (!server) continue;
    let text = server.text;
    for (const staged of interruptedWrites.filter((write) => write.file === file)) {
      if (text === staged.observed?.text) continue;
      // Reverse staged writes in order from newest to oldest, using only exact matches.
      if (staged.observed && text === staged.target) {
        text = staged.observed.text;
      } else if (file !== conflict.file || additionFirst(staged) === 0 || !staged.observed) {
        allowServer = false;
      }
    }
    serverTargets[file] = text;
  }
  return {
    token: journal.token, operations: [...operations], versions, remote,
    uncertainMove: conflict.uncertainMove,
    moveIds: moveIds.size ? [...moveIds] : undefined,
    serverTargets: allowServer ? serverTargets : undefined,
    duplicate: conflict.uncertainMove || interruptedWrites.length || collectionFiles.some((file) => !remote[file])
      ? undefined : duplicateCandidate(versions, remoteText, journal.snapshot.collection),
  };
}

export function preserveEditorEndings(original: string, edited: string): string {
  const normalize = (text: string) => text.replace(/\r\n?/gu, '\n');
  if (normalize(original) === normalize(edited)) return original;
  const before = parseDocument(original);
  const after = parseDocument(normalize(edited));
  const fallback = before.lines.find(({ ending }) => ending)?.ending ?? '\n';
  let start = 0;
  while (start < before.lines.length && start < after.lines.length && before.lines[start].raw === after.lines[start].raw) start++;
  let end = 0;
  while (end < before.lines.length - start && end < after.lines.length - start &&
    before.lines[before.lines.length - 1 - end].raw === after.lines[after.lines.length - 1 - end].raw) end++;
  return after.bom + after.lines.map((line, index) => {
    const suffix = after.lines.length - 1 - index;
    const previous = index < start || before.lines.length === after.lines.length ? before.lines[index]
      : suffix < end ? before.lines[before.lines.length - 1 - suffix] : undefined;
    return line.raw + (line.ending ? previous?.ending || fallback : '');
  }).join('');
}

function append(original: string, raw: string) {
  const lines = parseDocument(original).lines;
  const ending = lines.find((line) => line.ending)?.ending ?? '\n';
  return original + (lines.length && !lines.at(-1)?.ending ? ending : '') + raw + (lines.at(-1)?.ending ?? '');
}

export function resolutionTarget(review: ConflictReview, choice: ConflictChoice): Partial<Collection> {
  if (review.uncertainMove && choice.kind !== 'edit') throw new Error('Review the current lists before resolving this move.');
  if (choice.kind === 'server') {
    if (!review.serverTargets) throw new Error('Review and edit the affected files before resolving this conflict.');
    return review.serverTargets;
  }
  if (choice.kind === 'both') {
    if (!review.duplicate) throw new Error('Keeping both versions would make the record identity or links ambiguous.');
    const { file, raw, id, newId } = review.duplicate;
    return { [file]: append(review.remote[file]!.text, rewriteTokens(raw, (token) => token === `id:${id}` ? `id:${newId}` : token)) };
  }
  return Object.fromEntries(review.versions.map(({ file, deviceTarget }) => {
    const edited = choice.kind === 'edit' ? choice.contents[file] : undefined;
    if (deviceTarget === undefined && edited === undefined) {
      throw new Error(`Review and edit ${file} to preserve unrelated server changes.`);
    }
    const original = deviceTarget ?? review.remote[file]?.text ?? '';
    return [file, edited === undefined ? original : preserveEditorEndings(original, edited)];
  }));
}

function identityCounts(collection: Collection) {
  const counts = new Map<string, number>();
  for (const row of readRecords(collection)) {
    for (const id of metadataValues(row, 'id')) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export async function saveConflictResolution(
  store: JournalStore, transport: DavTransport, review: ConflictReview, choice: ConflictChoice,
) {
  const current = await store.read();
  if (!current?.webdav?.conflict || current.token !== review.token) throw new Error('The saved versions changed. Open the conflict again.');
  const target = resolutionTarget(review, choice);
  if (linksPendingAttachments(Object.values(target), current.uploads ?? [])) {
    throw new Error('Sync the pending attachments before applying this resolution.');
  }
  for await (const { file, result } of readListFiles(transport, collectionFiles, review.remote)) {
    if (result.status === 'rejected') throw result.reason;
    const actual = result.value;
    if (actual?.etag !== review.remote[file]?.etag || actual?.text !== review.remote[file]?.text) {
      throw new Error('The server version changed. Open the conflict again.');
    }
  }
  const remoteText = collectionText(review.remote);
  const previous = identityCounts(remoteText);
  for (const [id, count] of identityCounts({ ...remoteText, ...target })) {
    if (count > 1 && (review.moveIds?.includes(id) || count > (previous.get(id) ?? 0))) {
      throw new Error(`The result would duplicate the ID ${id}. Edit the affected files before saving.`);
    }
  }
  const writes: ResolutionWrite[] = review.versions.map(({ file, server }) => ({ file, observed: server, target: target[file]! }));
  const resolution = { operations: review.operations, writes: writes.sort((a, b) => additionFirst(a) - additionFirst(b)) };
  const next = advanceJournal(current, { webdav: { ...current.webdav, resolution } });
  const result = await store.compareAndWrite(current.revision, next);
  if (!result.saved || !result.current) throw new Error('The saved versions changed. Open the conflict again.');
  return result.current;
}
