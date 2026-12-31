// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { localDate, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { checklistItems } from '@plaindo/gtdtxt-core/models/checklists';
import { actionViews } from '@plaindo/gtdtxt-core/rules/nextActions';
import type { ViewFilters } from '@plaindo/gtdtxt-core/rules/views';
import { readChecklist, samplePath } from '../../application/checklists.ts';
import type { ChecklistFiles } from '../../application/checklists.ts';
import { finishReview as writeReviewFinish, saveReviewRequest, saveWeeklyReview as writeWeeklyReview } from '../../application/collectionWrites.ts';
import { openWeeklyReviews, reviewSettings } from '../../application/weeklyReview.ts';
import type { WeeklyReviewSettings as ReviewSettings } from '../../application/weeklyReview.ts';
import { acknowledgeScheduledReset, openReviewSession, readReviewSession, ReviewOfflineError, weeklyOccurrenceKey } from '../../application/weeklyReviewSession.ts';
import type { ReviewDestination } from '../../application/weeklyReviewSession.ts';
import { offsetDays } from '../../calendar/events.ts';
import { withoutChecklistBom } from '../../core/models/checklistChecks.ts';
import { weeklyReview } from '../../core/models/weeklyReview.ts';
import { recordKey } from '../../core/rules/relationships.ts';
import { readReviewStep, saveReviewStep } from '../../platform/reviewPosition.ts';
import type { ReviewStep } from '../../platform/reviewPosition.ts';
import { isDesktop } from '../../platform/windows.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import type { ReviewChoice } from '../inbox/OpenWeeklyReviewDialog.tsx';
import { list } from '../inbox/page.ts';
import type { ListPage, Page, ReviewPage } from '../inbox/page.ts';
import type { useListOptions } from '../inbox/useListOptions.ts';
import { archiveOnCompletion } from '../settings/completion.ts';

