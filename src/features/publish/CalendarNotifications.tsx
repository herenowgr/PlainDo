// SPDX-License-Identifier: MIT
import { useEffect } from 'react';
import { isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { useTransferCalendarResources } from '../calendar/CalendarTransferContext.tsx';
import { useTimeFormat } from '../../design/timeFormat.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import { publishCalendarReminders } from '../../platform/reminders.ts';
import { collectCalendarFeed, offsetDays } from '../../calendar/events.ts';
import { androidMailTitle } from '../../platform/androidApp.ts';
import { isDesktop } from '../../platform/windows.ts';

export function CalendarNotifications({ today, onError }: { today: string; onError: (message: string) => void }) {
  const state = useCalendar();
  const reminders = state?.caldav.reminders;
  const account = reminders ? reminders.account : state?.account;
  const resources = useTransferCalendarResources(account ?? undefined, reminders?.cache ?? state?.sync.cache, true, true);
  const ready = reminders?.ready ?? (state?.sync.ready && state.loaded);
  const reminderFormat = useTimeFormat();
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    const visible = new Set(account?.calendars.filter(({ visible, url }) => visible && !isAndroidCalendarAddress(url)).map(({ url }) => url));
    const until = offsetDays(today, 61);
    void collectCalendarFeed(resources.filter(({ calendar }) => visible.has(calendar)), offsetDays(today, -1), until, signal, true)
      .then(async (feed) => {
        if (!feed || signal.aborted) return;
        const now = Date.now();
        const cutoff = now - 60 * 60_000;
        const horizon = Date.parse(`${until}T00:00:00`);
        // Windows keeps a missed reminder until its occurrence starts, so it also needs the occurrence start.
        const current = ({ at, minutes }: { at: number; minutes: number }) =>
          at >= cutoff || (isDesktop && at + minutes * 60_000 > now);
        const reminders = feed.events.flatMap((event) => event.reminders.filter((reminder) => current(reminder) && reminder.at < horizon)
          .map(({ at, localStart, minutes }) => ({ key: JSON.stringify([event.key, localStart ? { start: localStart, minutes } : at]),
            at, title: androidMailTitle(event.title), displayTime: event.allDay ? 'All day' : eventTimeLabel(event),
            localStart, minutesBefore: localStart ? minutes : undefined, start: at + minutes * 60_000 })));
        reminders.sort((a, b) => a.at - b.at);
        await publishCalendarReminders(isDesktop ? reminders : reminders.slice(0, 250));
        if (!signal.aborted) onError('');
      }).catch(() => {
        if (!signal.aborted) onError('Calendar reminders could not be scheduled.');
      });
    return () => controller.abort();
  }, [account, ready, onError, resources, today, reminderFormat]);
  return null;
}
