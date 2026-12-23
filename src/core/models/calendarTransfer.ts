// SPDX-License-Identifier: MIT
import { collectionFiles } from './document.ts';
import type { CollectionFile } from './document.ts';

type TransferAccount = { endpoint: string; username: string };
type TransferRecord = { file: CollectionFile; raw: string };
type TransferEvent = { calendar: string; url: string; data: string };

export type CalendarTransfer = {
  id: string;
  account: TransferAccount;
  title: string;
  record: TransferRecord;
  event: TransferEvent;
} & (
  | { direction: 'to-calendar'; removal?: number; omitTaskFields?: true }
  | { direction: 'to-list'; addition: number; sourceTag: string; occurrence?: { etag: string; data: string };
    /** This device has asked the calendar to remove the original. */ removing?: boolean }
);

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
          typeof item.occurrence?.etag === 'string' && typeof item.occurrence.data === 'string'));
}

export function sameTransferAccount(first: TransferAccount, second: TransferAccount) {
  return first.endpoint === second.endpoint && first.username === second.username;
}
