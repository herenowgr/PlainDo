// SPDX-License-Identifier: MIT
import { saveRecord } from './recordEditor.ts';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { analyzeRelationships, horizonLevel, horizonLinks, metadataValues, recordKey, validRecordId } from '../core/rules/relationships.ts';

type HorizonLevel = 2 | 3 | 4 | 5;
export type HorizonNode = {
  key: string;
  title: string;
  level: HorizonLevel | 'project' | 'action' | 'invalid';
  parent?: string;
  review?: string;
  linkable?: boolean;
};

export function horizonNodes(records: readonly LocatedRecord[], diagnostics: ReadonlyMap<string, readonly string[]>) {
  const { identities, projectsFor, projectWarning } = analyzeRelationships(records);
  return records.flatMap<HorizonNode>((row) => {
    if (row.record.status !== 'open') return [];
    const key = recordKey(row);
    const title = row.record.description || row.raw;
    const problems = diagnostics.get(key)?.[0];
    if (row.file === 'horizons.txt') {
      const level = horizonLevel(row) as HorizonLevel | undefined;
      const [id, ...extra] = metadataValues(row, 'parent');
      const candidate = id && validRecordId(id) && !extra.length ? identities.resolve(id) : undefined;
      const higher = candidate && horizonLevel(candidate);
      const parent = level && higher && higher > level && candidate?.record.status === 'open' ? recordKey(candidate) : undefined;
      const review = problems ?? (!level ? 'Invalid or missing horizon' : !parent && (id || level < 5) ? 'No parent linked' : undefined);
      return [{ key, title, level: level ?? 'invalid', parent, review }];
    }
    if (row.file === 'projects.txt') {
      const [id, ...extra] = metadataValues(row, 'area');
      const candidate = id && validRecordId(id) && !extra.length ? identities.resolve(id) : undefined;
      const parent = candidate?.record.status === 'open' && horizonLevel(candidate) === 2 ? recordKey(candidate) : undefined;
      const problem = identities.issue(row) ?? projectWarning(row);
      return [{ key, title, level: 'project', parent, review: problems ?? problem ?? (!parent ? 'No area linked' : undefined),
        linkable: !parent && !problem && row.record.projects.length === 1 }];
    }
    if (row.file === 'todo.txt') {
      const [project] = projectsFor(row);
      if (project) return [{ key, title, level: 'action', parent: recordKey(project) }];
    }
    return [];
  });
}

export function linkHorizonProject(collection: Collection, records: readonly LocatedRecord[], area: LocatedRecord, project: LocatedRecord) {
  if (area.record.status !== 'open' || horizonLevel(area) !== 2 ||
    project.file !== 'projects.txt' || project.record.status !== 'open') {
    throw new Error('Choose an active project and an open Area of Focus.');
  }
  if (horizonLinks(records, project).area?.record.status === 'open') {
    throw new Error('This project already has an Area of Focus.');
  }
  return saveRecord(collection, { destination: 'projects.txt', source: project, raw: project.raw, links: { area } });
}
