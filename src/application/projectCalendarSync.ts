// SPDX-License-Identifier: MIT
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { collectCalendarFeed } from '../calendar/events.ts';
import type { CalendarOccurrence } from '../calendar/events.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import { indexIdentities } from '../core/rules/relationships.ts';
import { localCalendarInstallationId } from '../platform/localCalendar.ts';
import { folderTransport } from '../platform/localFolder.ts';
import { projectCalendarLinksTransport } from '../platform/projectCalendarLinks.ts';
import { projectCalendarCollectionKey, queueProjectCalendarAddition, queueProjectCalendarLinks, savedProjectCalendarLinks,
  syncProjectCalendarLinks } from '../platform/projectCalendarLinkJournal.ts';
import { davTransport } from '../platform/webdav.ts';
import type { JournalStore } from '../repository/localJournal.ts';
import { visibleCalendarEvents } from '../sync/caldav/offline.ts';
import type { CalendarCache } from '../sync/caldav/offline.ts';
import { fetchFile } from '../sync/webdav/client.ts';
import type { DavAccount } from '../sync/webdav/types.ts';
import { projectCalendarLinkAddition } from './projectCalendarIdentity.ts';
import { createLinkAddition, createLinkRemoval, linkIdentity } from './projectCalendarLinks.ts';
import type { LinkAddition, ProjectedCalendarLink } from './projectCalendarLinks.ts';

export const emptyProjectCalendarLinks = { links: [] as ProjectedCalendarLink[], pending: 0, incomplete: false };
type LinkSummary = typeof emptyProjectCalendarLinks;

export function projectCalendarSession(account: DavAccount, local: boolean) {
  return { key: projectCalendarCollectionKey(account, local), transport: projectCalendarLinksTransport(account, local), account };
}

export function prepareProjectCalendarSync(session: ReturnType<typeof projectCalendarSession>, store: JournalStore,
  local: boolean, isActive: () => boolean) {
  const lists = local ? folderTransport(undefined, session.account) : davTransport(false, session.account);
  async function projectIsDurable(project: string) {
    const current = await store.read();
    if (!current?.webdav || current.webdav.account.endpoint !== session.account.endpoint ||
        current.webdav.account.username !== session.account.username || !isActive()) return false;
    const remote = await fetchFile(lists, 'projects.txt').catch(() => null);
    if (!remote || !isActive()) return false;
    const records = readRecords({ ...current.snapshot.collection, 'projects.txt': remote.text });
    const source = indexIdentities(records).resolve(project);
    return source?.file === 'projects.txt' && source.record.status === 'open';
  }

  return (update: (value: LinkSummary) => void) =>
    syncProjectCalendarLinks(session.key, session.transport, projectIsDurable).then(update, async () => {
      const cached = await savedProjectCalendarLinks(session.key).catch(() => emptyProjectCalendarLinks);
      update({ ...cached, incomplete: true });
    });
}

type CandidateCache = { cache: CalendarCache; ready: boolean; verifiedAt?: number; error: string };
export async function collectProjectCalendarCandidates(sync: CandidateCache, account: CalendarAccount, urls: Set<string>,
  from: string, to: string, signal: AbortSignal, installationId: string | undefined, lastRefresh: number | undefined) {
  if (!sync.ready || lastRefresh === undefined) return [];
  const resources = visibleCalendarEvents(sync.cache).filter((event) => urls.has(event.calendar));
  const found = await collectCalendarFeed(resources, from, to, signal);
  if (!found || signal.aborted) return [];
  const checkedAt = new Date(lastRefresh);
  const matched = await Promise.all(found.events.map(async (event) => {
    const addition = await projectCalendarLinkAddition(event, account, { checkedAt, installationId });
    if (!addition) return [];
    const { title, calendar } = addition.snapshot;
    return [{ id: linkIdentity('', addition), date: event.date, title, calendar, addition,
      verifiedHere: sync.verifiedAt !== undefined && !sync.error }];
  }));
  return matched.flat();
}

export function linkedCalendarIds(links: readonly ProjectedCalendarLink[], project?: string) {
  return new Set(links.filter((link) => link.project === project).map((link) => linkIdentity('', link)));
}

export function queueSelectedProjectEvents(key: string, project: string, ids: readonly string[], alreadyLinked: Set<string>,
  live: ReadonlyMap<string, { addition: LinkAddition }>) {
  const entries = [...new Set(ids)].filter((id) => !alreadyLinked.has(id)).map((id) => {
    const selected = live.get(id);
    if (!selected) throw new Error('A selected event is unavailable. Refresh the calendar and try again.');
    return createLinkAddition(project, selected.addition);
  });
  return queueProjectCalendarLinks(key, entries);
}

export async function queueDroppedProjectEvent(key: string, event: CalendarOccurrence, account: CalendarAccount,
  projectId: () => Promise<string>, publish: (value: LinkSummary) => void, refresh: () => void) {
  const installationId = account.provider === 'local' ? await localCalendarInstallationId() : undefined;
  const addition = await projectCalendarLinkAddition(event, account, { checkedAt: new Date(), installationId });
  if (!addition) throw new Error('This occurrence could not be linked.');
  const project = await projectId();
  const { saved, additionId } = await queueProjectCalendarAddition(key, project, addition);
  publish(saved);
  if (!additionId) return;
  refresh();
  return async () => {
    const removal = createLinkRemoval({ project, additions: [additionId] });
    const value = await queueProjectCalendarLinks(key, [removal]);
    publish(value);
    refresh();
  };
}

export function queueProjectEventRemoval(key: string, link: ProjectedCalendarLink) {
  return queueProjectCalendarLinks(key, [createLinkRemoval(link)]);
}
