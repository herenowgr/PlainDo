// SPDX-License-Identifier: MIT
import { ArrowLeft, Check, ClipboardCheck } from 'lucide-react';
import { RowActions } from './RowActions.tsx';
import { sharedCaptureDraft } from '../../application/sharedCapture.ts';
import { BackButton } from '../../design/BackButton.tsx';
import { leaveForm } from '../../application/unsavedChanges.ts';
import { lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { CalendarHome } from '../calendar/CalendarHome.tsx';
import { transferLock } from '../../application/recordDeletion.ts';
import { ChecklistScreen, ChecklistsScreen } from '../checklists/Checklists.tsx';
import { recordKey } from '../../core/rules/relationships.ts';
import { androidMailTitle } from '../../platform/androidApp.ts';
import { CompletionDialog, DestructiveDialog } from './LifecyclePanel.tsx';
import { SearchScreen } from './QueryScreens.tsx';
import { TelegramScreen } from '../settings/AddOnsSettings.tsx';
import { PendingFileDestinations } from './Attachments.tsx';
import { WeeklyReviewSettings } from '../settings/WeeklyReviewSettings.tsx';
import { isDesktop } from '../../platform/windows.ts';
import { CollectionDiagnostics } from '../webdav/CollectionDiagnostics.tsx';
import { list } from './page.ts';
import { archiveBatchSize } from './RecordList.tsx';
import { captureStart } from './CaptureForm.tsx';
import { OpenWeeklyReviewDialog } from './OpenWeeklyReviewDialog.tsx';
import { DesktopSettingsPage } from '../settings/DesktopSettingsPage.tsx';
import { listTitle } from './listLabels.ts';
import type { CollectionShell } from './useCollectionShell.ts';

const ReminderCalendarEvent = lazy(() => import('../calendar/CalendarEvents.tsx').then(({ CalendarEvents }) => ({ default: CalendarEvents })));

export function SettingsAndNotices({ model }: { model: CollectionShell['settings'] }) {
  const { reviewChoice, reviewBusy, setReviewChoice, launchReview, page, closeSettings, settingsBackLabel,
    desktopSetting, navigate, calendarSettings, desktopBackupSettings, syncPanel, storage, journal,
    contextEntries, saveContext, contextActions, checklists, weeklySettings, saveWeeklyReview, openDesktopSetup,
    settingsImported, receive, currentList, desktopSettingsOpen, reportUnreadableList, openInboxCalendarSettings,
    collectionProblems, records, inTransfer, setError, checklistsFooter, unfiled, openShare } = model;
  return <>
    {reviewChoice && <OpenWeeklyReviewDialog choice={reviewChoice} busy={reviewBusy}
      onCancel={() => setReviewChoice(undefined)}
      onSelect={(fresh) => void launchReview(reviewChoice.back, undefined, reviewChoice, { fresh })} />}
    {page.kind === 'settings' && (isDesktop || page.section !== 'Contexts') && <header className="page-header">
      <BackButton data-android-back onClick={() => closeSettings(page)}>{settingsBackLabel}</BackButton>
      <h1 id="settings-heading" tabIndex={-1}>Settings</h1>
    </header>}
    <DesktopSettingsPage desktopSetting={desktopSetting}
      open={(section) => { if (page.kind === 'settings') navigate({ ...page, section }); }}
      close={() => { if (page.kind === 'settings') closeSettings(page); }}
      calendarSettings={calendarSettings} desktopBackupSettings={desktopBackupSettings}
      hasSyncPanel={!!syncPanel} deviceFolder={storage === 'folder'} telegram={journal.telegram}
      contexts={{ entries: contextEntries, onChange: saveContext, ...contextActions }}
      canConfigureReview={!!checklists} weeklySettings={weeklySettings} saveWeeklyReview={saveWeeklyReview}
      openDesktopSetup={openDesktopSetup} settingsImported={settingsImported}>
      {syncPanel?.(journal, receive, currentList === 'Home' ? 'home' : currentList ? 'list' :
        page.kind === 'views' ? 'views' : page.kind === 'settings' && page.section !== 'Contexts' && (!desktopSettingsOpen || desktopSetting === 'Storage') ? 'settings' : null,
        reportUnreadableList, currentList ?? undefined, currentList === 'inbox.txt' ? openInboxCalendarSettings : undefined)}
    </DesktopSettingsPage>
    {storage === 'webdav' && page.kind === 'list' && page.name === 'Home' && <CollectionDiagnostics problems={collectionProblems} action={({ file, line, text }) => {
      const row = records.find((item) => item.file === file && item.line === (line ?? 0) - 1 && item.raw === text);
      const destination = row?.file;
      if (!row || !destination || destination === 'done.txt' || row.record.status !== 'open') return <p>Edit this line in the source file, then refresh.</p>;
      return <button type="button" className="text-button" aria-label={`Review ${file}, line ${line}`} onClick={() => {
        if (inTransfer(row)) { setError(transferLock); return; }
        navigate({ kind: 'editor', from: 'Home', item: row, destination, startInPlainText: true });
      }}>Review line</button>;
    }} />}
    {page.kind === 'telegram' && <TelegramScreen deviceFolder={storage === 'folder'} saved={journal.telegram}
      onBack={() => navigate({ kind: 'settings', from: page.from })} />}
    {page.kind === 'weeklyReview' && checklists && <WeeklyReviewSettings initial={weeklySettings} footer={checklistsFooter}
      onBack={() => navigate({ kind: 'settings', from: page.from })}
      onSave={(settings) => saveWeeklyReview(settings, () => navigate({ kind: 'settings', from: page.from }))} />}
    {currentList === 'Home' && <PendingFileDestinations />}
    {currentList === 'inbox.txt' && unfiled.length > 0 && <details className="pending-shares">
      <summary>Pending shares ({unfiled.length})</summary>
      <ul className="records">
        {unfiled.map(draft => {
          const { description, links } = sharedCaptureDraft(draft.text, draft.files, draft.subject);
          const title = model.sharedEdits.get(draft.id)?.description.trim() || description || 'Shared item';
          const review = () => openShare(draft, currentList);
          return <li key={draft.id}>
            <button type="button" className="text-button" onClick={review}>{title}
              <small>{[draft.text && 'Text', links.length > 0 && 'Links', draft.files.length > 0 && 'Files'].filter(Boolean).join(' · ')}</small>
            </button>
            <RowActions title={title}>
              <button type="button" className="text-button" onClick={review}>Review</button>
              <button type="button" className="text-button delete-record-button"
                onClick={() => navigate({ kind: 'share', from: currentList, draft, confirmDiscard: true })}>Discard…</button>
            </RowActions>
          </li>;
        })}
      </ul>
    </details>}
  </>;
}

export function ChecklistPage({ model }: { model: CollectionShell['queries'] }) {
  const { desktopReview, page, structuredReview, checklists, reviewFooter, checklistsFooter, changingReview,
    setDesktopReviewCollapsed, navigate, reviewBusy, finishReview, openReviewStep, setReviewProgress,
    restoreReviewPosition } = model;
  const checklistPage = desktopReview ?? (page.kind === 'checklist' ? page : undefined);
  const checklistReview = desktopReview ?? structuredReview;
  return checklistPage && checklists && <ChecklistScreen key={checklistPage.session?.run ?? checklistPage.path} files={checklists} path={checklistPage.path} footer={desktopReview ? reviewFooter : checklistsFooter} desktopPanel={!!desktopReview}
    review={checklistPage.review} initialNotice={checklistPage.notice} backLabel={desktopReview ? 'Close' : checklistPage.back.kind === 'checklists' ? 'Checklists' : 'Back'}
    onBack={() => {
      if (changingReview.current) return;
      if (desktopReview && page.kind !== 'checklist') setDesktopReviewCollapsed(true);
      else navigate(checklistPage.back);
    }}
    structured={checklistReview && {
      session: checklistReview.session, busy: reviewBusy, finish: () => void finishReview(checklistReview),
      openStep: (destination, step) => leaveForm(() => void openReviewStep(checklistReview, destination, step)),
      onProgress: isDesktop ? setReviewProgress : undefined,
      restorePosition: (screen) => restoreReviewPosition(checklistReview, screen, !!desktopReview),
    }} />;
}

export function QueryPages({ model }: { model: CollectionShell['queries'] }) {
  const { shownChecklists, checklists, checklistsFooter, reviewRequest, cancelReviewRequest, reviewActive, reviewProgress, reviewBusy, desktopReview,
    launchReview, navigate, shownSearch, records, matchRecords, searchFilters, setSearchFilters, searchSource,
    setSearchSource, explainAvailability, openResult } = model;
  return <>
    {shownChecklists && checklists && !shownChecklists.back && reviewRequest &&
      <button type="button" className="text-button" disabled={reviewBusy} onClick={() => void cancelReviewRequest()}>Cancel pending review</button>}
    {shownChecklists && checklists && <ChecklistsScreen files={checklists} footer={checklistsFooter}
      backLabel={shownChecklists.back ? 'Weekly Review' : isDesktop ? 'Back to Home' : 'Home'}
      reviewProgress={reviewActive ? reviewProgress : undefined}
      reviewAction={isDesktop && !shownChecklists.back && <button type="button" className="text-button desktop-secondary-button"
        disabled={reviewBusy || !!desktopReview} onClick={() => void launchReview(shownChecklists, undefined, undefined, { manual: true })}>
        <ClipboardCheck aria-hidden size="1.1em" /> {reviewActive ? 'Continue Weekly Review' : 'Start Weekly Review'}
      </button>}
      onOpen={(path, notice) => navigate({ kind: 'checklist', path, notice, back: shownChecklists })}
      onBack={() => navigate(shownChecklists.back ?? list('Home'))} />}
    {!desktopReview && <ChecklistPage model={model} />}
    {shownSearch && <SearchScreen records={records} matchRecords={matchRecords} filters={searchFilters} onChange={setSearchFilters}
      source={searchSource} onSource={setSearchSource} explainAvailability={explainAvailability}
      onOpen={(item) => openResult(item, shownSearch)} onBack={() => navigate(shownSearch.from)}
      onSaveView={() => navigate({ kind: 'views', editing: true, filters: searchFilters, origin: shownSearch })} />}
  </>;
}

export function RecordDialogs({ model }: { model: CollectionShell['dialogs'] }) {
  const { recordDialog, page, navigate, records, setArchiveLimit, setRecordDialog, applyClose, confirmCaptureDelete,
    applyDelete } = model;
  const dialogRequest = recordDialog?.request;
  return <>
    {page.kind === 'closedRecord' && <section className="query-screen">
      <BackButton onClick={() => navigate(page.from)} />
      <h1 tabIndex={-1}>{androidMailTitle(page.source.record.description)}</h1>
      <p>{listTitle(page.source.file)}</p>
      {records.some((row) => recordKey(row) === recordKey(page.source) && row.raw === page.source.raw)
        ? <pre className="view-record-text">{page.source.raw}</pre> : <p>This record changed. Return to the results to see the latest version.</p>}
      <button type="button" className="text-button" onClick={() => {
        if (page.source.file === 'done.txt') setArchiveLimit(archiveBatchSize);
        navigate(list(page.source.file));
      }}>Open original list</button>
    </section>}

    {recordDialog && dialogRequest && (dialogRequest.kind === 'complete' ? (
      <CompletionDialog item={recordDialog.item} request={dialogRequest} trigger={recordDialog.trigger}
        onCancel={() => setRecordDialog(undefined)} onClose={(choice, exclusive, recurrence, descendantRecurrence) => {
          setRecordDialog(undefined);
          applyClose(recordDialog.item, 'completed', recordDialog.from, recordDialog.fromProject, choice, exclusive, recurrence,
            dialogRequest.descendantRecurrence ?? [], descendantRecurrence, recordDialog.returnTo, recordDialog.trigger);
        }} />
    ) : <DestructiveDialog item={recordDialog.item} request={dialogRequest} trigger={recordDialog.trigger}
      onDismiss={() => setRecordDialog(undefined)} onConfirm={(exclusive, selectedFiles) => {
        const { item, request, from, fromProject, returnTo } = recordDialog;
        if (request.kind === 'delete' && request.capturePath) {
          void confirmCaptureDelete(recordDialog, request);
          return;
        }
        setRecordDialog(undefined);
        if (request.kind === 'delete') void applyDelete(item, from, fromProject, request.attachments, selectedFiles, returnTo, recordDialog.afterDeletePage)
          ?.then((saved) => { if (saved) recordDialog.afterDelete?.(); });
        else if (request.kind === 'cancel') applyClose(item, 'cancelled', from, fromProject, request.descendants ? 'cancel' : undefined, exclusive, undefined, undefined, undefined, returnTo);
      }} />)}
  </>;
}

export function CalendarPage({ model }: { model: CollectionShell['calendarPage'] }) {
  const { shownCalendar, calendarState, navigate } = model;
  return <>
    {shownCalendar && (shownCalendar.event && calendarState?.account
      ? <Suspense fallback={<p role="status">Opening calendar event…</p>}>
        <ReminderCalendarEvent account={calendarState.account} sync={calendarState.sync} trigger={null}
          singleEvent={{ event: shownCalendar.event, backLabel: 'Back' }}
          onClose={() => navigate(shownCalendar.back ?? list('Home'))} />
      </Suspense> : calendarState
      ? <CalendarHome reviewRange={shownCalendar.range} connectOnOpen={shownCalendar.connectOnOpen}
        shortcutClose={() => navigate(shownCalendar.back ?? list('Home'))}
        onSearch={(range) => navigate({ kind: 'search', from: { ...shownCalendar, range } })} />
      : <section className="query-screen">
        <button type="button" className="text-button"
          onClick={() => navigate(shownCalendar.back ?? list('Home'))}>
          <ArrowLeft aria-hidden size={18} /> {shownCalendar.launcher ? 'Back' : shownCalendar.back ? 'Weekly Review' : 'Home'}
        </button>
        <h1>Calendar</h1>
        <p>Calendar is unavailable in the test collection.</p>
      </section>)}
  </>;
}

export function recordUndoNotice(model: CollectionShell['footer'], toolbar = false) {
  const { undoNotice, currentList, page, holdUndo, setUndoHeld, undo } = model;
  if (!undoNotice || (!currentList && page.kind !== 'project' && !(page.kind === 'editor' && page.subtaskChange))) return null;
  const statusId = toolbar ? 'toolbar-record-undo-status' : 'footer-record-undo-status';
  return <div className="notice undo-notice" onFocus={() => holdUndo(true)}
    onBlur={(event) => {
      if (!toolbar || !event.currentTarget.matches(':hover')) holdUndo(false);
    }}
    onPointerEnter={() => holdUndo(true)} onPointerLeave={(event) => {
      if (!toolbar || !event.currentTarget.contains(document.activeElement)) holdUndo(false);
    }}>
    <span id={statusId} role="status">
      {(/^Archived \d+ items?$/.test(undoNotice.message) || undoNotice.message === 'Sorted done.txt by date') &&
        <Check className="success-check" aria-hidden size={16} />}
      {undoNotice.message}
    </span>
    <button type="button" aria-describedby={statusId} onClick={() => { setUndoHeld(false); void undo(); }}>Undo</button>
  </div>;
}

export function PageFooter({ model, children, actionsTarget, showUndo = true }: {
  model: CollectionShell['footer'];
  children?: ReactNode;
  actionsTarget?: CollectionShell['footer']['setEditorFooter'];
  showUndo?: boolean;
}) {
  const { shownChecklists, page, desktopReview, checklists, setChecklistsFooter, currentList, captureDestination, voice } = model;
  const notice = showUndo ? recordUndoNotice(model) : null;
  return <>
    {(shownChecklists || (page.kind === 'checklist' && !desktopReview) || page.kind === 'weeklyReview') && checklists &&
      <footer className="page-footer capture-dock" ref={setChecklistsFooter} />}
    {(actionsTarget || children || notice || page.kind === 'capture') && (
      <footer className={`page-footer${currentList ? ' capture-dock' : ''}`}
        ref={actionsTarget}>
        {notice}
        {children}
        {page.kind === 'capture' && <div className="record-controls editor-actions">
          {!isDesktop && <button type="reset" form="capture-form" className="text-button" data-android-back>Cancel</button>}
          <button type="submit" form="capture-form" className="primary">
            {(captureDestination ?? captureStart(page.from)) === 'inbox.txt' ? 'Save to Inbox' : 'Continue'}
          </button>
        </div>}
      </footer>
    )}
    {voice.dialog}
  </>;
}
