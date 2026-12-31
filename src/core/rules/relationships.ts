// SPDX-License-Identifier: MIT
import { indexIdentities, newRecordId } from '@plaindo/gtdtxt-core/rules/relationships';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';

export * from '@plaindo/gtdtxt-core/rules/relationships';

export function newActionId(records: readonly LocatedRecord[]): string {
  return newRecordId(indexIdentities(records).isReserved);
}
