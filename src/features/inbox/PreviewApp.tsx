// SPDX-License-Identifier: MIT
import { UnsavedChangesDialog } from '../../design/UnsavedChanges.tsx';
import { leaveForm } from '../../application/unsavedChanges.ts';
import { ReminderPrompts } from '../reminders/ReminderPrompts.tsx';
import { TaskRemindersProvider } from '../reminders/TaskReminders.tsx';
import { listDraftForEvent } from '../../application/calendarTransfers.ts';
import { CalendarTransferContext } from '../calendar/CalendarTransferContext.tsx';
import { occupiedAttachmentPaths } from '../../application/attachments.ts';
import { inspectFile } from '../../application/fileLinkActions.ts';
import { samplePath } from '../../application/checklists.ts';
import { useChecklistProgress, ChecklistsContext } from '../checklists/Checklists.tsx';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import { parseDocument } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { recordKey } from '../../core/rules/relationships.ts';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { androidMailTitle } from '../../platform/androidApp.ts';
import { AttachmentsContext } from './Attachments.tsx';
import { weeklyReview } from '../../core/models/weeklyReview.ts';
import { isDesktop } from '../../platform/windows.ts';
import { ActiveProjectsContext } from './RecordRow.tsx';
import { RecordDiagnosticsContext } from './ClosedRecordDiagnostics.tsx';
import { OverviewWidget } from '../publish/OverviewWidget.tsx';
import { CalendarNotifications } from '../publish/CalendarNotifications.tsx';
import { useCollectionShell, usePreviewJournal } from './useCollectionShell.ts';
import type { CollectionOptions } from './useCollectionShell.ts';
import { AndroidPages } from './AndroidPages.tsx';
import { DesktopPages } from './DesktopPages.tsx';
import './preview.css';
import './views.css';
import './attachments.css';

export function PreviewApp() {
  const { initial, store, error } = usePreviewJournal();
  return initial ? <CollectionPreview initial={initial} store={store} /> : (
    <main className="shell">
      <BrandHeading />
      {error ? (
        <>
          <p role="alert">The test collection could not be opened.</p>
          <button className="primary" onClick={() => window.location.reload()}>Retry</button>
        </>
      ) : <p role="status">Opening test collection…</p>}
    </main>
  );
}

export function CollectionPreview(props: CollectionOptions) {
  const model = useCollectionShell(props);
  const { journal, transfers, projectCalendar, records, calendarState, ensureProjectLinkId, page, navigate, shownCalendar,
    reminders, today, overview, publishesReminders, setCalendarReminderError, attachments, storage, relink,
    removeExternal, changeUploadDestination, attachmentRoot, deleteFile, checklists, launchReview, activeProjects,
    reviewProblems, reminderCollection } = model.workspace;
  const progress = useChecklistProgress(reminderCollection);
  return (
    <CalendarTransferContext.Provider value={journal.webdav ? {
      transfers,
      linkToProject: isDesktop && projectCalendar.enabled ? async (event, key) => {
        const row = records.find((row) => row.file === 'projects.txt' && row.record.status === 'open' && recordKey(row) === key);
        const account = calendarState?.sourceFor(event.source.calendar)?.account;
        if (!row || !account) throw new Error('The project or calendar changed. Try again.');
        const undo = await projectCalendar.addDroppedEvent(event, account, () => ensureProjectLinkId(row, false));
        return undo ? { title: androidMailTitle(row.record.description) || row.raw, undo } : undefined;
      } : undefined,
      moveToList: (event, copy, drop) => {
        const searchOrigin = page.kind === 'search' ? page : undefined;
        const dragOrigin = drop && (page.kind === 'list' || page.kind === 'context' || page.kind === 'views') ? page : undefined;
        if (isDesktop) navigate({ kind: 'editor', from: 'Home', destination: drop?.destination ?? 'inbox.txt', draft: listDraftForEvent(event),
          returnTo: shownCalendar ?? searchOrigin ?? dragOrigin,
          calendarTransfer: { event, id: crypto.randomUUID(), copy, dragTrigger: drop?.trigger } });
        else navigate({ kind: 'chooseCalendarList', event, copy, returnTo: shownCalendar ?? searchOrigin });
      },
    } : null}>
    {reminders && <OverviewWidget today={today} counts={overview} />}
    {reminders && <ReminderPrompts />}
    {publishesReminders && <CalendarNotifications today={today} onError={setCalendarReminderError} />}
    <AttachmentsContext.Provider value={attachments ? {
      service: attachments, folder: storage === 'folder', uploads: journal.uploads ?? [], occupied: () => occupiedAttachmentPaths(journal),
      isServerRecord: (row) => !!journal.webdav && parseDocument(journal.webdav.files[row.file].text).lines.some(({ raw }) => raw === row.raw),
      relink, removeExternal, redirect: changeUploadDestination, inspect: (row, path) => inspectFile(journal, row, path, attachmentRoot, attachments), remove: deleteFile,
    } : null}>
    <ChecklistsContext.Provider value={checklists ? { progress, files: checklists, open: (path, row) => leaveForm(() => {
      const review = row && weeklyReview(row);
      if (row && review?.path === samplePath && path === samplePath && review.date <= localDate()) {
        void launchReview(page, row);
        return;
      }
      navigate({ kind: 'checklist', path, back: page, review: review?.path === path && review.date <= localDate() ? review : undefined });
    }) } : null}>
    <ActiveProjectsContext.Provider value={activeProjects}>
    <RecordDiagnosticsContext.Provider value={reviewProblems}>
    <TaskRemindersProvider collection={reminderCollection}>
    {isDesktop ? <DesktopPages model={model} /> : <AndroidPages model={model} />}
    <UnsavedChangesDialog />
    </TaskRemindersProvider>
    </RecordDiagnosticsContext.Provider>
    </ActiveProjectsContext.Provider>
    </ChecklistsContext.Provider>
    </AttachmentsContext.Provider>
    </CalendarTransferContext.Provider>
  );
}