export function useWeeklyReview({
  reviewRequest, store, checklists, checklistAccount, availability, page, resume, today, records,
  saving, content, listControls, navigate, receive, setError, onFinished,
}: {
  reviewRequest: JournalDocument['weeklyReviewRequest'];
  store: JournalStore;
  checklists?: ChecklistFiles;
  checklistAccount?: NonNullable<JournalDocument['webdav']>['account'];
  availability: Parameters<typeof actionViews>[2];
  page: Page;
  resume: number;
  today: string;
  records: readonly LocatedRecord[];
  saving: RefObject<boolean>;
  content: RefObject<HTMLDivElement | null>;
  listControls: Pick<ReturnType<typeof useListOptions>, 'listOptions' | 'setListOptions' | 'updateListOptions' |
    'uncoveredProjectsOnly' | 'setUncoveredProjectsOnly'>;
  navigate: (next: Page) => void;
  receive: (journal: JournalDocument) => void;
  setError: (message: string) => void;
  onFinished: () => void;
}) {
  const { listOptions, setListOptions, updateListOptions, uncoveredProjectsOnly, setUncoveredProjectsOnly } = listControls;
  const [weeklyRow] = openWeeklyReviews(records);
  const weeklySettings = reviewSettings(weeklyRow);
  const [reviewActive, setReviewActive] = useState(false);
  const [lastReviewStep, setLastReviewStep] = useState<string>();
  const [reviewProgress, setReviewProgress] = useState<{ checked: number; total: number }>();
  const [desktopReviewCollapsed, setDesktopReviewCollapsed] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewChoice, setReviewChoice] = useState<ReviewChoice>();
  const changingReview = useRef(false);
  const reviewReturn = useRef<{ name: ListPage; page: ReviewPage; projects?: { filters?: ViewFilters; uncoveredOnly: boolean } }>(undefined);
  const reviewPosition = useRef<{ run: string; step: ReviewStep; top?: number }>(undefined);

  async function saveWeeklyReview(settings: ReviewSettings, onSaved?: () => void) {
    if (!checklists || saving.current) throw new Error('Try again after the current change has been saved.');
    saving.current = true;
    try {
      await writeWeeklyReview(store, settings, localDate, receive);
      onSaved?.();
    } finally { saving.current = false; }
  }

  useEffect(() => {
    const home = page.kind === 'list' && page.name === 'Home';
    const desktopChecklists = isDesktop && page.kind === 'checklists' && !page.back;
    if (!checklists || !(home || desktopChecklists)) return;
    let active = true;
    void readReviewSession(checklists).then(async ({ session }) => {
      if (!active) return;
      setReviewActive(!!session);
      if (!session) setReviewProgress(undefined);
      if (home) {
        setLastReviewStep(undefined);
        if (session) {
          const step = reviewPosition.current?.run === session.run ? reviewPosition.current.step : await readReviewStep(session.run);
          if (active) {
            if (step && reviewPosition.current?.run !== session.run) reviewPosition.current = { run: session.run, step };
            setLastReviewStep(step?.text);
          }
        }
      }
      if (!desktopChecklists || !session) return;
      const current = await readChecklist(checklists, samplePath);
      if (!active) return;
      const items = checklistItems(withoutChecklistBom(current?.text ?? ''));
      setReviewProgress(current ? { checked: items.filter(({ checked }) => checked).length, total: items.length } : undefined);
    }).catch(() => { /* Opening the review displays storage errors with a retry. */ });
    return () => { active = false; };
  }, [checklists, page, resume]);

  function restoreReviewList() {
    const saved = reviewReturn.current?.projects;
    reviewReturn.current = undefined;
    if (saved) {
      setUncoveredProjectsOnly(saved.uncoveredOnly);
      updateListOptions('projects.txt', saved.filters ?? {});
    }
  }

  async function cancelReviewRequest() {
    if (!reviewRequest || changingReview.current) return;
    changingReview.current = true;
    setReviewBusy(true);
    setError('');
    try { await saveReviewRequest(store, checklistAccount, reviewRequest, undefined, receive); }
    catch (failure) { setError(messageForReview(failure)); }
    finally { changingReview.current = false; setReviewBusy(false); }
  }

  function messageForReview(failure: unknown) {
    return failure instanceof Error ? failure.message : 'Could not open Weekly Review.';
  }

  async function launchReview(back: Page, row?: LocatedRecord, choice?: ReviewChoice, { fresh = false, manual = false } = {}) {
    if (!checklists || changingReview.current) return;
    changingReview.current = true;
    setReviewBusy(true);
    setError('');
    const selected = choice?.occurrence ?? (row && weeklyReview(row));
    const pending = manual && reviewRequest?.occurrence ? undefined : reviewRequest;
    const key = selected ? weeklyOccurrenceKey(selected) : !row && !choice ? pending?.occurrence : undefined;
    try {
      const today = localDate();
      const latest = key && await store.read();
      const latestRecords = latest ? readRecords(latest.snapshot.collection) : undefined;
      const scheduledRow = latestRecords && openWeeklyReviews(latestRecords).find((candidate) => {
        const review = weeklyReview(candidate);
        return review && review.path === samplePath && weeklyOccurrenceKey(review) === key && review.date <= today;
      });
      const occurrence = scheduledRow && weeklyReview(scheduledRow) || undefined;
      if (key && !occurrence) throw new Error('The scheduled review changed. Open the latest action.');
      if (isDesktop && latestRecords && scheduledRow) {
        // Same public Core rules as Next Actions, on the latest collection. A blocked scheduled review starts nothing,
        // resets nothing and changes no schedule; Retry also never falls back to a manual session.
        const blocked = actionViews(latestRecords, today, availability).all
          .find((row) => recordKey(row) === recordKey(scheduledRow))?.reason;
        if (blocked) throw new Error(`The scheduled Weekly Review is not available: ${blocked}. Start Weekly Review from Checklists, or fix the action first.`);
      }
      const before = await readReviewSession(checklists);
      if (choice && before.etag !== choice.before.etag) throw new Error('Weekly Review changed. Open it again.');
      if (!choice && occurrence && before.session && !before.session.finishing && before.session.occurrence !== key) {
        setReviewChoice({ before, occurrence, back,
          trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null });
        return;
      }
      const alreadyPrepared = occurrence && !before.session?.finishing ? await acknowledgeScheduledReset(checklists, occurrence) : false;
      const session = await openReviewSession(checklists, before, today, key, fresh, alreadyPrepared);
      if (before.session?.run !== session.run) setReviewProgress(undefined);
      if (pending) await saveReviewRequest(store, checklistAccount, pending, undefined, receive);
      const position = reviewPosition.current;
      reviewPosition.current = position?.run === session.run ? { run: session.run, step: position.step } : undefined;
      try {
        if (before.session && session.run !== before.session.run) {
          await saveReviewStep(before.session.run);
        }
        if (!reviewPosition.current) {
          const step = await readReviewStep(session.run);
          if (step) reviewPosition.current = { run: session.run, step };
        }
      } catch { /* Continue without a saved position if local preferences are unavailable. */ }
      setReviewChoice(undefined);
      setReviewActive(true);
      navigate({ kind: 'checklist', path: samplePath, session, back });
    } catch (failure) {
      setReviewChoice(undefined);
      if (checklistAccount && failure instanceof ReviewOfflineError) {
        if (manual && reviewRequest?.occurrence) {
          setError('Could not start Weekly Review offline. The scheduled review request is still pending.');
          return;
        }
        try {
          if (!reviewRequest || reviewRequest.occurrence !== key) {
            await saveReviewRequest(store, checklistAccount, reviewRequest, { id: crypto.randomUUID(), occurrence: key }, receive);
          }
          setError('Weekly Review request saved on this device. Reconnect and open Weekly Review.');
        } catch (saveFailure) { setError(messageForReview(saveFailure)); }
      } else setError(messageForReview(failure));
    } finally { changingReview.current = false; setReviewBusy(false); }
  }

  async function finishReview(reviewPage: ReviewPage) {
    if (!checklists || changingReview.current || saving.current) return;
    changingReview.current = true;
    saving.current = true;
    setReviewBusy(true);
    setError('');
    try {
      if (!await writeReviewFinish(store, checklists, reviewPage.session.run, availability, localDate, archiveOnCompletion, receive)) {
        navigate(reviewPage.back);
        return;
      }
      try { await saveReviewStep(reviewPage.session.run); }
      catch { /* A closed review uses a different run the next time it starts. */ }
      setReviewActive(false);
      setReviewProgress(undefined);
      reviewPosition.current = undefined;
      navigate(reviewPage.back);
      onFinished();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not finish Weekly Review.');
    } finally { saving.current = false; changingReview.current = false; setReviewBusy(false); }
  }

  async function openReviewStep(reviewPage: ReviewPage, destination: ReviewDestination, step: ReviewStep) {
    if (changingReview.current) return;
    changingReview.current = true;
    const { run } = reviewPage.session;
    reviewPosition.current = { run, step, top: content.current?.scrollTop };
    try { await saveReviewStep(run, step); }
    catch { /* Back can still restore the position in this app session. */ }
    finally { changingReview.current = false; }
    const previousProjects = reviewReturn.current?.projects;
    if (isDesktop) restoreReviewList();
    if (destination === 'lastWeek' || destination === 'upcoming') {
      navigate({ kind: 'calendarShortcut', back: reviewPage, range: destination === 'lastWeek'
        ? { mode: 'week', date: offsetDays(today, -7) } : { mode: 'agenda', date: today } });
      return;
    }
    if (destination === 'checklists') { navigate({ kind: 'checklists', back: reviewPage }); return; }
    if (destination === 'captureIdea' || destination === 'captureInbox' && !isDesktop) {
      navigate({ kind: 'editor', from: 'Home', destination: destination === 'captureInbox' ? 'inbox.txt' : 'somedaymaybe.txt', returnTo: reviewPage });
      return;
    }
    const name = {
      inbox: 'inbox.txt', captureInbox: 'inbox.txt', next: 'Next Actions', waiting: 'waitingfor.txt', projects: 'projects.txt', someday: 'somedaymaybe.txt',
    }[destination] as ListPage;
    reviewReturn.current = { name, page: reviewPage };
    if (name === 'projects.txt') {
      reviewReturn.current.projects = previousProjects ?? { filters: listOptions[name], uncoveredOnly: uncoveredProjectsOnly };
      setUncoveredProjectsOnly(false);
      setListOptions((options) => ({ ...options, 'projects.txt': { sort: options[name]?.sort } }));
    }
    navigate(list(name));
  }

  function restoreReviewPosition(reviewPage: ReviewPage, screen: HTMLElement, panel: boolean) {
    const position = reviewPosition.current;
    if (position?.run !== reviewPage.session.run) return;
    const step = Array.from(screen.querySelectorAll<HTMLButtonElement>('[data-review-step]'))
      .find((button) => button.dataset.reviewStep === position.step.text &&
        Number(button.dataset.reviewOccurrence) === position.step.occurrence);
    if (!panel && position.top !== undefined) content.current?.scrollTo(0, position.top);
    step?.focus({ preventScroll: true });
    step?.scrollIntoView({ block: 'nearest' });
  }

  return { weeklySettings, reviewActive, lastReviewStep, reviewProgress, setReviewProgress, desktopReviewCollapsed,
    setDesktopReviewCollapsed, reviewBusy, reviewChoice, setReviewChoice, changingReview, reviewReturn,
    restoreReviewList, cancelReviewRequest, launchReview, finishReview, openReviewStep, restoreReviewPosition, saveWeeklyReview };
}
