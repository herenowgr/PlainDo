// SPDX-License-Identifier: MIT
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { omitMetadata, rewriteTokens } from '@plaindo/gtdtxt-core/serializer/recordText';
import { saveRecord } from '@plaindo/gtdtxt-core/editor';
import type { RelationshipDraft } from '@plaindo/gtdtxt-core/editor';
import { dependencyIds, indexIdentities, metadataValues, recordKey, validNewRecordId } from '../core/rules/relationships.ts';

export * from '@plaindo/gtdtxt-core/editor';
export { listNames } from '../core/models/document.ts';

export function saveRecordWithParentDraft(collection: Collection, options: Parameters<typeof saveRecord>[1],
  parent?: LocatedRecord, draft?: string) {
  const target = options.links?.parent;
  if (!draft || parent?.file !== 'todo.txt' || !target || 'id' in target || recordKey(target) !== recordKey(parent) ||
      target.raw !== parent.raw || metadataValues(parent, 'id').length) return saveRecord(collection, options);

  const draftRecord = parseRecord(draft, parent.file);
  const ids = draftRecord?.metadata.filter(({ key }) => key === 'id') ?? [];
  const id = ids[0]?.value;
  if (ids.length !== 1 || !id || !validNewRecordId(id, parent.file)) return saveRecord(collection, options);

  const records = readRecords(collection);
  const child = parseRecord(options.raw, options.destination);
  if (child) records.push({ file: options.destination, line: -1, raw: options.raw, record: child });
  if (records.find(row => recordKey(row) === recordKey(parent))?.raw !== parent.raw ||
      indexIdentities(records).isReserved(id) ||
      [options.links?.area, ...options.links?.after ?? []].some(link => link && 'id' in link && link.id === id)) {
    return saveRecord(collection, options);
  }

  // Save just the ID with the child. The rest of the parent's draft stays in the editor.
  const content = parent.raw.trimEnd();
  const raw = `${content} id:${id}${parent.raw.slice(content.length)}`;
  const withParentId = saveRecord(collection, { destination: parent.file, source: parent, raw });
  return saveRecord(withParentId, { ...options, links: { ...options.links, parent: { id } } });
}

export function parentAfterSubtask(parent: LocatedRecord, before: readonly LocatedRecord[], saved: Collection) {
  const sameLine = (row: LocatedRecord) => row.file === parent.file && row.line === parent.line;
  // Only accept an ID created by this save. Keep stale sources for the normal conflict check.
  if (metadataValues(parent, 'id').length || before.find(sameLine)?.raw !== parent.raw) return parent;
  const updated = readRecords(saved).find(sameLine);
  return updated && metadataValues(updated, 'id').length ? updated : parent;
}

/** Carries the ID that the first subtask gave the parent into a plain-text draft, so saving the draft keeps the link. */
export function plainTextAfterSubtask(raw: string, before: LocatedRecord, after: LocatedRecord) {
  if (raw === before.raw) return after.raw;
  if (after === before) return raw;
  const id = `id:${metadataValues(after, 'id')[0]}`;
  let replaced = false;
  const updated = raw.replace(/(^|\s+)id:\S+/gu, (_match, space: string) => {
    if (replaced) return '';
    replaced = true;
    return space + id;
  });
  return replaced ? updated : `${raw.trimEnd()} ${id}`;
}

export function rebaseDraftPrerequisites(before: LocatedRecord, after: LocatedRecord) {
  const previous = dependencyIds(before);
  const current = dependencyIds(after);
  const removed = previous.filter(id => !current.includes(id));
  const restored = current.filter(id => !previous.includes(id));
  if (!removed.length && !restored.length) return;
  return {
    line(raw?: string) {
      if (raw === undefined) return;
      const afterField = new Set(['after']);
      if (raw === before.raw && omitMetadata(before.raw, afterField) === omitMetadata(after.raw, afterField)) return after.raw;
      const record = parseRecord(raw, before.file);
      if (!record) return raw;
      const missing = restored.filter(id => !dependencyIds({ ...before, record }).includes(id));
      const updated = rewriteTokens(raw, token => {
        if (!token.startsWith('after:')) return token;
        const ids = token.slice(6).split(',');
        const next = [...ids.filter(id => !removed.includes(id)), ...missing.splice(0)];
        return next.length ? `after:${next.join(',')}` : null;
      });
      if (!missing.length) return updated;
      const content = updated.trimEnd();
      return `${content} after:${missing.join(',')}${updated.slice(content.length)}`;
    },
    links(draft: RelationshipDraft) {
      const targets = draft.after;
      if (targets === undefined) return draft;
      const idOf = (target: typeof targets[number]) => 'id' in target ? target.id
        : parseRecord(target.raw, target.file)?.metadata.find(({ key }) => key === 'id')?.value;
      return { ...draft, after: [
        ...targets.filter(target => !removed.includes(idOf(target) ?? '')),
        ...restored.filter(id => !targets.some(target => idOf(target) === id)).map(id => ({ id })),
      ] };
    },
  };
}
