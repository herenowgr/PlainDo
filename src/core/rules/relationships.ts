// SPDX-License-Identifier: MIT
import { dependencyIds, indexIdentities, metadataValues, newRecordId } from '@plaindo/gtdtxt-core/rules/relationships';
import type { LocatedRecord } from '../models/collection.ts';

export * from '@plaindo/gtdtxt-core/rules/relationships';

export function newActionId(records: readonly LocatedRecord[]): string {
  const identities = indexIdentities(records);
  if ('isReserved' in identities && typeof identities.isReserved === 'function') {
    return newRecordId(identities.isReserved as (id: string) => boolean);
  }
  // The published v0.1.0 Core indexes assigned IDs only.
  const referenced = new Set(records.flatMap((row) => [
    ...dependencyIds(row), ...metadataValues(row, 'parent'), ...metadataValues(row, 'area'),
  ]));
  return newRecordId((id) => identities.has(id) || referenced.has(id));
}
