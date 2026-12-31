// SPDX-License-Identifier: MIT
import { isAndroidCalendarAddress, matchesAndroidWrite } from '../../calendar/androidEvents.ts';
import { flushCalendarChanges as flush, syncCalendarCache as sync } from '@plaindo/dav-core/offline';
import type { CalendarWritePolicy } from '@plaindo/dav-core/offline';

export * from '@plaindo/dav-core/offline';

export const androidWritePolicy: CalendarWritePolicy = (calendar) => isAndroidCalendarAddress(calendar)
  ? { matchesWrite: matchesAndroidWrite, versionOnly: true }
  : undefined;

export const flushCalendarChanges: typeof flush = (store, account, transport, canStartWrite) =>
  flush(store, account, transport, canStartWrite, androidWritePolicy);

export const syncCalendarCache: typeof sync = (store, account, transport, fetchEvents, versionOf, onRefresh, canStartWrite, serialize, active, _policy, readChanges) =>
  sync(store, account, transport, fetchEvents, versionOf, onRefresh, canStartWrite, serialize, active, androidWritePolicy, readChanges);
