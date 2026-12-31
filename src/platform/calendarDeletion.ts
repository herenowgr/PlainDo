// SPDX-License-Identifier: MIT
import { createLinkRemoval, maxRemovedAdditions } from '../application/projectCalendarLinks.ts';
import type { EncodedLinkOperation, LinkOccurrence, ProjectedCalendarLink } from '../application/projectCalendarLinks.ts';
import { calendarLinkOccurrence, calendarLinkOccurrenceAbsent, projectCalendarOccurrenceIdentity } from '../application/projectCalendarIdentity.ts';
import { calendarCollectionKey, canWriteCalendar } from '../calendar/calendars.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { editCalendarEvent } from '../calendar/events.ts';
import type { CalendarOccurrence, EventResource } from '../calendar/events.ts';
import { queueCalendarEvent } from '../sync/caldav/offline.ts';
import type { CalendarCache, CalendarCacheStore } from '../sync/caldav/offline.ts';
import { localCalendarInstallationId } from './localCalendar.ts';
import { nativeJournalStore } from './journalStore.ts';
import { projectCalendarCollectionKey, queueProjectCalendarLinks, savedProjectCalendarLinks } from './projectCalendarLinkJournal.ts';
import { readStorageMode } from './storageMode.ts';
import { readCalendarEvent, sameCalendarData } from '../sync/caldav/events.ts';
import type { EventTransport } from '../sync/caldav/events.ts';

type Scope = 'series' | 'instance';
export type LinkedProjects = { collection: string; links: ProjectedCalendarLink[]; projectCount: number };
type RemovalBatch = { collection: string; operations: EncodedLinkOperation[] };

export type CalendarDeletion = {
  id: string;
  source: EventResource;
  data: string | null;
  uid: string;
  occurrence: LinkOccurrence;
  until: number;
  removals?: RemovalBatch;
  projectCount: number;
  previousAttempt?: { data: string | null };
  phase: 'held' | 'queued' | 'received';
};

export type DeletionStore = CalendarCacheStore & {
  readDeletions(): Promise<CalendarDeletion[]>;
  readWithDeletions(): Promise<{ cache: CalendarCache; deletions: CalendarDeletion[] }>;
  updateDeletions(edit: (deletions: CalendarDeletion[], cache: CalendarCache) => CalendarDeletion[], url?: string): Promise<void>;
  queueDeletion(id: string, edit: (cache: CalendarCache) => CalendarCache, url?: string): Promise<CalendarCache>;
  resolveDeletion(url: string, choice: 'server' | 'device', edit: (cache: CalendarCache) => CalendarCache): Promise<CalendarCache>;
};

const noLinks = { collection: '', links: [], projectCount: 0 } satisfies LinkedProjects;
const folderStore = nativeJournalStore('local');
const webDavStore = nativeJournalStore('webdav');

async function activeProjectCollection() {
  const mode = await readStorageMode();
  if (!mode) return '';
  const local = mode === 'folder';
  const current = await (local ? folderStore : webDavStore).read();
  return current?.webdav ? projectCalendarCollectionKey(current.webdav.account, local) : '';
}

export async function projectsForCalendarDeletion(event: CalendarOccurrence, scope: Scope, account: CalendarAccount): Promise<LinkedProjects> {
  const collection = await activeProjectCollection();
  if (!collection) return noLinks;
  const installationId = account.provider === 'local' ? await localCalendarInstallationId() : undefined;
  const identity = await projectCalendarOccurrenceIdentity(event, account, { installationId });
  if (!identity) return { ...noLinks, collection };
  const { links } = await savedProjectCalendarLinks(collection);
  const affected = links.filter((link) => link.source.key === identity.source.key && link.uid === identity.uid &&
    (scope === 'series' || (link.occurrence?.kind === identity.occurrence?.kind &&
      link.occurrence?.value === identity.occurrence?.value)));
  return { collection, links: affected, projectCount: new Set(affected.map(({ project }) => project)).size };
}

export async function verifyDeletionCollection(linked: LinkedProjects) {
  if (await activeProjectCollection() !== linked.collection) throw new Error('The active collection changed. Review the deletion again.');
}

