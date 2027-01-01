// SPDX-License-Identifier: MIT
import { isAndroidCalendarAddress, matchesAndroidWrite } from '../calendar/androidEvents.ts';
import { hasOtherCalendarItems, removeTransferredRecord } from '../application/calendarTransfers.ts';
import { projectCalendarLinkAddition } from '../application/projectCalendarIdentity.ts';
import { createLinkAddition } from '../application/projectCalendarLinks.ts';
import { calendarCollectionKey, canWriteCalendar } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { calendarOccurrences, calendarSearchEntries, offsetDays, parseCalendar } from '../calendar/events.ts';
import type { EventResource } from '../calendar/events.ts';
import { sameTransferAccount } from '../core/models/calendarTransfer.ts';
import type { CalendarTransfer, TransferLinkOperation } from '../core/models/calendarTransfer.ts';
import { collectionFiles } from '../core/models/document.ts';
import type { Collection } from '@plaindo/gtdtxt-core/models/collection';
import { matchingRecord, checkRemovedRecord, transferableRecord, matchesTransferDestination, confirmCalendarDestination, removeVerifiedCalendarSource } from '@plaindo/gtdtxt-dav';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';
import { attemptSourceChange, changeCalendarEvent, matchesOpenXchangeWrite, readCalendarEvent, sameCalendarData } from './caldav/events.ts';
import type { EventTransport, SourceAttempt } from './caldav/events.ts';
import type { CalendarCache } from './caldav/offline.ts';
import { fetchFile, readListFiles } from './webdav/client.ts';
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
type ReportTransferFailure = (transfer: CalendarTransfer, failure: unknown) => void;

export type TransferProjectLinks = {
  collection: string;
  validateProjects: (projects: readonly { project: string; tag?: string }[]) => Promise<void>;
  publish: (entries: readonly TransferLinkOperation[]) => Promise<void>;
  verify: (entries: readonly TransferLinkOperation[]) => Promise<void>;
  installationId: () => Promise<string | undefined>;
};

function projectLinkService(transfer: CalendarTransfer, service?: TransferProjectLinks) {
  if (!transfer.projectLinks) return undefined;
  if (!service || service.collection !== transfer.projectLinks.collection) {
    throw new Error('Open the original collection before syncing this transfer’s project links.');
  }
  return service;
}

function calendarFor(destination: CalendarDestination, transfer: CalendarTransfer) {
  const calendar = typeof destination === 'function' ? destination(transfer) : destination;
  return calendar && sameTransferAccount(transfer.account, calendar.account) ? calendar : undefined;
}

function writeMatcher(calendar: string) {
  return isAndroidCalendarAddress(calendar) ? matchesAndroidWrite : matchesOpenXchangeWrite;
}

function transferState(item: CalendarTransfer) {
  // The folder store can return the submitted object on write and native key order on read.
  return JSON.stringify(item, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([first], [second]) => first.localeCompare(second))) : value);
}

async function updateTransfer(
  store: JournalStore, item: CalendarTransfer, edit: (current: JournalDocument) => JournalDocument,
  receive: (journal: JournalDocument) => void,
) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const journal = await store.read();
    const latest = journal?.calendarTransfers?.find(({ id }) => id === item.id);
    if (!journal || !latest || transferState(latest) !== transferState(item)) return;
    const result = await store.compareAndWrite(journal.revision, edit(journal));
    if (result.saved && result.current) { receive(result.current); return; }
  }
  throw new Error('The transfer changed while syncing. Try again.');
}

