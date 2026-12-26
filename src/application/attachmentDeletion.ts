// SPDX-License-Identifier: MIT
import { attachmentPath, externalLocation, normalizeAttachmentPath } from '../core/models/attachments.ts';
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { readRecords } from '../core/models/collection.ts';
import { recordKey } from '../core/rules/relationships.ts';
import { isStrongEtag } from '../sync/etag.ts';

export type AttachmentDeletion = { path: string; version: string; ready: boolean };

export function isAttachmentDeletion(value: AttachmentDeletion) {
  return !!value && typeof value.path === 'string' && value.path.startsWith('files/') &&
    normalizeAttachmentPath(value.path) === value.path && isStrongEtag(value.version) && typeof value.ready === 'boolean';
}

function links(rows: LocatedRecord[], root?: string) {
  const paths = new Set<string>();
  const prefix = root && root.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase() + '/';
  for (const { record } of rows) {
    for (const { key, value } of record.metadata) {
      const external = key === 'path' && externalLocation(value)?.toLowerCase();
      const path = key === 'file' ? attachmentPath(value) : external && prefix && external.startsWith(prefix)
        ? normalizeAttachmentPath(external.slice(prefix.length)) : undefined;
      if (path) paths.add(path.toLowerCase());
    }
  }
  return paths;
}

export function referencedAttachments(collection: Collection, root?: string) {
  return links(readRecords(collection), root);
}

export function taskAttachments(collection: Collection, item: LocatedRecord, root?: string) {
  const otherLinks = links(readRecords(collection).filter((record) => recordKey(record) !== recordKey(item)), root);
  const paths = new Set(item.record.metadata.flatMap(({ key, value }) => {
    const path = key === 'file' && attachmentPath(value);
    return path && path.startsWith('files/') ? [path] : [];
  }));
  return [...paths].map((path) => ({ path, shared: otherLinks.has(path.toLowerCase()) }));
}
