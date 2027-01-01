// SPDX-License-Identifier: MIT
import { useUnsavedChanges } from '../../design/UnsavedChanges.tsx';
import { leaveDesktopEvent, leaveForm } from '../../application/unsavedChanges.ts';
import { discardEditorUploads } from '../../application/attachments.ts';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { settleAttachmentJobs } from '../../application/collectionWrites.ts';
import { eventForReminder, taskForReminder } from '../../application/reminderActivation.ts';
import type { ReminderActivation } from '../../application/reminderActivation.ts';
import { useTaskReminders } from '../../application/taskReminders.ts';
import { beginMoveToList, transferableRecord } from '../../application/calendarTransfers.ts';
import type { ObservedTransferProjects } from '../../application/transferProjects.ts';
import { canWriteCalendar } from '../../calendar/calendars.ts';
import type { CalendarOccurrence } from '../../calendar/events.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import type { CalendarRange } from '../calendar/CalendarEvents.tsx';
import { useTransferCalendarResources } from '../calendar/CalendarTransferContext.tsx';
import { omitMetadata } from '@plaindo/gtdtxt-core/serializer/recordText';
import { FieldError, listNames, parentAfterSubtask, plainTextAfterSubtask, saveRecord, saveRecordWithParentDraft } from '../../application/recordEditor.ts';
import { contextCatalog, reusableContextNames } from '../../application/contextCatalog.ts';
import type { EditableFile, RelationshipDraft } from '../../application/recordEditor.ts';
import { transferKey, transferLock } from '../../application/recordDeletion.ts';
import { prepareProjectLinkId } from '../../application/projectLinkActions.ts';
import { listCount, rowsForList, rowsForSubset, selectOpenProject, selectRecordRows } from '../../application/recordScreenData.ts';
import { unchangedSuccessor } from '../../application/recurringActions.ts';
import { overviewCounts, overviewDays } from '../../application/overviewWidget.ts';
import { projectCoverage } from '../../application/projectCoverage.ts';
import { activateTicklers, retainedTicklerHold } from '../../application/ticklers.ts';
import { memoryChecklistFiles, samplePath } from '../../application/checklists.ts';
import { withChecklistChecks } from '../../sync/webdav/checklists.ts';
import { openWeeklyReviews } from '../../application/weeklyReview.ts';
import type { ChecklistFiles } from '../../application/checklists.ts';
import { localDate, readRecords } from '@plaindo/gtdtxt-core/models/collection';
import { horizonLevel, indexIdentities, locateSelection } from '../../core/rules/relationships.ts';
import { useProjectCalendarLinks } from '../projects/useProjectCalendarLinks.ts';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import type { CollectionFile } from '../../core/models/document.ts';
import { actionViews, metadataValues } from '@plaindo/gtdtxt-core/rules/nextActions';
import { recordKey } from '../../core/rules/relationships.ts';
import type { ViewFilters } from '@plaindo/gtdtxt-core/rules/views';
import { previewJournalStore } from '../../platform/journalStore.ts';
import { offsetDays } from '../../calendar/events.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { observeCalendarTransferProjects } from '../../platform/transferProjectLinks.ts';
import { projectCalendarCollectionKey } from '../../platform/projectCalendarLinkJournal.ts';
import { openJournal, sameCollectionSnapshot } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { readPreview } from '../../repository/previewCollection.ts';
import { horizonNodes, linkHorizonProject } from '../../application/horizonsView.ts';
import type { RecordDialog } from './recordActions.ts';
import type { SearchSource } from './QueryScreens.tsx';
import { formatListDate } from '../calendar/dayLabels.ts';
import { useAutomaticUpdateCheck, useNewVersionDot } from '../../platform/appUpdate.ts';
import { useStartupScreen } from '../settings/startupScreen.ts';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import { weeklyReview } from '../../core/models/weeklyReview.ts';
import { useCaptureIntake } from './useCaptureIntake.ts';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { useNarrowDesktop } from '../desktop/DesktopFrame.tsx';
import { desktopAdapter, hasReminders, isDesktop } from '../../platform/windows.ts';
import type { DesktopSetting } from '../desktop/DesktopSettings.tsx';
import { useLockNowDestination } from '../app-lock/AppLockSettings.tsx';
import { isCovered, useAppLock } from '../app-lock/appLockStore.ts';
import { savedDesktopViewIcons } from '../desktop/DesktopViewEditor.tsx';
import type { DesktopViewIcon } from '../desktop/DesktopViewEditor.tsx';
import { checkCollection } from '../../sync/webdav/importCheck.ts';
import { recordDiagnostics } from '../../application/recordDiagnostics.ts';
import { list, sameScreen, browseKey, browse, relocateParentDraft } from './page.ts';
import type { ListPage, ContextPage, QueryPage, EditorOrigin, EditorPage, Page, SubtaskReturn } from './page.ts';
import { archiveBatchSize } from './RecordList.tsx';
import type { Row } from './RecordRow.tsx';
import { closeRowMenus } from './rowMenuFocus.ts';
import { useRecordDrag } from '../desktop/useRecordDrag.ts';
import { useWeeklyReview } from '../review/useWeeklyReview.ts';
import { useListOptions } from './useListOptions.ts';
import { visiblePages } from './visiblePages.ts';
import { recordActions } from './recordActions.ts';
import { collectionSaving } from './collectionSaving.ts';
import { useCollectionFocus, useCollectionBack, handleBack } from './useCollectionFocus.ts';
import { useCollectionReminders } from './useCollectionReminders.ts';

function activeDesktopButton() {
  return isDesktop && document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined;
}

export function usePreviewJournal() {
  const [store] = useState(previewJournalStore);
  const [initial, setInitial] = useState<JournalDocument>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void openJournal(store, () => readPreview(window.sessionStorage)).then((journal) => {
      if (active) setInitial(journal);
    }).catch(() => {
      if (active) setError(true);
    });
    return () => { active = false; };
  }, [store]);
  return { initial, store, error };
}

export type CollectionOptions = {
  initial: JournalDocument;
  /** Help uses the storage provider to choose its wording. */
  storage?: StorageProvider;
  store: JournalStore;
  attachments?: AttachmentService;
  /** Checklist files of the storage. The test collection keeps them in memory. */
  checklists?: ChecklistFiles;
  calendar?: (onSearch: (range: CalendarRange) => void) => ReactNode;
  calendarSettings?: ReactNode;
  desktopBackupSettings?: ReactNode;
  androidBackupSettings?: ReactNode;
  openDesktopSetup?: (reset: boolean, trigger: HTMLButtonElement) => void;
  syncPanel?: (journal: JournalDocument, receive: (journal: JournalDocument) => void, surface: 'home' | 'list' | 'views' | 'settings' | null,
    reportUnreadableList: (file: CollectionFile | undefined) => void, list?: ListPage, openCalendarSettings?: () => void) => ReactNode;
};

