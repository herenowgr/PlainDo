// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { isTransferableCalendarEvent, newCalendarEvent } from '../calendar/events.ts';
import { androidEventFields } from '../calendar/androidEvents.ts';
import type { CalendarOccurrence, EventDraft } from '../calendar/events.ts';
import { canWriteCalendar } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { sameTransferAccount } from '../core/models/calendarTransfer.ts';
import type { CalendarTransfer } from '../core/models/calendarTransfer.ts';
import type { LocatedRecord } from '../core/models/collection.ts';
import { recordKey } from '../core/rules/relationships.ts';
import { parseDocument, parseRecord } from '../core/parser/parseDocument.ts';
import { advanceJournal, journalChange } from '../repository/localJournal.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { calendarEventUrl } from '../sync/caldav/events.ts';
import { applyChanges } from './collectionEdits.ts';
import { saveRecord } from './recordEditor.ts';
import type { EditableFile, RelationshipDraft } from './recordEditor.ts';

import { transferableRecord, transferListDestinations } from 'caldav-core/transfers';

export { calendarFieldLoss, eventDraftForRecord, listDraftForEvent, transferableRecord, transferListDestinations } from 'caldav-core/transfers';

function writable(account: CalendarAccount, calendar: string) {
  if (!account.calendars.some((entry) => entry.url === calendar && entry.visible && canWriteCalendar(entry))) {
    throw new Error('Choose a visible writable calendar.');
  }
}

export function beginMoveToCalendar(journal: JournalDocument, account: CalendarAccount, source: LocatedRecord, id: string, draft: EventDraft, omitTaskFields?: true) {
  if (!journal.webdav) throw new Error('Open the WebDAV collection first.');
  writable(account, draft.calendar);
  const item = transferableRecord(journal.snapshot.collection, source, omitTaskFields);
  const transfers = journal.calendarTransfers ?? [];
  if (transfers.some(({ record }) => record.file === item.file && record.raw === item.raw)) {
    throw new Error('This item already has a pending transfer.');
  }
  const data = newCalendarEvent(draft, id);
  if (account.provider === 'android') androidEventFields(data);
  const transfer: CalendarTransfer = {
    id, direction: 'to-calendar', account: { endpoint: account.endpoint, username: account.username }, title: draft.title.trim(),
    record: { file: item.file, raw: item.raw },
    ...(omitTaskFields ? { omitTaskFields } : {}),
    event: { calendar: draft.calendar, url: calendarEventUrl(draft.calendar, id), data },
  };
  return advanceJournal(journal, { calendarTransfers: [...transfers, transfer] });
}

export function beginMoveToList(journal: JournalDocument, account: CalendarAccount, source: CalendarOccurrence, id: string,
  destination: EditableFile, raw: string, links: RelationshipDraft, newProjects?: readonly string[],
) {
  if (!journal.webdav) throw new Error('Open the WebDAV collection first.');
  writable(account, source.source.calendar);
  const { etag, calendar, url, data } = source.source;
  if (!etag || !isTransferableCalendarEvent(source)) throw new Error('Only synced, standalone calendar events can be moved to a list.');
  if (!transferListDestinations.includes(destination)) throw new Error('Choose a destination list for the event.');
  const transfers = journal.calendarTransfers ?? [];
  if (transfers.some((item) => item.event.url === url && sameTransferAccount(account, item.account))) {
    throw new Error('This event already has a pending transfer.');
  }
  if (parseRecord(raw)?.metadata.some(({ key }) => key === 'id')) throw new Error('The transfer assigns its own record ID.');
  const destinationRaw = `${raw.trimEnd()} id:${id}`;
  const collection = saveRecord(journal.snapshot.collection, { destination, raw: destinationRaw, links, newProjects });
  const lines = parseDocument(collection[destination]).lines;
  const saved = lines.find(({ record }) => record?.metadata.some(({ key, value }) => key === 'id' && value === id));
  if (!saved) throw new Error('The destination record could not be identified.');
  const next = journalChange(journal, { ...journal.snapshot, collection, undo: null }, 'edit');
  const transfer: CalendarTransfer = {
    id, direction: 'to-list', addition: next.revision, sourceTag: etag,
    account: { endpoint: account.endpoint, username: account.username }, title: saved.record?.description ?? source.title,
    record: { file: destination, raw: saved.raw }, event: { calendar, url, data },
  };
  return { ...next, calendarTransfers: [...transfers, transfer] };
}

export function removeTransferredRecord(journal: JournalDocument, transfer: Extract<CalendarTransfer, { direction: 'to-calendar' }>) {
  const item = transferableRecord(journal.snapshot.collection, transfer.record, transfer.omitTaskFields);
  const collection = applyChanges(journal.snapshot.collection, new Map([[recordKey(item), null]]));
  const next = journalChange(journal, { ...journal.snapshot, collection, undo: null }, 'edit');
  return { ...next, calendarTransfers: journal.calendarTransfers?.map((job) =>
    job.id === transfer.id ? { ...transfer, removal: next.revision } : job) };
}
