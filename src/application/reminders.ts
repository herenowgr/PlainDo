// SPDX-License-Identifier: MIT
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { metadataValues } from '../core/rules/relationships.ts';

export function dueReminderCounts(records: readonly LocatedRecord[], today: string) {
  const counts: Record<string, number> = {};
  for (const row of records) {
    if ((row.file !== 'todo.txt' && row.file !== 'waitingfor.txt') || row.record.status !== 'open' || !row.record.description) continue;
    const dates = metadataValues(row, 'due');
    const [day] = dates;
    if (dates.length !== 1 || !isCalendarDate(day) || day < today) continue;
    counts[day] = (counts[day] ?? 0) + 1;
  }
  return counts;
}
