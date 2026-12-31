// SPDX-License-Identifier: MIT
import { projectCalendarOccurrenceIdentity } from '../application/projectCalendarIdentity.ts';
import { resolveTransferProjectIds } from '../application/transferProjects.ts';
import type { CalendarAccount } from '../calendar/calendars.ts';
import type { CalendarOccurrence } from '../calendar/events.ts';
import { readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { sameTransferAccount } from '../core/models/calendarTransfer.ts';
import type { JournalStore } from '../repository/localJournal.ts';
import type { TransferProjectLinks } from '../sync/calendarTransfers.ts';
import { fetchFile } from '../sync/webdav/client.ts';
import type { DavAccount, DavTransport } from '../sync/webdav/types.ts';
import { localCalendarInstallationId, readLocalCalendarInstallationId } from './localCalendar.ts';
import { observeProjectCalendarLinks, projectCalendarCollectionKey, verifyTransferLinkOperations } from './projectCalendarLinkJournal.ts';
import { projectCalendarLinksTransport } from './projectCalendarLinks.ts';

export async function observeCalendarTransferProjects(account: DavAccount, local: boolean, source: CalendarAccount, event: CalendarOccurrence) {
  const collection = projectCalendarCollectionKey(account, local);
  const installationId = source.provider === 'local' ? await readLocalCalendarInstallationId() : undefined;
  const identity = await projectCalendarOccurrenceIdentity(event, source, { installationId });
  if (!identity) throw new Error('The calendar occurrence could not be identified. Reopen it before moving it.');
  const { links } = await observeProjectCalendarLinks(collection, projectCalendarLinksTransport(account, local));
  return {
    collection,
    links: links.filter((link) => link.source.key === identity.source.key && link.uid === identity.uid &&
      link.occurrence?.kind === identity.occurrence?.kind && link.occurrence?.value === identity.occurrence?.value),
  };
}

export function collectionTransferProjectLinks(account: DavAccount, local: boolean, store: JournalStore, dav: DavTransport): TransferProjectLinks {
  const collection = projectCalendarCollectionKey(account, local);
  const transport = projectCalendarLinksTransport(account, local);
  return {
    collection,
    installationId: localCalendarInstallationId,
    async publish(entries) {
      await verifyTransferLinkOperations(collection, transport, entries, true);
      if (entries.length) window.dispatchEvent(new Event('plaindo:calendar-link-operations'));
    },
    async verify(entries) {
      await verifyTransferLinkOperations(collection, transport, entries, false);
      const state = await observeProjectCalendarLinks(collection, transport);
      const active = new Set(state.links.flatMap(({ additions }) => additions));
      if (entries.some(({ id }) => !active.has(id))) {
        throw new Error('A project link was removed before this transfer finished. The original task has been kept.');
      }
    },
    async validateProjects(projects) {
      if (!projects.length) return;
      const current = await store.read();
      if (!current?.webdav || !sameTransferAccount(current.webdav.account, account)) {
        throw new Error('Open the original collection before syncing this transfer’s project links.');
      }
      const file = await fetchFile(dav, 'projects.txt');
      if (!file) throw new Error('The projects file is unavailable. The original item has been kept.');
      const resolved = resolveTransferProjectIds(readRecords({ ...current.snapshot.collection, 'projects.txt': file.text }),
        projects.map(({ project }) => project));
      if (resolved.some(({ tag }, index) => !tag || projects[index]?.tag && tag !== projects[index].tag)) {
        throw new Error('A linked project changed before the transfer finished. The original item has been kept.');
      }
    },
  };
}