function useTransferProjects(page: Page, journal: JournalDocument, storage: StorageProvider | undefined,
  calendarState: ReturnType<typeof useCalendar>) {
  const transferEditor = page.kind === 'editor' ? page.calendarTransfer : undefined;
  const [projectObservation, setProjectObservation] = useState<{ id: string; observed?: ObservedTransferProjects; error?: string }>();
  const [retryProjectObservation, setRetryProjectObservation] = useState(0);
  const observeTransfer = useEffectEvent(async (event: CalendarOccurrence) => {
    const account = journal.webdav?.account;
    const source = calendarState?.sourceFor(event.source.calendar)?.account;
    if (!account || !source) throw new Error('Reconnect the calendar before checking its project links.');
    return observeCalendarTransferProjects(account, storage === 'folder', source, event);
  });
  useEffect(() => {
    if (!transferEditor || !storage) return;
    let active = true;
    const { id, event } = transferEditor;
    void observeTransfer(event).then(
      (observed) => { if (active) setProjectObservation({ id, observed }); },
      (failure: unknown) => { if (active) setProjectObservation({ id, error: failure instanceof Error ? failure.message : 'Project links could not be checked.' }); },
    );
    return () => { active = false; };
  }, [transferEditor, storage, retryProjectObservation]);
  const activeObservation = projectObservation?.id === transferEditor?.id ? projectObservation : undefined;
  const checkingTransferProjects = !!transferEditor && !!storage && !activeObservation;
  const cannotSaveTransfer = checkingTransferProjects || !!activeObservation?.error && !transferEditor?.copy;
  function retryCalendarProjects() {
    setProjectObservation(undefined);
    setRetryProjectObservation((value) => value + 1);
  }
  return { activeObservation, checkingTransferProjects, cannotSaveTransfer, retryCalendarProjects };
}

