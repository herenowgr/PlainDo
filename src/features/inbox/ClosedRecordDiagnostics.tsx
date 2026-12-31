// SPDX-License-Identifier: MIT
import { Check } from 'lucide-react';
import { createContext } from 'react';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { metadataValues } from '@plaindo/gtdtxt-core/rules/nextActions';
import { formatListDate } from '../calendar/dayLabels.ts';

export const RecordDiagnosticsContext = createContext<ReadonlyMap<string, readonly string[]> | null>(null);

export function closedRecordPriority(row: LocatedRecord): string | undefined {
  if (row.record.priority) return row.record.priority;
  const legacy = metadataValues(row, 'pri');
  return legacy.length === 1 && /^[A-Z]$/.test(legacy[0]) ? legacy[0] : undefined;
}

export function closedLabel({ status, closureDate }: LocatedRecord['record'], today: string) {
  const date = closureDate && formatListDate(closureDate, today);
  if (status === 'cancelled') return date ? `Cancelled ${date}` : 'Cancelled';
  return <><Check className="success-check" aria-hidden size={16} />{date ? `Completed ${date}` : 'Completed'}</>;
}

export function ClosedRecordDiagnostics({ problems }: { problems?: readonly string[] }) {
  if (!problems?.length) return null;
  return <details className="closed-record-diagnostics">
    <summary className="record-review-warning">Record details need review</summary>
    <ul>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
  </details>;
}
