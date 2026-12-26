// SPDX-License-Identifier: MIT
import { collectionFiles } from './document.ts';
import type { CollectionFile } from './document.ts';

type TransferAccount = { endpoint: string; username: string };
type TransferRecord = { file: CollectionFile; raw: string };
type TransferEvent = { calendar: string; url: string; data: string };
export type TransferLinkOperation = { id: string; text: string };
type MoveToCalendarProjects = {
  collection: string;
  projects: readonly { project: string; tag: string; operationId: string }[];
  operations?: readonly TransferLinkOperation[];
};
type MoveToListProjects = {
  collection: string;
  projects: readonly { project: string; tag: string }[];
  removals: readonly TransferLinkOperation[];
  /** A successful response proves this device's write even if the following read must be retried. */
  sourceWriteConfirmed?: true;
};

export type CalendarTransfer = {
  id: string;
  account: TransferAccount;
  title: string;
  record: TransferRecord;
  event: TransferEvent;
} & (
  | { direction: 'to-calendar'; removal?: number; omitTaskFields?: true; projectLinks?: MoveToCalendarProjects }
  | { direction: 'to-list'; addition: number; sourceTag: string; occurrence?: { etag: string; data: string };
    /** This device has asked the calendar to remove the original. */ removing?: boolean; projectLinks?: MoveToListProjects }
);

const operationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const projectId = /^[tpwh]\d+$/u;
const operations = (value: readonly TransferLinkOperation[]) => Array.isArray(value) &&
  value.every((entry) => !!entry && typeof entry.text === 'string' && entry.text.length <= 16 * 1024 &&
    typeof entry.id === 'string' && operationId.test(entry.id));

function hasValidProjects(item: CalendarTransfer) {
  const plan = item.projectLinks;
  if (plan === undefined) return true;
  if (!plan || typeof plan.collection !== 'string' || !Array.isArray(plan.projects) || !plan.projects.every((entry) =>
    !!entry && typeof entry.project === 'string' && projectId.test(entry.project) && typeof entry.tag === 'string' && !!entry.tag)) return false;
  if (item.direction === 'to-calendar') {
    const plan = item.projectLinks!;
    return plan.projects.length > 0 && plan.projects.every(({ operationId: id }) => typeof id === 'string' && operationId.test(id)) &&
      (plan.operations === undefined || operations(plan.operations));
  }
  const reverse = item.projectLinks!;
  return operations(reverse.removals) && (reverse.sourceWriteConfirmed === undefined || reverse.sourceWriteConfirmed === true);
}

export function isCalendarTransfer(value: unknown): value is CalendarTransfer {
  const item = value as CalendarTransfer | null;
  return !!item && typeof item.id === 'string' && typeof item.title === 'string' &&
    typeof item.account?.endpoint === 'string' && typeof item.account.username === 'string' &&
    collectionFiles.includes(item.record?.file) && typeof item.record.raw === 'string' &&
    typeof item.event?.calendar === 'string' && typeof item.event.url === 'string' && typeof item.event.data === 'string' &&
    (item.direction === 'to-calendar'
      ? (item.removal === undefined || Number.isSafeInteger(item.removal)) &&
        (item.omitTaskFields === undefined || item.omitTaskFields === true)
      : item.direction === 'to-list' && Number.isSafeInteger(item.addition) && typeof item.sourceTag === 'string' &&
        (item.removing === undefined || typeof item.removing === 'boolean') &&
        (item.occurrence === undefined || item.sourceTag === '' &&
          typeof item.occurrence?.etag === 'string' && typeof item.occurrence.data === 'string')) && hasValidProjects(item);
}

export function sameTransferAccount(first: TransferAccount, second: TransferAccount) {
  return first.endpoint === second.endpoint && first.username === second.username;
}
