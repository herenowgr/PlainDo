// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { emptyEventDraft, isTransferableCalendarEvent, newCalendarEvent } from '../calendar/events.ts';
import { androidEventFields } from '../calendar/androidEvents.ts';
import type { CalendarOccurrence, EventDraft } from '../calendar/events.ts';
import { canWriteCalendar } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { sameTransferAccount } from '../core/models/calendarTransfer.ts';
import type { CalendarTransfer } from '../core/models/calendarTransfer.ts';
import { isCalendarDate, readRecords } from '../core/models/collection.ts';
import type { Collection, LocatedRecord } from '../core/models/collection.ts';
import { energyLevels } from '../core/rules/energy.ts';
import { dependencyIds, indexIdentities, metadataValues, recordKey } from '../core/rules/relationships.ts';
import { parseDocument, parseRecord } from '../core/parser/parseDocument.ts';
import { advanceJournal, journalChange } from '../repository/localJournal.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { calendarEventUrl } from '../sync/caldav/events.ts';
import { applyChanges } from './collectionEdits.ts';
import { saveRecord } from './recordEditor.ts';
import type { EditableFile, RelationshipDraft } from './recordEditor.ts';

export const transferListDestinations: readonly EditableFile[] = ['inbox.txt', 'todo.txt', 'somedaymaybe.txt', 'reference.txt'];
const portableFields = new Set(['id', 'due', 't', 'url']);
const taskFieldLabels = new Map([
  ['est', 'Estimate (minutes)'], ['pri', 'Priority'], ['who', 'Waiting for'], ['t', 'Start date'], ['due', 'Due date'],
]);

export function calendarFieldLoss({ record }: LocatedRecord): string[] {
  return [
    ...record.projects.map((value) => `Project · +${value}`),
    ...record.contexts.map((value) => {
      const energy = energyLevels.find(({ context }) => context === value);
      return energy ? `Energy required · ${energy.label}` : `Context · @${value}`;
    }),
    ...(record.priority ? [`Priority · ${record.priority}`] : []),
    ...record.metadata.flatMap(({ key, value }) => {
      const label = taskFieldLabels.get(key);
      return label ? [`${label} · ${value}`] : [];
    }),
  ];
}

export function transferableRecord(collection: Collection, source: CalendarTransfer['record'], omitTaskFields = false): LocatedRecord {
  const records = readRecords(collection);
  const matches = records.filter(({ file, raw }) => file === source.file && raw === source.raw);
  const item = matches[0];
  if (matches.length !== 1 || item.record.status !== 'open') throw new Error('The original list record changed or is ambiguous.');
  const record = item.record;
  const ids = metadataValues(item, 'id');
  if (item.file === 'projects.txt' || item.file === 'done.txt' || item.file === 'ticklers.txt' || !omitTaskFields && record.projects.length ||
    record.metadata.some(({ key }) => key === 'parent' || key === 'after') || indexIdentities(records).issue(item) ||
    records.some((row) => ids.some((id) => dependencyIds(row).includes(id) || metadataValues(row, 'parent').includes(id)))) {
    throw new Error('Resolve the item’s list relationships or move it to a regular list before moving it to Calendar.');
  }
  const dates = record.metadata.filter(({ key }) => key === 'due' || key === 't');
  const urls = metadataValues(item, 'url');
  if ((!omitTaskFields && (record.contexts.length || record.priority)) ||
    record.metadata.some(({ key }) => !portableFields.has(key) && !(omitTaskFields && taskFieldLabels.has(key))) ||
    dates.length > 1 || dates.some(({ value }) => !isCalendarDate(value)) || urls.length > 1 ||
    urls.some((url) => !/^https?:\/\//iu.test(url))) {
    throw new Error('Remove list-only fields, attachments or extra dates and links before moving this item to Calendar.');
  }
  return item;
}

export function eventDraftForRecord(item: LocatedRecord, date: string, calendar: string): EventDraft {
  const eventDate = metadataValues(item, 'due')[0] ?? metadataValues(item, 't')[0] ?? date;
  return { ...emptyEventDraft(eventDate, calendar), title: item.record.description, url: metadataValues(item, 'url')[0] ?? '' };
}

export function listDraftForEvent(event: CalendarOccurrence) {
  const { location, notes, url } = event.draft;
  const { date: start, endDate, start: from, end: to, zone } = event.draft;
  const range = start === endDate ? start : `${start} through ${endDate}`;
  const date = event.allDay ? range : `${range} ${from.replace(':', 'h')}–${to.replace(':', 'h')} (${zone})`;
  // Keep description text that resembles GTD tags or metadata in the description field.
  return [event.title, date, location, notes, url].filter(Boolean).join(' · ').trim().split(/\s+/u).map((token) => {
    if (/^[@+]\S/u.test(token)) return `${token[0]} ${token.slice(1).replace(/:/gu, ': ')}`;
    return /:\/\//u.test(token) ? token : token.replace(/:(?=\S)/gu, ': ');
  }).join(' ');
}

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
