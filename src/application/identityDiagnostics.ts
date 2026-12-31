// SPDX-License-Identifier: MIT
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { indexIdentities, metadataValues } from '../core/rules/relationships.ts';

export function identityLocations(records: readonly LocatedRecord[]) {
  return indexIdentities(records).rowsById;
}

export function describeIdentityLocations(rows: readonly LocatedRecord[]) {
  return rows.map(({ file, line }) => `${file} line ${line + 1}`).join(', ');
}

export function identityProblems(row: LocatedRecord, locations: ReturnType<typeof identityLocations>) {
  const ids = metadataValues(row, 'id');
  const problems = [];
  if (ids.length > 1) problems.push(`More than one id: field (${ids.join(', ')}). Keep one.`);
  for (const id of new Set(ids)) {
    const others = locations.get(id)?.filter(({ file, line }) => file !== row.file || line !== row.line) ?? [];
    if (others.length) {
      problems.push(`The ID ${id} is used by more than one record. Other locations: ${describeIdentityLocations(others)}.`);
    }
  }
  return problems;
}