export async function holdCalendarDeletion(store: DeletionStore, account: CalendarAccount, event: CalendarOccurrence,
  scope: Scope, linked: LinkedProjects, until: number): Promise<void> {
  const { source, uid } = event;
  const data = editCalendarEvent(event, scope, null);
  const occurrence = scope === 'instance' && event.recurrence ? calendarLinkOccurrence(event.recurrence) : null;
  if (occurrence === undefined) throw new Error('The original occurrence could not be identified.');
  const byProject = new Map<string, string[]>();
  for (const { project, additions } of linked.links) {
    byProject.set(project, [...byProject.get(project) ?? [], ...additions]);
  }
  const operations: EncodedLinkOperation[] = [];
  for (const [project, ids] of byProject) {
    const additions = [...new Set(ids)];
    for (let start = 0; start < additions.length; start += maxRemovedAdditions) {
      operations.push(createLinkRemoval({ project, additions: additions.slice(start, start + maxRemovedAdditions) }));
    }
  }
  const deletion: CalendarDeletion = {
    id: crypto.randomUUID(), source, uid, occurrence, data, until, projectCount: byProject.size, phase: 'held',
    ...(operations.length ? { removals: { collection: linked.collection, operations } } : {}),
  };
  await queueCalendarEvent({
    read: store.read,
    async update(validate, url) {
      await store.updateDeletions((deletions, cache) => {
        if (deletions.some((item) => item.source.url === source.url)) {
          throw new Error('A deletion is already pending for this event.');
        }
        validate(cache);
        return [...deletions, deletion];
      }, url);
      return store.read();
    },
  }, account, { source, data });
}

export function undoCalendarDeletion(store: DeletionStore, id: string) {
  return store.updateDeletions((deletions) => {
    if (!deletions.some((item) => item.id === id && item.phase === 'held')) {
      throw new Error('The event deletion can no longer be undone.');
    }
    return deletions.filter((item) => item.id !== id);
  });
}

export function removeCalendarDeletion(store: DeletionStore, id: string) {
  return store.updateDeletions((deletions) => deletions.some((item) => item.id === id)
    ? deletions.filter((item) => item.id !== id) : deletions);
}

export async function enqueueCalendarDeletion(store: DeletionStore, account: CalendarAccount, deletion: CalendarDeletion) {
  const { source, data } = deletion;
  if (!account.calendars.some((calendar) => calendarCollectionKey(calendar.url) === calendarCollectionKey(source.calendar) &&
      calendar.visible && canWriteCalendar(calendar))) throw new CalendarDeletionChanged('Choose a visible writable calendar.');
  return queueCalendarEvent({
    read: store.read,
    update: (edit, url) => store.queueDeletion(deletion.id, (cache) => {
      try { return edit(cache); }
      catch (error) {
        throw new CalendarDeletionChanged(error instanceof Error ? error.message : 'The event changed. Open it again before deleting.');
      }
    }, url),
  }, account, { source, data });
}

export class CalendarDeletionChanged extends Error {}

export function projectCalendarDeletions(cache: CalendarCache, deletions: readonly CalendarDeletion[]): CalendarCache {
  const held = deletions.filter((item) => item.phase === 'held');
  if (!held.length) return cache;
  const hidden = new Set(held.map(({ source }) => source.url));
  return {
    ...cache,
    changes: [...cache.changes.filter(({ url }) => !hidden.has(url)),
      ...held.map(({ source, data }) => ({ calendar: source.calendar, url: source.url, base: source, data }))],
  };
}

export function trackCalendarDeletionWrites(store: DeletionStore, transport: EventTransport): EventTransport {
  return async (request) => {
    if (!request.etag || (request.method !== 'DELETE' && request.method !== 'PUT')) return transport(request);
    const body = 'body' in request ? request.body : null;
    const deletion = (await store.readDeletions()).find(({ phase, source, data, uid, occurrence, previousAttempt, removals }) =>
      phase === 'queued' && !!removals && source.url === request.url &&
      (!previousAttempt || !sameCalendarData(body, previousAttempt.data)) &&
      (body === null ? data === null : data !== null &&
        (sameCalendarData(body, data) || calendarLinkOccurrenceAbsent(body, uid, occurrence))));
    const result = await transport(request);
    if (deletion && (result.status === 200 || result.status === 204 || (body !== null && result.status === 201))) {
      await store.updateDeletions((current) => current.map((item) => item.id === deletion.id && item.phase === 'queued'
        ? { ...item, phase: 'received' } : item));
    }
    return result;
  };
}

export async function finishCalendarDeletions(store: DeletionStore, transport: EventTransport,
  queueLinks: (collection: string, operations: readonly EncodedLinkOperation[]) => Promise<unknown> = queueProjectCalendarLinks) {
  const { cache, deletions } = await store.readWithDeletions();
  for (const deletion of deletions) {
    if (deletion.phase === 'held' || cache.changes.some(({ url }) => url === deletion.source.url)) continue;
    const { removals, source } = deletion;
    if (deletion.phase === 'received' && removals) {
      const current = await readCalendarEvent(transport, source.calendar, source.url, true);
      if (deletion.data === null ? !current : !!current && calendarLinkOccurrenceAbsent(current.data, deletion.uid, deletion.occurrence)) {
        await queueLinks(removals.collection, removals.operations);
      }
    }
    await removeCalendarDeletion(store, deletion.id);
  }
}
