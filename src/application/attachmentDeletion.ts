// SPDX-License-Identifier: MIT
import { attachmentPath, externalLocation, normalizeAttachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { recordKey } from '../core/rules/relationships.ts';
import { isStrongEtag } from '../sync/etag.ts';

export type AttachmentDeletion = { path: string; version: string; ready: boolean };
export type SameFile = (from: string, other: string) => Promise<boolean>;

export function posixFolder(root?: string) {
  return typeof root === 'string' && root.startsWith('/') && !root.startsWith('//');
}

export function isAttachmentDeletion(value: AttachmentDeletion) {
  return !!value && typeof value.path === 'string' && value.path.startsWith('files/') &&
    normalizeAttachmentPath(value.path) === value.path && isStrongEtag(value.version) && typeof value.ready === 'boolean';
}

// The journal needs a synchronous key. Fold σ and ς together without
// expanding a single filename character such as ß into two characters.
export function attachmentKey(path: string) {
  const upper = path.toUpperCase();
  if (upper.length === path.length) return upper;
  return Array.from(path, (letter) => {
    const folded = letter.toUpperCase();
    return folded.length === letter.length ? folded : letter;
  }).join('');
}

export function collectionAttachment(key: string, value: string, root?: string) {
  if (key === 'file') return attachmentPath(value);
  if (key !== 'path' || !root) return;
  const external = externalLocation(value);
  const prefix = root.replaceAll('\\', '/').replace(/\/+$/u, '') + '/';
  if (external && (posixFolder(prefix) ? external.startsWith(prefix)
    : attachmentKey(external.slice(0, prefix.length)) === attachmentKey(prefix))) {
    return normalizeAttachmentPath(external.slice(prefix.length));
  }
}

function* attachmentPaths(collection: Collection, root?: string, except?: LocatedRecord) {
  const skip = except && recordKey(except);
  for (const row of readRecords(collection)) {
    if (skip && recordKey(row) === skip) continue;
    const { record } = row;
    for (const { key, value } of record.metadata) {
      const path = collectionAttachment(key, value, root);
      if (path) yield path;
    }
  }
}

export function attachmentLinks(collection: Collection, root?: string, except?: LocatedRecord) {
  return new Set(attachmentPaths(collection, root, except));
}

export function unchangedAttachmentLinks(before: Collection, after: Collection, path: string, root?: string) {
  const upper = path.toUpperCase();
  // Count repeated links too. A new task can use an existing spelling.
  const variants = (collection: Collection) =>
    [...attachmentPaths(collection, root)].filter(other => other.toUpperCase() === upper).sort();
  const previous = variants(before);
  const current = variants(after);
  return previous.length === current.length && previous.every((link, index) => link === current[index]);
}

export function referencedAttachments(collection: Collection, root?: string) {
  return new Set(Array.from(attachmentLinks(collection, root), attachmentKey));
}

/** Ask the filesystem only about possible aliases. Preserve the original spelling for this check. */
export async function attachmentInUse(links: Set<string>, path: string, sameFile?: SameFile) {
  if (links.has(path)) return true;
  const upper = path.toUpperCase();
  for (const other of links) {
    if (other.toUpperCase() !== upper) continue;
    if (!sameFile || await sameFile(path, other)) return true;
  }
  return false;
}

export async function attachmentLinkCounts(records: LocatedRecord[], paths: string[], root: string, sameFile?: SameFile) {
  const keyFor = sameFile ? (path: string) => path.toUpperCase() : attachmentKey;
  const listed = new Map(paths.map(path => [path, new Set<LocatedRecord>()]));
  const index = new Map(paths.map(path => [keyFor(path), new Map<string, Set<LocatedRecord>>()]));
  for (const row of records) for (const { key, value } of row.record.metadata) {
    const path = collectionAttachment(key, value, root);
    if (!path) continue;
    const exact = listed.get(path);
    if (exact) { exact.add(row); continue; }
    const variants = index.get(keyFor(path));
    if (variants) variants.set(path, (variants.get(path) ?? new Set<LocatedRecord>()).add(row));
  }
  const counts = new Map<string, number>();
  for (const [path, linked] of listed) {
    for (const [other, rows] of index.get(keyFor(path)) ?? []) {
      if (sameFile && !await sameFile(path, other).catch(() => false)) continue;
      for (const row of rows) linked.add(row);
    }
    counts.set(path, linked.size);
  }
  return counts;
}

export function taskFilePaths(item: LocatedRecord) {
  return [...new Set(item.record.metadata.flatMap(({ key, value }) => {
    const path = key === 'file' && attachmentPath(value);
    return path && path.startsWith('files/') ? [path] : [];
  }))];
}

export function taskAttachments(collection: Collection, item: LocatedRecord, root?: string) {
  const otherLinks = new Set(Array.from(attachmentLinks(collection, root, item), attachmentKey));
  return taskFilePaths(item).map((path) => ({ path, shared: otherLinks.has(attachmentKey(path)) }));
}

export async function deleteLinkedAttachment(actions: {
  inspect: (row: LocatedRecord, path: string) => Promise<{ shared: boolean; version?: string }>;
  remove: (row: LocatedRecord, link: string, version: string) => Promise<boolean>;
}, row: LocatedRecord, link: string, path: string) {
  const { shared, version } = await actions.inspect(row, path);
  if (shared) return 'shared';
  if (!version) return 'missing';
  return await actions.remove(row, link, version) ? 'deleted' : 'failed';
}
