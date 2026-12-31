// SPDX-License-Identifier: MIT
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { indexIdentities, metadataValues, newRecordId, recordKey, validRecordId } from '../core/rules/relationships.ts';
import { applyChanges } from './collectionEdits.ts';
import { createLinkRemoval, maxRemovedAdditions, newLinkOperationId } from './projectCalendarLinks.ts';
import type { ProjectedCalendarLink } from './projectCalendarLinks.ts';

export type ObservedTransferProjects = { collection: string; links: readonly ProjectedCalendarLink[] };

function activeProjects(records: readonly LocatedRecord[], tag: string) {
  return records.filter(({ file, record }) => file === 'projects.txt' && record.status === 'open' && record.projects.includes(tag));
}

export function transferProjectChoices(records: readonly LocatedRecord[], tags: readonly string[]) {
  const identities = indexIdentities(records);
  return [...new Set(tags)].map((tag) => {
    const matches = activeProjects(records, tag);
    if (!matches.length) return { tag };
    const [row] = matches;
    const id = metadataValues(row, 'id')[0];
    if (matches.length !== 1 || row.record.projects.length !== 1 || identities.issue(row) || id && !validRecordId(id)) {
      return { tag, problem: `Resolve the active project for +${tag} before moving this item.` };
    }
    return { tag, row, id, title: row.record.description || `+${tag}` };
  });
}

export function planCalendarProjectAdditions(collection: Collection, item: LocatedRecord, selectedTag?: string) {
  const tags = [...new Set(item.record.projects)];
  const needsChoice = item.file === 'todo.txt' && tags.length > 1;
  if (needsChoice && (!selectedTag || !tags.includes(selectedTag))) {
    throw new Error('Choose the project for this action before moving it.');
  }
  const records = readRecords(collection);
  const identities = indexIdentities(records);
  const choices = transferProjectChoices(records, needsChoice ? [selectedTag!] : tags);
  const changes = new Map<string, string>();
  const assigned = new Set<string>();
  const projects = choices.flatMap(({ row, tag, id, problem }) => {
    if (problem) throw new Error(problem);
    if (!row) return [];
    const project = id ?? newRecordId((candidate) => identities.isReserved(candidate) || assigned.has(candidate), 'projects.txt');
    if (!id) {
      assigned.add(project);
      changes.set(recordKey(row), `${row.raw.trimEnd()} id:${project}`);
    }
    return [{ project, tag, operationId: newLinkOperationId() }];
  });
  return { collection: changes.size ? applyChanges(collection, changes) : collection, projects };
}

/** Project links are stable across renames. Only an unambiguous active record can supply a list tag. */
export function resolveTransferProjectIds(records: readonly LocatedRecord[], ids: readonly string[]) {
  if (!ids.length) return [];
  const identities = indexIdentities(records);
  return [...new Set(ids)].map((project) => {
    const row = identities.resolve(project);
    const tag = row?.record.projects[0];
    if (!row || row.file !== 'projects.txt' || row.record.status !== 'open' || !tag ||
        row.record.projects.length !== 1 || activeProjects(records, tag).length !== 1) return { project };
    return { project, tag, title: row.record.description || `+${tag}` };
  });
}

export function planCalendarProjectRemovals(collection: Collection, observed: ObservedTransferProjects, tags: readonly string[], single: boolean) {
  const ids = observed.links.map(({ project }) => project);
  const resolved = resolveTransferProjectIds(readRecords(collection), ids).flatMap(({ project, tag }) => tag ? [{ project, tag }] : []);
  const projects = resolved.filter(({ tag }) => tags.includes(tag));
  if (single ? resolved.length > 0 && projects.length !== 1 : projects.length !== resolved.length) {
    throw new Error(single ? 'Choose one of the linked projects for this action.' : 'The linked projects changed. Reopen this move to review their current tags.');
  }
  const selected = new Set(projects.map(({ project }) => project));
  const removals = observed.links.flatMap(({ project, additions }) => {
    if (!selected.has(project)) return [];
    const operations = [];
    for (let start = 0; start < additions.length; start += maxRemovedAdditions) {
      const { id, text } = createLinkRemoval({ project, additions: additions.slice(start, start + maxRemovedAdditions) });
      operations.push({ id, text });
    }
    return operations;
  });
  return removals.length ? { collection: observed.collection, projects, removals } : undefined;
}
