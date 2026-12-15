// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { isAndroidCalendarAddress, matchesAndroidWrite } from '../../calendar/androidEvents.ts';
import { flushCalendarChanges as flush, syncCalendarCache as sync } from 'caldav-core/offline';
import type { CalendarWritePolicy } from 'caldav-core/offline';

export * from 'caldav-core/offline';

const androidWritePolicy: CalendarWritePolicy = (calendar) => isAndroidCalendarAddress(calendar)
  ? { matchesWrite: matchesAndroidWrite, versionOnly: true }
  : undefined;

export const flushCalendarChanges: typeof flush = (store, account, transport, canStartWrite) =>
  flush(store, account, transport, canStartWrite, androidWritePolicy);

export const syncCalendarCache: typeof sync = (store, account, transport, fetchEvents, versionOf, onRefresh, canStartWrite, serialize, active, _policy, readChanges) =>
  sync(store, account, transport, fetchEvents, versionOf, onRefresh, canStartWrite, serialize, active, androidWritePolicy, readChanges);
