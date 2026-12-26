// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatClock, formatDateTime } from '../../design/timeFormat.ts';
import { createLinkAddition, createLinkRemoval, linkIdentity } from '../../application/projectCalendarLinks.ts';
import type { LinkAddition, ProjectedCalendarLink } from '../../application/projectCalendarLinks.ts';
import { projectCalendarLinkAddition, projectCalendarSourceIdentity } from '../../application/projectCalendarIdentity.ts';
import { calendarDisplayColor } from '../../calendar/calendars.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { collectCalendarFeed, offsetDays } from '../../calendar/events.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { localDate, readRecords } from '../../core/models/collection.ts';
import { indexIdentities } from '../../core/rules/relationships.ts';
import { localCalendarInstallationId } from '../../platform/localCalendar.ts';
import { folderTransport } from '../../platform/localFolder.ts';
import { projectCalendarLinksTransport } from '../../platform/projectCalendarLinks.ts';
import { projectCalendarCollectionKey, queueProjectCalendarAddition, queueProjectCalendarLinks, savedProjectCalendarLinks, syncProjectCalendarLinks } from '../../platform/projectCalendarLinkJournal.ts';
import { davTransport } from '../../platform/webdav.ts';
import type { JournalStore } from '../../repository/localJournal.ts';
import { visibleCalendarEvents } from '../../sync/caldav/offline.ts';
import { fetchFile } from '../../sync/webdav/client.ts';
import type { DavAccount } from '../../sync/webdav/types.ts';
import type { CalendarSource } from '../calendar/CalendarContext.tsx';
import { isUpcomingProjectEvent, orderProjectCalendarRows, projectCalendarMoment, projectCalendarStatus, projectCalendarUids } from './projectCalendarPresentation.ts';
import type { VerifiedCalendar } from './projectCalendarPresentation.ts';

const empty = { links: [] as ProjectedCalendarLink[], pending: 0, incomplete: false };
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

type CalendarCandidate = { id: string; date: string; title: string; calendar: string; addition: LinkAddition; verifiedHere: boolean };
type CalendarObservation = {
  candidates: CalendarCandidate[];
  verified: ReadonlyMap<string, VerifiedCalendar>;
  colors: ReadonlyMap<string, string>;
  sources?: readonly CalendarSource[];
};
const emptyObservation: CalendarObservation = { candidates: [], verified: new Map(), colors: new Map() };

function labelTime(value: string, today = false) {
  const date = projectCalendarMoment(value);
  if (Number.isNaN(date.getTime())) return value;
  if (value.length === 10) return today ? 'All day' : dateLabel.format(date);
  return today ? formatClock(date) : formatDateTime(date);
}