async function advanceTransfer(
  store: JournalStore, dav: DavTransport, calendar: TransferCalendarSide, transfer: CalendarTransfer,
  receive: (journal: JournalDocument) => void, projectLinks?: TransferProjectLinks,
) {
  const journal = await store.read();
  if (!journal?.webdav || !journal.calendarTransfers?.some(({ id }) => id === transfer.id)) return;
  const { event, record, id } = transfer;
  if (transfer.direction === 'to-list' && hasOtherCalendarItems(parseCalendar(event.data))) {
    throw new Error('This calendar file contains other items. Choose “Stop transfer and keep copies” to preserve both entries.');
  }
  const projects = projectLinkService(transfer, projectLinks);
  // A transfer already started finishes even if its calendar was hidden meanwhile.
  if (!calendar.account.calendars.some((entry) =>
    calendarCollectionKey(entry.url) === calendarCollectionKey(event.calendar) && canWriteCalendar(entry))) {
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

  const read = () => readCalendarEvent(calendar.transport, event.calendar, event.url);
  const [remoteList, remote] = await Promise.all([fetchFile(dav, file), read()]);
  if (!remoteList) throw new Error('The list is unavailable on WebDAV.');
  const recordPresent = matchingRecord(remoteList.text, transfer);
  let saved = transfer;
  const complete = () => updateTransfer(store, saved, (current) => advanceJournal(current, {
    calendarTransfers: current.calendarTransfers?.filter((item) => item.id !== id),
  }), receive);

  if (transfer.direction === 'to-list') {
    let reverse = transfer;
    const remember = async (patch: Partial<Pick<typeof reverse, 'removing' | 'projectLinks'>>) => {
      let stored = false;
      const next = { ...reverse, ...patch };
      await updateTransfer(store, reverse, (current) => advanceJournal(current, {
        calendarTransfers: current.calendarTransfers?.map((item) => item.id === id ? next : item),
      }), (current) => {
        saved = reverse = next;
        stored = true;
        receive(current);
      });
      if (!stored) throw new Error('The transfer changed while syncing. Try again.');
    };
    const attempt: SourceAttempt = { started: transfer.removing, remember: (removing) => remember({ removing }) };
    if (!recordPresent || !matchingRecord(journal.snapshot.collection[file], transfer)) {
      throw new Error('WebDAV did not confirm the intended destination record. The original event has been kept.');
    }
    const linkPlan = transfer.projectLinks;
    if (projects && linkPlan && !linkPlan.sourceWriteConfirmed) await projects.validateProjects(linkPlan.projects);
    // Keep an attributable response separate from the durable “attempt started” bit. A lost
    // response or 404 cannot authorize removal of any previously observed project link.
    const transport: EventTransport = !linkPlan ? calendar.transport : async (request) => {
      const response = await calendar.transport(request);
      if (request.url === event.url && ('etag' in request) &&
          (request.method === 'DELETE' && !transfer.occurrence || request.method === 'PUT' && !!transfer.occurrence) &&
          (response.status === 200 || response.status === 204 || request.method === 'PUT' && response.status === 201)) {
        await remember({ projectLinks: { ...linkPlan, sourceWriteConfirmed: true } });
      }
      return response;
    };
    if (transfer.occurrence) {
      const { data } = transfer.occurrence;
      const replacement = { ...event, data };
      const matches = (current: EventResource) => matchesTransferDestination(current, replacement, writeMatcher(event.calendar));
      let updated = remote;
      if (updated && matches(updated) && !transfer.removing) {
        throw new Error('This occurrence was already moved or deleted on another device. Check for a second copy, then stop this transfer.');
      }
      if (!updated || !matches(updated)) {
        if (linkPlan?.sourceWriteConfirmed) throw new Error('The calendar series changed after the move. Its project links have been kept.');
        if (!remote || !sameCalendarData(remote.data, event.data)) {
          throw new Error('The original calendar series changed. It has been preserved.');
        }
        await attemptSourceChange(attempt, () => changeCalendarEvent(transport, remote, data));
        updated = await read();
        if (!updated || !matches(updated)) throw new Error('Calendar has not confirmed the removal of this occurrence.');
      }
      await calendar.storeReceipt(event.url, updated);
    } else {
      if (linkPlan?.sourceWriteConfirmed && remote) throw new Error('The calendar event returned after the move. Its project links have been kept.');
      await removeVerifiedCalendarSource(transport, event, transfer.sourceTag, remote, attempt);
      await calendar.storeReceipt(event.url, null);
    }
    if (projects && reverse.projectLinks?.sourceWriteConfirmed) await projects.publish(reverse.projectLinks.removals);
    calendar.refresh();
    return complete();
  }

  if (transfer.removal !== undefined) {
    if (!remote || !matchesTransferDestination(remote, event, writeMatcher(event.calendar))) throw new Error('The destination event changed after the list move began.');
    checkRemovedRecord(remoteList.text, transfer);
    return complete();
  }
  if (!recordPresent) throw new Error('WebDAV did not confirm the original list record. It has been preserved.');
  transferableRecord(journal.snapshot.collection, record, transfer.omitTaskFields);
  const plan = transfer.projectLinks;
  let forward = transfer;
  if (projects && plan) await projects.validateProjects(plan.projects.map(({ project }) => ({ project })));
  // The transfer itself is the durable queue. Stopping it leaves no independent event write to resume.
  const confirmed = await confirmCalendarDestination(calendar.transport, event, id, remote, writeMatcher(event.calendar));
  await calendar.storeReceipt(event.url, confirmed);
  calendar.refresh();
  if (projects && plan) {
    let operations = plan.operations;
    if (!operations) {
      const entries = calendarSearchEntries(confirmed);
      const start = entries.length === 1 ? entries[0] : undefined;
      // The submitted wall-clock day can differ from the displayed day for another time zone.
      // Start from the verified resource and use its first exact recurring occurrence.
      const occurrences = !start ? [] : !start.recurring ? [start]
        : calendarOccurrences(confirmed, start.date, offsetDays(start.date, 1)).filter(({ uid, date, time, recurrence }) =>
          uid === start.uid && date === start.date && time === start.time && !!recurrence);
      const occurrence = occurrences.length === 1 ? occurrences[0] : undefined;
      const installationId = calendar.account.provider === 'local' ? await projects.installationId() : undefined;
      const addition = occurrence && await projectCalendarLinkAddition(occurrence, calendar.account, { checkedAt: new Date(), installationId });
      if (!addition) throw new Error('The saved calendar occurrence could not be linked. The original task has been kept.');
      operations = plan.projects.map(({ project, operationId }) => {
        const { id, text } = createLinkAddition(project, addition, [], operationId);
        return { id, text };
      });
      const bound = { ...transfer, projectLinks: { ...plan, operations } };
      await updateTransfer(store, transfer, (current) => advanceJournal(current, {
        calendarTransfers: current.calendarTransfers?.map((job) => job.id === id ? bound : job),
      }), (current) => {
        forward = bound;
        receive(current);
      });
      if (forward !== bound) return;
    }
    await projects.publish(operations);
    await projects.verify(operations);
  }
  await updateTransfer(store, forward, (current) => removeTransferredRecord(current, forward), receive);
}

/** The original record had already left the server before this device tried to remove it. */
export function recordRemovedElsewhere(journal: JournalDocument, transfer: CalendarTransfer): boolean {
  if (transfer.direction !== 'to-calendar' || transfer.removal === undefined) return false;
  const { plan, parked = [] } = journal.webdav ?? {};
  const removal = [plan, ...parked].find((entry) => entry?.operation === transfer.removal);
  const observed = removal?.writes.find(({ file }) => file === transfer.record.file)?.observed;
  return !!observed && !removal!.resumed && !matchingRecord(observed.text, transfer);
}

export async function verifyCalendarDestinations(
  journal: JournalDocument, operations: readonly number[], destinationFor: CalendarDestination, dav: DavTransport,
  reportFailure?: ReportTransferFailure, projectLinks?: TransferProjectLinks,
) {
  for (const transfer of journal.calendarTransfers ?? []) {
    try {
      if (transfer.direction === 'to-list') {
        if (!operations.includes(transfer.addition) || parseRecord(transfer.record.raw)?.metadata.some(({ key }) => key === 'id')) continue;
        const { resolution, plan } = journal.webdav ?? {};
        const writes = resolution?.operations.includes(transfer.addition) ? resolution.writes
          : plan?.operation === transfer.addition ? plan.writes : undefined;
        const observed = writes?.find(({ file }) => file === transfer.record.file)?.observed;
        // A retry can confirm its saved write using the original plan. A line already present
        // before the write or conflict resolution cannot prove that the transfer created it.
        if (observed && matchingRecord(observed.text, transfer)) {
          throw new Error('An identical record already exists on WebDAV. Stop the transfer to keep the original event.');
        }
        const projects = projectLinkService(transfer, projectLinks);
        if (projects && transfer.projectLinks) await projects.validateProjects(transfer.projectLinks.projects);
        continue;
      }
      if (transfer.removal === undefined || !operations.includes(transfer.removal)) continue;
      const calendar = calendarFor(destinationFor, transfer);
      if (!calendar) {
        throw new Error('Reconnect the calendar account before removing the original list record.');
      }
      const { url, calendar: collection } = transfer.event;
      const destination = await readCalendarEvent(calendar.transport, collection, url);
      if (!destination || !matchesTransferDestination(destination, transfer.event, writeMatcher(collection))) {
        throw new Error('Calendar did not confirm the intended event. The original list record has been kept.');
      }
      const projects = projectLinkService(transfer, projectLinks);
      if (projects && transfer.projectLinks) {
        if (!transfer.projectLinks.operations) throw new Error('Calendar did not confirm the project links. The original list record has been kept.');
        await projects.validateProjects(transfer.projectLinks.projects.map(({ project }) => ({ project })));
        await projects.verify(transfer.projectLinks.operations);
      }
      if (recordRemovedElsewhere(journal, transfer)) {
        throw new Error('This item was already moved or deleted on another device. Check Calendar for a second copy, then stop this transfer.');
      }
      const id = parseRecord(transfer.record.raw)?.metadata.find(({ key }) => key === 'id')?.value;
      if (id) {
        const verified = {} as Collection;
        for await (const { file, result } of readListFiles(dav, collectionFiles, journal.webdav?.files)) {
          if (result.status === 'rejected') throw result.reason;
          if (!result.value) throw new Error('A list is unavailable. The original record has been kept.');
          verified[file] = result.value.text;
        }
        const original = verified[transfer.record.file];
        if (matchingRecord(original, transfer)) transferableRecord(verified, transfer.record, transfer.omitTaskFields);
        else checkRemovedRecord(original, transfer);
      }
    } catch (failure) {
      reportFailure?.(transfer, failure);
      throw failure;
    }
  }
}

export async function syncCalendarTransfers(
  store: JournalStore, dav: DavTransport, destinationFor: CalendarDestination,
  receive: (journal: JournalDocument) => void,
  reportFailure?: ReportTransferFailure, projectLinks?: TransferProjectLinks,
) {
  const journal = await store.read();
  const errors = new Set<string>();
  for (const transfer of journal?.calendarTransfers ?? []) {
    const calendar = calendarFor(destinationFor, transfer);
    if (!calendar) {
      errors.add('Reconnect the calendar account used by the transfer.');
      continue;
    }
    try { await calendar.serialize(() => advanceTransfer(store, dav, calendar, transfer, receive, projectLinks)); }
    catch (error) {
      reportFailure?.(transfer, error);
      errors.add(error instanceof Error ? error.message : 'A calendar transfer could not sync.');
    }
  }
  return [...errors];
}
