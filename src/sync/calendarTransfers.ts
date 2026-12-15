// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { isAndroidCalendarAddress, matchesAndroidWrite } from '../calendar/androidEvents.ts';
import { removeTransferredRecord, transferableRecord } from '../application/calendarTransfers.ts';
import { canWriteCalendar } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import type { EventResource } from '../calendar/events.ts';
import { sameTransferAccount } from '../core/models/calendarTransfer.ts';
import type { CalendarTransfer } from '../core/models/calendarTransfer.ts';
import { collectionFiles } from '../core/models/document.ts';
import type { Collection } from '../core/models/collection.ts';
import { parseDocument, parseRecord } from '../core/parser/parseDocument.ts';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';
import { changeCalendarEvent, createCalendarEvent, matchesOpenXchangeWrite, readCalendarEvent, sameCalendarData } from './caldav/events.ts';
import type { EventTransport } from './caldav/events.ts';
import type { CalendarCache } from './caldav/offline.ts';
import { fetchFile } from './webdav/client.ts';
import type { DavTransport } from './webdav/types.ts';

export type TransferCalendarSide = {
  account: CalendarAccount;
  transport: EventTransport;
  readCache: () => Promise<CalendarCache>;
  storeReceipt: (url: string, remote: EventResource | null) => Promise<unknown>;
  serialize: (task: () => Promise<void>) => Promise<void>;
  refresh: () => void;
};

type CalendarDestination = TransferCalendarSide | ((transfer: CalendarTransfer) => TransferCalendarSide | undefined) | undefined;

function calendarFor(destination: CalendarDestination, transfer: CalendarTransfer) {
  const calendar = typeof destination === 'function' ? destination(transfer) : destination;
  return calendar && sameTransferAccount(transfer.account, calendar.account) ? calendar : undefined;
}

function matchingRecord(text: string, transfer: CalendarTransfer) {
  const matches = parseDocument(text).lines.filter(({ raw }) => raw === transfer.record.raw);
  if (matches.length > 1) throw new Error('The transfer record is ambiguous in its list.');
  return matches.length === 1;
}

function checkRemovedRecord(text: string, transfer: CalendarTransfer) {
  if (matchingRecord(text, transfer)) throw new Error('The original record is still on WebDAV. Review its sync status.');
  const id = parseRecord(transfer.record.raw)?.metadata.find(({ key }) => key === 'id')?.value;
  if (id && parseDocument(text).lines.some(({ record }) => record?.metadata.some(({ key, value }) => key === 'id' && value === id))) {
    throw new Error('The original record changed on WebDAV. It has been preserved.');
  }
}

function expectedEvent(remote: EventResource, transfer: CalendarTransfer) {
  return sameCalendarData(remote.data, transfer.event.data) || (transfer.direction === 'to-calendar' &&
    (isAndroidCalendarAddress(transfer.event.calendar) ? matchesAndroidWrite(remote.data, transfer.event.data)
      : matchesOpenXchangeWrite(remote.data, transfer.event.data)));
}

async function updateTransfer(
  store: JournalStore, item: CalendarTransfer, edit: (current: JournalDocument) => JournalDocument,
  receive: (journal: JournalDocument) => void,
) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const journal = await store.read();
    const latest = journal?.calendarTransfers?.find(({ id }) => id === item.id);
    if (!journal || !latest || JSON.stringify(latest) !== JSON.stringify(item)) return;
    const result = await store.compareAndWrite(journal.revision, edit(journal));
    if (result.saved && result.current) { receive(result.current); return; }
  }
  throw new Error('The transfer changed while syncing. Try again.');
}