export function useProjectCalendarLinks({ account, local, sources, showCandidates, store }: {
  account?: DavAccount;
  local: boolean;
  sources?: readonly CalendarSource[];
  showCandidates: boolean;
  store: JournalStore;
}) {
  const endpoint = account?.endpoint;
  const username = account?.username;
  const session = useMemo(() => {
    if (!isTauri() || !endpoint || username === undefined) return undefined;
    const account = { endpoint, username };
    return { key: projectCalendarCollectionKey(account, local), transport: projectCalendarLinksTransport(account, local), account };
  }, [endpoint, username, local]);
  const [result, setResult] = useState<{ key: string; value: typeof empty }>();
  const [observation, setObservation] = useState<CalendarObservation>(emptyObservation);
  const refresh = useRef<() => void>(() => undefined);
  const key = session?.key;
  const links = result?.key === key ? result?.value ?? empty : empty;

  useEffect(() => {
    if (!session) return;
    let active = true;
    let running = false;
    let repeat = false;
    const update = (value: typeof empty) => { if (active) setResult({ key: session.key, value }); };
    const lists = local ? folderTransport(undefined, session.account) : davTransport(false, session.account);
    async function projectIsDurable(project: string) {
      const current = await store.read();
      if (!current?.webdav || current.webdav.account.endpoint !== session!.account.endpoint ||
          current.webdav.account.username !== session!.account.username || !active) return false;
      const remote = await fetchFile(lists, 'projects.txt').catch(() => null);
      if (!remote || !active) return false;
      const records = readRecords({ ...current.snapshot.collection, 'projects.txt': remote.text });
      const source = indexIdentities(records).resolve(project);
      return source?.file === 'projects.txt' && source.record.status === 'open';
    }
    function run() {
      if (!active || document.hidden) return;
      if (running) { repeat = true; return; }
      running = true;
      void syncProjectCalendarLinks(session!.key, session!.transport, projectIsDurable).then(update, async () => {
        const cached = await savedProjectCalendarLinks(session!.key).catch(() => empty);
        update({ ...cached, incomplete: true });
      }).finally(() => {
        running = false;
        if (repeat) { repeat = false; run(); }
      });
    }
    refresh.current = run;
    void savedProjectCalendarLinks(session.key).then(update, () => update({ ...empty, incomplete: true })).then(run);
    const refreshQueued = () => { void savedProjectCalendarLinks(session.key).then(update, () => {}).then(run); };
    const timer = window.setInterval(run, 60000);
    window.addEventListener('focus', run);
    window.addEventListener('plaindo:calendar-link-operations', refreshQueued);
    document.addEventListener('visibilitychange', run);
    return () => {
      active = false;
      refresh.current = () => undefined;
      window.clearInterval(timer);
      window.removeEventListener('focus', run);
      window.removeEventListener('plaindo:calendar-link-operations', refreshQueued);
      document.removeEventListener('visibilitychange', run);
    };
  }, [session, store, local]);

  const needsEvents = !!session && (showCandidates || links.links.length > 0);
  const linkedSources = [...new Set(links.links.map(({ source }) => source.key))].sort().join(' ');
  useEffect(() => {
    if (!needsEvents || !sources) { setObservation(emptyObservation); return; }
    const abort = new AbortController();
    const { signal } = abort;
    const today = localDate();
    const from = offsetDays(today, -7);
    const to = offsetDays(today, 366);
    // The Local calendar journal holds its identity, so a restored calendar keeps its links. A restore reloads
    // the calendar sources, which runs this again. Without a Local calendar, only portable identities apply.
    const installation = sources.some(({ account }) => account?.provider === 'local')
      ? localCalendarInstallationId().catch(() => undefined) : Promise.resolve(undefined);
    // Drop stale observations immediately when a provider disappears or reports a sync error.
    setObservation((previous) => previous.sources === sources
      ? { ...emptyObservation, sources, colors: previous.colors }
      : emptyObservation);
    const linkedKeys = new Set(linkedSources.split(' '));
    void Promise.all(sources.map(async ({ account, sync }) => {
      const lastRefresh = sync.cache.lastRefresh;
      if (!account) return { candidates: [], calendars: [] };
      const installationId = account.provider === 'local' ? await installation : undefined;
      if (signal.aborted) return { candidates: [], calendars: [] };
      const visible = account.calendars.filter(({ visible }) => visible);
      const urls = new Set(visible.map(({ url }) => url));
      const candidates = async () => {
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
      };
      const calendars = async () => (await Promise.all(visible.map(async (calendar) => {
        if (!linkedSources && !showCandidates) return [];
        const { url } = calendar;
        const identity = await projectCalendarSourceIdentity(url, account, { installationId });
        if (!identity || signal.aborted || (!showCandidates && !linkedKeys.has(identity.key))) return [];
        const color = calendarDisplayColor(calendar) ?? 'var(--action)';
        const at = linkedKeys.has(identity.key) ? sync.verifiedAt : undefined;
        if (at === undefined || sync.error || !sync.cache.calendars.includes(url)) {
          return [{ key: identity.key, color, verified: undefined }];
        }
        const resources = sync.cache.resources.filter(({ calendar }) => calendar === url);
        const uids = projectCalendarUids(resources);
        return [{ key: identity.key, color, verified: uids ? { at, uids, resources } : undefined }];
      }))).flat();
      const [found, coverage] = await Promise.all([candidates(), calendars()]);
      return { candidates: found, calendars: coverage };
    })).then((accounts) => {
      if (signal.aborted) return;
      const unique = new Map<string, CalendarCandidate>();
      const ambiguous = new Set<string>();
      for (const candidate of accounts.flatMap(({ candidates }) => candidates)) {
        if (unique.has(candidate.id)) ambiguous.add(candidate.id);
        else unique.set(candidate.id, candidate);
      }
      for (const id of ambiguous) unique.delete(id);
      const verified = new Map<string, VerifiedCalendar>();
      const colors = new Map<string, string>();
      const counts = new Map<string, number>();
      for (const calendar of accounts.flatMap(({ calendars }) => calendars)) {
        const count = (counts.get(calendar.key) ?? 0) + 1;
        counts.set(calendar.key, count);
        if (count === 1 && calendar.verified) verified.set(calendar.key, calendar.verified);
        else verified.delete(calendar.key);
        if (count === 1) colors.set(calendar.key, calendar.color);
        else colors.delete(calendar.key);
      }
      setObservation({
        candidates: [...unique.values()].sort((first, second) => first.date.localeCompare(second.date) || first.title.localeCompare(second.title)),
        verified, colors, sources,
      });
    }, () => { if (!signal.aborted) setObservation(emptyObservation); });
    return () => abort.abort();
  }, [linkedSources, needsEvents, showCandidates, sources]);

  const { candidates: feed, verified } = observation;
  const live = useMemo(() => new Map(feed.map((candidate) => [candidate.id, candidate])), [feed]);
  function liveFor(link: ProjectedCalendarLink) {
    const candidate = live.get(linkIdentity('', link));
    if (!candidate?.verifiedHere) return;
    const current = candidate.addition.snapshot;
    if (link.snapshot.state === 'confirmed' ? current.checkedAt >= link.snapshot.checkedAt : current.checkedAt > link.snapshot.checkedAt) return current;
  }
  const now = Date.now();
  const removed = new Set(sources?.flatMap(({ sync }) => sync.deletions
    .filter(({ removals }) => removals?.collection === key)
    .flatMap(({ removals }) => removals?.operations.flatMap(({ operation }) => operation.remove ?? []) ?? [])));
  const visibleLinks = links.links.filter(({ additions }) => !additions.every((id) => removed.has(id)));
  const resolvedLinks = visibleLinks.map((link) => ({ link, current: liveFor(link) }));
  const scheduled = new Set(resolvedLinks.flatMap(({ link, current }) =>
    isUpcomingProjectEvent(current, now) ? [link.project] : []));

  return {
    enabled: !!session,
    candidatesFor(project?: string) {
      const alreadyLinked = new Set(links.links.filter((link) => link.project === project).map((link) => linkIdentity('', link)));
      return feed.filter(({ id }) => !alreadyLinked.has(id))
        .map((candidate) => ({ ...candidate, when: labelTime(candidate.addition.snapshot.start) }));
    },
    scheduled,
    message: links.incomplete ? 'Some calendar links could not refresh. Saved links remain available.' : undefined,
    rows(project?: string) {
      if (!project) return [];
      return orderProjectCalendarRows(resolvedLinks.filter(({ link }) => link.project === project), now).map(({ link, current }) => {
        const snapshot = current ?? link.snapshot;
        const status = projectCalendarStatus(link, current, verified.get(link.source.key), now);
        return { id: link.identity, title: snapshot.title, calendar: snapshot.calendar,
          when: labelTime(snapshot.start, status === 'today'), status,
          color: observation.sources === sources ? observation.colors.get(link.source.key) : undefined };
      });
    },
    async add(project: string, ids: readonly string[]) {
      if (!session) throw new Error('Open a collection before linking calendar events.');
      const alreadyLinked = new Set(links.links.filter((link) => link.project === project).map((link) => linkIdentity('', link)));
      const entries = [...new Set(ids)].filter((id) => !alreadyLinked.has(id)).map((id) => {
        const selected = live.get(id);
        if (!selected) throw new Error('A selected event is unavailable. Refresh the calendar and try again.');
        return createLinkAddition(project, selected.addition);
      });
      const saved = await queueProjectCalendarLinks(session.key, entries);
      setResult({ key: session.key, value: saved });
      refresh.current();
    },
    async addDroppedEvent(event: CalendarOccurrence, account: CalendarAccount, projectId: () => Promise<string>) {
      if (!session) throw new Error('Open the collection before linking calendar events.');
      const installationId = account.provider === 'local' ? await localCalendarInstallationId() : undefined;
      const addition = await projectCalendarLinkAddition(event, account, { checkedAt: new Date(), installationId });
      if (!addition) throw new Error('This occurrence could not be linked.');
      const project = await projectId();
      const { saved, additionId } = await queueProjectCalendarAddition(session.key, project, addition);
      setResult({ key: session.key, value: saved });
      if (!additionId) return;
      refresh.current();
      return async () => {
        const removal = createLinkRemoval({ project, additions: [additionId] });
        const value = await queueProjectCalendarLinks(session.key, [removal]);
        setResult({ key: session.key, value });
        refresh.current();
      };
    },
    async remove(id: string) {
      const link = links.links.find(({ identity }) => identity === id);
      if (!session || !link) throw new Error('This calendar link is no longer available.');
      const saved = await queueProjectCalendarLinks(session.key, [createLinkRemoval(link)]);
      setResult({ key: session.key, value: saved });
      refresh.current();
    },
  };
}
