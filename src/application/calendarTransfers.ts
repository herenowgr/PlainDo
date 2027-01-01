// SPDX-License-Identifier: MIT
import { editCalendarEvent, newCalendarEvent, parseCalendar } from '../calendar/events.ts';
import { androidEventFields, androidProviderSettingsProperty, hasAndroidProviderReminders, isAndroidCalendarAddress } from '../calendar/androidEvents.ts';
import type { CalendarOccurrence, EventDraft } from '../calendar/events.ts';
import { canWriteCalendar } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { sameTransferAccount } from '../core/models/calendarTransfer.ts';
import type { CalendarTransfer } from '../core/models/calendarTransfer.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { recordKey } from '../core/rules/relationships.ts';
import { parseDocument, parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { advanceJournal, journalChange } from '../repository/localJournal.ts';
import type { JournalDocument } from '../repository/localJournal.ts';
import { calendarEventUrl } from '../sync/caldav/events.ts';
import { applyChanges } from './collectionEdits.ts';
import { mailReference } from './mailReference.ts';
import { saveRecord } from './recordEditor.ts';
import type { EditableFile, RelationshipDraft } from './recordEditor.ts';
import { planCalendarProjectAdditions, planCalendarProjectRemovals } from './transferProjects.ts';
import type { ObservedTransferProjects } from './transferProjects.ts';

import { listDraftForEvent as describeCalendarEvent, matchingRecord, transferableRecord, transferListDestinations } from '@plaindo/gtdtxt-dav';
import { isStrongEtag } from '@plaindo/dav-core/etag';

export { calendarFieldLoss, eventDraftForRecord, transferableRecord, transferListDestinations } from '@plaindo/gtdtxt-dav';

/** Move-only destinations. A Tickler requires an explicit t: reminder date, which saveRecord validates. */
export const calendarMoveListDestinations: readonly EditableFile[] = Object.freeze([...transferListDestinations, 'ticklers.txt']);

export function listDraftForEvent(event: CalendarOccurrence) {
  const mail = mailReference(event.title);
  if (!mail) return describeCalendarEvent(event, { includeSchedule: false });

  const description = describeCalendarEvent({ ...event, title: mail.title }, { includeSchedule: false });
  return description + event.title.slice(mail.title.length);
}

/** CalDAV removes the entire resource, including any tasks or journals in the same file. */
export function hasOtherCalendarItems(root: ReturnType<typeof parseCalendar>) {
  return root.getAllSubcomponents().some(({ name }) => name !== 'vevent' && name !== 'vtimezone');
}

export function canMoveEventToList(event: CalendarOccurrence) {
  const { source } = event;
  if (!event.writable || !isStrongEtag(source.etag) || source.pending || source.conflicted || source.transferring ||
      (event.recurring && !event.recurrence)) return false;
  const root = parseCalendar(source.data);
  return !hasOtherCalendarItems(root) && root.getAllSubcomponents('vevent').every((entry) => !entry.hasProperty('organizer'));
}

const descriptionFields = new Set([
  'uid', 'summary', 'description', 'location', 'url', 'dtstart', 'dtend', 'duration', 'dtstamp', 'created', 'last-modified', 'sequence',
  'rrule', 'rdate', 'exrule', 'exdate', 'recurrence-id', 'x-plaindo-android-provider-reminder',
]);
const calendarPropertyLabels: Record<string, string> = {
  attach: 'Attachments', attendee: 'Guests', organizer: 'Organizer', class: 'Visibility', transp: 'Availability',
  categories: 'Categories', status: 'Event status', priority: 'Calendar priority', color: 'Event color',
};

export function eventListFieldLoss(event: CalendarOccurrence, copy = false) {
  const root = parseCalendar(event.source.data);
  const entries = root.getAllSubcomponents('vevent');
  const master = entries.find((entry) => !entry.hasProperty('recurrence-id'));
  const occurrence = event.recurrence && entries.find((entry) => entry.getFirstPropertyValue('recurrence-id')?.toString() ===
    event.recurrence?.toString());
  const entry = occurrence || master;
  const { date, lastDate, allDay, time, endTime } = event;
  const range = date === lastDate ? date : `${date} – ${lastDate}`;
  const schedule = allDay ? range : `${range}, ${time}–${endTime}`;
  const fields = new Set([`Calendar schedule · ${schedule}`]);
  if (entry?.getAllSubcomponents('valarm').length || event.draft.alarm) fields.add('Reminders');
  if (hasAndroidProviderReminders(event.source.data)) fields.add('Reminders managed by the calendar app, such as email');
  const providerSettings = isAndroidCalendarAddress(event.source.calendar) && entry?.hasProperty(androidProviderSettingsProperty);
  for (const property of entry?.getAllProperties() ?? []) {
    if (!descriptionFields.has(property.name) && !(providerSettings && property.name === androidProviderSettingsProperty)) {
      fields.add(calendarPropertyLabels[property.name] ?? `Calendar field · ${property.name.toUpperCase()}`);
    }
  }
  if (event.source.restrictTransfer || providerSettings) fields.add('Calendar settings stored by the provider');
  if (event.recurring) fields.add(copy ? 'Calendar repetition and other occurrences' : 'Calendar repetition for this occurrence');
  return [...fields];
}

function writable(account: CalendarAccount, calendar: string) {
  if (!account.calendars.some((entry) => entry.url === calendar && entry.visible && canWriteCalendar(entry))) {
    throw new Error('Choose a visible writable calendar.');
  }
}

export function beginMoveToCalendar(journal: JournalDocument, account: CalendarAccount, source: LocatedRecord, id: string, draft: EventDraft, omitTaskFields?: true,
  membership?: { collection: string; selectedTag?: string }) {
  if (!journal.webdav) throw new Error('Open the WebDAV collection first.');
  if (source.file === 'horizons.txt') throw new Error('Items in Horizons cannot be moved to Calendar.');
  writable(account, draft.calendar);
  const item = transferableRecord(journal.snapshot.collection, source, omitTaskFields);
  const transfers = journal.calendarTransfers ?? [];
  if (transfers.some(({ record }) => record.file === item.file && record.raw === item.raw)) {
    throw new Error('This item already has a pending transfer.');
  }
  const data = newCalendarEvent(draft, id);
  if (account.provider === 'android') androidEventFields(data);
  const projectPlan = membership && planCalendarProjectAdditions(journal.snapshot.collection, item, membership.selectedTag);
  const transfer: CalendarTransfer = {
    id, direction: 'to-calendar', account: { endpoint: account.endpoint, username: account.username }, title: draft.title.trim(),
    record: { file: item.file, raw: item.raw },
    ...(omitTaskFields ? { omitTaskFields } : {}),
    ...(projectPlan?.projects.length && membership ? {
      projectLinks: { collection: membership.collection, projects: projectPlan.projects },
    } : {}),
    event: { calendar: draft.calendar, url: calendarEventUrl(draft.calendar, id), data },
  };
  const calendarTransfers = [...transfers, transfer];
  if (projectPlan && projectPlan.collection !== journal.snapshot.collection) {
    const next = journalChange(journal, { ...journal.snapshot, collection: projectPlan.collection, undo: null }, 'edit');
    return { ...next, calendarTransfers };
  }
  return advanceJournal(journal, { calendarTransfers });
}

export function beginMoveToList(journal: JournalDocument, account: CalendarAccount, source: CalendarOccurrence, id: string,
  destination: EditableFile, raw: string, links: RelationshipDraft, newProjects?: readonly string[], confirmedFieldLoss = false,
  observedProjects?: ObservedTransferProjects,
) {
  if (!journal.webdav) throw new Error('Open the WebDAV collection first.');
  writable(account, source.source.calendar);
  const { etag, calendar, url, data } = source.source;
  if (!etag || !canMoveEventToList(source)) throw new Error('Choose a synced standalone event or one occurrence of an editable series.');
  if (!confirmedFieldLoss && eventListFieldLoss(source).length) throw new Error('Confirm each calendar field that will be left behind.');
  const updatedSeries = source.recurring ? editCalendarEvent(source, 'instance', null) : null;
  if (source.recurring && !updatedSeries) throw new Error('The original series could not be preserved.');
  if (updatedSeries && account.provider === 'android') androidEventFields(updatedSeries);
  if (!calendarMoveListDestinations.includes(destination)) throw new Error('Choose a destination list for the event.');
  const transfers = journal.calendarTransfers ?? [];
  if (transfers.some((item) => item.event.url === url && sameTransferAccount(account, item.account))) {
    throw new Error('This event already has a pending transfer.');
  }
  if (parseRecord(raw)?.metadata.some(({ key }) => key === 'id')) throw new Error('Remove the record ID before moving this event.');
  const collection = saveRecord(journal.snapshot.collection, { destination, raw: raw.trimEnd(), links, newProjects });
  const saved = parseDocument(collection[destination]).lines.at(-1);
  if (!saved?.record) throw new Error('The destination record could not be identified.');
  const record = { file: destination, raw: saved.raw };
  const projectLinks = observedProjects &&
    planCalendarProjectRemovals(journal.snapshot.collection, observedProjects, saved.record.projects, destination === 'todo.txt');
  if (matchingRecord(journal.snapshot.collection[destination], { record })) {
    throw new Error('An identical record already exists. Change the destination text and try again.');
  }
  const next = journalChange(journal, { ...journal.snapshot, collection, undo: null }, 'edit');
  const transfer: CalendarTransfer = {
    id, direction: 'to-list', addition: next.revision,
    // Older clients must never interpret an occurrence move as permission to delete the whole series.
    sourceTag: updatedSeries ? '' : etag,
    ...(updatedSeries ? { occurrence: { etag, data: updatedSeries } } : {}),
    account: { endpoint: account.endpoint, username: account.username }, title: saved.record.description,
    record, event: { calendar, url, data },
    ...(projectLinks ? { projectLinks } : {}),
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