async function advanceTransfer(
  store: JournalStore, dav: DavTransport, calendar: TransferCalendarSide, transfer: CalendarTransfer,
  receive: (journal: JournalDocument) => void,
) {
  const journal = await store.read();
  if (!journal?.webdav || !journal.calendarTransfers?.some(({ id }) => id === transfer.id)) return;
  const { event, record, id } = transfer;
  // A transfer already started finishes even if its calendar was hidden meanwhile.
  if (!calendar.account.calendars.some((entry) => entry.url === event.calendar && canWriteCalendar(entry))) {
    throw new Error('The calendar must be writable to finish this transfer.');
  }
  const cache = await calendar.readCache();
  const pendingEvent = cache.changes.find(({ url }) => url === event.url);
  if (pendingEvent) {
    if (pendingEvent.conflict) throw new Error('Review the calendar conflict before continuing the transfer.');
    if (transfer.direction !== 'to-calendar' || !sameCalendarData(pendingEvent.data, event.data)) {
      throw new Error('The calendar event has unrelated pending edits.');
    }
    return;
  }

  const { file } = record;
  if (transfer.direction === 'to-list' && journal.pending.some(({ revision }) => revision === transfer.addition)) return;
  if (transfer.direction === 'to-calendar' && transfer.removal !== undefined &&
    journal.pending.some(({ revision }) => revision === transfer.removal)) return;

  const remoteList = await fetchFile(dav, file);
  if (!remoteList) throw new Error('The list is unavailable on WebDAV.');
  const recordPresent = matchingRecord(remoteList.text, transfer);
  const read = () => readCalendarEvent(calendar.transport, event.calendar, event.url);
  let remote = await read();
  const complete = () => updateTransfer(store, transfer, (current) => advanceJournal(current, {
    calendarTransfers: current.calendarTransfers?.filter((item) => item.id !== id),
  }), receive);

  if (transfer.direction === 'to-list') {
    if (!recordPresent || !matchingRecord(journal.snapshot.collection[file], transfer)) {
      throw new Error('WebDAV did not confirm the intended destination record. The original event has been kept.');
    }
    if (!remote) {
      await calendar.storeReceipt(event.url, null);
      calendar.refresh();
      return complete();
    }
    if (remote.etag !== transfer.sourceTag || !expectedEvent(remote, transfer)) {
      throw new Error('The original calendar event changed. It has been preserved.');
    }
    await changeCalendarEvent(calendar.transport, remote, null);
    if (await read()) throw new Error('Calendar has not confirmed that the original event was removed.');
    await calendar.storeReceipt(event.url, null);
    calendar.refresh();
    return complete();
  }

  if (transfer.removal !== undefined) {
    if (!remote || !expectedEvent(remote, transfer)) throw new Error('The destination event changed after the list move began.');
    checkRemovedRecord(remoteList.text, transfer);
    return complete();
  }
  if (!recordPresent) throw new Error('WebDAV did not confirm the original list record. It has been preserved.');
  transferableRecord(journal.snapshot.collection, record, transfer.omitTaskFields);
  if (!remote) {
    // The transfer itself is the durable queue. Stopping it leaves no independent event write to resume.
    await createCalendarEvent(calendar.transport, event.calendar, id, event.data);
    remote = await read();
  }
  if (!remote || !expectedEvent(remote, transfer)) throw new Error('The destination calendar did not confirm the intended event.');
  await calendar.storeReceipt(event.url, remote);
  calendar.refresh();
  await updateTransfer(store, transfer, (current) => removeTransferredRecord(current, transfer), receive);
}

export async function verifyCalendarDestinations(
  journal: JournalDocument, operations: readonly number[], destinationFor: CalendarDestination, dav: DavTransport,
) {
  for (const transfer of journal.calendarTransfers ?? []) {
    if (transfer.direction !== 'to-calendar' || transfer.removal === undefined || !operations.includes(transfer.removal)) continue;
    const calendar = calendarFor(destinationFor, transfer);
    if (!calendar) {
      throw new Error('Reconnect the calendar account before removing the original list record.');
    }
    const { url, calendar: collection } = transfer.event;
    const destination = await readCalendarEvent(calendar.transport, collection, url);
    if (!destination || !expectedEvent(destination, transfer)) {
      throw new Error('Calendar did not confirm the intended event. The original list record has been kept.');
    }
    const id = parseRecord(transfer.record.raw)?.metadata.find(({ key }) => key === 'id')?.value;
    if (id) {
      const verified = {} as Collection;
      for (const file of collectionFiles) {
        const latest = await fetchFile(dav, file, journal.webdav?.files[file]);
        if (!latest) throw new Error('A list is unavailable. The original record has been kept.');
        verified[file] = latest.text;
      }
      const original = verified[transfer.record.file];
      if (matchingRecord(original, transfer)) transferableRecord(verified, transfer.record, transfer.omitTaskFields);
      else checkRemovedRecord(original, transfer);
    }
  }
}

export async function syncCalendarTransfers(
  store: JournalStore, dav: DavTransport, destinationFor: CalendarDestination,
  receive: (journal: JournalDocument) => void,
) {
  const journal = await store.read();
  const errors = new Set<string>();
  for (const transfer of journal?.calendarTransfers ?? []) {
    const calendar = calendarFor(destinationFor, transfer);
    if (!calendar) {
      errors.add('Reconnect the calendar account used by the transfer.');
      continue;
    }
    try { await calendar.serialize(() => advanceTransfer(store, dav, calendar, transfer, receive)); }
    catch (error) { errors.add(error instanceof Error ? error.message : 'A calendar transfer could not sync.'); }
  }
  return [...errors];
}