export function useCollectionShell({
  initial, store, syncPanel, attachments, checklists: checklistFiles, calendar, calendarSettings,
  storage, openDesktopSetup, desktopBackupSettings, androidBackupSettings,
}: CollectionOptions) {
  const [journal, setJournal] = useState(initial);
  const [unconfirmedList, reportUnreadableList] = useState<CollectionFile>();
  const availability = useMemo(() => unconfirmedList ? { unconfirmedLists: [unconfirmedList] } : undefined, [unconfirmedList]);
  const [previewChecklists] = useState(() => memoryChecklistFiles());
  const checklistAccount = storage === 'webdav' ? journal.webdav?.account : undefined;
  const checklistChecks = journal.checklistChecks;
  const checklists = useMemo(() => {
    if (checklistFiles && checklistAccount) return withChecklistChecks(checklistFiles, store, checklistAccount,
      checklistChecks ?? [], (next) => setJournal((current) => current.revision > next.revision ? current : next));
    return checklistFiles ?? (syncPanel ? undefined : previewChecklists);
  }, [checklistFiles, checklistAccount, checklistChecks, store, previewChecklists, !!syncPanel]);
  const state = journal.snapshot;
  const collectionProblems = useMemo(() => checkCollection(state.collection, [], {
    confirmMissingReferences: unconfirmedList === undefined,
  }), [state.collection, unconfirmedList]);
  const noticeUntil = state.undo?.noticeUntil;
  const [expiredNotice, setExpiredNotice] = useState<number>();
  // The Undo notice waits while it has focus or the pointer, then gives the full time again.
  const [undoHeld, setUndoHeld] = useState(false);
  const [undoResume, setUndoResume] = useState(0);
  const pendingUndoNotice = useRef<number>(undefined);
  const undoDeadline = Math.max(noticeUntil ?? 0, undoResume);
  const holdUndo = (held: boolean) => {
    setUndoHeld(held);
    if (!held) setUndoResume(Date.now() + undoNoticeTimeout());
  };
  const saving = useRef(false);
  const startupScreen = useStartupScreen();
  const lockNow = useLockNowDestination();
  const newVersion = useNewVersionDot();
  useAutomaticUpdateCheck();
  const [page, setPage] = useState<Page>(() => startupScreen === 'nextActions' ? list('Next Actions') : list('Home'));
  // Saving file links can update the current project's page without leaving it.
  const [calendarWorkspace, setCalendarWorkspace] = useState<object>({});
  const [calendarPaneOpen, setCalendarPaneOpen] = useState(true);
  const [projectCalendarPaneOpen, setProjectCalendarPaneOpen] = useState(false);
  const [nextActionsCalendarPaneOpen, setNextActionsCalendarPaneOpen] = useState<boolean>();
  const viewsOrigin = useRef<Page>(list('Home'));
  const desktopSettingsOrigin = useRef<Page>(list('Home'));
  const desktopSettingsScrollTop = useRef(0);
  const desktopSettingsTrigger = useRef<HTMLElement | null>(null);
  const desktopHelpOrigin = useRef<Page>(list('Home'));
  // An editor opened from the list pauses the notice, so moves made one after another can join it.
  const undoPaused = undoHeld || page.kind === 'editor' || page.kind === 'capture';
  const undoNotice = noticeUntil && noticeUntil !== expiredNotice && (undoPaused || undoDeadline > Date.now()) ? state.undo : null;
  const attachmentRoot = storage === 'folder' ? journal.webdav?.account.endpoint : undefined;
  useEffect(() => {
    void settleAttachmentJobs(store, journal, undoNotice, attachmentRoot, receive,
      () => setError('Could not queue file deletion. Try syncing again.'), attachments && ((id) => attachments.discard(id)));
  }, [journal, undoNotice, attachmentRoot, state, store, attachments]);
  useLayoutEffect(() => {
    if (noticeUntil === undefined || pendingUndoNotice.current !== noticeUntil) return;
    pendingUndoNotice.current = undefined;
    setUndoResume(Date.now() + undoNoticeTimeout());
  }, [noticeUntil]);
  const [captureDestination, setCaptureDestination] = useState<EditableFile>();
  const [recordDialog, setRecordDialog] = useState<RecordDialog>();
  const listControls = useListOptions(() => setArchiveLimit(archiveBatchSize));
  const { listOptions, updateListOptions, reloadListSort, contextFilters, setContextFilters,
    uncoveredProjectsOnly, setUncoveredProjectsOnly } = listControls;
  const [settingsImports, setSettingsImports] = useState(0);
  const settingsImported = () => {
    setSettingsImports((count) => count + 1);
    reloadListSort();
  };
  const narrowDesktop = useNarrowDesktop();
  const [referenceFiles, setReferenceFiles] = useState(false);
  const [desktopViewIcons, setDesktopViewIcons] = useState<Record<string, DesktopViewIcon>>({});
  const [archiveLimit, setArchiveLimit] = useState(archiveBatchSize);
  const [searchFilters, setSearchFilters] = useState<ViewFilters>({});
  const [searchSource, setSearchSource] = useState<SearchSource>('all');
  const [today, setToday] = useState(localDate);
  const [resume, setResume] = useState(0);
  const [error, setError] = useState('');
  const [reminderError, setReminderError] = useState('');
  const [calendarReminderError, setCalendarReminderError] = useState('');
  const [reminderActivation, setReminderActivation] = useState<ReminderActivation>();
  const covered = isCovered(useAppLock());
  const receive = (next: JournalDocument) => setJournal((current) => current.revision > next.revision ? current : next);
  const calendarState = useCalendar();
  const { activeObservation, checkingTransferProjects, cannotSaveTransfer, retryCalendarProjects } =
    useTransferProjects(page, journal, storage, calendarState);
  const [choosingProjectEvent, setChoosingProjectEvent] = useState(false);
  const projectMenuTrigger = useRef<HTMLElement>(null);
  const projectCalendar = useProjectCalendarLinks({ account: storage ? journal.webdav?.account : undefined,
    local: storage === 'folder', sources: calendarState?.sources, showCandidates: page.kind === 'project', store });
  const [moveConnect, setMoveConnect] = useState<HTMLButtonElement>();
  const canMoveToCalendar = !!calendarState?.account?.calendars.some((entry) => entry.visible && canWriteCalendar(entry));
  const transfers = journal.calendarTransfers;
  const records = useMemo(() => readRecords(state.collection), [state.collection]);
  const projectCalendarIdentities = useMemo(() => indexIdentities(records), [records]);
  const reviewProblems = useMemo(() => recordDiagnostics(records, collectionProblems), [records, collectionProblems]);
  const transferRows = useMemo(() => new Set((transfers ?? []).map((item) => transferKey(item.record))), [transfers]);
  const inTransfer = (row: Pick<LocatedRecord, 'file' | 'raw'>) => transferRows.has(transferKey(row));
  const actions = useMemo(() => actionViews(records, today, availability), [records, today, availability]);
  const projectCoverageFor = useMemo(() => projectCoverage(records, actions, today), [records, actions, today]);
  const actionAvailability = useMemo(() => new Map(actions.all.map((row) => [recordKey(row), row])), [actions]);
  const availableKeys = useMemo(() => new Set(actions.next.map(recordKey)), [actions]);
  function selectRows<T extends LocatedRecord>(rows: readonly T[], filters: ViewFilters) {
    return selectRecordRows(rows, filters, today, availableKeys);
  }
  const matchRecords = (filters: ViewFilters) => selectRows(records, filters);
  function explainAvailability(row: LocatedRecord) {
    if (row.record.status !== 'open') return;
    if (row.file === 'todo.txt') return actionAvailability.get(recordKey(row));
    if (row.file === 'projects.txt') return { reason: actions.projectReason(row) };
    if (row.file === 'waitingfor.txt') return { reason: actions.completionBlock(row) };
  }
  const activeProjects = useMemo(() => new Set(records.flatMap((row) =>
    row.file === 'projects.txt' && row.record.status === 'open' ? row.record.projects : [])), [records]);
  const contexts = useMemo(() => contextCatalog(journal.contexts, records), [journal.contexts, records]);
  const savedContexts = useMemo(() => contexts.map(({ name }) => name), [contexts]);
  const contextEntries = useMemo(() => {
    const reusable = new Set(reusableContextNames(journal.contexts));
    return contexts.map((entry) => ({ ...entry, reusable: reusable.has(entry.name) }));
  }, [contexts, journal.contexts]);
  useEffect(() => {
    if (!noticeUntil || undoPaused) return;
    const timer = window.setTimeout(() => setExpiredNotice(noticeUntil), Math.max(0, undoDeadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [noticeUntil, undoPaused, undoDeadline]);
  const views = journal.views?.items ?? [];
  useEffect(() => {
    if (!isDesktop || !attachments) return;
    let active = true;
    void savedDesktopViewIcons(attachments).then((icons) => { if (active) setDesktopViewIcons(icons); }).catch(() => undefined);
    return () => { active = false; };
  }, [attachments]);
  const verified = useMemo(() => new Map((state.occurrences ?? [])
    .filter((proof) => unchangedSuccessor(records, proof))
    .map((proof) => [proof.archived, proof])), [records, state.occurrences]);

  const reminders = !!journal.webdav && isTauri() && !isDesktop;
  // Windows publishes the same reminder data to its native delivery while PlainDo runs.
  const publishesReminders = !!journal.webdav && isTauri() && hasReminders;
  const reminderCollection = journal.webdav ? JSON.stringify([journal.webdav.account.endpoint, journal.webdav.account.username]) : 'device';
  const taskReminders = useTaskReminders();
  const reminderCalendar = calendarState?.caldav.reminders;
  const reminderResources = useTransferCalendarResources(reminderCalendar?.account, reminderCalendar?.cache,
    reminderActivation?.kind === 'event', true);
  const [taskReminderError, setTaskReminderError] = useState('');
  const [reminderSaveFailed, setReminderSaveFailed] = useState(false);
  const windowsReminderCollection = desktopAdapter?.reminders ? journal.webdav?.account.endpoint : undefined;
  const {
    commit, persist, saveCapturedInbox, saveTransfer, saveViews, saveContext, contextActions,
    relink, removeExternal, deleteFile, changeUploadDestination, undo,
  } = collectionSaving({
    store, journal, storage, attachments, attachmentRoot, saving, receive, setError, navigate,
    page, setPage, reminderCollection, onReminderError: () => setReminderSaveFailed(true), inTransfer, undoNotice, pendingUndoNotice,
  });
  const { voice, unfiled, openShare, sharedEdits, rememberShare, finishShare, saveShared, discardShared, importDesktopFiles, capture } = useCaptureIntake({
    page, covered, reminders, reminderActivation, reminderCalendar, reminderLoadError: calendarState?.caldav.loadError,
    reminderResources, reminderCollection, taskReminders, records, startupScreen, store, journal, attachments, today, receive,
    onError: setError,
    onInbox: () => navigate(list('inbox.txt')),
    onReminderEntry: setReminderActivation,
    onReminder: (reminderActivation, from) => {
      setReminderActivation(undefined);
      if (reminderActivation.kind === 'task') {
        const task = taskForReminder(reminderActivation.key, reminderCollection, taskReminders, records);
        if (task) edit(task, task.file, undefined, from);
        else setError('This task is no longer available.');
      } else {
        const visible = new Set(reminderCalendar?.account?.calendars.filter(({ visible }) => visible).map(({ url }) => url));
        const event = eventForReminder(reminderActivation.key, reminderResources.filter(({ calendar }) => visible.has(calendar)));
        if (event) navigate({ kind: 'calendarShortcut', back: from, event });
        else setError('This calendar event is no longer available.');
      }
    },
    onType: from => navigate({ kind: 'capture', from }),
    onShortcut: (shortcut, from, voice) => {
      if (shortcut.name === 'new') navigate({ kind: 'capture', from: shortcut.initial && startupScreen === 'nextActions' ? 'Home' : from.name });
      if (shortcut.name === 'next') navigate(list('Next Actions'));
      if (shortcut.name === 'calendar' && page.kind !== 'calendarShortcut') {
        navigate({ kind: 'calendarShortcut', launcher: true, back: page.kind === 'capture' ? from : page });
      }
      if (shortcut.name === 'launcher' && page.kind === 'calendarShortcut' && page.launcher) {
        navigate(page.back ?? from);
      }
      if (shortcut.name === 'record') void voice.startFromEntry();
      if (shortcut.name === 'search') navigate({ kind: 'search', from });
      if (shortcut.name === 'write') navigate({ kind: 'capture', from: 'Home' });
      if (shortcut.name === 'inbox') navigate(list('inbox.txt'));
      if (shortcut.name === 'overdue') navigate({ ...list('Next Actions'), subset: 'overdue' });
      if (shortcut.name === 'projects') {
        setUncoveredProjectsOnly(true);
        navigate(list('projects.txt'));
      }
      if (shortcut.name === 'followUps') navigate({ ...list('waitingfor.txt'), subset: 'follow-ups' });
      if (shortcut.name === 'review') void launchReview(list('Home'), reviewActive ? undefined : openWeeklyReviews(records).find((row) => {
        const review = weeklyReview(row);
        return review?.path === samplePath && review.date <= today;
      }));
      if (shortcut.name.startsWith('view:')) {
        const id = shortcut.name.slice(5);
        navigate(views.some((view) => view.id === id) ? { kind: 'views', id } : list('Home'));
      }
    },
    onShare: (draft, from) => navigate({ kind: 'share', from, draft }),
    onEditor: navigate,
    onImportResult: ({ pickerFailed, pickerError, saved, focusItem, failures }) => {
      if (pickerFailed) setError(pickerError instanceof Error ? pickerError.message : 'The file picker could not be opened.');
      if (saved) navigate(focusItem ? {
        kind: 'editor', from: 'inbox.txt', destination: 'inbox.txt', item: focusItem, openDetails: true,
      } : list('inbox.txt'));
      if (saved === false) setError('The copied file is in files/, and the collection could not save the Inbox item.');
      if (failures.length) setError([...new Set(failures)].join(' '));
    },
    onDiscard: (from) => navigate(list(from)),
    commitInbox: (collection, uploads, id) => commit(collection, 'Added to Inbox', list('inbox.txt'), undefined, uploads, id),
    saveInbox: saveCapturedInbox,
  });

  useCollectionReminders({
    publishesReminders, records, reminderCollection, transferRows, resume, taskReminders, state, today,
    windowsReminderCollection, setError, setTaskReminderError, setReminderSaveFailed, setReminderError, setToday, setResume,
  });
  const notifiedTickler = useRef<string>(undefined);
  const [ticklerWarning, setTicklerWarning] = useState('');
  useEffect(() => {
    const { collection, activated, blocked } = activateTicklers(state.collection, today, state.ticklerHold);
    if (blocked[0] !== notifiedTickler.current) {
      const task = blocked[0] && records.find((row) => row.file === 'ticklers.txt' && row.raw === blocked[0]);
      setTicklerWarning(task ? `Edit the start of “${task.record.description}” in Ticklers. Moving it to Inbox would change its title.` : '');
      notifiedTickler.current = blocked[0];
    }
    if (activated.length) {
      void persist({
        ...state,
        collection,
        ticklerHold: retainedTicklerHold(collection, today, state.ticklerHold),
        undo: {
          collection: state.collection, occurrences: state.occurrences, ticklerHold: state.ticklerHold,
          activated,
          ticklerAlert: { day: today, id: crypto.randomUUID() },
          noticeUntil: Date.now() + undoNoticeTimeout(),
          message: activated.length === 1 ? 'Reminder moved to Inbox' : `${activated.length} reminders moved to Inbox`,
        },
      }, 'activateTicklers');
    }
  }, [state, today, resume]);

  function navigate(next: Page) {
    leaveDesktopEvent(() => changePage(next));
  }

  function changePage(next: Page) {
    if (isDesktop && page.kind === 'editor' && next.kind === 'project' && next.raw === page.fromProject) {
      const current = selectOpenProject(records, next.raw, true);
      if (current && current.raw !== next.raw) next = { ...next, raw: current.raw };
    }
    if (!isDesktop && page.kind === 'list' && page.name === 'Home') {
      const target = next.kind === 'views' ? 'views'
        : next.kind === 'search' && next.from.kind === 'list' ? 'search'
        : next.kind === 'checklist' && next.session ? 'weekly-review' : undefined;
      if (target) homeOrigin.current = { list: target, scrollTop: content.current?.scrollTop ?? 0 };
    }
    const origin = browseKey(page);
    const destination = browseKey(next);
    if (origin && origin !== destination && next.kind !== 'settings' &&
        (next.kind === 'editor' || listPosition.current?.key !== destination)) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const menuTrigger = isDesktop && page.kind === 'project' && next.kind === 'editor'
        ? active?.closest('.row-menu')?.querySelector('summary') : undefined;
      listPosition.current = { key: origin, top: content.current?.scrollTop ?? 0,
        trigger: menuTrigger ?? active };
    }
    if (!isDesktop && page.kind === 'editor' && page.item?.file === page.destination &&
        (page.returnTo ? next === page.returnTo : sameScreen(next, browse(page.from, page.fromProject)))) {
      const row = locateSelection(records, page.item);
      if (row) editorFocusReturn.current = { key: recordKey(row) };
    }
    setError('');
    setTicklerWarning('');
    setRecordDialog(undefined);
    setChoosingProjectEvent(false);
    // On Windows the list stays on screen behind the editor. Its open menu would take the first Escape.
    closeRowMenus();
    setCaptureDestination(undefined);
    if (next.kind === 'list' && next.name === 'Home') restoreReviewList();
    if (isDesktop && next.kind === 'checklist' && next.session) setDesktopReviewCollapsed(false);
    // Leaving the screen closes the Undo notice. After a save, this runs with the
    // previous render's notice, so the new notice of the save itself stays. Opening an editor or
    // capture from the screen, and coming back from it, keep the notice.
    const editing = (value: Page) => value.kind === 'editor' || value.kind === 'capture';
    if (editing(page) && !editing(next)) setUndoResume(Date.now() + undoNoticeTimeout());
    else if (!editing(next) && !sameScreen(page, next) && noticeUntil && !undoHeld) setExpiredNotice(noticeUntil);
    if (isDesktop && page !== next) setCalendarWorkspace({});
    setPage(next);
  }

  useCollectionBack(page, () => handleBack(page, {
    saving, changingReview, shell, projectOrigin, desktopHelpOrigin, navigate, leaveList, closeSettings, closeMoveChooser,
  }));

  const content = useRef<HTMLDivElement>(null);

  const reviewRequest = journal.weeklyReviewRequest;
  const { weeklySettings, reviewActive, lastReviewStep, reviewProgress, setReviewProgress, desktopReviewCollapsed,
    setDesktopReviewCollapsed, reviewBusy, reviewChoice, setReviewChoice, changingReview, reviewReturn,
    restoreReviewList, cancelReviewRequest, launchReview, finishReview, openReviewStep, restoreReviewPosition,
    saveWeeklyReview } = useWeeklyReview({
    reviewRequest, store, checklists, checklistAccount, availability, page, resume, today, records, saving, content, listControls,
    navigate, receive, setError, onFinished: focusAfterReview,
  });

  function focusAfterReview() {
    // The guide and the Weekly Review row can both be gone, so keep keyboard focus on the page.
    if (isDesktop) requestAnimationFrame(() => {
      if (document.activeElement === document.body) header.current?.querySelector('h1')?.focus();
    });
  }

  function leaveList(from: Extract<Page, { kind: 'list' }>, fallback: ListPage) {
    if (from.projectArea) {
      navigate(from.projectArea.from);
    } else if (reviewReturn.current?.name === from.name) {
      const back = reviewReturn.current.page;
      restoreReviewList();
      navigate(back);
    } else navigate(list(fallback));
  }

  function rememberDesktopRecordFocus(item?: LocatedRecord, trigger?: HTMLElement) {
    if (isDesktop && item) editorFocusReturn.current = { trigger, key: recordKey(item) };
  }

  function closeMoveChooser(chooser: Extract<Page, { kind: 'chooseMove' }>) {
    const { parentEditor } = chooser;
    if (parentEditor) {
      const back = () => navigate(parentEditor);
      if (chooser.draft !== undefined && chooser.draft !== chooser.item.record.description) leaveForm(back, {});
      else back();
      return;
    }
    leaveForm(() => {
      if (!isDesktop && chooser.desktopTrigger) editorFocusReturn.current = { trigger: chooser.desktopTrigger, key: recordKey(chooser.item) };
      else rememberDesktopRecordFocus(chooser.item, chooser.desktopTrigger);
      navigate(browse(chooser.from, chooser.fromProject, chooser.returnTo));
    });
  }

  function backFromEditor(editor: Extract<Page, { kind: 'editor' }>, draft?: string) {
    if (saving.current) return;
    const { destination, from, fromProject, item, returnTo, shared, desktopTrigger, parentEditor } = editor;
    if (item && item.file !== destination) {
      navigate({ kind: 'chooseMove', copyItem: editor.copyItem, from, fromProject, item, draft, desktopTrigger, returnTo, parentEditor });
    } else if (parentEditor) {
      navigate(parentEditor);
    } else {
      if (editor.calendarTransfer?.dragTrigger) {
        editorFocusReturn.current = { trigger: editor.calendarTransfer.dragTrigger, calendarKey: editor.calendarTransfer.event.key };
      } else rememberDesktopRecordFocus(item, desktopTrigger);
      navigate(shared ? { kind: 'share', from, draft: shared.draft }
        : browse(from, fromProject, isDesktop && fromProject !== undefined ? undefined : returnTo));
    }
  }

  function returnAfterSubtaskChange(parent: EditorPage, collection: Collection): EditorPage {
    const next = relocateParentDraft(parent, records, readRecords(collection));
    return { ...next, subtaskChange: true, resume: next.resume && { ...next.resume, childLine: undefined } };
  }

  function applyEditor(editor: Extract<Page, { kind: 'editor' }>, raw: string, removeIncompatible: boolean, links: RelationshipDraft, staged: AttachmentUpload[], newProjects: readonly string[], confirmedCalendarFields = false) {
    const { destination, item, from } = editor;
    if (editor.calendarTransfer && !editor.calendarTransfer.copy) {
      const { event, id } = editor.calendarTransfer;
      const account = calendarState?.sourceFor(event.source.calendar)?.account;
      if (!account) throw new Error('Reconnect the calendar account before moving the event.');
      if (cannotSaveTransfer) throw new Error('Check the original event’s project links before moving it.');
      if (staged.length) throw new Error('Save the move before attaching new files to the record.');
      void saveTransfer((current) => {
        const observed = activeObservation?.observed;
        if (observed && current.webdav && observed.collection !== projectCalendarCollectionKey(current.webdav.account, storage === 'folder')) {
          throw new Error('The active collection changed. Reopen this move to check its project links.');
        }
        return beginMoveToList(current, account, event, id, destination, raw, links, newProjects, confirmedCalendarFields, observed);
      })
        .then(() => navigate(isDesktop ? editor.returnTo ?? list(destination) : list(destination)))
        .catch((failure) => setError(failure instanceof Error ? failure.message : 'The transfer could not be saved.'));
      return;
    }
    const parent = editor.parentEditor;
    const draftLine = parent?.resume?.raw;
    if (editor.copyItem) {
      if (!item || item.file !== 'somedaymaybe.txt' || destination === item.file ||
          locateSelection(records, item)?.raw !== item.raw) throw new Error('This item has changed. Reopen it from the list.');
      raw = omitMetadata(raw, new Set(['id']));
    }
    const collection = saveRecordWithParentDraft(state.collection, { destination, raw, source: editor.copyItem ? undefined : item, removeIncompatible, links, newProjects }, parent?.item, draftLine);
    const moving = !!item && item.file !== destination;
    const message = editor.copyItem ? `Copied to ${listNames[destination]}` : moving ? `Moved to ${listNames[destination]}`
      : item ? 'Item updated' : `Added to ${listNames[destination]}`;
    const shareId = editor.shared?.draft.id;
    const parentItem = parent?.item && parentAfterSubtask(parent.item, records, collection);
    const next = moving && parent ? returnAfterSubtaskChange(parent, collection)
      : parent?.item && parentItem ? { ...parent, item: parentItem, resume: parent.resume && draftLine !== undefined
      ? { ...parent.resume, raw: plainTextAfterSubtask(draftLine, parent.item, parentItem), plainTextStart: parentItem === parent.item ? parent.resume.plainTextStart : parentItem.raw }
      : parent.resume } : parent;
    void commit(collection, message, next ?? editor.returnTo ?? browse(item ? from : destination, item?.file === 'projects.txt' ? undefined : editor.fromProject),
      undefined, staged, shareId).then((saved) => {
      if (saved && shareId) void finishShare(shareId).catch(() => undefined);
    });
  }

  function count(file: ListPage): number {
    return listCount(records, actions, file);
  }

  // The move steps carry the edited description until the move is saved.
  useUnsavedChanges((page.kind === 'chooseMove' || isDesktop && page.kind === 'moveToCalendar') &&
    page.draft !== undefined && page.draft !== page.item.record.description);
  const parentDrafts: SubtaskReturn[] = [];
  if (page.kind === 'editor' || page.kind === 'chooseMove') {
    for (let parent = page.parentEditor; parent; parent = parent.parentEditor) {
      if (parent.resume?.unsaved) parentDrafts.push(parent.resume);
    }
  }
  useUnsavedChanges(parentDrafts.length > 0, () => {
    for (const draft of parentDrafts) discardEditorUploads(attachments, draft.staged);
  });
  const {
    desktopEditor, shownSearch, shownCalendar, shownProject, projectCalendarPane, desktopSettingsOpen, desktopSetting,
    settingsBackLabel, desktopContext, structuredReview, stepReview, desktopReview, shownChecklists, currentList, subset,
  } = visiblePages(page, desktopSettingsOrigin.current, reviewReturn.current, narrowDesktop, desktopReviewCollapsed, records);
  const horizons = useMemo(() => currentList === 'horizons.txt' ? horizonNodes(records, reviewProblems) : [], [currentList, records, reviewProblems]);
  const projectAreaRoute = page.kind === 'list' ? page.projectArea : undefined;
  const areaTarget = projectAreaRoute && projectCalendarIdentities.resolve(projectAreaRoute.id);
  const areaFocusKey = areaTarget?.record.status === 'open' && horizonLevel(areaTarget) === 2 ? recordKey(areaTarget) : undefined;
  const horizonRecords = useMemo(() => currentList === 'horizons.txt'
    ? new Map(records.map((row) => [recordKey(row), row])) : new Map<string, LocatedRecord>(), [currentList, records]);
  const fromReview = !!currentList && reviewReturn.current?.name === currentList;
  const activeFilters = currentList && !subset ? listOptions[currentList] ?? {} : {};
  const activeView = page.kind === 'views' ? views.find(({ id }) => id === page.id) : undefined;
  const hasListFilters = Object.entries(activeFilters).some(([key, value]) => key !== 'sort' && value !== undefined);
  const coverageForRow = (row: LocatedRecord) => projectCoverageFor(row, hasScheduledCalendarStep(row));
  const listRows: Row[] = rowsForList(records, actions, currentList, verified, coverageForRow, formatProjectSchedule);
  const visibleRows = rowsForSubset(listRows, subset, today);
  const listResults = selectRows(visibleRows, activeFilters);
  const isProjectsList = currentList === 'projects.txt';
  const showUncoveredProjects = isProjectsList && uncoveredProjectsOnly;
  const uncoveredProjects = isProjectsList ? listResults.filter((row) => row.needsAttention) : [];
  const allActiveProjectsCovered = showUncoveredProjects && listRows.length > 0 && listRows.every((row) => !row.needsAttention);
  const projectCoverageMessage = allActiveProjectsCovered ? 'All active projects have a next step.' : '';
  const projectAvailabilityFilter = useRef<HTMLButtonElement>(null);
  const [filterSlot, setFilterSlot] = useState<HTMLElement | null>(null);
  const [checklistsFooter, setChecklistsFooter] = useState<HTMLElement | null>(null);
  const [reviewFooter, setReviewFooter] = useState<HTMLElement | null>(null);
  const [editorFooter, setEditorFooter] = useState<HTMLElement | null>(null);
  const { shell, header, homeOrigin, settingsOrigin, queryReturn, projectOrigin, listPosition,
    editorFocusReturn, completionFocus } = useCollectionFocus(page, currentList, areaFocusKey, journal, content);

  function openHomeList(name: ListPage | 'checklists') {
    if (name === 'done.txt') setArchiveLimit(archiveBatchSize);
    homeOrigin.current = { list: name, scrollTop: content.current?.scrollTop ?? 0 };
    navigate(name === 'checklists' ? { kind: 'checklists' } : list(name));
  }

  function projectCalendarId(row: LocatedRecord) {
    const [id] = metadataValues(row, 'id');
    return id && !projectCalendarIdentities.issue(row) && projectCalendarIdentities.resolve(id)?.raw === row.raw ? id : undefined;
  }

  function hasScheduledCalendarStep(row: LocatedRecord) {
    const id = projectCalendarId(row);
    return id !== undefined && projectCalendar.scheduled.has(id);
  }

  function formatProjectSchedule(schedule: ReturnType<typeof projectCoverageFor>['schedule']) {
    if (!schedule) return;
    if (schedule.kind === 'calendar') return 'Next step scheduled';
    const date = formatListDate(schedule.date, today);
    return schedule.kind === 'starts' ? `Starts ${date}` : `Tickler ${date}`;
  }

  async function ensureProjectLinkId(row: LocatedRecord, openProject: boolean) {
    const account = journal.webdav?.account;
    if (!account) throw new Error('Open the collection before linking calendar events.');
    let change: ReturnType<typeof prepareProjectLinkId> | undefined;
    let projectRaw = row.raw;
    const saved = await persist((current) => {
      change = prepareProjectLinkId(current, account, row);
      projectRaw = change.projectRaw ?? projectRaw;
      return change.snapshot;
    }, 'edit');
    if (!saved || !change?.projectId) throw new Error('The project could not be saved for calendar links.');
    if (openProject && projectRaw !== row.raw) navigate({ kind: 'project', raw: projectRaw });
    return change.projectId;
  }

  async function linkProjectEvents(row: LocatedRecord, eventIds: readonly string[]) {
    const projectId = await ensureProjectLinkId(row, true);
    await projectCalendar.add(projectId, eventIds);
  }

  function edit(item: LocatedRecord, from: ListPage, fromProject?: string, returnTo?: EditorOrigin, parentEditor?: Extract<Page, { kind: 'editor' }>) {
    if (inTransfer(item)) { setError(transferLock); return; }
    if (item.file !== 'done.txt') {
      const desktopTrigger = parentEditor ? undefined : activeDesktopButton();
      navigate({ kind: 'editor', from, item, destination: item.file, fromProject, desktopTrigger, parentEditor,
        returnTo: returnTo ?? (!isDesktop && page.kind === 'list' ? page : undefined) });
    }
  }

  function openResult(item: LocatedRecord, from: QueryPage) {
    queryReturn.current = { page: from, key: recordKey(item), top: content.current?.scrollTop ?? 0 };
    if (item.record.status === 'open' && item.file === 'projects.txt') {
      projectOrigin.current = from;
      navigate({ kind: 'project', raw: item.raw });
    } else if (item.record.status === 'open' && item.file !== 'done.txt') edit(item, item.file, undefined, from);
    else navigate({ kind: 'closedRecord', source: item, from });
  }

  function move(item: LocatedRecord, from: ListPage, fromProject?: string, returnTo?: ContextPage, copyItem = false) {
    if (inTransfer(item)) { setError(transferLock); return; }
    const pressed = isDesktop ? activeDesktopButton()
      : document.activeElement?.closest('.record-action-menu')?.querySelector('summary');
    // An item of the row's menu disappears with it, so focus returns to the three dots.
    const desktopTrigger = pressed?.closest('.row-menu')?.querySelector('summary') ?? pressed ?? undefined;
    navigate({ kind: 'chooseMove', copyItem, from, item, fromProject, desktopTrigger, returnTo });
  }

  async function linkProjectToHorizon(areaKey: string, projectKey: string) {
    const area = horizonRecords.get(areaKey);
    const project = horizonRecords.get(projectKey);
    if (page.kind !== 'list' || page.name !== 'horizons.txt' || !area || !project) return false;
    if (unconfirmedList === 'projects.txt' || unconfirmedList === 'horizons.txt') {
      throw new Error(`Sync ${unconfirmedList} before linking a project.`);
    }
    if (inTransfer(project) || inTransfer(area)) throw new Error(transferLock);
    const collection = linkHorizonProject(state.collection, records, area, project);
    return !!await commit(collection, `Linked to ${area.record.description || 'Area of Focus'}`, page, undefined, undefined, undefined, undefined, (current) => {
      if (!sameCollectionSnapshot(journal, current)) throw new Error('The collection changed. Review the project and try again.');
      if (current.calendarTransfers?.some(({ record }) => transferKey(record) === transferKey(project) || transferKey(record) === transferKey(area))) {
        throw new Error(transferLock);
      }
    });
  }

  const { startRecordDrag, trackRecordDrag, endRecordDrag, preventDragClick } = useRecordDrag({
    records, inTransfer, dropOnCalendar, dropOnList,
  });

  function dropOnList(item: LocatedRecord, destination: EditableFile) {
    try {
      const collection = saveRecord(state.collection, { source: item, destination, raw: item.raw });
      void commit(collection, `Moved to ${listNames[destination]}`, page);
    } catch (failure) {
      const returnTo = page.kind === 'list' || page.kind === 'context' ? page : undefined;
      navigate({ kind: 'editor', item, destination, from: currentList ?? item.file, returnTo,
        fromProject: page.kind === 'project' ? page.raw : undefined,
        focusField: failure instanceof FieldError ? failure.field : undefined });
    }
  }

  function openCalendarTransfer(movePage: Extract<Page, { kind: 'chooseMove' }>, trigger: HTMLButtonElement | null) {
    try {
      transferableRecord(state.collection, movePage.item, true);
      if (canMoveToCalendar) navigate({ ...movePage, kind: 'moveToCalendar' });
      else if (trigger) setMoveConnect(trigger);
    } catch (failure) { if (failure instanceof Error) setError(failure.message); }
  }

  function dropOnCalendar(item: LocatedRecord, date: string, time: string) {
    if (!canMoveToCalendar) return;
    try {
      transferableRecord(state.collection, item, true);
      navigate({ kind: 'moveToCalendar', from: currentList ?? item.file, item, date, time });
    } catch (failure) { if (failure instanceof Error) setError(failure.message); }
  }

  function addSubtask(parent: LocatedRecord, from: ListPage, fromProject?: string, returnTo?: EditorOrigin, parentEditor?: Extract<Page, { kind: 'editor' }>) {
    if (inTransfer(parent)) { setError(transferLock); return; }
    navigate({ kind: 'editor', from, destination: 'todo.txt', parent, fromProject, returnTo, parentEditor });
  }

  const scheduledProjects = [...projectCalendar.scheduled].sort().join('\n');
  const overview = useMemo(() => reminders ? Array.from({ length: overviewDays }, (_, index) => overviewCounts({
    collection: state.collection, ticklerHold: state.ticklerHold, views: journal.views?.items ?? [], availability, scheduled: hasScheduledCalendarStep, reviewActive,
  }, offsetDays(today, index))) : undefined,
  [reminders, state.collection, state.ticklerHold, journal.views, availability, scheduledProjects, reviewActive, today]);

  const editingItem = page.kind === 'editor' ? page.item : undefined;
  function closeSettings(settings: Extract<Page, { kind: 'settings' }>) {
    if (isDesktop) {
      const top = desktopSettingsScrollTop.current;
      navigate(desktopSettingsOrigin.current);
      requestAnimationFrame(() => {
        content.current?.scrollTo(0, top);
        desktopSettingsTrigger.current?.focus({ preventScroll: true });
      });
    } else if (settings.section === 'Contexts') navigate({ kind: 'settings', from: settings.from });
    else navigate(list(settings.from));
  }

  function openDesktopSettings(section?: DesktopSetting) {
    if (page.kind === 'settings') { navigate({ ...page, section }); return; }
    desktopSettingsOrigin.current = page;
    desktopSettingsScrollTop.current = content.current?.scrollTop ?? 0;
    desktopSettingsTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    navigate({ kind: 'settings', from: currentList ?? 'Home', section });
  }

  function openInboxCalendarSettings() {
    if (isDesktop) { openDesktopSettings('Calendar'); return; }
    navigate({ kind: 'settings', from: 'inbox.txt' });
    requestAnimationFrame(() => {
      const heading = document.getElementById('calendar-settings-heading');
      if (!heading) return;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'start' });
    });
  }

  function openDesktopHelp(from: ListPage) {
    if (page.kind === 'help') return;
    desktopHelpOrigin.current = page;
    navigate({ kind: 'help', from });
  }

  const { applyClose, applyDelete, confirmCaptureDelete, lifecycle, archiveLegacy, reopenClosed, archiveList, sortArchive } = recordActions({
    state, availability, completionFocus, records, commit, setError, recordDialog, setRecordDialog, store,
    attachmentRoot, attachments, inTransfer, journal, unconfirmedList, verified, today, actions, page, content,
  });

  return {
    workspace: {
      journal, transfers, projectCalendar, records, calendarState, ensureProjectLinkId, page, navigate,
      shownCalendar, shownProject, reminders, today, overview, publishesReminders, setCalendarReminderError, attachments, storage,
      relink, removeExternal, changeUploadDestination, attachmentRoot, deleteFile, checklists, launchReview,
      activeProjects, reviewProblems, reminderCollection, shell, content, projectCoverageMessage, currentList,
      error: [error, ticklerWarning, reminderSaveFailed && 'PlainDo will retry saving reminders when you return.'].filter(Boolean).join(' '),
      androidBackupSettings, calendarSettings, weeklySettings, settingsImports, contextEntries, saveContext,
      contextActions, reminderError, calendarReminderError, taskReminderError, settingsImported, desktopContext,
      voice, desktopEditor, startRecordDrag, trackRecordDrag, endRecordDrag, preventDragClick, desktopSettingsOpen,
      stepReview, desktopReview, setDesktopReviewCollapsed, narrowDesktop, desktopHelpOrigin, importDesktopFiles,
      openHomeList, actions, openDesktopSettings, lockNow, openDesktopHelp, viewsOrigin, projectCalendarPane,
      projectCalendarPaneOpen, nextActionsCalendarPaneOpen, calendarPaneOpen, subset, setProjectCalendarPaneOpen,
      setNextActionsCalendarPaneOpen, setCalendarPaneOpen, canMoveToCalendar, setReviewFooter, setEditorFooter, calendarWorkspace,
    },
    capture: {
      page, navigate, setCaptureDestination, capture, editorFooter, sharedEdits, rememberShare, discardShared, saveShared,
    },
    settings: {
      reviewChoice, reviewBusy, setReviewChoice, launchReview, page, closeSettings, settingsBackLabel,
      desktopSetting, navigate, calendarSettings, desktopBackupSettings, syncPanel, storage, journal,
      contextEntries, saveContext, contextActions, checklists, weeklySettings, saveWeeklyReview, openDesktopSetup,
      settingsImported, receive, currentList, desktopSettingsOpen, reportUnreadableList, openInboxCalendarSettings,
      collectionProblems, records, inTransfer, setError, checklistsFooter, unfiled, openShare, sharedEdits,
    },
    queries: {
      desktopReview, page, structuredReview, checklists, reviewFooter, checklistsFooter, changingReview,
      setDesktopReviewCollapsed, navigate, reviewBusy, finishReview, openReviewStep, setReviewProgress,
      restoreReviewPosition, shownChecklists, reviewActive, reviewRequest, cancelReviewRequest, reviewProgress, launchReview, shownSearch, records,
      matchRecords, searchFilters, setSearchFilters, searchSource, setSearchSource, explainAvailability, openResult,
    },
    dialogs: {
      recordDialog, page, navigate, records, setArchiveLimit, setRecordDialog, applyClose, confirmCaptureDelete,
      applyDelete,
    },
    calendarPage: {
      shownCalendar, calendarState, navigate,
    },
    footer: {
      shownChecklists, page, desktopReview, checklists, setChecklistsFooter, undoNotice, currentList,
      setEditorFooter, holdUndo, setUndoHeld, undo, captureDestination, voice,
    },
    lists: {
      actionAvailability, horizonRecords, today, projectOrigin, navigate, edit, move, addSubtask, lifecycle,
      currentList, allActiveProjectsCovered, projectCoverageMessage, setUncoveredProjectsOnly, hasListFilters,
      updateListOptions, activeFilters, projectAvailabilityFilter, shell, areaFocusKey, horizons, listResults,
      linkProjectToHorizon, showUncoveredProjects, uncoveredProjects, desktopEditor, editingItem, listRows,
      archiveLimit, setArchiveLimit, fromReview, page, leaveList, launchReview, actions, attachments,
      referenceFiles, setReferenceFiles, journal, records, store, receive, subset, filterSlot, visibleRows,
      savedContexts, isProjectsList, uncoveredProjectsOnly, archiveList, sortArchive, state, reviewProblems, reopenClosed,
      archiveLegacy, newVersion, settingsOrigin, content, header, projectAreaRoute, syncPanel, setFilterSlot, voice,
    },
    editor: {
      page, editingItem, inTransfer, activeObservation, records, reviewProblems, checkingTransferProjects,
      retryCalendarProjects, today, savedContexts, state, navigate, setError,
      canMoveToCalendar, setPage, actions, saving, editorFooter, cannotSaveTransfer, lifecycle, attachments,
      journal, backFromEditor, applyEditor, edit, addSubtask, returnAfterSubtaskChange,
    },
    home: {
      reviewActive, records, today, actionAvailability, reviewRequest, actions, coverageForRow, openHomeList, count,
      navigate, setUncoveredProjectsOnly, checklists, reviewBusy, desktopReview, launchReview, views,
      desktopViewIcons, matchRecords, calendar, page, lastReviewStep,
    },
    move: {
      page, closeMoveChooser, navigate, journal, calendarState, openCalendarTransfer, canMoveToCalendar,
      moveConnect, setMoveConnect, today, records, saveTransfer, storage,
    },
    project: {
      page, records, projectCoverageFor, hasScheduledCalendarStep, navigate, projectCalendar, projectCalendarId,
      actions, today, edit, move, addSubtask, lifecycle, projectOrigin, projectMenuTrigger, setChoosingProjectEvent,
      formatProjectSchedule, choosingProjectEvent, linkProjectEvents, setReferenceFiles,
    },
    views: {
      page, activeView, desktopViewIcons, records, views, savedContexts, navigate, attachments, setDesktopViewIcons,
      saveViews, matchRecords, editorFooter, explainAvailability, openResult, viewsOrigin, desktopContext, actions,
      contextFilters, selectRows, setFilterSlot, voice, filterSlot, setContextFilters, today, archiveLimit, edit,
      launchReview, move, addSubtask, lifecycle,
    },
  };
}

export type CollectionShell = ReturnType<typeof useCollectionShell>;
