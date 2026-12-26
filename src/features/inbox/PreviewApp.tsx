// SPDX-License-Identifier: MIT
import {
  Archive, ArrowLeft, Bell, BookOpen, Bookmark, CalendarDays, ChevronRight, Circle, ClipboardCheck, Compass, Ellipsis, Folder, House, Hourglass,
  Inbox, ListChecks, Pencil, Plus, Search, Settings, Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Select } from '../../design/Select.tsx';
import { BackButton } from '../../design/BackButton.tsx';
import { RowActions } from './RowActions.tsx';
import { UnsavedChangesDialog, useUnsavedChanges } from '../../design/UnsavedChanges.tsx';
import { leaveForm } from '../../application/unsavedChanges.ts';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createContext, lazy, Suspense, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, MouseEvent as ReactMouseEvent, PointerEvent, ReactNode } from 'react';
import { version as appVersion } from '../../../package.json';
import { captureInInbox } from '../../application/inboxFlow.ts';
import { dueReminderCounts } from '../../application/reminders.ts';
import { eventForReminder, taskForReminder } from '../../application/reminderActivation.ts';
import type { ReminderActivation } from '../../application/reminderActivation.ts';
import { canRemind, checkTaskReminders, followTaskReminders, reminderTime, useTaskReminders } from '../../application/taskReminders.ts';
import { ReminderPrompts } from '../reminders/ReminderPrompts.tsx';
import { TaskRemindersProvider, useTaskReminder } from '../reminders/TaskReminders.tsx';
import { prepareSharedRecord } from '../../application/sharedCapture.ts';
import { beginMoveToCalendar, beginMoveToList, calendarFieldLoss, calendarMoveListDestinations, eventDraftForRecord, eventListFieldLoss, listDraftForEvent, transferableRecord, transferListDestinations } from '../../application/calendarTransfers.ts';
import { resolveTransferProjectIds, transferProjectChoices } from '../../application/transferProjects.ts';
import type { ObservedTransferProjects } from '../../application/transferProjects.ts';
import { canWriteCalendar } from '../../calendar/calendars.ts';
import { isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import type { CalendarOccurrence, EventDraft } from '../../calendar/events.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { CalendarConnection, CalendarHome } from '../calendar/CalendarHome.tsx';
import type { CalendarRange } from '../calendar/CalendarEvents.tsx';
import { CalendarTransferContext, useTransferCalendarResources } from '../calendar/CalendarTransferContext.tsx';
import { EventEditor } from '../calendar/EventEditor.tsx';
import { canMoveRecordTo, editableFiles, FieldError, listNames, projectSuggestion, saveRecord } from '../../application/recordEditor.ts';
import { addContext, changeContext, contextCatalog, removeReusableContext, reusableContextNames } from '../../application/contextCatalog.ts';
import { ContextSettings } from '../settings/ContextSettings.tsx';
import type { EditableFile, RelationshipDraft } from '../../application/recordEditor.ts';
import { addStagedUploads, cancelWaitingUpload, occupiedAttachmentPaths, redirectUpload, removeFileLinks, replaceFileLink, unusedQueuedUploads, waitingFile, waitingUpload } from '../../application/attachments.ts';
import { referencedAttachments, taskAttachments } from '../../application/attachmentDeletion.ts';
import type { AttachmentDeletion } from '../../application/attachmentDeletion.ts';
import { describeExternalPath, externalPathOrigins, pathOriginField, pathSystem, removeExternalPath } from '../../application/externalPaths.ts';
import {
  archiveClosedList, archiveClosedRecord, archiveOrigin, canReopenAsDuplicate, canRestoreAsDuplicate, closeRecordChange, closureImpact,
  deleteRecord, deletionImpact, keepDateValue, removeMissingPrerequisites, removeParentLink, reopenClosedRecord, restoreRecord,
  retainOccurrenceProof,
} from '../../application/recordLifecycle.ts';
import type { DescendantChoice } from '../../application/recordLifecycle.ts';
import { recurrenceProblem, unchangedSuccessor } from '../../application/recurringActions.ts';
import { displayMetadataValue } from '../../core/parser/tokens.ts';
import type { OccurrenceProof } from '../../application/recurringActions.ts';
import { overviewCounts, overviewDays, overviewEvents } from '../../application/overviewWidget.ts';
import { projectCoverage } from '../../application/projectCoverage.ts';
import type { OverviewCounts } from '../../application/overviewWidget.ts';
import { publishOverview } from '../../platform/overviewWidget.ts';
import { useCalendarFeed } from '../calendar/useCalendarFeed.ts';
import { emptyCalendarCache } from '../../sync/caldav/offline.ts';
import { useShownCalendars } from '../../platform/calendarDays.ts';
import { formatTime, useTimeFormat } from '../../design/timeFormat.ts';
import { eventTimeLabel } from '../../calendar/timeLabel.ts';
import type { CalendarAccount } from '../../calendar/calendars.ts';
import { readAppearance, watchAppearance } from '../../design/appearance.ts';
import { activateTicklers, holdRestoredTicklers, retainedTicklerHold } from '../../application/ticklers.ts';
import { memoryChecklistFiles, readChecklist, samplePath } from '../../application/checklists.ts';
import { withChecklistChecks } from '../../sync/webdav/checklists.ts';
import { configureWeeklyReview, openWeeklyReviews, reviewSettings, skipWeeklyReview, weeklyReviewStatus } from '../../application/weeklyReview.ts';
import type { WeeklyReviewSettings as ReviewSettings } from '../../application/weeklyReview.ts';
import { acknowledgeScheduledReset, openReviewSession, readReviewSession, ReviewOfflineError, weeklyOccurrenceKey, writeReviewSession } from '../../application/weeklyReviewSession.ts';
import type { ReviewDestination, ReviewOccurrence, ReviewSession, ReviewSessionState } from '../../application/weeklyReviewSession.ts';
import type { ChecklistFiles } from '../../application/checklists.ts';
import { ChecklistScreen, ChecklistsContext, ChecklistsScreen } from '../checklists/Checklists.tsx';
import { withoutChecklistBom } from '../../core/models/checklistChecks.ts';
import { checklistItems } from '../../core/models/checklists.ts';
import { isCalendarDate, localDate, readRecords } from '../../core/models/collection.ts';
import { horizonLevel, horizonLinks, indexIdentities, locateSelection, newRecordId } from '../../core/rules/relationships.ts';
import { ProjectCalendarLinksPanel } from '../projects/ProjectCalendarLinksPanel.tsx';
import { useProjectCalendarLinks } from '../projects/useProjectCalendarLinks.ts';
import type { Collection, LocatedRecord } from '../../core/models/collection.ts';
import { energyLevels, isEnergyContext } from '../../core/rules/energy.ts';
import type { AttachmentUpload } from '../../core/models/attachments.ts';
import { collectionFiles } from '../../core/models/document.ts';
import { parseDocument } from '../../core/parser/parseDocument.ts';
import { omitMetadata } from '../../core/serializer/recordText.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { actionViews, metadataValues } from '../../core/rules/nextActions.ts';
import { recordKey } from '../../core/rules/relationships.ts';
import { parseRecurrence } from '../../core/rules/recurrence.ts';
import { dueDate, dueDateWarning, estimate, selectViewRows } from '../../core/rules/views.ts';
import type { CustomView, ViewFilters } from '../../core/rules/views.ts';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { previewJournalStore } from '../../platform/journalStore.ts';
import { readReviewStep, saveReviewStep } from '../../platform/reviewPosition.ts';
import type { ReviewStep } from '../../platform/reviewPosition.ts';
import { publishCalendarReminders, publishReminders, publishSnoozeTime, publishTaskReminders, takeAndroidReminderActivation, takeWindowsReminderActivation } from '../../platform/reminders.ts';
import { collectCalendarFeed, offsetDays } from '../../calendar/events.ts';
import { androidEntries, androidMailReference, androidMailTitle, isAndroidApp, openExternalLink, removeSharedDraft } from '../../platform/androidApp.ts';
import type { AndroidShortcut, SharedDraft } from '../../platform/androidApp.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { observeCalendarTransferProjects } from '../../platform/transferProjectLinks.ts';
import { projectCalendarCollectionKey } from '../../platform/projectCalendarLinkJournal.ts';
import { advanceJournal, journalChange, openJournal, sameCollectionSnapshot } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore, Operation, WeeklyReviewRequest } from '../../repository/localJournal.ts';
import { readPreview } from '../../repository/previewCollection.ts';
import type { PreviewState } from '../../repository/previewCollection.ts';
import { RecordEditor } from './RecordEditor.tsx';
import { HorizonsView } from '../horizons/HorizonsView.tsx';
import { horizonNodes, linkHorizonProject } from '../../application/horizonsView.ts';
import { CompletionDialog, DestructiveDialog } from './LifecyclePanel.tsx';
import type {
  DescendantRecurrenceRequest, DescendantRecurrenceSelection, DestructiveRequest, LifecycleRequest, RecurrenceSelection,
} from './LifecyclePanel.tsx';
import { MyViews, ResultRows, SavedViewScreen, SearchScreen, ViewEditor, ViewLink } from './QueryScreens.tsx';
import type { SearchSource } from './QueryScreens.tsx';
import { formatListDate } from '../calendar/dayLabels.ts';
import { FilterFields, FilterPanel } from './ViewFilters.tsx';
import { AddOnsSection, DesktopAddOnsSettings, TelegramScreen } from '../settings/AddOnsSettings.tsx';
import { AttachmentsContext, capturedMediaPath, PendingFileDestinations, RecordFileLink, RecordFileLinks, singleMediaLink } from './Attachments.tsx';
import { ExternalFile } from './FileRow.tsx';
import { ReminderSettings } from '../settings/ReminderSettings.tsx';
import { useVoiceRecorder } from './VoiceRecorder.tsx';
import { oggOpusSeconds, prepareVoiceNote, recordingParts } from '../../application/voiceNote.ts';
import { discardVoiceRecording, stageVoiceRecording } from '../../platform/voiceRecorder.ts';
import { AppearanceSettings } from '../settings/AppearanceSettings.tsx';
import { CompletionSettings } from '../settings/CompletionSettings.tsx';
import { archiveOnCompletion } from '../settings/completion.ts';
import { SettingsGroup } from '../settings/SettingsGroup.tsx';
import { SettingsTransfer } from '../settings/SettingsTransfer.tsx';
import { readListSort, saveListSort } from './listSort.ts';
import { InstalledVersion, UpdateCheckSettings, VersionSettings } from '../settings/VersionSettings.tsx';
import { useAutomaticUpdateCheck, useNewVersionDot } from '../../platform/appUpdate.ts';
import { useStartupScreen } from '../settings/startupScreen.ts';
import { WeeklyReviewSettings } from '../settings/WeeklyReviewSettings.tsx';
import { Help } from '../help/Help.tsx';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import { weeklyReview, weeklyReviewDays, weeklyReviewField, weeklyReviewRun } from '../../core/models/weeklyReview.ts';
import { useModalDialog } from '../useModalDialog.ts';
import { SharedCapture } from './SharedCapture.tsx';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { groupedUndo } from '../../application/undoGroup.ts';
import { useNarrowDesktop } from '../desktop/DesktopFrame.tsx';
import { windowsDesktop } from '../../platform/windows.ts';
import { openMailCraftMessage, openThunderbirdMessage, preflightFolderWrite, stageDesktopFile } from '../../platform/localFolder.ts';
import { mailReference } from '../../application/mailReference.ts';
import type { MailReference } from '../../application/mailReference.ts';
import { DesktopImport } from '../desktop/DesktopImport.tsx';
import { DesktopFrameWithCalendar } from '../desktop/DesktopToday.tsx';
import { DesktopFilters } from '../desktop/DesktopFilters.tsx';
import { openRowMenu } from '../desktop/rowMenu.ts';
import { CaptureShortcutSettings, DesktopSettingsCategories, DesktopSetupSettings } from '../desktop/DesktopSettings.tsx';
import type { DesktopSetting } from '../desktop/DesktopSettings.tsx';
import { DesktopReminderSettings } from '../desktop/DesktopReminderSettings.tsx';
import { syncWindowsReminderPreferences } from '../desktop/windowsReminderPreferences.ts';
import { AppLockSettings, useLockNowDestination } from '../app-lock/AppLockSettings.tsx';
import { isCovered, useAppLock } from '../app-lock/appLockStore.ts';
import { DesktopHelp } from '../desktop/DesktopHelp.tsx';
import { DesktopReference } from '../desktop/DesktopReference.tsx';
import { relocateDesktopFile } from '../desktop/relocateFile.ts';
import { DesktopViewEditor, desktopViewIcon, savedDesktopViewIcons, writeDesktopViewIcon } from '../desktop/DesktopViewEditor.tsx';
import type { DesktopViewIcon } from '../desktop/DesktopViewEditor.tsx';
import { DesktopCalendarMove, DesktopMove } from '../desktop/DesktopMove.tsx';
import { attachmentPath } from '../../core/models/attachments.ts';
import { isStrongEtag } from '../../sync/etag.ts';
import { isAudioPath } from './AudioPlayer.tsx';
import { isPhotoPath } from './PhotoThumbnail.tsx';
import { checkCollection } from '../../sync/webdav/importCheck.ts';
import { CollectionDiagnostics } from '../webdav/CollectionDiagnostics.tsx';
import { dueBeforeStart, invalidLeadingDateLabels, recordDiagnostics } from '../../application/recordDiagnostics.ts';
import './preview.css';
import './views.css';
import './attachments.css';

type ListPage = 'Home' | 'Next Actions' | CollectionFile;
const archiveBatchSize = 50;
const fileMetadata = new Set(['file']);
function closeRowMenus(target?: Node, restoreFocus = false) {
  let closed = false;
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('.row-menu[open]')) {
    if (target && menu.contains(target)) continue;
    menu.open = false;
    if (restoreFocus) menu.querySelector('summary')?.focus({ preventScroll: true });
    closed = true;
  }
  return closed;
}

type ContextPage = { kind: 'context'; name: string };
type OverviewSubset = 'overdue' | 'follow-ups';
type ProjectPage = { kind: 'project'; raw: string };
type SearchPage = { kind: 'search'; from: ReturnType<typeof list> | ContextPage | CalendarPage | ProjectPage | { kind: 'views'; id?: string } };
type QueryPage = SearchPage | ContextPage | { kind: 'views'; id?: string; editing?: boolean; filters?: ViewFilters; origin?: SearchPage | ContextPage | ReturnType<typeof list> };
const ReminderCalendarEvent = lazy(() => import('../calendar/CalendarEvents.tsx').then(({ CalendarEvents }) => ({ default: CalendarEvents })));
type CalendarPage = { kind: 'calendarShortcut'; back?: Page; connectOnOpen?: boolean; range?: CalendarRange; event?: CalendarOccurrence };
type ListScreen = { kind: 'list'; name: ListPage; backTo?: ListPage; subset?: OverviewSubset; projectArea?: { id: string; from: ProjectPage } };
type EditorOrigin = QueryPage | ReviewPage | CalendarPage | ListScreen;

type Page =
  | CalendarPage
  | ListScreen
  | QueryPage
  | { kind: 'closedRecord'; source: LocatedRecord; from: QueryPage }
  | ProjectPage
  | { kind: 'capture'; from: ListPage }
  | { kind: 'share'; from: ListPage; draft: SharedDraft }
  | { kind: 'checklists'; back?: ReviewPage }
  | { kind: 'checklist'; path: string; back: Page; review?: ReturnType<typeof weeklyReview>; session?: ReviewSession; notice?: string }
  | { kind: 'settings'; from: ListPage; section?: DesktopSetting }
  | { kind: 'weeklyReview'; from: ListPage }
  | { kind: 'telegram'; from: ListPage }
  | { kind: 'help'; from: ListPage }
  | { kind: 'chooseMove'; from: ListPage; item: LocatedRecord; fromProject?: string; returnTo?: EditorOrigin; draft?: string; desktopTrigger?: HTMLElement }
  | { kind: 'moveToCalendar'; from: ListPage; item: LocatedRecord; fromProject?: string; returnTo?: EditorOrigin; draft?: string; date?: string; time?: string }
  | { kind: 'chooseCalendarList'; event: CalendarOccurrence; copy: boolean; returnTo?: QueryPage | CalendarPage }
  | { kind: 'editor'; from: ListPage; item?: LocatedRecord; destination: EditableFile; draft?: string;
      fromProject?: string; initialProject?: string; initialContext?: string; openDetails?: boolean; startInPlainText?: boolean; chooseDestination?: boolean; focusField?: string; parent?: LocatedRecord; returnTo?: EditorOrigin;
      desktopTrigger?: HTMLElement;
      calendarTransfer?: { event: CalendarOccurrence; id: string; copy: boolean; dragTrigger?: HTMLElement };
      shared?: { draft: SharedDraft; raw: string; uploads: AttachmentUpload[] } };
const browsingPages: ReadonlySet<Page['kind']> = new Set(['list', 'capture', 'context', 'search', 'project', 'closedRecord', 'calendarShortcut', 'checklists', 'settings', 'help']);
type ReviewPage = Extract<Page, { kind: 'checklist' }> & { session: ReviewSession };
type ReviewChoice = { before: ReviewSessionState; occurrence: ReviewOccurrence; back: Page; trigger: HTMLElement | null };

type Row = LocatedRecord & {
  reason?: string;
  warning?: string;
  missingPrerequisites?: string[];
  completionBlock?: string;
  verifiedSuccessor?: boolean;
  needsAttention?: boolean;
  parent?: { key: string; title: string };
};
type LifecycleAction = 'complete' | 'cancel' | 'delete' | 'deleteCapture' | 'restore' | 'unlinkParent' | 'unlinkMissing' | 'skipReview'
  | { keep: 't' | 'due'; index: number };

const RecordDiagnosticsContext = createContext<ReadonlyMap<string, readonly string[]> | null>(null);

function transferKey(row: Pick<LocatedRecord, 'file' | 'raw'>) {
  return `${row.file}\n${row.raw}`;
}

const transferLock = 'This item is part of a calendar transfer. Wait for it to finish.';

/** BF-22: one short tick on completion, skipped when the system asks for reduced motion. */
function completionHaptic() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try { navigator.vibrate?.(12); } catch { /* not available */ }
}

/** Tags of open projects, so rows can point out tags whose project has closed (BF-11). */
const ActiveProjectsContext = createContext<ReadonlySet<string> | null>(null);

/** Fields the lists already present in their own way; any other field is shown as it is (BF-01). */
const presentedFields = new Set(['due', 't', 'rec', 'who', 'h', 'url', 'file', 'path', pathOriginField, 'id', 'parent', 'after', 'from', 'pri', 'status', 'est', weeklyReviewField, weeklyReviewRun]);

const listIcons: Record<CollectionFile, LucideIcon> = {
  'inbox.txt': Inbox,
  'todo.txt': ListChecks,
  'projects.txt': Folder,
  'waitingfor.txt': Hourglass,
  'somedaymaybe.txt': Bookmark,
  'ticklers.txt': Bell,
  'reference.txt': BookOpen,
  'horizons.txt': Compass,
  'done.txt': Archive,
};
const primary = [
  { page: 'Next Actions', label: 'Next Actions', Icon: Zap },
  { page: 'inbox.txt', label: 'Inbox', Icon: listIcons['inbox.txt'] },
  { page: 'todo.txt', label: 'All Actions', Icon: listIcons['todo.txt'] },
  { page: 'projects.txt', label: 'Projects', Icon: listIcons['projects.txt'] },
] as const;
const otherLists = collectionFiles.filter((file) => !primary.some(({ page }) => page === file));
type ListOptions = Partial<Record<ListPage, ViewFilters>>;

function savedListOptions(): ListOptions {
  return Object.fromEntries(Object.entries(readListSort()).map(([name, sort]) => [name, { sort }]));
}

function list(name: ListPage) {
  return { kind: 'list' as const, name };
}

function closedRecordPriority(row: LocatedRecord): string | undefined {
  if (row.record.priority) return row.record.priority;
  const legacy = metadataValues(row, 'pri');
  return legacy.length === 1 && /^[A-Z]$/.test(legacy[0]) ? legacy[0] : undefined;
}

function listTitle(name: Exclude<ListPage, 'Home'>): string {
  if (name === 'Next Actions') return name;
  return name === 'todo.txt' ? 'All Actions' : listNames[name];
}

function listRecords(records: LocatedRecord[], file: CollectionFile): Row[] {
  return records.filter((row) => row.file === file && (file === 'done.txt' || row.record.status === 'open'));
}

export function PreviewApp() {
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

export function CollectionPreview({ initial, store, syncPanel, attachments, checklists: checklistFiles, calendar, calendarSettings, storage, openDesktopSetup, desktopBackupSettings, androidBackupSettings }: {
  initial: JournalDocument;
  /** Where the lists live; Help words its storage topics to match (DS-WORD-01). */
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
}) {
  const [journal, setJournal] = useState(initial);
  const [unconfirmedList, reportUnreadableList] = useState<CollectionFile>();
  const availability = useMemo(() => unconfirmedList ? { unconfirmedLists: [unconfirmedList] } : undefined, [unconfirmedList]);
  const [previewChecklists] = useState(() => memoryChecklistFiles());
  const checklistAccount = storage === 'webdav' ? journal.webdav?.account : undefined;
  const checklistChecks = journal.checklistChecks;
  const reviewRequest = journal.weeklyReviewRequest;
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
  // BF-17 / DS-UNDO-01: the Undo notice waits while it has focus or the pointer, then gives the full time again.
  const [undoHeld, setUndoHeld] = useState(false);
  const [undoResume, setUndoResume] = useState(0);
  const pendingUndoNotice = useRef<number>(undefined);
  const undoDeadline = Math.max(noticeUntil ?? 0, undoResume);
  const holdUndo = (held: boolean) => {
    setUndoHeld(held);
    if (!held) setUndoResume(Date.now() + undoNoticeTimeout());
  };
  const saving = useRef(false);
  const importingDesktopFiles = useRef(false);
  const dragged = useRef<{ item: LocatedRecord; pointer: number; x: number; y: number; active: boolean;
    frame: HTMLElement; target?: HTMLElement; opened?: HTMLDetailsElement }>(undefined);
  const suppressDragClick = useRef(false);
  const voiceSaves = useRef<Promise<unknown>>(Promise.resolve());
  const startupScreen = useStartupScreen();
  const lockNow = useLockNowDestination();
  const newVersion = useNewVersionDot();
  useAutomaticUpdateCheck();
  const [page, setPage] = useState<Page>(() => startupScreen === 'nextActions' ? list('Next Actions') : list('Home'));
  const [calendarPaneOpen, setCalendarPaneOpen] = useState(true);
  const [projectCalendarPaneOpen, setProjectCalendarPaneOpen] = useState(false);
  const [nextActionsCalendarPaneOpen, setNextActionsCalendarPaneOpen] = useState<boolean>();
  const [contextFilters, setContextFilters] = useState<Record<string, ViewFilters>>({});
  const viewsOrigin = useRef<Page>(list('Home'));
  const desktopSettingsOrigin = useRef<Page>(list('Home'));
  const desktopSettingsScrollTop = useRef(0);
  const desktopSettingsTrigger = useRef<HTMLElement | null>(null);
  const desktopHelpOrigin = useRef<Page>(list('Home'));
  // DS-UNDO-02: an editor opened from the list pauses the notice, so moves made one after another can join it.
  const undoPaused = undoHeld || page.kind === 'editor' || page.kind === 'capture';
  const undoNotice = noticeUntil && noticeUntil !== expiredNotice && (undoPaused || undoDeadline > Date.now()) ? state.undo : null;
  const attachmentRoot = storage === 'folder' ? journal.webdav?.account.endpoint : undefined;
  useEffect(() => {
    if (!journal.attachmentDeletions?.some(({ ready }) => !ready)) return;
    const undoLinks = undoNotice && referencedAttachments(undoNotice.collection, attachmentRoot);
    const jobs = journal.attachmentDeletions.map((job) => job.ready || undoLinks && undoLinks.has(job.path.toLowerCase())
      ? job : { ...job, ready: true });
    if (jobs.every((job, index) => job === journal.attachmentDeletions![index])) return;
    // Close an expired Undo in the same journal write that releases its files for deletion.
    const next = advanceJournal(journal, { snapshot: undoNotice ? state : { ...state, undo: null } });
    void store.compareAndWrite(journal.revision, { ...next, attachmentDeletions: jobs })
      .then(({ current }) => { if (current) receive(current); })
      .catch(() => setError('Could not queue file deletion. Try syncing again.'));
  }, [journal, undoNotice, attachmentRoot, state, store]);
  useEffect(() => {
    // A deleted file that was never uploaded leaves this device when its deletion can no longer be undone.
    if (undoNotice || !state.undo || !journal.uploads?.length) return;
    const closed = advanceJournal(journal, { snapshot: { ...state, undo: null } });
    const unused = unusedQueuedUploads(closed);
    if (!unused.length) return;
    void store.compareAndWrite(journal.revision, { ...closed, uploads: journal.uploads.filter((upload) => !unused.includes(upload)) })
      .then(({ saved, current }) => {
        if (current) receive(current);
        if (saved) for (const { id } of unused) void attachments?.discard(id).catch(() => undefined);
      }).catch(() => undefined);
  }, [journal, undoNotice, state, store, attachments]);
  useLayoutEffect(() => {
    if (noticeUntil === undefined || pendingUndoNotice.current !== noticeUntil) return;
    pendingUndoNotice.current = undefined;
    setUndoResume(Date.now() + undoNoticeTimeout());
  }, [noticeUntil]);
  const [captureDestination, setCaptureDestination] = useState<EditableFile>();
  const listPosition = useRef<{ key: string; top: number; trigger: HTMLElement | null }>(undefined);
  const editorFocusReturn = useRef<{ trigger?: HTMLElement; key?: string; calendarKey?: string }>(undefined);
  const completionFocus = useRef<{
    trigger: HTMLButtonElement;
    collection: Collection;
    list: Element;
    next: string[];
  }>(undefined);
  const [recordDialog, setRecordDialog] = useState<{
    item: LocatedRecord; from: ListPage; fromProject?: string; returnTo?: EditorOrigin;
    request: DestructiveRequest | (LifecycleRequest & { kind: 'complete' }); trigger: HTMLElement | null;
    captureBase?: JournalDocument;
    afterDelete?: () => void;
  }>();
  const [listOptions, setListOptions] = useState<ListOptions>(savedListOptions);
  const [settingsImports, setSettingsImports] = useState(0);
  const settingsImported = () => {
    setSettingsImports((count) => count + 1);
    // The filters in use stay. Only the saved sorting can change.
    const saved: ListOptions = savedListOptions();
    setListOptions((current) => ({ ...current, ...Object.fromEntries(Object.entries(saved).map(([name, options]) =>
      [name, { ...current[name as ListPage], ...options }])) }));
  };
  const [reviewActive, setReviewActive] = useState(false);
  const [reviewProgress, setReviewProgress] = useState<{ checked: number; total: number }>();
  const [desktopReviewCollapsed, setDesktopReviewCollapsed] = useState(false);
  const narrowDesktop = useNarrowDesktop();
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewChoice, setReviewChoice] = useState<ReviewChoice>();
  const changingReview = useRef(false);
  const reviewReturn = useRef<{ name: ListPage; page: ReviewPage; projects?: { filters?: ViewFilters; uncoveredOnly: boolean } }>(undefined);
  const reviewPosition = useRef<{ run: string; step: ReviewStep; top?: number }>(undefined);
  const [uncoveredProjectsOnly, setUncoveredProjectsOnly] = useState(false);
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
  const [sharedDrafts, setSharedDrafts] = useState<SharedDraft[]>([]);
  const [shortcut, setShortcut] = useState<{ name: AndroidShortcut; initial: boolean }>();
  const [reminderActivation, setReminderActivation] = useState<ReminderActivation>();
  const covered = isCovered(useAppLock());
  const presentedShares = useRef(new Set<string>());
  const receive = (next: JournalDocument) => setJournal((current) => current.revision > next.revision ? current : next);
  const calendarState = useCalendar();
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
  const [choosingProjectEvent, setChoosingProjectEvent] = useState(false);
  const projectMenuTrigger = useRef<HTMLElement>(null);
  const projectCalendar = useProjectCalendarLinks({ account: storage ? journal.webdav?.account : undefined,
    local: storage === 'folder', sources: calendarState?.sources, showCandidates: page.kind === 'project', store });
  const [moveConnect, setMoveConnect] = useState<HTMLButtonElement>();
  const canMoveToCalendar = !!calendarState?.account?.calendars.some((entry) => entry.visible && canWriteCalendar(entry));
  const transfers = journal.calendarTransfers;
  const allRecords = useMemo(() => readRecords(state.collection), [state.collection]);
  const [weeklyRow] = openWeeklyReviews(allRecords);
  const weeklySettings = reviewSettings(weeklyRow);
  // BF-06: keep the record visible and locked until the calendar transfer finishes.
  const records = allRecords;
  const projectCalendarIdentities = useMemo(() => indexIdentities(records), [records]);
  const reviewProblems = useMemo(() => recordDiagnostics(records, collectionProblems), [records, collectionProblems]);
  const transferRows = useMemo(() => new Set((transfers ?? []).map((item) => transferKey(item.record))), [transfers]);
  const inTransfer = (row: Pick<LocatedRecord, 'file' | 'raw'>) => transferRows.has(transferKey(row));
  const actions = useMemo(() => actionViews(records, today, availability), [records, today, availability]);
  const projectCoverageFor = useMemo(() => projectCoverage(records, actions, today), [records, actions, today]);
  const actionAvailability = useMemo(() => new Map(actions.all.map((row) => [recordKey(row), row])), [actions]);
  const availableKeys = useMemo(() => new Set(actions.next.map(recordKey)), [actions]);
  function selectRows<T extends LocatedRecord>(rows: readonly T[], filters: ViewFilters) {
    if (!filters.availableOnly) return selectViewRows(rows, filters, today);
    return selectViewRows(rows.filter((row) => availableKeys.has(recordKey(row))), { ...filters, availableOnly: false }, today);
  }
  const matchRecords = (filters: ViewFilters) => selectRows(records, filters);
  function explainAvailability(row: LocatedRecord) {
    if (row.record.status !== 'open') return;
    if (row.file === 'todo.txt') return actionAvailability.get(recordKey(row));
    if (row.file === 'projects.txt') return { reason: actions.projectReason(row) };
    if (row.file === 'waitingfor.txt') return { reason: actions.completionBlock(row) };
  }
  const activeProjects = useMemo(() => new Set(allRecords.flatMap((row) =>
    row.file === 'projects.txt' && row.record.status === 'open' ? row.record.projects : [])), [allRecords]);
  const contexts = useMemo(() => contextCatalog(journal.contexts, allRecords), [journal.contexts, allRecords]);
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
    if (!windowsDesktop || !attachments) return;
    let active = true;
    void savedDesktopViewIcons(attachments).then((icons) => { if (active) setDesktopViewIcons(icons); }).catch(() => undefined);
    return () => { active = false; };
  }, [attachments]);
  const verified = useMemo(() => new Map((state.occurrences ?? [])
    .filter((proof) => unchangedSuccessor(records, proof))
    .map((proof) => [proof.archived, proof])), [records, state.occurrences]);

  const reminders = !!journal.webdav && isTauri() && !windowsDesktop;
  // Windows publishes the same reminder data to its native delivery while PlainDo runs.
  const publishesReminders = reminders || (!!journal.webdav && isTauri() && windowsDesktop);
  const reminderCollection = journal.webdav ? JSON.stringify([journal.webdav.account.endpoint, journal.webdav.account.username]) : 'device';
  const taskReminders = useTaskReminders();
  const reminderCalendar = calendarState?.caldav.reminders;
  const reminderResources = useTransferCalendarResources(reminderCalendar?.account, reminderCalendar?.cache,
    reminderActivation?.kind === 'event', true);
  const [taskReminderError, setTaskReminderError] = useState('');
  const windowsReminderCollection = windowsDesktop ? journal.webdav?.account.endpoint : undefined;
  useEffect(() => {
    if (!reminders) return;
    let active = true;
    function read(initial: boolean) {
      void androidEntries().then((entries) => {
        if (!active) return;
        setSharedDrafts(entries.drafts);
        if (entries.shortcut) setShortcut({ name: entries.shortcut, initial });
        if (entries.problem) setError(entries.problem);
      }).catch(() => { if (active) setError('Shared items could not be opened. Try again.'); });
    }
    read(true);
    const onEntries = () => read(false);
    window.addEventListener('plaindo:entries', onEntries);
    return () => { active = false; window.removeEventListener('plaindo:entries', onEntries); };
  }, [reminders]);

  useEffect(() => {
    if (!isTauri() || covered) return;
    let active = true;
    let release: (() => void) | undefined;
    const read = () => {
      if (!windowsDesktop && document.hidden) return;
      const activation = windowsDesktop ? takeWindowsReminderActivation() : takeAndroidReminderActivation();
      void activation.then((entry) => {
        if (active && entry) setReminderActivation(entry);
      }).catch(() => undefined);
    };
    if (windowsDesktop) void listen('plaindo:reminder-activation', read).then((unlisten) => {
      if (!active) unlisten();
      else { release = unlisten; read(); }
    }).catch(() => undefined);
    else {
      window.addEventListener('plaindo:entries', read);
      document.addEventListener('visibilitychange', read);
      read();
    }
    return () => {
      active = false;
      release?.();
      window.removeEventListener('plaindo:entries', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [covered]);

  const voice = useVoiceRecorder({
    available: isTauri() && !!attachments && !!journal.webdav,
    save: saveVoiceNote,
    saved: () => navigate(list('inbox.txt')),
    onError: setError,
  });

  const unfiled = sharedDrafts.filter(({ id }) => !journal.acceptedShares?.includes(id));
  useEffect(() => {
    for (const draft of sharedDrafts) {
      if (journal.acceptedShares?.includes(draft.id)) void removeSharedDraft(draft.id).catch(() => undefined);
    }
  }, [sharedDrafts, journal.acceptedShares]);

  useEffect(() => {
    // External entry actions can leave a browsing screen or an empty New Item. Drafts and open forms stay.
    const browsing = page.kind === 'views' ? !page.editing : browsingPages.has(page.kind);
    if (covered || page.kind !== 'list' && !((shortcut || reminderActivation) && browsing)) return;
    if (reminderActivation?.kind === 'event' && reminderCalendar && !reminderCalendar.ready && !calendarState?.caldav.loadError) return;
    function openEntry() {
      // The Calendar screen is a dialog too. It holds a form while an event is edited.
      const calendar = page.kind === 'calendarShortcut' ? ':not(.calendar-workspace:not(:has(form)))' : '';
      if (document.querySelector(`dialog[open]${calendar}`) || (page.kind !== 'list' && document.querySelector('form.editor:not(#capture-form)')) ||
        document.querySelector<HTMLInputElement>('#capture-form input')?.value) return;
      observer.disconnect();
      const from = page.kind === 'list' ? page : list('Home');
      if (reminderActivation) {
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
        return;
      }
      if (shortcut) {
        setShortcut(undefined);
        if (shortcut.name === 'new') navigate({ kind: 'capture', from: shortcut.initial && startupScreen === 'nextActions' ? 'Home' : from.name });
        if (shortcut.name === 'next') navigate(list('Next Actions'));
        if (shortcut.name === 'calendar') navigate({ kind: 'calendarShortcut' });
        if (shortcut.name === 'record') void voice.startFromEntry();
        if (shortcut.name === 'search') navigate({ kind: 'search', from });
        // Home screen widgets.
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
        return;
      }
      const incoming = unfiled.find(({ id }) => !presentedShares.current.has(id));
      if (incoming) {
        presentedShares.current.add(incoming.id);
        navigate({ kind: 'share', from: from.name, draft: incoming });
      }
    }
    const observer = new MutationObserver(openEntry);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    openEntry();
    return () => observer.disconnect();
  }, [shortcut, sharedDrafts, page, startupScreen, covered, reminderActivation, reminderCalendar, reminderResources, reminderCollection, taskReminders, records]);

  useEffect(() => {
    if (!publishesReminders) return;
    void (windowsDesktop ? syncWindowsReminderPreferences() : publishSnoozeTime()).catch(() => undefined);
  }, [publishesReminders]);

  useEffect(() => {
    // Lists that are not here yet say nothing about the tasks.
    if (!records.length) return;
    try {
      const lost = checkTaskReminders(reminderCollection, records, (row) => transferRows.has(transferKey(row)));
      if (lost.length) setError(lost.length === 1 ? `PlainDo could not find “${androidMailTitle(lost[0])}” any more, so its reminder was removed.`
        : `PlainDo could not find ${lost.length} tasks any more, so their reminders were removed.`);
    } catch { /* The reminders stay as they were and are checked again later. */ }
  }, [records, reminderCollection, transferRows, resume]);

  const reminderFormat = useTimeFormat();
  useEffect(() => {
    if (!publishesReminders) return;
    let active = true;
    const tasks = taskReminders.filter(({ collection }) => collection === reminderCollection)
      .map((reminder) => {
        const mail = androidMailReference(reminder.title);
        const time = formatTime(reminder.at.slice(11, 16), reminderFormat);
        return { key: reminder.key, at: reminderTime(reminder), title: mail?.title ?? reminder.title,
          displayTime: mail ? `${time} · Email · ${mail.client}` : time, localStart: `${reminder.at}:00`, minutesBefore: 0 };
      })
      .sort((a, b) => a.at - b.at);
    void publishTaskReminders(tasks).then(() => { if (active) setTaskReminderError(''); })
      .catch(() => { if (active) setTaskReminderError('Reminders could not be refreshed. Reopen PlainDo to retry.'); });
    return () => { active = false; };
  }, [publishesReminders, reminderCollection, reminderFormat, resume, taskReminders]);

  useEffect(() => {
    if (!publishesReminders || document.hidden) return;
    let active = true;
    const alert = state.undo?.ticklerAlert;
    // state.undo changes only after the journal commit, so this is the saved activation and its lines.
    const activation = alert?.day === today && state.undo?.activated?.length
      ? { ...alert, count: state.undo.activated.length, lines: state.undo.activated } : undefined;
    void publishReminders(dueReminderCounts(records, today), activation, windowsReminderCollection).then(() => {
      if (active) setReminderError('');
    }).catch(() => { if (active) setReminderError('Reminders could not be refreshed. Reopen PlainDo to retry.'); });
    return () => { active = false; };
  }, [records, publishesReminders, resume, state.undo, today, windowsReminderCollection]);

  useEffect(() => {
    const update = () => setToday(localDate());
    const recheck = () => {
      if (document.visibilityState === 'hidden') return;
      update();
      setResume((value) => value + 1);
    };
    const timer = window.setInterval(update, 15_000);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, []);

  function snapshot() {
    return { collection: state.collection, occurrences: state.occurrences, ticklerHold: state.ticklerHold };
  }

  useEffect(() => {
    const { collection, activated } = activateTicklers(state.collection, today, state.ticklerHold);
    if (activated.length) {
      void persist({
        ...state,
        collection,
        ticklerHold: retainedTicklerHold(collection, today, state.ticklerHold),
        undo: {
          ...snapshot(),
          activated,
          ticklerAlert: { day: today, id: crypto.randomUUID() },
          noticeUntil: Date.now() + undoNoticeTimeout(),
          message: activated.length === 1 ? 'Reminder moved to Inbox' : `${activated.length} reminders moved to Inbox`,
        },
      }, 'activateTicklers');
    }
  }, [state, today, resume]);

  function sameScreen(a: Page, b: Page) {
    return a.kind === 'list' && b.kind === 'list' ? a.name === b.name
      : a.kind === 'project' && b.kind === 'project' ? a.raw === b.raw : a.kind === b.kind;
  }

  function browseKey(value: Page) {
    if (value.kind === 'project') return `project:${value.raw}`;
    if (value.kind === 'list' && value.name !== 'Home') return `list:${value.name}:${value.subset ?? ''}`;
    if (value.kind === 'context') return `context:${value.name}`;
  }

  function navigate(next: Page) {
    const origin = browseKey(page);
    if (origin && origin !== browseKey(next) && next.kind !== 'settings' && listPosition.current?.key !== browseKey(next)) {
      listPosition.current = { key: origin, top: content.current?.scrollTop ?? 0,
        trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null };
    }
    setError('');
    setRecordDialog(undefined);
    setChoosingProjectEvent(false);
    // On Windows the list stays on screen behind the editor. Its open menu would take the first Escape.
    closeRowMenus();
    setCaptureDestination(undefined);
    if (next.kind === 'list' && next.name === 'Home') restoreReviewList();
    if (windowsDesktop && next.kind === 'checklist' && next.session) setDesktopReviewCollapsed(false);
    // DS-UNDO-01: leaving the screen closes the Undo notice. After a save, this runs with the
    // previous render's notice, so the new notice of the save itself stays. Opening an editor or
    // capture from the screen, and coming back from it, keep the notice (DS-UNDO-02).
    const editing = (value: Page) => value.kind === 'editor' || value.kind === 'capture';
    if (editing(page) && !editing(next)) setUndoResume(Date.now() + undoNoticeTimeout());
    else if (!editing(next) && !sameScreen(page, next) && noticeUntil && !undoHeld) setExpiredNotice(noticeUntil);
    setPage(next);
  }

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node) closeRowMenus(event.target);
    };
    const dismissFloatingRowMenu = (event: Event) => {
      const menu = document.querySelector<HTMLDetailsElement>('.record-action-menu[open]');
      if (!menu || event.target instanceof Node && menu.contains(event.target)) return;
      const returnFocus = menu.contains(document.activeElement);
      menu.open = false;
      if (returnFocus) menu.querySelector('summary')?.focus({ preventScroll: true });
    };
    // BF-23: Escape does what Android Back does: close the open dialog or menu,
    // or use the screen's own back control (for example Cancel in the event editor).
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
      if (dialog) {
        const cancel = [...dialog.querySelectorAll<HTMLButtonElement>('[data-android-back]')]
          .find((button) => button.closest('dialog') === dialog && !button.disabled);
        if (cancel) { event.preventDefault(); cancel.click(); }
        return;
      }
      if (closeRowMenus(undefined, true)) { event.preventDefault(); return; }
      const back = [...document.querySelectorAll<HTMLButtonElement>('[data-android-back]')]
        .find((button) => !button.closest('dialog, [inert]') && !button.disabled && button.offsetParent !== null);
      if (back) { event.preventDefault(); back.click(); }
    };
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape);
    if (windowsDesktop) {
      window.addEventListener('scroll', dismissFloatingRowMenu, true);
      window.addEventListener('resize', dismissFloatingRowMenu);
    }
    return () => {
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape);
      if (windowsDesktop) {
        window.removeEventListener('scroll', dismissFloatingRowMenu, true);
        window.removeEventListener('resize', dismissFloatingRowMenu);
      }
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    window.plainDoBack = () => {
      const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
      if (dialog) {
        if (dialog.querySelector('.row-menu[open]') && closeRowMenus(undefined, true)) return true;
        const cancel = [...dialog.querySelectorAll<HTMLButtonElement>('[data-android-back]')]
          .find((button) => button.closest('dialog') === dialog);
        if (cancel) cancel.click();
        else if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
        return true;
      }
      if (closeRowMenus(undefined, true)) return true;
      if (saving.current || changingReview.current) return true;
      switch (page.kind) {
        case 'list':
          if (page.name === 'Home') return false;
          leaveList(page, page.backTo ?? 'Home'); break;
        case 'checklists':
          navigate(page.back ?? list('Home')); break;
        case 'checklist':
          navigate(page.back); break;
        case 'calendarShortcut':
          navigate(page.back ?? list('Home')); break;
        case 'project':
          navigate(projectOrigin.current ?? list('projects.txt')); break;
        case 'context':
          navigate(list('Home')); break;
        case 'search': case 'closedRecord':
          navigate(page.from); break;
        case 'share': case 'capture': case 'editor':
          shell.current?.querySelector<HTMLButtonElement>('[data-android-back]')?.click(); break;
        case 'settings':
          closeSettings(page); break;
        case 'telegram':
          // During setup the last one is Cancel. Otherwise it returns to Settings.
          [...shell.current?.querySelectorAll<HTMLButtonElement>('[data-android-back]') ?? []].at(-1)?.click(); break;
        case 'weeklyReview':
          navigate({ kind: 'settings', from: page.from }); break;
        case 'help':
          navigate(windowsDesktop ? desktopHelpOrigin.current : { kind: 'settings', from: page.from }); break;
        case 'chooseCalendarList':
          navigate(page.returnTo ?? list('Home')); break;
        case 'views':
          if (page.editing) shell.current?.querySelector<HTMLButtonElement>('[data-android-back]')?.click();
          else navigate(page.origin ?? (page.id ? { kind: 'views' } : list('Home')));
          break;
        case 'moveToCalendar':
          navigate({ ...page, kind: 'chooseMove' }); break;
        case 'chooseMove':
          leaveForm(() => closeMoveChooser(page)); break;
      }
      return true;
    };
    return () => { delete window.plainDoBack; };
  }, [page]);

  function updateListOptions(name: ListPage, options: ViewFilters) {
    if (name === 'done.txt') setArchiveLimit(archiveBatchSize);
    const next = { ...listOptions, [name]: options };
    setListOptions(next);
    try { saveListSort(Object.fromEntries(Object.entries(next).map(([key, value]) => [key, value.sort]))); }
    catch { /* List options remain available for the current session. */ }
  }

  async function saveViews(items: CustomView[], next?: Page) {
    if (saving.current) {
      setError('Another change is being saved. Try again.');
      return;
    }
    saving.current = true;
    try {
      const proposed = advanceJournal(journal, { views: { base: journal.views?.base ?? [], items } });
      const result = await store.compareAndWrite(journal.revision, proposed).catch(() => store.compareAndWrite(journal.revision, proposed));
      if (result.current) receive(result.current);
      if (!result.saved) setError('Saved views changed. Review them and try again.');
      else if (next) navigate(next);
      else setError('');
      return result.saved;
    } catch { setError('The view could not be saved. Try again.'); }
    finally { saving.current = false; }
  }

  async function writeContext(change: (current: JournalDocument) => JournalDocument) {
    if (saving.current) throw new Error('Another change is being saved. Try again.');
    saving.current = true;
    try {
      const current = await store.read();
      if (!current) throw new Error('Could not open the collection.');
      const displayedAccount = journal.webdav?.account;
      const currentAccount = current.webdav?.account;
      if (displayedAccount?.endpoint !== currentAccount?.endpoint || displayedAccount?.username !== currentAccount?.username) {
        receive(current);
        throw new Error('The active collection changed. Review the context and try again.');
      }
      const proposed = change(current);
      if (proposed === current) return;
      const result = await store.compareAndWrite(current.revision, proposed).catch(() => store.compareAndWrite(current.revision, proposed));
      if (result.current) receive(result.current);
      if (!result.saved) throw new Error('The collection changed. Review the context and try again.');
    } finally { saving.current = false; }
  }

  const contextActions = {
    onAdd: (name: string) => writeContext((current) => addContext(current, name)),
    onRemove: (name: string) => writeContext((current) => removeReusableContext(current, name)),
  };
  const saveContext = (name: string, replacement: string | null, confirmedCount?: number) =>
    writeContext((current) => changeContext(current, name, replacement, confirmedCount));

  async function saveWeeklyReview(settings: ReviewSettings, from: ListPage) {
    if (!checklists || saving.current) throw new Error('Try again after the current change has been saved.');
    saving.current = true;
    try {
      const path = settings.path === 'template' ? samplePath : settings.path;
      const current = await store.read();
      if (!current) throw new Error('Could not open the collection.');
      const collection = configureWeeklyReview(current.snapshot.collection,
        { ...settings, path, reset: path === samplePath ? false : settings.reset }, localDate());
      const proposed = journalChange(current, { ...current.snapshot, collection, undo: null }, 'edit');
      const result = await store.compareAndWrite(current.revision, proposed).catch(() => store.compareAndWrite(current.revision, proposed));
      if (result.current) receive(result.current);
      if (!result.saved) throw new Error('The collection changed. Try saving Weekly Review again.');
      if (!windowsDesktop) navigate({ kind: 'settings', from });
    } finally { saving.current = false; }
  }

  useEffect(() => {
    const home = page.kind === 'list' && page.name === 'Home';
    const desktopChecklists = windowsDesktop && page.kind === 'checklists' && !page.back;
    if (!checklists || !(home || desktopChecklists)) return;
    let active = true;
    void readReviewSession(checklists).then(async ({ session }) => {
      if (!active) return;
      setReviewActive(!!session);
      if (!session) setReviewProgress(undefined);
      if (!desktopChecklists || !session) return;
      const current = await readChecklist(checklists, samplePath);
      if (!active) return;
      const items = checklistItems(withoutChecklistBom(current?.text ?? ''));
      setReviewProgress(current ? { checked: items.filter(({ checked }) => checked).length, total: items.length } : undefined);
    }).catch(() => { /* Opening the review displays storage errors with a retry. */ });
    return () => { active = false; };
  }, [checklists, page, resume]);

  function leaveList(from: Extract<Page, { kind: 'list' }>, fallback: ListPage) {
    if (from.projectArea) {
      navigate(from.projectArea.from);
    } else if (reviewReturn.current?.name === from.name) {
      const back = reviewReturn.current.page;
      restoreReviewList();
      navigate(back);
    } else navigate(list(fallback));
  }

  function restoreReviewList() {
    const saved = reviewReturn.current?.projects;
    reviewReturn.current = undefined;
    if (saved) {
      setUncoveredProjectsOnly(saved.uncoveredOnly);
      updateListOptions('projects.txt', saved.filters ?? {});
    }
  }

  async function saveReviewRequest(expected: WeeklyReviewRequest | undefined, request: WeeklyReviewRequest | undefined) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await store.read();
      if (!current?.webdav || !checklistAccount || current.webdav.account.endpoint !== checklistAccount.endpoint ||
        current.webdav.account.username !== checklistAccount.username) throw new Error('The saved WebDAV collection changed.');
      if (current.weeklyReviewRequest?.id !== expected?.id) throw new Error('The pending Weekly Review changed. Try again.');
      const result = await store.compareAndWrite(current.revision, advanceJournal(current, { weeklyReviewRequest: request }));
      if (result.current) receive(result.current);
      if (result.saved) return;
    }
    throw new Error('Could not save the pending Weekly Review. Try again.');
  }

  async function cancelReviewRequest() {
    if (!reviewRequest || changingReview.current) return;
    changingReview.current = true;
    setReviewBusy(true);
    setError('');
    try { await saveReviewRequest(reviewRequest, undefined); }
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
      if (windowsDesktop && latestRecords && scheduledRow) {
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
      if (pending) await saveReviewRequest(pending, undefined);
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
      setDesktopReviewCollapsed(false);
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
            await saveReviewRequest(reviewRequest, { id: crypto.randomUUID(), occurrence: key });
          }
          setError('Weekly Review request saved on this device. Reconnect and use Retry Weekly Review.');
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
      let before = await readReviewSession(checklists);
      if (before.session?.run !== reviewPage.session.run) throw new Error('Weekly Review changed. Go back and open it again.');
      const occurrence = before.session.occurrence;
      if (occurrence && !before.session.finishing) {
        await writeReviewSession(checklists, before, { ...before.session, finishing: true });
        before = await readReviewSession(checklists);
        if (before.session?.run !== reviewPage.session.run) { navigate(reviewPage.back); return; }
      }
      // If the action already advanced before an interrupted finish, only close the session.
      const current = occurrence ? await store.read() : undefined;
      if (occurrence && !current) throw new Error('Could not open the collection.');
      const row = current && openWeeklyReviews(readRecords(current.snapshot.collection)).find((candidate) => {
        const scheduled = weeklyReview(candidate);
        return scheduled && weeklyOccurrenceKey(scheduled) === occurrence;
      });
      if (current && row) {
        let closed: ReturnType<typeof closeRecordChange>;
        try {
          closed = closeRecordChange(current.snapshot.collection, row, { ...availability, outcome: 'completed', date: localDate(),
            archiveCompleted: archiveOnCompletion() });
        } catch (failure) {
          if (before.session?.finishing) await writeReviewSession(checklists, before, { ...before.session, finishing: undefined });
          throw failure;
        }
        const { collection, proof } = closed;
        const candidates = [...(current.snapshot.occurrences ?? []), ...(proof ? [proof] : [])];
        const records = readRecords(collection);
        const result = await store.compareAndWrite(current.revision, journalChange(current, {
          ...current.snapshot, collection, occurrences: candidates.filter((candidate) => retainOccurrenceProof(records, candidate)), undo: null,
        }, 'edit'));
        if (result.current) receive(result.current);
        if (!result.saved) throw new Error('The collection changed. Try finishing Weekly Review again.');
      }
      await writeReviewSession(checklists, before, null);
      try { await saveReviewStep(reviewPage.session.run); }
      catch { /* A closed review uses a different run the next time it starts. */ }
      setReviewActive(false);
      setReviewProgress(undefined);
      reviewPosition.current = undefined;
      navigate(reviewPage.back);
      // The guide and the Weekly Review row can both be gone, so keep keyboard focus on the page.
      if (windowsDesktop) requestAnimationFrame(() => {
        if (document.activeElement === document.body) header.current?.querySelector('h1')?.focus();
      });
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
    if (windowsDesktop) restoreReviewList();
    if (destination === 'lastWeek' || destination === 'upcoming') {
      navigate({ kind: 'calendarShortcut', back: reviewPage, range: destination === 'lastWeek'
        ? { mode: 'week', date: offsetDays(today, -7) } : { mode: 'agenda', date: today } });
      return;
    }
    if (destination === 'checklists') { navigate({ kind: 'checklists', back: reviewPage }); return; }
    if (destination === 'captureIdea' || destination === 'captureInbox' && !windowsDesktop) {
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

  async function persist(change: PreviewState | ((current: JournalDocument) => PreviewState),
    kind: Operation, staged: AttachmentUpload[] = [], shareId?: string, deletions: AttachmentDeletion[] = []): Promise<boolean> {
    if (saving.current) {
      if (kind !== 'activateTicklers') setError('Another change is being saved. Try again.');
      return false;
    }
    saving.current = true;
    try {
      const rebase = typeof change === 'function' ? change : undefined;
      const startingJournal = rebase ? await store.read() : journal;
      if (!startingJournal) throw new Error('Could not open the collection.');
      let base: JournalDocument = startingJournal;
      const localFolder = storage === 'folder';
      for (let attempt = 0; attempt < (windowsDesktop || localFolder ? 4 : 1); attempt++) {
        if (shareId && base.acceptedShares?.includes(shareId)) {
          receive(base);
          return true;
        }
        const next = typeof change === 'function' ? change(base) : change;
        if (next === base.snapshot) {
          receive(base);
          return true;
        }
        if (windowsDesktop && storage === 'folder' && base.webdav && kind !== 'activateTicklers' && (!attempt || rebase)) {
          const changed = collectionFiles.filter((file) => next.collection[file] !== base.snapshot.collection[file]);
          await preflightFolderWrite(base.webdav.account.endpoint, changed);
        }
        let proposed = { ...journalChange(base, next, kind), uploads: addStagedUploads(base, next.collection, staged) };
        for (const { path, version } of deletions) if (version === waitingFile) proposed = { ...proposed, ...cancelWaitingUpload(proposed, path) };
        const saved = deletions.filter(({ version }) => version !== waitingFile);
        if (base.attachmentDeletions?.length || saved.length) {
          const links = referencedAttachments(next.collection, attachmentRoot);
          if (base.attachmentDeletions?.some(({ path, ready }) => ready && links.has(path.toLowerCase()))) {
            throw new Error('A file is being deleted. Wait for sync and try again.');
          }
          const queued = new Map((base.attachmentDeletions ?? []).map((job) => [job.path.toLowerCase(), job]));
          for (const job of saved) {
            const key = job.path.toLowerCase();
            if (!queued.has(key)) queued.set(key, job);
          }
          proposed.attachmentDeletions = [...queued].filter(([key]) => !links.has(key)).map(([, job]) => job);
        }
        if (shareId) proposed.acceptedShares = [...(base.acceptedShares ?? []), shareId];
        const unused = unusedQueuedUploads(proposed);
        if (unused.length) proposed.uploads = proposed.uploads?.filter((upload) => !unused.includes(upload));
        const result = await store.compareAndWrite(base.revision, proposed).catch(() =>
          store.compareAndWrite(base.revision, proposed));
        if (result.current) receive(result.current);
        if (result.saved) {
          followTaskReminders(reminderCollection, base.snapshot.collection, next.collection, kind === 'undo');
          const remaining = new Set(proposed.uploads?.map(({ id }) => id));
          for (const { id } of [...unused, ...staged]) {
            if (!remaining.has(id)) void attachments?.discard(id).catch(() => undefined);
          }
          return true;
        }
        const current = result.current;
        if (shareId && current?.acceptedShares?.includes(shareId)) return true;
        // A device-folder refresh can advance the journal between consecutive list actions.
        // Keep the new journal metadata and retry only if the visible collection is still the same.
        if (!current) break;
        if (rebase) {
          base = current;
          continue;
        }
        if ((!localFolder && (!windowsDesktop || current.token !== base.token)) ||
          !sameCollectionSnapshot(base, current)) break;
        base = current;
      }
      // Activation runs again by itself with the latest data, so there is nothing to review.
      if (kind !== 'activateTicklers') setError('The collection changed in another window. Review the latest data and try again.');
      return false;
    } catch (failure) {
      setError((windowsDesktop || staged.length || deletions.length || journal.attachmentDeletions?.length) && failure instanceof Error
        ? failure.message : 'The collection could not be saved. Try again.');
      return false;
    } finally {
      saving.current = false;
    }
  }

  function browse(name: ListPage, projectRaw?: string, returnTo?: EditorOrigin): Page {
    if (returnTo) return returnTo;
    return projectRaw === undefined ? list(name) : { kind: 'project', raw: projectRaw };
  }

  function rememberDesktopRecordFocus(item?: LocatedRecord, trigger?: HTMLElement) {
    if (windowsDesktop && item) editorFocusReturn.current = { trigger, key: recordKey(item) };
  }

  function closeMoveChooser(chooser: Extract<Page, { kind: 'chooseMove' }>) {
    rememberDesktopRecordFocus(chooser.item, chooser.desktopTrigger);
    navigate(browse(chooser.from, chooser.fromProject, chooser.returnTo));
  }

  function backFromEditor(editor: Extract<Page, { kind: 'editor' }>, draft?: string) {
    if (saving.current) return;
    const { destination, from, fromProject, item, returnTo, shared, desktopTrigger } = editor;
    if (item && item.file !== destination) {
      navigate({ kind: 'chooseMove', from, fromProject, item, draft, desktopTrigger, returnTo });
    } else {
      if (editor.calendarTransfer?.dragTrigger) {
        editorFocusReturn.current = { trigger: editor.calendarTransfer.dragTrigger, calendarKey: editor.calendarTransfer.event.key };
      } else rememberDesktopRecordFocus(item, desktopTrigger);
      navigate(shared ? { kind: 'share', from, draft: shared.draft } : returnTo ?? browse(from, fromProject));
    }
  }

  async function commit(collection: Collection, message: string, pageAfter: Page, proof?: OccurrenceProof,
    staged?: AttachmentUpload[], shareId?: string, deletions?: AttachmentDeletion[], verify?: (current: JournalDocument) => void) {
    const changed = collectionFiles.some((file) => collection[file] !== state.collection[file]);
    if (!changed) {
      navigate(pageAfter);
      return;
    }
    const candidates = [...(state.occurrences ?? []), ...(proof ? [proof] : [])];
    const updatedRows = candidates.length ? readRecords(collection) : [];
    const occurrences = candidates.filter((candidate) => retainOccurrenceProof(updatedRows, candidate));
    const undoUntil = Date.now() + undoNoticeTimeout();
    const ownsNotice = !saving.current;
    if (ownsNotice) pendingUndoNotice.current = undoUntil;
    const change = {
      collection, occurrences, ticklerHold: retainedTicklerHold(collection, localDate(), state.ticklerHold),
      undo: { ...groupedUndo(state.undo, !!undoNotice, snapshot(), message), noticeUntil: undoUntil },
    };
    if (await persist(verify ? (current) => { verify(current); return change; } : change, 'edit', staged, shareId, deletions)) {
      navigate(pageAfter);
      if (shareId) void finishShare(shareId).catch(() => undefined);
      return true;
    }
    if (ownsNotice && pendingUndoNotice.current === undoUntil) pendingUndoNotice.current = undefined;
    return false;
  }

  async function finishShare(id: string) {
    await removeSharedDraft(id);
    setSharedDrafts((drafts) => drafts.filter((draft) => draft.id !== id));
  }

  async function saveShared(page: Extract<Page, { kind: 'share' }>, description: string, links: string[], destination: EditableFile) {
    const { draft, from } = page;
    const saved = await store.read();
    if (saved?.acceptedShares?.includes(draft.id)) {
      receive(saved);
      navigate(list('inbox.txt'));
      void finishShare(draft.id).catch(() => undefined);
      return;
    }
    if (draft.files.length && !attachments) throw new Error('Shared files cannot be saved in the test collection. Discard this share and share the text alone.');
    const files = [];
    for (const file of draft.files) files.push((await attachments!.stageSharedFile(draft.id, file.id)).file);
    const { raw, uploads } = prepareSharedRecord(description, links, files, occupiedAttachmentPaths(journal), localDate());
    if (destination !== 'inbox.txt') {
      navigate({ kind: 'editor', from, destination, shared: { draft, raw, uploads } });
      return;
    }
    const collection = saveRecord(state.collection, { destination, raw });
    if (!await commit(collection, 'Added to Inbox', list('inbox.txt'), undefined, uploads, draft.id)) {
      throw new Error('The shared item is still on this device. Try again.');
    }
  }

  /** Puts a recording in the Inbox. The file on this device is removed only after that, so nothing is lost in between. */
  function saveVoiceNote(name: string): Promise<boolean> {
    const run = voiceSaves.current.then(() => addVoiceNote(name));
    voiceSaves.current = run.catch(() => undefined);
    return run;
  }

  async function addVoiceNote(name: string) {
    const { id } = recordingParts(name);
    const before = await store.read();
    const account = before?.webdav?.account;
    if (!before || !account || !attachments) throw new Error('Could not open the collection.');
    const accepted = (current: JournalDocument) => !!current.acceptedShares?.includes(id);
    if (!accepted(before)) {
      const seconds = oggOpusSeconds(await stageVoiceRecording(name, account));
      if (!seconds) {
        await discardVoiceRecording(name);
        void attachments.discard(id).catch(() => undefined);
        return false;
      }
      const { raw, upload } = prepareVoiceNote(name, seconds, occupiedAttachmentPaths(before));
      for (let wait = 0; saving.current && wait < 50; wait++) await new Promise((resolve) => window.setTimeout(resolve, 100));
      const saved = await persist((current) => {
        if (accepted(current)) return current.snapshot;
        const now = current.snapshot;
        const collection = saveRecord(now.collection, { destination: 'inbox.txt', raw });
        const group = !!undoNotice && now.undo?.noticeUntil === undoNotice.noticeUntil;
        const undoSnapshot = { collection: now.collection, occurrences: now.occurrences, ticklerHold: now.ticklerHold };
        return { ...now, collection, ticklerHold: retainedTicklerHold(collection, localDate(), now.ticklerHold), undo: {
          ...groupedUndo(now.undo, group, undoSnapshot, 'Added to Inbox'), noticeUntil: Date.now() + undoNoticeTimeout(),
        } };
      }, 'edit', [upload], id);
      if (!saved) throw new Error('The voice note is still on this device. Try again.');
    }
    void discardVoiceRecording(name).catch(() => undefined);
    return true;
  }

  async function discardShared(page: Extract<Page, { kind: 'share' }>) {
    await finishShare(page.draft.id);
    for (const { id } of page.draft.files) void attachments?.discard(id).catch(() => undefined);
    navigate(list(page.from));
  }

  async function importDesktopFiles(paths?: string[]) {
    if (!attachments || !journal.webdav || importingDesktopFiles.current) return;
    importingDesktopFiles.current = true;
    const folder = journal.webdav.account.endpoint;
    try {
      const occupied = occupiedAttachmentPaths(journal);
      const chosen = await (paths ? Promise.resolve(undefined) : attachments.pick()).catch((failure) => {
        setError(failure instanceof Error ? failure.message : 'The file picker could not be opened.');
        return undefined;
      });
      const sources = paths ?? (chosen?.file ? [undefined] : []);
      if (!sources.length) return;
      setError('');
      const copied: { raw: string; link: string }[] = [];
      const failures: string[] = [];
      for (const source of sources) {
        let stagedId: string | undefined;
        try {
          const file = source ? (await stageDesktopFile(source)).file : chosen?.file;
          if (!file) continue;
          stagedId = file.id;
          await preflightFolderWrite(folder, ['inbox.txt']);
          let imported = false;
          for (let attempt = 0; attempt < 100; attempt++) {
            const { raw, uploads } = prepareSharedRecord(file.name, [], [file], occupied, today);
            const link = uploads[0].path;
            const path = attachmentPath(link);
            if (!path) throw new Error('The imported file name is invalid.');
            if (await attachments.upload(file.id, path, false) === 'collision') continue;
            copied.push({ raw, link });
            imported = true;
            break;
          }
          if (!imported) throw new Error('A free file name could not be found.');
        } catch (failure) {
          failures.push(failure instanceof Error ? failure.message : 'A file could not be imported.');
        } finally {
          if (stagedId) await attachments.discard(stagedId).catch(() => undefined);
        }
      }
      if (copied.length) {
        let focusItem: LocatedRecord | undefined;
        const findInboxLink = (collection: Collection, link: string) => readRecords(collection)
          .find((row) => row.file === 'inbox.txt' && metadataValues(row, 'file').includes(link));
        const saved = await persist((current) => {
          if (current.webdav?.account.endpoint !== folder) throw new Error('The active collection folder changed.');
          const before = current.snapshot;
          let collection = before.collection;
          // A refresh can acknowledge a prior import while a picker is open. Append only
          // these already copied paths to the latest Inbox, once per path on every retry.
          for (const { raw, link } of copied) {
            if (!findInboxLink(collection, link)) collection = saveRecord(collection, { destination: 'inbox.txt', raw });
          }
          focusItem = findInboxLink(collection, copied[copied.length - 1].link);
          if (collection === before.collection) return before;
          const group = !!undoNotice && before.undo?.noticeUntil === undoNotice.noticeUntil;
          const snapshot = { collection: before.collection, occurrences: before.occurrences, ticklerHold: before.ticklerHold };
          return { ...before, collection, ticklerHold: retainedTicklerHold(collection, localDate(), before.ticklerHold), undo: {
            ...groupedUndo(before.undo, group, snapshot, 'Imported into Inbox'), noticeUntil: Date.now() + undoNoticeTimeout(),
          } };
        }, 'edit');
        if (saved) navigate(focusItem ? {
          kind: 'editor', from: 'inbox.txt', destination: 'inbox.txt', item: focusItem, openDetails: true,
        } : list('inbox.txt'));
        else setError('The copied file is in files/, and the collection could not save the Inbox item.');
      }
      if (failures.length) setError([...new Set(failures)].join(' '));
    } finally {
      importingDesktopFiles.current = false;
    }
  }

  function capture(from: ListPage, description: string, destination: EditableFile) {
    if (destination !== 'inbox.txt') {
      navigate({ kind: 'editor', from, destination, draft: description });
      return;
    }
    try {
      void commit(captureInInbox(state.collection, description, localDate()), 'Added to Inbox', list('inbox.txt'));
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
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
        .then(() => navigate(windowsDesktop ? editor.returnTo ?? list(destination) : list(destination)))
        .catch((failure) => setError(failure instanceof Error ? failure.message : 'The transfer could not be saved.'));
      return;
    }
    const collection = saveRecord(state.collection, { destination, raw, source: item, removeIncompatible, links, newProjects });
    const moving = !!item && item.file !== destination;
    const message = moving ? `Moved to ${listNames[destination]}`
      : item ? 'Item updated' : `Added to ${listNames[destination]}`;
    void commit(collection, message, editor.returnTo ?? browse(item ? from : destination, item?.file === 'projects.txt' ? undefined : editor.fromProject),
      undefined, staged, editor.shared?.draft.id);
  }

  async function saveTransfer(prepare: (current: JournalDocument) => JournalDocument) {
    if (saving.current) throw new Error('Another change is being saved. Try again.');
    saving.current = true;
    try {
      let current = await store.read();
      for (let attempt = 0; current && attempt < 8; attempt++) {
        const proposed = prepare(current);
        const expected = current.revision;
        const answer = await store.compareAndWrite(expected, proposed).catch(() => store.compareAndWrite(expected, proposed));
        current = answer.current;
        if (current) receive(current);
        if (answer.saved) return;
      }
      throw new Error('The collection changed while saving the transfer. Try again.');
    } finally { saving.current = false; }
  }

  function followProjectAfterFileChange(previous: Page, collection: Collection) {
    if (previous.kind !== 'project') return;
    const rawWithoutFiles = omitMetadata(previous.raw, fileMetadata);
    const matches = parseDocument(collection['projects.txt']).lines.filter(({ raw, record }) =>
      record?.status === 'open' && omitMetadata(raw, fileMetadata) === rawWithoutFiles);
    if (matches.length !== 1 || matches[0].raw === previous.raw) return;
    setPage((active) => active.kind === 'project' && active.raw === previous.raw
      ? { ...active, raw: matches[0].raw } : active);
  }

  async function changeLink(row: LocatedRecord, message: string, change: () => Collection) {
    try {
      const collection = change();
      if (collection[row.file] === state.collection[row.file]) return true;
      const saved = await persist({ ...state, collection, undo: {
        ...snapshot(), message, noticeUntil: Date.now() + undoNoticeTimeout(),
      } }, 'edit');
      if (saved) {
        if (row.file === 'projects.txt' && page.kind === 'project' && page.raw === row.raw) followProjectAfterFileChange(page, collection);
        setError('');
      }
      return saved;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not change the file link.');
      return false;
    }
  }
  const relink = (row: LocatedRecord, index: number, path: string | null) =>
    changeLink(row, path ? 'File link updated' : 'File link removed', () => replaceFileLink(state.collection, row, index, path));
  const removeExternal = (row: LocatedRecord, index: number) =>
    changeLink(row, 'File link removed', () => removeExternalPath(state.collection, row, index));

  async function inspectFile(row: LocatedRecord, path: string) {
    const shared = !!taskAttachments(state.collection, row, attachmentRoot).find((file) => file.path === path)?.shared;
    return { shared, version: shared ? undefined : waitingUpload(journal, path) ? waitingFile : await attachments!.attachmentVersion(path) ?? undefined };
  }

  async function deleteFile(row: LocatedRecord, link: string, version: string) {
    if (inTransfer(row)) { setError(transferLock); return false; }
    try {
      const path = attachmentPath(link);
      // Another item may have received a link while the question was open.
      if (!path || taskAttachments(state.collection, row, attachmentRoot).find((file) => file.path === path)?.shared) {
        throw new Error('Another item links to this file. It was not deleted.');
      }
      const collection = removeFileLinks(state.collection, row, link);
      const saved = await persist({ ...state, collection, undo: {
        ...snapshot(), message: 'File deleted', noticeUntil: Date.now() + undoNoticeTimeout(),
      } }, 'edit', undefined, undefined, [{ path, version, ready: false }]);
      if (saved) {
        if (row.file === 'projects.txt' && page.kind === 'project' && page.raw === row.raw) followProjectAfterFileChange(page, collection);
        setError('');
      }
      return saved;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not delete the file.');
      return false;
    }
  }

  async function changeUploadDestination(id: string, path: string) {
    if (saving.current) return false;
    saving.current = true;
    try {
      const proposed = redirectUpload(journal, id, path);
      const result = await store.compareAndWrite(journal.revision, proposed).catch(() => store.compareAndWrite(journal.revision, proposed));
      if (result.current) receive(result.current);
      setError(result.saved ? '' : 'The collection changed. Review the upload and try again.');
      return result.saved;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not change the file destination.');
      return false;
    } finally { saving.current = false; }
  }

  async function undo() {
    if (!undoNotice || !state.undo) return;
    const { collection, occurrences, ticklerHold, activated } = state.undo;
    const hold = activated ? holdRestoredTicklers(localDate(), activated, ticklerHold) : ticklerHold;
    if (await persist({ collection, occurrences, ticklerHold: hold, undo: null }, 'undo')) {
      followProjectAfterFileChange(page, collection);
      setError('');
    }
  }

  function count(file: ListPage): number {
    if (file === 'Next Actions') return actions.next.length;
    if (file === 'todo.txt') return actions.all.length;
    return file === 'Home' ? 0 : listRecords(records, file).length;
  }

  const desktopEditor = windowsDesktop && page.kind === 'editor';
  const editorOrigin = desktopEditor ? page.returnTo : undefined;
  const shownSearch = page.kind === 'search' ? page : editorOrigin?.kind === 'search' ? editorOrigin : undefined;
  const shownCalendar = page.kind === 'calendarShortcut' ? page : editorOrigin?.kind === 'calendarShortcut' ? editorOrigin : undefined;
  const desktopMove = windowsDesktop && page.kind === 'chooseMove';
  // The move steps carry the edited description until the move is saved.
  useUnsavedChanges((page.kind === 'chooseMove' || windowsDesktop && page.kind === 'moveToCalendar') &&
    page.draft !== undefined && page.draft !== page.item.record.description);
  const projectCalendarPane = page.kind === 'project'
    || ((page.kind === 'editor' || page.kind === 'chooseMove') && page.fromProject !== undefined);
  const desktopSettingsOpen = windowsDesktop && page.kind === 'settings';
  const desktopSetting = desktopSettingsOpen ? page.section ?? 'Storage' : undefined;
  const settingsOriginPage = desktopSettingsOrigin.current;
  const settingsBackLabel = desktopSettingsOpen &&
    settingsOriginPage.kind === 'list' && settingsOriginPage.name === 'Home' ? 'Back to Home' : 'Back';
  const desktopViewOrigin = windowsDesktop && page.kind === 'views' && page.editing ? page.origin : undefined;
  const desktopContext = page.kind === 'context' ? page : desktopViewOrigin?.kind === 'context' ? desktopViewOrigin : (desktopEditor || desktopMove) && page.returnTo?.kind === 'context' ? page.returnTo : undefined;
  const structuredReview = page.kind === 'checklist' && page.session ? { ...page, session: page.session } : undefined;
  const returningReview = page.kind === 'editor' && page.returnTo?.kind === 'checklist' && page.returnTo.session
    ? { ...page.returnTo, session: page.returnTo.session } : undefined;
  const calendarBack = shownCalendar?.back;
  const calendarReview = calendarBack?.kind === 'checklist' && calendarBack.session
    ? { ...calendarBack, session: calendarBack.session } : undefined;
  const stepList = page.kind === 'list' ? page.name : desktopEditor ? page.from : calendarBack?.kind === 'list' ? calendarBack.name : undefined;
  const listReview = stepList === reviewReturn.current?.name ? reviewReturn.current?.page : undefined;
  const stepReview = calendarReview ?? (page.kind === 'checklists' ? page.back : undefined) ?? listReview;
  const desktopReview = windowsDesktop && !narrowDesktop && !desktopReviewCollapsed
    ? structuredReview ?? returningReview ?? stepReview : undefined;
  const reviewOrigin = desktopReview && structuredReview ? structuredReview.back : undefined;
  const shownChecklists = page.kind === 'checklists' ? page : reviewOrigin?.kind === 'checklists' ? reviewOrigin : undefined;
  const currentList = page.kind === 'list' ? page.name : desktopViewOrigin?.kind === 'list' ? desktopViewOrigin.name : (desktopEditor && !shownSearch && !shownCalendar || desktopMove) && !desktopContext ? page.from
    : reviewOrigin?.kind === 'list' ? reviewOrigin.name : null;
  const horizons = useMemo(() => currentList === 'horizons.txt' ? horizonNodes(records, reviewProblems) : [], [currentList, records, reviewProblems]);
  const projectAreaRoute = page.kind === 'list' ? page.projectArea : undefined;
  const areaTarget = projectAreaRoute && projectCalendarIdentities.resolve(projectAreaRoute.id);
  const areaFocusKey = areaTarget?.record.status === 'open' && horizonLevel(areaTarget) === 2 ? recordKey(areaTarget) : undefined;
  const horizonRecords = useMemo(() => currentList === 'horizons.txt'
    ? new Map(records.map((row) => [recordKey(row), row])) : new Map<string, LocatedRecord>(), [currentList, records]);
  const fromReview = !!currentList && reviewReturn.current?.name === currentList;
  const dueReview = windowsDesktop && currentList === 'Home' && !reviewActive
    ? openWeeklyReviews(records).find((row) => {
      const review = weeklyReview(row);
      return review?.path === samplePath && review.date <= today;
    }) : undefined;
  // The Home card follows Next Actions: the scheduled review is offered only while the shared Core rules leave it available.
  const dueReviewBlock = dueReview ? actionAvailability.get(recordKey(dueReview))?.reason : undefined;
  const availableDueReview = dueReviewBlock ? undefined : dueReview;
  const homeReviewStatus = weeklyReviewStatus({ pending: !!reviewRequest, active: reviewActive, due: !!dueReview, blocked: dueReviewBlock });
  const subset = page.kind === 'list' ? page.subset : editorOrigin?.kind === 'list' ? editorOrigin.subset : undefined;
  const activeFilters = currentList && !subset ? listOptions[currentList] ?? {} : {};
  const activeView = page.kind === 'views' ? views.find(({ id }) => id === page.id) : undefined;
  const hasListFilters = Object.entries(activeFilters).some(([key, value]) => key !== 'sort' && value !== undefined);
  const listRows: Row[] = currentList === 'Next Actions' ? actions.next : currentList === 'todo.txt' ? actions.all
    : currentList && currentList !== 'Home' ? listRecords(records, currentList).map((row) => {
      if (currentList !== 'projects.txt') {
        return { ...row, reason: actions.issue(row),
          completionBlock: currentList === 'waitingfor.txt' ? actions.completionBlock(row) : undefined,
          verifiedSuccessor: currentList === 'done.txt' && verified.has(row.raw) };
      }
      const detail = projectCoverageFor(row, hasScheduledCalendarStep(row));
      const scheduled = formatProjectSchedule(detail.schedule);
      return { ...row, completionBlock: actions.completionBlock(row),
        needsAttention: detail.needsAttention,
        reason: detail.schedule?.kind !== 'calendar' && scheduled
          ? [scheduled, detail.reason].filter(Boolean).join(' · ')
          : detail.reason || scheduled || (detail.needsAttention ? 'Needs a next step' : undefined) };
    }) : [];
  const actionOverdue = (row: LocatedRecord) => {
    const due = dueDate(row);
    return !!due && due < today;
  };
  const followUpToday = (row: LocatedRecord) => dueDate(row) === today;
  const visibleRows = subset === 'overdue' ? listRows.filter(actionOverdue)
    : subset === 'follow-ups' ? listRows.filter(followUpToday) : listRows;
  const listResults = selectRows(visibleRows, activeFilters);
  const isProjectsList = currentList === 'projects.txt';
  const showUncoveredProjects = isProjectsList && uncoveredProjectsOnly;
  const uncoveredProjects = isProjectsList ? listResults.filter((row) => row.needsAttention) : [];
  const allActiveProjectsCovered = showUncoveredProjects && listRows.length > 0 && listRows.every((row) => !row.needsAttention);
  const projectCoverageMessage = allActiveProjectsCovered ? 'All active projects have a next step.' : '';
  const projectAvailabilityFilter = useRef<HTMLButtonElement>(null);
  const [filterSlot, setFilterSlot] = useState<HTMLElement | null>(null);
  const header = useRef<HTMLElement>(null);
  const shell = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [checklistsFooter, setChecklistsFooter] = useState<HTMLElement | null>(null);
  const [reviewFooter, setReviewFooter] = useState<HTMLElement | null>(null);
  const [editorFooter, setEditorFooter] = useState<HTMLElement | null>(null);
  const homeOrigin = useRef<{ list: ListPage; scrollTop: number } | null>(null);
  const wasHome = useRef(true);
  const settingsOrigin = useRef<number | null>(null);
  const queryReturn = useRef<{ page: QueryPage; key: string; top: number } | null>(null);
  const projectOrigin = useRef<QueryPage | ListScreen | null>(null);

  useLayoutEffect(() => {
    const workspace = shell.current;
    const viewport = window.visualViewport;
    if (!workspace || !viewport) return;

    const fitVisibleHeight = () => {
      if (viewport.scale === 1 && viewport.height < window.innerHeight) {
        workspace.style.setProperty('--workspace-height', `${viewport.height}px`);
      } else {
        workspace.style.removeProperty('--workspace-height');
      }
    };

    fitVisibleHeight();
    viewport.addEventListener('resize', fitVisibleHeight);
    return () => viewport.removeEventListener('resize', fitVisibleHeight);
  }, []);

  useLayoutEffect(() => {
    content.current?.scrollTo(0, 0);
    const savedPosition = listPosition.current;
    if (savedPosition && savedPosition.key === browseKey(page)) {
      listPosition.current = undefined;
      content.current?.scrollTo(0, savedPosition.top);
      if (savedPosition.trigger?.isConnected) savedPosition.trigger.focus({ preventScroll: true });
    }
    if (queryReturn.current?.page === page) {
      const { key, top } = queryReturn.current;
      queryReturn.current = null;
      content.current?.scrollTo(0, top);
      const result = shell.current?.querySelector<HTMLElement>(`[data-query-record="${CSS.escape(key)}"]`);
      if (result) {
        result.focus({ preventScroll: true });
        return;
      }
    }
    if ((page.kind === 'views' && !page.editing) || page.kind === 'closedRecord' || page.kind === 'context') {
      shell.current?.querySelector<HTMLElement>('.query-screen h1')?.focus();
    }
    if (page.kind === 'settings') {
      const heading = page.section && windowsDesktop ? '.desktop-settings-detail h2' : '#settings-heading';
      shell.current?.querySelector<HTMLElement>(heading)?.focus({ preventScroll: true });
    }
    if (page.kind === 'weeklyReview') shell.current?.querySelector<HTMLElement>('#weekly-review-heading')?.focus();
    if (page.kind === 'telegram') shell.current?.querySelector<HTMLElement>('#telegram-page-heading')?.focus();
    if (page.kind === 'help') shell.current?.querySelector<HTMLElement>('#help-heading')?.focus();
    if (page.kind === 'project') shell.current?.querySelector<HTMLElement>('.project-header h1')?.focus();
    if (page.kind === 'chooseMove') shell.current?.querySelector<HTMLElement>('#move-destination-heading')?.focus();
  }, [page]);

  useLayoutEffect(() => {
    if (!currentList) return;
    if (settingsOrigin.current !== null) {
      content.current?.scrollTo(0, settingsOrigin.current);
      settingsOrigin.current = null;
      header.current?.querySelector<HTMLButtonElement>('[data-open-settings]')?.focus({ preventScroll: true });
      return;
    }
    const areaHeading = areaFocusKey ? shell.current?.querySelector<HTMLElement>('[data-horizons-focus-heading]') : undefined;
    const heading = areaHeading ?? header.current?.querySelector('h1');
    if (currentList === 'Home') {
      if (wasHome.current) return;
      wasHome.current = true;
      const origin = homeOrigin.current;
      homeOrigin.current = null;
      const entry = origin && document.querySelector<HTMLButtonElement>(`[data-home-list="${CSS.escape(origin.list)}"]`);
      if (origin && entry) {
        content.current?.scrollTo(0, origin.scrollTop);
        entry.focus({ preventScroll: true });
      } else {
        heading?.focus();
      }
    } else {
      wasHome.current = false;
      heading?.focus();
    }
  }, [currentList, areaFocusKey]);

  // The pane can close without changing currentList. Restore the record after route-level focus handling.
  useLayoutEffect(() => {
    const origin = editorFocusReturn.current;
    if (!origin) return;
    editorFocusReturn.current = undefined;
    const trigger = origin.trigger?.isConnected ? origin.trigger
      : origin.calendarKey ? document.querySelector<HTMLElement>(`[data-calendar-drag-source="${CSS.escape(origin.calendarKey)}"]`)
      : origin.key ? shell.current?.querySelector<HTMLButtonElement>(
        `[data-desktop-record="${CSS.escape(origin.key)}"], [data-query-record="${CSS.escape(origin.key)}"]`,
      ) : null;
    if (trigger) trigger.focus({ preventScroll: true });
    else if (document.activeElement === document.body) header.current?.querySelector('h1')?.focus();
  }, [page]);

  useLayoutEffect(() => {
    const pending = completionFocus.current;
    if (!pending || collectionFiles.some((file) => journal.snapshot.collection[file] !== pending.collection[file])) return;
    completionFocus.current = undefined;
    if (document.activeElement !== document.body && document.activeElement !== pending.trigger) return;
    const buttons = pending.list.isConnected
      ? [...pending.list.querySelectorAll<HTMLButtonElement>('.completion-button:not(:disabled)')]
        .filter((button) => button.closest('ul.records') === pending.list) : [];
    const byKey = new Map(buttons.map((button) => [button.dataset.completionRecord, button]));
    const next = pending.next.map((key) => byKey.get(key)).find(Boolean);
    (next ?? header.current?.querySelector('h1') ?? shell.current?.querySelector('h1'))?.focus();
  }, [journal.revision, page]);

  function openHomeList(name: ListPage) {
    if (name === 'done.txt') setArchiveLimit(archiveBatchSize);
    homeOrigin.current = { list: name, scrollTop: content.current?.scrollTop ?? 0 };
    navigate(list(name));
  }

  const matchingProjects = page.kind === 'project'
    ? records.filter((row) => row.file === 'projects.txt' && row.raw === page.raw && row.record.status === 'open')
    : [];
  const project = matchingProjects.length === 1 ? matchingProjects[0] : undefined;
  const projectMail = project && androidMailReference(project.record.description);
  const projectArea = project && horizonLinks(records, project).area;
  const areaId = projectArea?.record.status === 'open' ? metadataValues(projectArea, 'id')[0] : undefined;
  const detail = project ? projectCoverageFor(project, hasScheduledCalendarStep(project)) : undefined;
  const openWaiting = project && detail?.tag ? () => navigate({
    kind: 'editor', from: 'projects.txt', fromProject: project.raw, destination: 'waitingfor.txt', initialProject: detail.tag,
  }) : undefined;
  const linkedProjectEvents = projectCalendar.rows(project && projectCalendarId(project));
  const projectCompletionBlock = project && actions.completionBlock(project);
  const projectFiles = windowsDesktop && project && detail ? [project, ...detail.available, ...detail.blocked, ...detail.waiting]
    .map((row) => ({ row, paths: metadataValues(row, 'file') })).filter(({ paths }) => paths.length > 0) : [];

  function projectActionList(project: LocatedRecord, rows: readonly Row[]) {
    return <ul className="records">
      {rows.map((row) => <RecordRow key={recordKey(row)} row={row} today={today} compact project={project.record.projects[0]} showFiles={!windowsDesktop}
        edit={(item) => edit(item, 'projects.txt', project.raw)}
        move={(item) => move(item, 'projects.txt', project.raw)}
        addSubtask={(item) => addSubtask(item, 'projects.txt', project.raw)}
        lifecycle={(item, action) => lifecycle(item, action, 'projects.txt', project.raw)} />)}
    </ul>;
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
    let projectId: string | undefined;
    let projectRaw = row.raw;
    const saved = await persist((current) => {
      const active = current.webdav?.account;
      if (active?.endpoint !== account.endpoint || active.username !== account.username) {
        throw new Error('The active collection changed. Open the project again.');
      }
      const currentRecords = readRecords(current.snapshot.collection);
      const currentRow = locateSelection(currentRecords, row);
      if (!currentRow || currentRow.file !== 'projects.txt' || currentRow.record.status !== 'open') {
        throw new Error('The project changed. Open it again before linking events.');
      }
      const identities = indexIdentities(currentRecords);
      if (identities.issue(currentRow)) throw new Error('Resolve the project ID before linking events.');
      const [existingId] = metadataValues(currentRow, 'id');
      if (existingId) {
        projectId = existingId;
        return current.snapshot;
      }
      projectId = newRecordId(identities.isReserved, 'projects.txt');
      const raw = `${currentRow.raw.trimEnd()} id:${projectId}`;
      const collection = saveRecord(current.snapshot.collection, { destination: 'projects.txt', source: currentRow, raw });
      projectRaw = indexIdentities(readRecords(collection)).resolve(projectId)?.raw ?? raw;
      return { ...current.snapshot, collection, undo: null };
    }, 'edit');
    if (!saved || !projectId) throw new Error('The project could not be saved for calendar links.');
    if (openProject && projectRaw !== row.raw) navigate({ kind: 'project', raw: projectRaw });
    return projectId;
  }

  async function linkProjectEvents(row: LocatedRecord, eventIds: readonly string[]) {
    const projectId = await ensureProjectLinkId(row, true);
    await projectCalendar.add(projectId, eventIds);
  }

  function edit(item: LocatedRecord, from: ListPage, fromProject?: string, returnTo?: EditorOrigin) {
    if (inTransfer(item)) { setError(transferLock); return; }
    if (item.file !== 'done.txt') {
      const desktopTrigger = windowsDesktop && document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined;
      navigate({ kind: 'editor', from, item, destination: item.file, fromProject, returnTo, desktopTrigger });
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

  function move(item: LocatedRecord, from: ListPage, fromProject?: string, returnTo?: ContextPage) {
    if (inTransfer(item)) { setError(transferLock); return; }
    const pressed = windowsDesktop && document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined;
    // An item of the row's menu disappears with it, so focus returns to the three dots.
    const desktopTrigger = pressed?.closest('.row-menu')?.querySelector('summary') ?? pressed;
    navigate({ kind: 'chooseMove', from, item, fromProject, desktopTrigger, returnTo });
  }

  function renderHorizonRecords(keys: readonly string[]) {
    return <ul className="records">{keys.flatMap((key) => {
      const row = actionAvailability.get(key) ?? horizonRecords.get(key);
      if (!row) return [];
      return <RecordRow key={key} row={row} today={today} compact={row.file === 'todo.txt'}
        edit={(item) => {
          if (item.file === 'projects.txt') {
            projectOrigin.current = list('horizons.txt');
            navigate({ kind: 'project', raw: item.raw });
          } else edit(item, 'horizons.txt');
        }}
        move={(item) => move(item, 'horizons.txt')}
        addSubtask={(item) => addSubtask(item, 'horizons.txt')}
        lifecycle={(item, action) => lifecycle(item, action, 'horizons.txt')} />;
    })}</ul>;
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

  function startRecordDrag(event: PointerEvent) {
    suppressDragClick.current = false;
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return;
    const control = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-desktop-record]') : null;
    const row = control && records.find((item) => recordKey(item) === control.dataset.desktopRecord);
    const frame = control?.closest<HTMLElement>('.desktop-frame');
    if (!control || !frame || !row || row.record.status !== 'open' || inTransfer(row)) return;
    control.setPointerCapture(event.pointerId);
    dragged.current = { item: row, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false, frame };
  }

  function trackRecordDrag(event: PointerEvent) {
    const drag = dragged.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (!drag.active && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    drag.active = true;
    drag.frame.dataset.recordDragging = '';
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const group = hit?.closest<HTMLDetailsElement>('[data-record-drop-group]');
    if (group && drag.frame.contains(group) && !group.open) { group.open = true; drag.opened = group; }
    const target = hit?.closest<HTMLElement>('[data-record-drop-list], [data-record-drop-date]');
    const destination = target?.dataset.recordDropList as EditableFile | undefined;
    const allowed = target && drag.frame.contains(target) && (!destination ||
      (drag.item.file !== destination && canMoveRecordTo(drag.item.file, destination))) ? target : undefined;
    if (allowed === drag.target) return;
    drag.target?.removeAttribute('data-record-drop-over');
    allowed?.setAttribute('data-record-drop-over', '');
    drag.target = allowed;
  }

  function endRecordDrag(event: PointerEvent, commitDrop = false) {
    const drag = dragged.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (commitDrop && drag.active) trackRecordDrag(event);
    dragged.current = undefined;
    drag.frame.removeAttribute('data-record-dragging');
    drag.target?.removeAttribute('data-record-drop-over');
    if (drag.opened) drag.opened.open = false;
    if (!drag.active) return;
    suppressDragClick.current = true;
    if (!commitDrop || !drag.target || inTransfer(drag.item)) return;
    const { recordDropList, recordDropDate, recordDropStart, recordDropQuarters, recordDropSlot } = drag.target.dataset;
    if (recordDropDate) {
      const quarter = Math.max(0, Math.min(Number(recordDropQuarters) - 1,
        Math.floor((event.clientY - drag.target.getBoundingClientRect().top) / Number(recordDropSlot))));
      const minute = Number(recordDropStart) + quarter * 15;
      const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      dropOnCalendar(drag.item, recordDropDate, time);
    } else if (recordDropList) {
      const item = drag.item;
      const destination = recordDropList as EditableFile;
      try {
        const collection = saveRecord(state.collection, { source: item, destination, raw: item.raw });
        void commit(collection, `Moved to ${listNames[destination]}`, page);
      } catch (failure) {
        navigate({ kind: 'editor', item, destination, from: currentList ?? item.file,
          focusField: failure instanceof FieldError ? failure.field : undefined });
      }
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

  function calendarMoveDraft(transfer: Extract<Page, { kind: 'moveToCalendar' }>) {
    const day = transfer.date ?? today;
    const draft = eventDraftForRecord(transfer.item, day, calendarState?.account?.defaultCalendar ?? '');
    if (transfer.time) {
      const [hour, minute] = transfer.time.split(':').map(Number);
      const end = hour * 60 + minute + 45;
      const endHour = Math.floor(end / 60) % 24;
      const endMinute = end % 60;
      draft.date = day;
      draft.endDate = end >= 24 * 60 ? offsetDays(day, 1) : day;
      draft.start = transfer.time;
      draft.end = `${String(endHour).padStart(2, '0')}:${String(endMinute).padStart(2, '0')}`;
    }
    return { ...draft, title: transfer.draft ?? transfer.item.record.description };
  }

  function addSubtask(parent: LocatedRecord, from: ListPage, fromProject?: string, returnTo?: ContextPage) {
    if (inTransfer(parent)) { setError(transferLock); return; }
    navigate({ kind: 'editor', from, destination: 'todo.txt', parent, fromProject, returnTo });
  }

  function applyClose(
    item: LocatedRecord, outcome: 'completed' | 'cancelled', from: ListPage, fromProject?: string,
    descendants?: DescendantChoice, cancelExclusive?: boolean, recurrence?: RecurrenceSelection,
    shown?: readonly DescendantRecurrenceRequest[], picked?: DescendantRecurrenceSelection[], returnTo?: EditorOrigin,
    completionTrigger?: HTMLElement | null,
  ) {
    try {
      let descendantRecurrence: Record<number, RecurrenceSelection> | undefined;
      if (shown && descendants === 'complete') {
        // Choices apply only if the subtasks are the same ones the dialog showed.
        const latest = closureImpact(state.collection, item, localDate(), availability).descendantRecurrence ?? [];
        const same = latest.length === shown.length && latest.every((child) =>
          shown.some((seen) => seen.line === child.line && seen.raw === child.raw));
        if (!same) throw new Error('The subtasks changed. Review the completion choices again.');
        descendantRecurrence = {};
        for (const child of latest.filter((entry) => entry.recurrenceChoices)) {
          const choice = picked?.find((entry) => entry.line === child.line && entry.raw === child.raw);
          if (!choice) throw new Error('Choose how each repeating subtask continues.');
          descendantRecurrence[child.line] = choice.recurrence;
        }
      }
      const archiveCompleted = archiveOnCompletion();
      const { collection, proof } = closeRecordChange(state.collection, item, { ...availability, outcome, date: localDate(), descendants,
        cancelExclusive, recurrence, descendantRecurrence, archiveCompleted });
      const message = proof ? 'Completed · next occurrence created'
        : outcome === 'cancelled' ? 'Cancelled and archived' : archiveCompleted ? 'Completed and archived' : 'Completed';
      let focus: typeof completionFocus.current;
      if (outcome === 'completed') {
        completionHaptic();
        const active = document.activeElement;
        const trigger = completionTrigger ?? active;
        if (active?.matches(':focus-visible') && trigger instanceof HTMLButtonElement && trigger.matches('.completion-button')) {
          const list = trigger.closest('ul.records');
          if (list) {
            const buttons = [...list.querySelectorAll<HTMLButtonElement>('.completion-button:not(:disabled)')]
              .filter((button) => button.closest('ul.records') === list);
            // File and line keys shift when a record is removed. Match surviving lines in file order.
            const identity = (row: LocatedRecord) => `${row.file}:${row.raw}`;
            const savedKeys = new Map<string, string[]>();
            for (const row of readRecords(collection).reverse()) {
              const key = identity(row);
              const matches = savedKeys.get(key) ?? [];
              matches.push(recordKey(row));
              savedKeys.set(key, matches);
            }
            const survivors = new Map<string, string>();
            for (const row of allRecords) {
              const key = recordKey(row);
              if (key === trigger.dataset.completionRecord) continue;
              const savedKey = savedKeys.get(identity(row))?.pop();
              if (savedKey !== undefined) survivors.set(key, savedKey);
            }
            completionFocus.current = focus = {
              trigger, collection, list,
              next: buttons.slice(buttons.indexOf(trigger) + 1).flatMap((button) => {
                const key = survivors.get(button.dataset.completionRecord!);
                return key === undefined ? [] : [key];
              }),
            };
          }
        }
      }
      void commit(collection, message, browse(from, item.file === 'projects.txt' ? undefined : fromProject, returnTo), proof)
        .then((saved) => {
          if (!saved && completionFocus.current === focus) completionFocus.current = undefined;
        });
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function applyDelete(item: LocatedRecord, from: ListPage, fromProject?: string, deletions?: AttachmentDeletion[], returnTo?: EditorOrigin) {
    try {
      return commit(deleteRecord(state.collection, item, true), item.file === 'projects.txt' ? 'Project deleted' : 'Item deleted',
        browse(from, item.file === 'projects.txt' ? undefined : fromProject, returnTo), undefined, undefined, undefined, deletions);
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  async function checkCaptureFile(current: JournalDocument, item: LocatedRecord, path: string) {
    const candidate = taskAttachments(current.snapshot.collection, item, attachmentRoot).find((file) => file.path === path);
    if (!candidate || !attachments || !current.webdav) throw new Error('The capture has changed. Open it again and try deleting it.');
    if (candidate.shared) return candidate;
    const waiting = waitingUpload(current, path);
    const matching = current.uploads?.filter((upload) => attachmentPath(upload.path)?.toLowerCase() === path.toLowerCase()) ?? [];
    if (waiting && matching.length === 1) return { ...candidate, version: waitingFile, waitingId: waiting.id };
    if (matching.length) {
      throw new Error('Wait for the file to finish uploading before deleting the capture.');
    }
    const version = await attachments.attachmentVersion(path);
    if (version === null) return candidate;
    if (!isStrongEtag(version)) throw new Error('PlainDo could not verify the file version.');
    return { ...candidate, version };
  }

  async function confirmCaptureDelete(active: NonNullable<typeof recordDialog>, request: Extract<DestructiveRequest, { kind: 'delete' }>) {
    const path = request.capturePath;
    const reviewed = request.attachments?.[0];
    if (!path || !reviewed || reviewed.unchecked || request.captureBusy) return;
    setRecordDialog({ ...active, request: { ...request, captureBusy: true } });
    const { item, from, fromProject, returnTo } = active;
    const changed = 'The capture or file changed. Review it and try again.';
    const verify = (current: JournalDocument) => {
      const uploads = current.uploads?.filter((upload) => attachmentPath(upload.path)?.toLowerCase() === path.toLowerCase()) ?? [];
      if (!active.captureBase || !sameCollectionSnapshot(active.captureBase, current) ||
          current.calendarTransfers?.some(({ record }) => transferKey(record) === transferKey(item)) ||
          !reviewed.shared && (reviewed.waitingId
            ? uploads.length !== 1 || waitingUpload(current, path)?.id !== reviewed.waitingId
            : uploads.length !== 0)) throw new Error(changed);
    };
    try {
      const current = await store.read();
      if (!current) throw new Error(changed);
      verify(current);
      const file = await checkCaptureFile(current, item, path);
      if (file.shared !== reviewed.shared || ('version' in file ? file.version : undefined) !== reviewed.version ||
          ('waitingId' in file ? file.waitingId : undefined) !== reviewed.waitingId) throw new Error(changed);
      const collection = deleteRecord(current.snapshot.collection, item, true);
      const jobs = reviewed.version ? [{ path, version: reviewed.version, ready: false }] : undefined;
      const saved = await commit(collection, 'Item deleted', browse(from, fromProject, returnTo), undefined, undefined, undefined, jobs, verify);
      setRecordDialog(undefined);
      if (saved) { active.afterDelete?.(); setError(''); }
    } catch (failure) {
      setRecordDialog(undefined);
      setError(failure instanceof Error ? failure.message : changed);
    }
  }

  function lifecycle(item: LocatedRecord, action: LifecycleAction, from: ListPage, fromProject?: string, returnTo?: EditorOrigin, afterDelete?: () => void) {
    if (inTransfer(item)) { setError(transferLock); return; }
    function confirmRecord(request: NonNullable<typeof recordDialog>['request']) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const menu = active?.closest('details');
      if (menu) menu.open = false;
      setError('');
      const sheetTrigger = active?.closest('.record-action-sheet')?.parentElement?.querySelector<HTMLElement>('.record-action-trigger');
      const captureBase = request.kind === 'delete' && request.capturePath ? journal : undefined;
      setRecordDialog({ item, from, fromProject, returnTo, request, captureBase, afterDelete, trigger: sheetTrigger ?? menu?.querySelector('summary') ?? active });
    }
    try {
      if (typeof action === 'object') {
        void commit(keepDateValue(state.collection, item, action.keep, action.index),
          action.keep === 't' ? 'Start date kept' : 'Due date kept', browse(from, fromProject, returnTo));
      } else if (action === 'skipReview') {
        void commit(skipWeeklyReview(state.collection, item, localDate()), 'Weekly Review rescheduled', browse(from, fromProject, returnTo));
      } else if (action === 'unlinkParent') {
        void commit(removeParentLink(state.collection, item), 'Parent link removed', browse(from, fromProject, returnTo));
      } else if (action === 'unlinkMissing') {
        if (unconfirmedList) throw new Error(`Sync ${unconfirmedList} before removing an unconfirmed prerequisite.`);
        void commit(removeMissingPrerequisites(state.collection, item), 'Dependency removed', browse(from, fromProject, returnTo));
      } else if (action === 'restore') {
        const destination = archiveOrigin(item);
        if (!destination) throw new Error('This archive entry has no valid original list.');
        const proof = verified.get(item.raw);
        const duplicate = canRestoreAsDuplicate(item) && !proof;
        const collection = restoreRecord(state.collection, item, duplicate ? { duplicateOn: localDate() } : { proof });
        const destinationName = listTitle(destination);
        const message = duplicate ? `Added as a new action to ${destinationName}` : `Restored to ${destinationName}`;
        void commit(collection, message, list('done.txt'));
      } else if (action === 'delete' || action === 'deleteCapture' || action === 'cancel') {
        const capturePath = action === 'deleteCapture' ? capturedMediaPath(item) : undefined;
        const request: DestructiveRequest = action !== 'cancel'
          ? { kind: 'delete', ...deletionImpact(state.collection, item), capturePath }
          : { kind: 'cancel', ...closureImpact(state.collection, item) };
        confirmRecord(request);
        if (request.kind === 'delete' && capturePath) {
          void checkCaptureFile(journal, item, capturePath).catch(() => ({ path: capturePath, shared: false, unchecked: true }))
            .then((file) => setRecordDialog((active) => active?.request === request
              ? { ...active, request: { ...request, attachments: [file] } } : active));
        } else if (request.kind === 'delete' && item.file !== 'projects.txt' && attachments && journal.webdav) {
          const candidates = taskAttachments(state.collection, item, attachmentRoot);
          if (candidates.length) {
            void Promise.all(candidates.map(async (candidate) => {
              if (candidate.shared) return candidate;
              if (waitingUpload(journal, candidate.path)) return { ...candidate, version: waitingFile };
              try { return { ...candidate, version: await attachments.attachmentVersion(candidate.path) ?? undefined }; }
              catch { return { ...candidate, unchecked: true }; }
            })).then((files) => setRecordDialog((active) => active?.request === request
              ? { ...active, request: { ...request, attachments: files } } : active));
          }
        }
      } else {
        const reason = actions.completionBlock(item);
        if (reason) throw new Error(reason);
        const impact = closureImpact(state.collection, item, today, availability);
        if (!impact.descendants && item.file !== 'projects.txt' && !impact.recurrenceWarning && !impact.recurrenceChoices) {
          applyClose(item, 'completed', from, fromProject, undefined, undefined, undefined, undefined, undefined, returnTo);
        } else {
          confirmRecord({ kind: 'complete', ...impact });
        }
      }
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function archiveLegacy(item: LocatedRecord) {
    try {
      void commit(archiveClosedRecord(state.collection, item), 'Closed item archived', page.kind === 'list' ? page : list('done.txt'));
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function reopenClosed(item: LocatedRecord, proof: OccurrenceProof | undefined, duplicate: boolean) {
    try {
      const collection = reopenClosedRecord(state.collection, item, duplicate ? { duplicateOn: localDate() } : { proof });
      void commit(collection, duplicate ? 'Added as a new action' : 'Reopened', page.kind === 'list' ? page : list(item.file));
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function archiveList(source: CollectionFile, from: ListPage) {
    try {
      const { collection, count } = archiveClosedList(state.collection, source);
      if (count) void commit(collection, `Archived ${count} ${count === 1 ? 'item' : 'items'}`, list(from)).then((saved) => {
        if (saved) requestAnimationFrame(() => content.current?.querySelector('h1')?.focus({ preventScroll: true }));
      });
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  // Desktop completes actions from Next Actions, so their closed copies stay within reach there.
  const closedSource = currentList === 'Next Actions' ? windowsDesktop ? 'todo.txt' : undefined
    : currentList && currentList !== 'Home' && currentList !== 'done.txt' ? currentList : undefined;
  const closedRows = closedSource && !subset && !showUncoveredProjects
    ? selectViewRows(records.filter((row) => row.file === closedSource && row.record.status !== 'open'), activeFilters, today)
    : [];

  const settingsButton = currentList && (
    <button type="button" className={`text-button header-settings${newVersion ? ' new-version-dot' : ''}`}
      aria-label={newVersion ? 'Settings, new version available' : 'Settings'} data-open-settings onClick={() => {
      settingsOrigin.current = content.current?.scrollTop ?? 0;
      navigate({ kind: 'settings', from: currentList });
    }}>
      <Settings aria-hidden size={20} />
    </button>
  );

  const contextRows = desktopContext ? actions.next.filter(({ record }) => record.contexts.includes(desktopContext.name)) : [];
  const selectedContextFilters = desktopContext ? contextFilters[desktopContext.name] ?? {} : {};
  const contextMatches = selectRows(contextRows, selectedContextFilters);
  const homeProjectCount = windowsDesktop && currentList === 'Home' ? listRecords(records, 'projects.txt')
    .filter((row) => projectCoverageFor(row, hasScheduledCalendarStep(row)).needsAttention).length : 0;
  const homeOverdueCount = windowsDesktop && currentList === 'Home' ? actions.next.filter(actionOverdue).length : 0;
  const homeFollowUpCount = windowsDesktop && currentList === 'Home' ? listRecords(records, 'waitingfor.txt').filter(followUpToday).length : 0;

  const scheduledProjects = [...projectCalendar.scheduled].sort().join('\n');
  const overview = useMemo(() => reminders ? Array.from({ length: overviewDays }, (_, index) => overviewCounts({
    collection: state.collection, ticklerHold: state.ticklerHold, views: journal.views?.items ?? [], availability, scheduled: hasScheduledCalendarStep, reviewActive,
  }, offsetDays(today, index))) : undefined,
  [reminders, state.collection, state.ticklerHold, journal.views, availability, scheduledProjects, reviewActive, today]);

  const editingItem = page.kind === 'editor' ? page.item : undefined;
  const editableOriginal = page.kind === 'editor' && editingItem?.record.status === 'open' &&
    editingItem.file === page.destination && !page.shared && !page.calendarTransfer && !inTransfer(editingItem)
    ? editingItem : undefined;
  const observedProjectIds = activeObservation?.observed?.links.map(({ project }) => project) ?? [];
  const calendarProjects = resolveTransferProjectIds(records, observedProjectIds);
  const editorProblems = editingItem && records.some((row) => row.file === editingItem.file && row.line === editingItem.line && row.raw === editingItem.raw)
    ? reviewProblems.get(recordKey(editingItem)) : undefined;
  const editorForm = page.kind === 'editor' && (
        <RecordEditor
          formId="record-editor"
          destination={page.destination}
          item={page.item}
          draft={page.draft}
          seedRaw={page.shared?.raw}
          startInPlainText={page.startInPlainText}
          problems={editorProblems}
          initialUploads={page.shared?.uploads}
          calendarTransfer={!!page.calendarTransfer}
          calendarCopy={page.calendarTransfer?.copy}
          calendarOccurrenceDate={page.calendarTransfer?.event.recurring ? page.calendarTransfer.event.date : undefined}
          calendarDueDate={page.destination === 'ticklers.txt' ? undefined : page.calendarTransfer?.event.lastDate}
          calendarFieldLoss={page.calendarTransfer && eventListFieldLoss(page.calendarTransfer.event, page.calendarTransfer.copy)}
          calendarProjects={calendarProjects}
          calendarProjectsChecking={checkingTransferProjects}
          calendarProjectsError={activeObservation?.error}
          retryCalendarProjects={() => {
            setProjectObservation(undefined);
            setRetryProjectObservation((value) => value + 1);
          }}
          today={today}
          records={records}
          savedContexts={savedContexts}
          initialProject={page.initialProject}
          initialContext={page.initialContext}
          focusField={page.focusField}
          listMoveAvailable={!!editableOriginal && editableFiles.some((file) => file !== editableOriginal.file && canMoveRecordTo(editableOriginal.file, file))}
          moveItem={editableOriginal && ((description, toCalendar) => {
            const item = editableOriginal;
            if (toCalendar) {
              try {
                transferableRecord(state.collection, item, true);
                navigate({ kind: 'moveToCalendar', from: page.from, fromProject: page.fromProject, item, draft: description, returnTo: page.returnTo });
              } catch (failure) { if (failure instanceof Error) setError(failure.message); }
            } else navigate({ kind: 'chooseMove', from: page.from, fromProject: page.fromProject, item, draft: description,
              desktopTrigger: page.desktopTrigger, returnTo: page.returnTo });
          })}
          desktopCalendarWritable={windowsDesktop && canMoveToCalendar}
          openDetails={page.openDetails}
          destinationOptions={page.calendarTransfer
            ? page.calendarTransfer.copy ? transferListDestinations : calendarMoveListDestinations : undefined}
          changeDestination={page.chooseDestination || windowsDesktop && page.calendarTransfer
            ? (destination) => setPage({ ...page, destination }) : undefined}
          parent={page.parent}
          subtasks={page.item ? actions.childrenOf.get(recordKey(page.item)) : undefined}
          canGoBack={() => !saving.current}
          actionsTarget={editorFooter}
          submitLabel={page.calendarTransfer ? page.calendarTransfer.copy ? 'Copy to list' : 'Move' : page.item && page.item.file !== page.destination ? 'Move' : 'Save'}
          submitDisabled={cannotSaveTransfer}
          onDelete={editableOriginal && ((afterDelete) => lifecycle(editableOriginal, attachments && journal.webdav && capturedMediaPath(editableOriginal) ? 'deleteCapture' : 'delete',
            page.from, page.fromProject, page.returnTo, afterDelete))}
          onCancel={(description) => backFromEditor(page, description)}
          onError={setError}
          onSave={(raw, remove, links, staged, newProjects, confirmedCalendarFields) =>
            applyEditor(page, raw, remove, links, staged, newProjects, confirmedCalendarFields)}
        />
  );

  function closeSettings(settings: Extract<Page, { kind: 'settings' }>) {
    if (windowsDesktop) {
      const top = desktopSettingsScrollTop.current;
      navigate(desktopSettingsOrigin.current);
      requestAnimationFrame(() => {
        content.current?.scrollTo(0, top);
        desktopSettingsTrigger.current?.focus({ preventScroll: true });
      });
    } else navigate(list(settings.from));
  }

  function openDesktopSettings(section?: DesktopSetting) {
    if (page.kind === 'settings') { navigate({ ...page, section }); return; }
    desktopSettingsOrigin.current = page;
    desktopSettingsScrollTop.current = content.current?.scrollTop ?? 0;
    desktopSettingsTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    navigate({ kind: 'settings', from: currentList ?? 'Home', section });
  }

  function openInboxCalendarSettings() {
    if (windowsDesktop) { openDesktopSettings('Calendar'); return; }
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

  const checklistPage = desktopReview ?? (page.kind === 'checklist' ? page : undefined);
  const checklistReview = desktopReview ?? structuredReview;
  const checklistBody = checklistPage && checklists && <ChecklistScreen key={checklistPage.session?.run ?? checklistPage.path} files={checklists} path={checklistPage.path} footer={desktopReview ? reviewFooter : checklistsFooter} desktopPanel={!!desktopReview}
        review={checklistPage.review} initialNotice={checklistPage.notice} backLabel={desktopReview ? 'Close' : checklistPage.back.kind === 'checklists' ? 'Checklists' : 'Back'}
        onBack={() => {
          if (changingReview.current) return;
          if (desktopReview && page.kind !== 'checklist') setDesktopReviewCollapsed(true);
          else navigate(checklistPage.back);
        }}
        structured={checklistReview && {
          session: checklistReview.session, busy: reviewBusy, finish: () => void finishReview(checklistReview),
          openStep: (destination, step) => leaveForm(() => void openReviewStep(checklistReview, destination, step)),
          onProgress: windowsDesktop ? setReviewProgress : undefined,
          restorePosition: (screen) => {
            const position = reviewPosition.current;
            if (position?.run !== checklistReview.session.run) return;
            const step = Array.from(screen.querySelectorAll<HTMLButtonElement>('[data-review-step]'))
              .find((button) => button.dataset.reviewStep === position.step.text &&
                Number(button.dataset.reviewOccurrence) === position.step.occurrence);
            if (!desktopReview && position.top !== undefined) content.current?.scrollTo(0, position.top);
            step?.focus({ preventScroll: true });
            step?.scrollIntoView({ block: 'nearest' });
          },
        }} />;

  const referenceViews = windowsDesktop && currentList === 'reference.txt' && attachments && <>
    <button type="button" className="desktop-filter-button" aria-pressed={!referenceFiles} onClick={() => setReferenceFiles(false)}>Records</button>
    <button type="button" className="desktop-filter-button" aria-pressed={referenceFiles} onClick={() => setReferenceFiles(true)}>Files</button>
  </>;
  const mobileFilterPanel = !windowsDesktop && !subset && currentList && currentList !== 'Home' && (
    <FilterPanel icon active={hasListFilters || showUncoveredProjects} resultCount={showUncoveredProjects ? uncoveredProjects.length : listResults.length}
      summary={currentList === 'Next Actions' || currentList === 'todo.txt' ? { filters: activeFilters, totalCount: listRows.length,
        onChange: (next) => updateListOptions(currentList, next) } : undefined} actions={<>
      <button type="button" className="text-button" onClick={() => {
        if (isProjectsList) setUncoveredProjectsOnly(false);
        updateListOptions(currentList, { sort: activeFilters.sort });
      }}>Clear filters</button>
      <button type="button" className="text-button" onClick={() => navigate({ kind: 'views', editing: true, origin: list(currentList),
        filters: { ...activeFilters, sources: [currentList === 'Next Actions' ? 'todo.txt' : currentList],
          availableOnly: currentList === 'Next Actions' || undefined } })}>Save as view</button>
    </>}>
      {isProjectsList && <label className="project-availability-filter">
        <input type="checkbox" checked={uncoveredProjectsOnly} onChange={(event) => setUncoveredProjectsOnly(event.currentTarget.checked)} />
        Needs a next step ({uncoveredProjects.length})
      </label>}
      <FilterFields records={listRows} filters={activeFilters}
        energy={currentList === 'Next Actions' || currentList === 'todo.txt'} archive={currentList === 'done.txt'}
        onChange={(next) => updateListOptions(currentList, next)} />
    </FilterPanel>
  );
  const dialogRequest = recordDialog?.request;
  const workspace = (calendarEmptyToday = false) => (
    <main className="shell workspace" ref={shell} inert={desktopEditor || undefined}
      onContextMenu={windowsDesktop ? (event) => openRowMenu(event, closeRowMenus) : undefined}
      onPointerDown={windowsDesktop ? startRecordDrag : undefined} onPointerMove={windowsDesktop ? trackRecordDrag : undefined}
      onPointerUp={windowsDesktop ? (event) => endRecordDrag(event, true) : undefined}
      onPointerCancel={windowsDesktop ? (event) => endRecordDrag(event) : undefined}
      onLostPointerCapture={windowsDesktop ? (event) => endRecordDrag(event) : undefined}
      onClickCapture={windowsDesktop ? (event) => {
        if (suppressDragClick.current && event.detail) { event.preventDefault(); event.stopPropagation(); suppressDragClick.current = false; }
      } : undefined}>
      <div className={desktopSettingsOpen ? 'page-content desktop-settings-section' : 'page-content'} ref={content}>
      <p className="projects-coverage-announcement" role="status">{projectCoverageMessage}</p>
      {currentList && (
        <header className={`page-header${windowsDesktop ? ' desktop-list-header' : ''}`} ref={header}>
          {currentList !== 'Home' && !windowsDesktop ? <div className="list-bar">
            <button type="button" className="text-button" data-android-back={projectAreaRoute ? true : undefined}
              aria-label={projectAreaRoute ? 'Back to project' : fromReview ? 'Back to Weekly Review' : 'Back to Home'}
              onClick={() => page.kind === 'list' && leaveList(page, 'Home')}><ArrowLeft aria-hidden size={20} /></button>
            <h1 tabIndex={-1}>{subset === 'overdue' ? 'Overdue next actions' : subset === 'follow-ups' ? 'Follow-ups today' : listTitle(currentList)}</h1>
            {!syncPanel && <span className="preview-label">Test collection</span>}
            <button type="button" className="text-button" aria-label="Search"
              onClick={() => navigate({ kind: 'search', from: projectAreaRoute && page.kind === 'list' ? page : list(currentList) })}>
              <Search aria-hidden size={20} /></button>
            {mobileFilterPanel}
          </div> : <>
          {currentList !== 'Home' && (
            <div className="title-row desktop-list-back">
              <BackButton data-android-back={projectAreaRoute ? true : undefined}
                onClick={() => page.kind === 'list' && (projectAreaRoute ? leaveList(page, 'Home') : navigate(list('Home')))}>
                {projectAreaRoute ? 'Back to project' : 'Back to Home'}
              </BackButton>
            </div>
          )}
          <div className="title-row desktop-list-title">
            {currentList === 'Home' && !windowsDesktop ? <BrandHeading tabIndex={-1} /> : <h1 tabIndex={-1}>{subset === 'overdue' ? 'Overdue next actions' : subset === 'follow-ups' ? 'Follow-ups today' : currentList === 'Home' ? 'Home' : listTitle(currentList)}</h1>}
            {calendarEmptyToday && <p className="desktop-calendar-empty-status"><CalendarDays aria-hidden size="1em" /> No events today</p>}
            {!syncPanel && <span className="preview-label">Test collection</span>}
            <div className="desktop-list-tools">
            {windowsDesktop && <span className="desktop-filter-slot" ref={setFilterSlot} />}
            <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: windowsDesktop && page.kind === 'list' ? page : list(currentList) })}>
              <Search aria-hidden size={18} /> Search
            </button>
            {windowsDesktop && <button type="button" className="primary desktop-new-item" {...voice.newItem(() => navigate({
              kind: 'editor', from: currentList, destination: captureStart(currentList), chooseDestination: true,
              returnTo: page.kind === 'list' ? page : undefined,
            }))}>
              New Item
            </button>}
            {windowsDesktop && voice.control}
            {!windowsDesktop && settingsButton}
            </div>
          </div>
          </>}
        </header>
      )}
      {error && page.kind !== 'editor' && <p className="error" role="alert">{error}</p>}
      {windowsDesktop && stepReview && !desktopReview && !desktopEditor && <button type="button" className="text-button"
        onClick={() => {
          setDesktopReviewCollapsed(false);
          if (narrowDesktop) navigate(stepReview);
        }}><ClipboardCheck aria-hidden size="1em" /> Back to Weekly Review</button>}
      {reviewChoice && <OpenWeeklyReviewDialog choice={reviewChoice} busy={reviewBusy}
        onCancel={() => setReviewChoice(undefined)}
        onSelect={(fresh) => void launchReview(reviewChoice.back, undefined, reviewChoice, { fresh })} />}
      {page.kind === 'settings' && <header className="page-header">
        <BackButton data-android-back onClick={() => closeSettings(page)}>{settingsBackLabel}</BackButton>
        <h1 id="settings-heading" tabIndex={-1}>Settings</h1>
      </header>}
      <div className={desktopSettingsOpen ? 'desktop-settings-layout' : undefined} style={desktopSettingsOpen ? undefined : { display: 'contents' }}>
        {desktopSettingsOpen && <DesktopSettingsCategories active={desktopSetting!}
          open={(section) => navigate({ ...page, section })} />}
        <div className={desktopSettingsOpen ? 'desktop-settings-detail' : undefined} style={desktopSettingsOpen ? undefined : { display: 'contents' }}>
          {desktopSettingsOpen && desktopSetting !== 'Appearance' && desktopSetting !== 'Contexts' &&
            (desktopSetting !== 'Calendar' || !calendarSettings) && <h2 id="desktop-setting-heading" tabIndex={-1}>{desktopSetting}</h2>}
          {syncPanel?.(journal, receive, currentList === 'Home' ? 'home' : currentList ? 'list' :
            page.kind === 'views' ? 'views' : page.kind === 'settings' && (!windowsDesktop || desktopSetting === 'Storage') ? 'settings' : null,
            reportUnreadableList, currentList ?? undefined, currentList === 'inbox.txt' ? openInboxCalendarSettings : undefined)}
          {desktopSetting === 'Storage' && <CompletionSettings desktop />}
          {desktopSetting === 'Storage' && (desktopBackupSettings ?? (!syncPanel && <p>Storage is available in the Windows app.</p>))}
          {desktopSetting === 'Calendar' && calendarSettings}
          {desktopSetting === 'Add-ons' && <DesktopAddOnsSettings deviceFolder={storage === 'folder'} saved={journal.telegram} />}
          {desktopSetting === 'Contexts' && <ContextSettings entries={contextEntries} onChange={saveContext} {...contextActions} />}
          {desktopSetting === 'Weekly Review' && checklists && page.kind === 'settings' && <WeeklyReviewSettings
            desktop initial={weeklySettings} footer={null} onBack={() => closeSettings(page)}
            onSave={(settings) => saveWeeklyReview(settings, page.from)} />}
          {desktopSetting === 'Reminders' && <DesktopReminderSettings />}
          {desktopSetting === 'Appearance' && <><AppearanceSettings desktop /><CaptureShortcutSettings /></>}
          {desktopSetting === 'Privacy' && <><AppLockSettings desktop /><UpdateCheckSettings desktop /></>}
          {desktopSetting === 'Setup' && <><DesktopSetupSettings setup={openDesktopSetup} /><SettingsTransfer desktop onImported={settingsImported} /><InstalledVersion version={appVersion} /></>}
        </div>
      </div>
      {storage === 'webdav' && page.kind === 'list' && page.name === 'Home' && <CollectionDiagnostics problems={collectionProblems} action={({ file, line, text }) => {
        const row = records.find((item) => item.file === file && item.line === (line ?? 0) - 1 && item.raw === text);
        const destination = row?.file;
        if (!row || !destination || destination === 'done.txt' || row.record.status !== 'open') return <p>Edit this line in the source file, then refresh.</p>;
        return <button type="button" className="text-button" aria-label={`Review ${file}, line ${line}`} onClick={() => {
          if (inTransfer(row)) { setError(transferLock); return; }
          navigate({ kind: 'editor', from: 'Home', item: row, destination, startInPlainText: true });
        }}>Review line</button>;
      }} />}
      {page.kind === 'settings' && !windowsDesktop && <>
        {androidBackupSettings}
        {calendarSettings}
        <SettingsGroup title="Lists" id="lists-settings-heading">
          {checklists && <button type="button" className="list-link" onClick={() => navigate({ kind: 'weeklyReview', from: page.from })}>
            Weekly Review <span>{weeklySettings.enabled ? weeklyReviewDays[weeklySettings.day] : 'Off'} <ChevronRight aria-hidden size={16} /></span>
          </button>}
          <CompletionSettings key={`completion-${settingsImports}`} />
        </SettingsGroup>
        <ContextSettings entries={contextEntries} onChange={saveContext} {...contextActions} />
        <AppearanceSettings key={`appearance-${settingsImports}`} desktop={windowsDesktop} />
        {reminders && <ReminderSettings syncProblem={reminderError || calendarReminderError || taskReminderError} />}
        <SettingsGroup title="Privacy" id="privacy-settings-heading">
          <AppLockSettings desktop={false} />
          <UpdateCheckSettings desktop={false} />
        </SettingsGroup>
        <AddOnsSection saved={journal.telegram} onOpen={() => navigate({ kind: 'telegram', from: page.from })} />
        <SettingsGroup title="More" id="more-settings-heading">
          <SettingsTransfer onImported={settingsImported} />
          <button type="button" className="list-link" onClick={() => navigate({ kind: 'help', from: page.from })}>
            Help <ChevronRight aria-hidden size={16} />
          </button>
        </SettingsGroup>
        <VersionSettings version={appVersion} />
      </>}
      {page.kind === 'help' && (windowsDesktop ? <DesktopHelp storage={storage} onBack={() => navigate(desktopHelpOrigin.current)}
        backLabel={desktopHelpOrigin.current.kind === 'list' && desktopHelpOrigin.current.name === 'Home' ? 'Back to Home' : 'Back'} />
        : <Help storage={storage} onBack={() => navigate({ kind: 'settings', from: page.from })} />)}
      {page.kind === 'telegram' && <TelegramScreen deviceFolder={storage === 'folder'} saved={journal.telegram}
        onBack={() => navigate({ kind: 'settings', from: page.from })} />}
      {page.kind === 'weeklyReview' && checklists && <WeeklyReviewSettings initial={weeklySettings} footer={checklistsFooter}
        onBack={() => navigate({ kind: 'settings', from: page.from })}
        onSave={(settings) => saveWeeklyReview(settings, page.from)} />}
      {currentList === 'Home' && <PendingFileDestinations />}
      {currentList && unfiled[0] && <button className="text-button" type="button" onClick={() => {
        presentedShares.current.add(unfiled[0].id);
        navigate({ kind: 'share', from: currentList, draft: unfiled[0] });
      }}>Open shared item{unfiled.length > 1 ? ` (${unfiled.length})` : ''}</button>}

      {shownChecklists && checklists && <ChecklistsScreen files={checklists} footer={checklistsFooter}
        backLabel={shownChecklists.back ? 'Weekly Review' : windowsDesktop ? 'Back to Home' : 'Home'}
        reviewProgress={reviewActive ? reviewProgress : undefined}
        reviewAction={windowsDesktop && !shownChecklists.back && <button type="button" className="text-button desktop-secondary-button"
          disabled={reviewBusy || !!desktopReview} onClick={() => void launchReview(shownChecklists, undefined, undefined, { manual: true })}>
          <ClipboardCheck aria-hidden size="1.1em" /> {reviewActive ? 'Continue Weekly Review' : 'Start Weekly Review'}
        </button>}
        onOpen={(path, notice) => navigate({ kind: 'checklist', path, notice, back: shownChecklists })}
        onBack={() => navigate(shownChecklists.back ?? list('Home'))} />}
      {!desktopReview && checklistBody}
      {shownSearch && <SearchScreen records={records} matchRecords={matchRecords} filters={searchFilters} onChange={setSearchFilters}
        source={searchSource} onSource={setSearchSource} explainAvailability={explainAvailability}
        onOpen={(item) => openResult(item, shownSearch)} onBack={() => navigate(shownSearch.from)}
        onSaveView={() => navigate({ kind: 'views', editing: true, filters: searchFilters, origin: shownSearch })} />}
      {page.kind === 'views' && !page.editing && activeView && (
        <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: { kind: 'views', id: page.id } })}>
          <Search aria-hidden size={18} /> Search
        </button>
      )}
      {page.kind === 'views' && windowsDesktop && page.editing && <DesktopViewEditor key={page.id ?? 'new'} view={activeView}
        savedIcon={activeView && desktopViewIcons[activeView.id]} filters={page.filters} records={records} views={views}
        contexts={savedContexts.filter((name) => !isEnergyContext(name))}
        close={() => navigate(page.origin ?? { kind: 'views', id: activeView?.id })}
        save={async (view, icon) => {
          if (attachments) setDesktopViewIcons(await writeDesktopViewIcon(attachments, view.id, icon));
          return saveViews(views.some((entry) => entry.id === view.id) ? views.map((entry) => entry.id === view.id ? view : entry) : [...views, view],
            { kind: 'views' });
        }} remove={() => { void saveViews(views.filter(({ id }) => id !== activeView?.id), { kind: 'views' }); }} />}
      {page.kind === 'views' && !(windowsDesktop && page.editing) && (page.editing ? (
        <ViewEditor key={page.id ?? 'new'} view={activeView} initialFilters={page.filters} records={records} matchRecords={matchRecords} actionsTarget={editorFooter}
          onCancel={() => navigate(page.origin ?? { kind: 'views', id: activeView?.id })}
          onSave={(view) => void saveViews(activeView ? views.map((entry) => entry.id === view.id ? view : entry) : [...views, view],
            { kind: 'views', id: view.id })}
          onDelete={() => void saveViews(views.filter(({ id }) => id !== activeView?.id), { kind: 'views' })} />
      ) : activeView ? (
        <SavedViewScreen view={activeView} matchRecords={matchRecords} explainAvailability={explainAvailability} onOpen={(item) => openResult(item, page)}
          onBack={() => navigate({ kind: 'views' })} onEdit={() => navigate({ ...page, editing: true })} />
      ) : (
        <MyViews views={views} matchRecords={matchRecords} iconFor={windowsDesktop ? (id) => desktopViewIcon(desktopViewIcons[id]) : undefined} onOpen={(view) => navigate({ kind: 'views', id: view.id })}
          onNew={() => navigate({ kind: 'views', editing: true })} onReorder={(next) => void saveViews(next)}
          onDelete={(view) => saveViews(views.filter(({ id }) => id !== view.id))}
          onBack={() => navigate(windowsDesktop ? viewsOrigin.current : list('Home'))} onSearch={() => navigate({ kind: 'search', from: page })} />
      ))}
      {desktopContext && <section className="query-screen">
        <BackButton onClick={() => navigate(list('Home'))}>Back to Home</BackButton>
        <div className="title-row">
          <h1 tabIndex={-1}>@{desktopContext.name}</h1>
          <span className="desktop-filter-slot" ref={setFilterSlot} />
          <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: desktopContext })}>
            <Search aria-hidden size={18} /> Search
          </button>
          <button type="button" className="primary desktop-new-item" {...voice.newItem(() => navigate({
            kind: 'editor', from: 'Next Actions', destination: 'todo.txt', initialContext: desktopContext.name, returnTo: desktopContext,
          }))}>New Item</button>
          {voice.control}
        </div>
        <DesktopFilters key={desktopContext.name} slot={filterSlot} label="Action filters" filters={selectedContextFilters} records={contextRows} matches={contextMatches.length}
          onChange={(filters) => setContextFilters({ ...contextFilters, [desktopContext.name]: filters })}
          onSave={() => navigate({ kind: 'views', editing: true, origin: desktopContext,
            filters: { ...selectedContextFilters, sources: ['todo.txt'], availableOnly: true, context: desktopContext.name } })} />
        {contextMatches.length > 0 && <RecordList page="Next Actions" rows={contextMatches} today={today}
          useDefaultOrder={!selectedContextFilters.sort || selectedContextFilters.sort === 'default'}
          archiveLimit={archiveLimit} onShowMoreArchive={() => undefined}
          edit={(item) => edit(item, 'Next Actions', undefined, desktopContext)}
          openReview={(item) => void launchReview(desktopContext, item)}
          move={(item) => move(item, 'Next Actions', undefined, desktopContext)}
          addSubtask={(item) => addSubtask(item, 'Next Actions', undefined, desktopContext)}
          lifecycle={(item, action) => lifecycle(item, action, 'Next Actions', undefined, desktopContext)} />}
      </section>}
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
          if (request.kind === 'delete') void applyDelete(item, from, fromProject, request.attachments?.flatMap(({ path, version }) =>
            version && selectedFiles.includes(path) ? [{ path, version, ready: false }] : []), returnTo)
            ?.then((saved) => { if (saved) recordDialog.afterDelete?.(); });
          else if (request.kind === 'cancel') applyClose(item, 'cancelled', from, fromProject, request.descendants ? 'cancel' : undefined, exclusive, undefined, undefined, undefined, returnTo);
        }} />)}
      {page.kind === 'capture' && (
        <CaptureForm key={page.from} from={page.from} onCancel={() => leaveForm(() => navigate(list(page.from)))} onDestination={setCaptureDestination}
          onSave={(value, destination) => capture(page.from, value, destination)}
          onDetails={(draft) => navigate({ kind: 'editor', from: page.from, destination: 'inbox.txt', draft })} />
      )}
      {page.kind === 'share' && <SharedCapture key={page.draft.id} draft={page.draft}
        onBack={() => navigate(list(page.from))} onDiscard={() => discardShared(page)}
        onSave={(description, links, destination) => saveShared(page, description, links, destination)} />}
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
            <ArrowLeft aria-hidden size={18} /> {shownCalendar.back ? 'Weekly Review' : 'Home'}
          </button>
          <h1>Calendar</h1>
          <p>Calendar is unavailable in the test collection.</p>
        </section>)}
      {page.kind === 'chooseMove' && !windowsDesktop && (
        <div>
          <button type="button" className="text-button" data-android-back onClick={() => leaveForm(() => closeMoveChooser(page))}><ArrowLeft aria-hidden size={18} /> Cancel</button>
          <h1 id="move-destination-heading" tabIndex={-1}>Move</h1>
          <ul className="records destination-list">
            {editableFiles.filter((file) => file !== page.item.file && canMoveRecordTo(page.item.file, file)).map((destination) => (
              <li key={destination}>
                <button className="list-link" onClick={() => navigate({ ...page, kind: 'editor', destination })}>
                  {listNames[destination]} <ChevronRight aria-hidden size={18} />
                </button>
              </li>
            ))}
            {page.item.file !== 'projects.txt' && journal.webdav && calendarState &&
              <li><button className="list-link" type="button" onClick={(event) => openCalendarTransfer(page, event.currentTarget)}>
                <span>Calendar{!canMoveToCalendar && <small className="calendar-source-label">Connect one to move</small>}</span>
                <ChevronRight aria-hidden size={18} /></button></li>}
          </ul>
          {moveConnect && <CalendarConnection needsWritable trigger={moveConnect} onClose={() => setMoveConnect(undefined)}
            onDone={() => { setMoveConnect(undefined); navigate({ ...page, kind: 'moveToCalendar' }); }} />}
        </div>
      )}
      {page.kind === 'chooseMove' && windowsDesktop && <DesktopMove<EditableFile | 'calendar'>
        close={() => leaveForm(() => closeMoveChooser(page))}
        destinations={[
          ...editableFiles.filter((file) => canMoveRecordTo(page.item.file, file) && file !== page.item.file)
            .map((file) => ({ value: file, label: listTitle(file) })),
          ...(page.item.file !== 'projects.txt' && journal.webdav && calendarState ? [{ value: 'calendar' as const, label: 'Calendar' }] : []),
        ]}
        choose={(destination, trigger) => {
          if (destination !== 'calendar') navigate({ ...page, kind: 'editor', destination,
            focusField: destination === 'ticklers.txt' && !page.item.record.metadata.some(({ key }) => key === 't') ? 't' : undefined });
          else openCalendarTransfer(page, trigger);
        }}>
        {moveConnect && <CalendarConnection needsWritable trigger={moveConnect} onClose={() => setMoveConnect(undefined)}
          onDone={() => { setMoveConnect(undefined); navigate({ ...page, kind: 'moveToCalendar' }); }} />}
      </DesktopMove>}
      {page.kind === 'moveToCalendar' && calendarState?.account && (() => {
        const cancel = () => navigate(windowsDesktop ? browse(page.from, page.fromProject, page.returnTo) : { ...page, kind: 'chooseMove' });
        const fields = calendarFieldLoss(page.item);
        const choices = transferProjectChoices(records, page.item.record.projects);
        const eventEditor = <EventEditor account={calendarState.account} date={page.date ?? today}
          initialDraft={calendarMoveDraft(page)}
          onCancel={cancel} fieldLoss={windowsDesktop || fields.length ? fields : undefined} mobileTransfer={!windowsDesktop}
          transferProjects={{ choices, needsChoice: page.item.file === 'todo.txt' && choices.length > 1 }}
          onSave={() => navigate(list('Home'))} saveEvent={calendarState.sync.save}
          transfer={async (id, draft: EventDraft, selectedTag) => {
            const account = calendarState.sourceFor(draft.calendar)?.account;
            if (!account) throw new Error('Reconnect the calendar account before moving the record.');
            await saveTransfer((current) => beginMoveToCalendar(current, account, page.item, id, draft, true,
              current.webdav && { collection: projectCalendarCollectionKey(current.webdav.account, storage === 'folder'), selectedTag }));
          }}
        />;
        return windowsDesktop ? <DesktopCalendarMove close={cancel}>{eventEditor}</DesktopCalendarMove> : eventEditor;
      })()}
      {page.kind === 'chooseCalendarList' && <section>
        <button type="button" className="text-button" onClick={() => navigate(page.returnTo ?? list('Home'))}><ArrowLeft aria-hidden size={18} /> Cancel</button>
        <h1>{page.copy ? 'Copy to list' : 'Move'}</h1>
        <ul className="records destination-list">
          {(page.copy ? transferListDestinations : calendarMoveListDestinations).map((destination) => <li key={destination}>
            <button type="button" className="list-link" onClick={() => navigate({
              kind: 'editor', from: 'Home', destination, draft: listDraftForEvent(page.event),
              returnTo: page.returnTo, calendarTransfer: { event: page.event, id: crypto.randomUUID(), copy: page.copy },
            })}>{listNames[destination]} <ChevronRight aria-hidden size={18} /></button>
          </li>)}
        </ul>
      </section>}
      {!desktopEditor && editorForm}
      {page.kind === 'project' && (
        <div className="groups project-detail">
          <header className="project-header">
            <div className="title-row">
              <BackButton data-android-back onClick={() => navigate(projectOrigin.current ?? list('projects.txt'))}>
                {windowsDesktop || projectOrigin.current ? 'Back' : 'Projects'}
              </BackButton>
              {project && <details className="row-menu project-menu">
                <summary ref={projectMenuTrigger} aria-label="Project actions"><Ellipsis aria-hidden size={20} /></summary>
                <div className="row-menu-content">
                  <button type="button" className="text-button" onClick={() => edit(project, 'projects.txt', project.raw, projectOrigin.current ?? undefined)}>Edit project</button>
                  <button type="button" className="text-button" onClick={() => move(project, 'projects.txt', project.raw)}>Move</button>
                  {projectCalendar.enabled && <button type="button" className="text-button" onClick={() => {
                    closeRowMenus();
                    setChoosingProjectEvent(true);
                  }}>Link calendar event</button>}
                  {openWaiting && !detail?.waiting.length && <button type="button" className="text-button" onClick={openWaiting}>Add waiting item</button>}
                  <button type="button" className="text-button" disabled={!!projectCompletionBlock}
                    onClick={() => lifecycle(project, 'complete', 'projects.txt', project.raw)}>Complete project</button>
                  <button type="button" className="text-button destructive-action" onClick={() => lifecycle(project, 'cancel', 'projects.txt', project.raw)}>Cancel project</button>
                  <button type="button" className="text-button destructive-action" onClick={() => lifecycle(project, 'delete', 'projects.txt', project.raw)}>Delete project</button>
                </div>
              </details>}
            </div>
            {project && detail ? (
              <div className="project-summary">
                <h1 tabIndex={-1}>
                  <Folder aria-hidden size={17} />
                  <span>{projectMail?.title ?? (project.record.description || project.raw)}</span>
                </h1>
                {projectMail && <small className="record-metadata">Email · {projectMail.client}</small>}
                {detail.tag && !windowsDesktop && <p className="destination">+{detail.tag}</p>}
                {detail.schedule && detail.schedule.kind !== 'calendar' && <p className="quiet-text">{formatProjectSchedule(detail.schedule)}</p>}
                {(projectCompletionBlock || detail.reason) && <p className="error">{projectCompletionBlock || detail.reason}</p>}
                {windowsDesktop && <div className="project-header-actions">
                  <button type="button" className="text-button" onClick={() => edit(project, 'projects.txt', project.raw, projectOrigin.current ?? undefined)}>Edit project</button>
                  {detail.tag && <button type="button" className="primary" onClick={() => navigate({
                    kind: 'editor', from: 'projects.txt', fromProject: project.raw, destination: 'todo.txt', initialProject: detail.tag,
                  })}>New Action</button>}
                </div>}
              </div>
            ) : <p className="empty">This project is unavailable.</p>}
          </header>
          {projectArea && areaId && <section className="project-area" aria-labelledby="project-area-heading">
            <h2 id="project-area-heading">Area of Focus</h2>
            <button type="button" className="text-button" onClick={() => navigate({
              kind: 'list', name: 'horizons.txt', projectArea: { id: areaId, from: page },
            })}>{projectArea.record.description || projectArea.raw}</button>
          </section>}
          {project && detail && <section aria-labelledby="project-available-heading">
            <div className="title-row project-section-heading section-action-heading">
              <h2 id="project-available-heading">Available actions</h2>
              {!windowsDesktop && detail.tag && <button type="button" className="text-button section-action" onClick={() => navigate({
                kind: 'editor', from: 'projects.txt', fromProject: project.raw, destination: 'todo.txt', initialProject: detail.tag,
              })}><Plus aria-hidden size="1em" /> New Action</button>}
            </div>
            {detail.available.length
              ? projectActionList(project, detail.available)
              : <p className="project-section-empty">No available actions.</p>}
          </section>}
          {project && detail && detail.blocked.length > 0 && <section aria-labelledby="project-blocked-heading">
            <h2 id="project-blocked-heading">{'Blocked or scheduled actions'}</h2>
            {projectActionList(project, detail.blocked)}
          </section>}
          {project && detail && detail.waiting.length > 0 && <section aria-labelledby="project-waiting-heading">
            <div className="title-row project-section-heading section-action-heading">
              <h2 id="project-waiting-heading">Waiting For</h2>
              {openWaiting && <button type="button" className="text-button section-action project-add-waiting" onClick={openWaiting}>
                <Plus aria-hidden size={16} /> Add waiting item
              </button>}
            </div>
            {projectActionList(project, detail.waiting)}
          </section>}
          {project && projectCalendar.enabled && (linkedProjectEvents.length > 0 || choosingProjectEvent || projectCalendar.message) &&
            <ProjectCalendarLinksPanel projectTitle={androidMailTitle(project.record.description) || project.raw} choosing={choosingProjectEvent}
              closeChooser={() => setChoosingProjectEvent(false)} trigger={projectMenuTrigger}
              candidates={projectCalendar.candidatesFor(projectCalendarId(project))} links={linkedProjectEvents}
              message={projectCalendar.message} onLink={(ids) => linkProjectEvents(project, ids)} onUnlink={projectCalendar.remove} />}
          {project && <RecordLocations row={project} />}
          {!windowsDesktop && project && metadataValues(project, 'file').length > 0 && <section aria-labelledby="project-files-heading">
            <h2 id="project-files-heading">Files</h2>
            <RecordFileLinks row={project} paths={metadataValues(project, 'file')} />
          </section>}
          {projectFiles.length > 0 && <section aria-labelledby="project-files-heading">
            <div className="title-row"><h2 id="project-files-heading">Files</h2>
              <button type="button" className="text-button" onClick={() => { setReferenceFiles(true); navigate(list('reference.txt')); }}>Open Reference files</button>
            </div>
            {projectFiles.map(({ row, paths }) => <div className="desktop-project-files" key={recordKey(row)}>
              <div className="title-row"><span>{row === project ? 'Project files' : row.record.description || row.raw}</span>
                {row !== project && <button type="button" className="text-button" onClick={() => edit(row, 'projects.txt', project?.raw)}>Open item</button>}
              </div>
              <RecordFileLinks row={row} paths={paths} />
            </div>)}
          </section>}
        </div>
      )}
      {currentList === 'Home' && windowsDesktop && <section className="desktop-overview" aria-label="Collection overview">
        <button type="button" className="list-link" data-home-list="inbox.txt" data-event-drop-list="inbox.txt" onClick={() => openHomeList('inbox.txt')}>
          <span className="list-name"><Inbox aria-hidden size="1.1em" />Inbox</span><span className="desktop-overview-status">{count('inbox.txt')} to process</span>
        </button>
        <button type="button" className="list-link" data-home-list="Next Actions" data-event-drop-list="todo.txt" onClick={() => openHomeList('Next Actions')}>
          <span className="list-name"><Zap aria-hidden size="1.1em" />Next Actions</span><span className="desktop-overview-status">{count('Next Actions')} available</span>
        </button>
        {homeOverdueCount > 0 && <button type="button" className="list-link desktop-overdue"
          onClick={() => navigate({ ...list('Next Actions'), subset: 'overdue' })}>{homeOverdueCount} overdue</button>}
        {homeProjectCount > 0 && <button type="button" className="list-link" onClick={() => {
          setUncoveredProjectsOnly(true);
          navigate(list('projects.txt'));
        }}><span className="list-name"><Folder aria-hidden size="1.1em" />Projects</span>
          <span className="desktop-overview-status desktop-needs-step">{homeProjectCount} {homeProjectCount === 1 ? 'needs' : 'need'} a next step</span></button>}
        {checklists && homeReviewStatus && <button type="button" className="list-link" data-home-list="weekly-review"
          disabled={reviewBusy || !!desktopReview} onClick={() => void launchReview(list('Home'), reviewRequest ? undefined : availableDueReview)}>
          <span className="list-name"><ClipboardCheck aria-hidden size="1.1em" />Weekly Review</span>
          <span className="desktop-overview-status">{homeReviewStatus}</span>
        </button>}
        {homeFollowUpCount > 0 && <button type="button" className="list-link"
          onClick={() => navigate({ ...list('waitingfor.txt'), subset: 'follow-ups' })}>
          <span className="list-name"><Hourglass aria-hidden size="1.1em" />Waiting For</span>
          <span className="desktop-overview-status">{homeFollowUpCount} {homeFollowUpCount === 1 ? 'follow-up' : 'follow-ups'} today</span>
        </button>}
        {views.filter(({ pinned }) => pinned).map((view) => <ViewLink key={view.id} view={view}
          icon={desktopViewIcon(desktopViewIcons[view.id])} count={matchRecords(view.filters).length}
          onClick={() => navigate({ kind: 'views', id: view.id })} />)}
      </section>}
      {currentList === 'Home' && !windowsDesktop && (
        <>
          <nav className="tiles" aria-label="Primary lists">
            {primary.map(({ page, label, Icon }) => (
              <button type="button" key={page} className={page === 'Next Actions' ? 'tile next' : 'tile'}
                data-home-list={page} onClick={() => openHomeList(page)}>
                <Icon className="tile-icon" aria-hidden size={20} />
                <span className="tile-label">{label}</span>
                <span className="tile-count">{count(page)}</span>
              </button>
            ))}
          </nav>
          {!windowsDesktop && calendar?.((range) => navigate({ kind: 'search', from: { kind: 'calendarShortcut', range } }))}
          <section aria-labelledby="my-views">
            <h2 id="my-views">My Views</h2>
            <ul className="records">
              {views.filter(({ pinned }) => pinned).map((view) => <li key={view.id}>
                <ViewLink view={view} count={matchRecords(view.filters).length} onClick={() => navigate({ kind: 'views', id: view.id })} />
              </li>)}
              <li><button type="button" className="list-link" onClick={() => navigate({ kind: 'views' })}>Manage views <ChevronRight aria-hidden size={18} /></button></li>
            </ul>
          </section>
          <section aria-labelledby="remaining-lists">
            <h2 id="remaining-lists">Lists</h2>
            <ul className="records">
              {otherLists.map((file) => {
                const Icon = listIcons[file];
                return <li key={file}>
                  <button className="list-link" data-home-list={file} onClick={() => openHomeList(file)}>
                    <span className="list-name"><Icon className="tile-icon" aria-hidden size={20} />{listTitle(file)}</span>
                  </button>
                </li>;
              })}
              {checklists && <li>
                <button className="list-link" data-home-list="checklists" onClick={() => navigate({ kind: 'checklists' })}>
                  <span className="list-name"><ClipboardCheck className="tile-icon" aria-hidden size={20} />Checklists</span>
                </button>
              </li>}
            </ul>
          </section>
          {checklists && <div className="weekly-review-entry">
            <button type="button" className="text-button" disabled={reviewBusy} onClick={() => void launchReview(page)}>
              {reviewRequest ? 'Retry Weekly Review' : reviewActive ? 'Continue Weekly Review' : 'Start Weekly Review'}
            </button>
            {reviewRequest && <button type="button" className="text-button" disabled={reviewBusy} onClick={() => void cancelReviewRequest()}>
              Cancel pending review
            </button>}
          </div>}
        </>
      )}
      {referenceViews && referenceFiles && <div className="desktop-filter-tools">{referenceViews}</div>}
      {currentList === 'reference.txt' && windowsDesktop && referenceFiles && attachments && journal.webdav &&
        <DesktopReference service={attachments} records={records} moveFile={(source, destination) => relocateDesktopFile({
          source, destination, endpoint: journal.webdav!.account.endpoint, service: attachments, store, receive,
        })} />}
      {currentList && currentList !== 'Home' && !(windowsDesktop && currentList === 'reference.txt' && referenceFiles && attachments) && <>
        {!subset && windowsDesktop && currentList === 'Next Actions' && <DesktopFilters quick slot={filterSlot} label="Action filters" filters={activeFilters} records={visibleRows}
          contexts={savedContexts.filter((name) => !isEnergyContext(name))} matches={listResults.length}
          onChange={(filters) => updateListOptions(currentList, filters)}
          onSave={() => navigate({ kind: 'views', editing: true, origin: list(currentList),
            filters: { ...activeFilters, sources: ['todo.txt'], availableOnly: true } })} />}
        {!subset && windowsDesktop && currentList !== 'Next Actions' && <DesktopFilters key={currentList} slot={filterSlot} list quick={currentList === 'todo.txt'}
          label={`${listTitle(currentList)} filters`} energy={currentList === 'todo.txt'} archive={currentList === 'done.txt'}
          filters={activeFilters} records={listRows} matches={showUncoveredProjects ? uncoveredProjects.length : listResults.length}
          onChange={(filters) => updateListOptions(currentList, filters)}
          onSave={currentList === 'done.txt' ? undefined : () => navigate({ kind: 'views', editing: true, origin: list(currentList),
            filters: { ...activeFilters, sources: [currentList] } })}>
          {currentList === 'reference.txt' && referenceViews}
          {isProjectsList && <>
            <button type="button" className="desktop-filter-button" aria-pressed={!uncoveredProjectsOnly}
              onClick={() => setUncoveredProjectsOnly(false)}>All projects</button>
            <button type="button" className="desktop-filter-button" ref={projectAvailabilityFilter} aria-pressed={uncoveredProjectsOnly}
              onClick={() => setUncoveredProjectsOnly(true)}>Needs a next step ({uncoveredProjects.length})</button>
          </>}
        </DesktopFilters>}
        {allActiveProjectsCovered ? <div className="empty">
          <p>{projectCoverageMessage}</p>
          <button type="button" className="text-button" onClick={() => {
            setUncoveredProjectsOnly(false);
            if (hasListFilters) updateListOptions('projects.txt', { sort: activeFilters.sort });
            (projectAvailabilityFilter.current ?? shell.current?.querySelector<HTMLButtonElement>('.filter-trigger'))?.focus();
          }}>Show all projects</button>
        </div> : currentList === 'horizons.txt' ? <HorizonsView key={areaFocusKey} initialFocusKey={areaFocusKey} desktop={windowsDesktop} nodes={horizons}
          altitudeKeys={new Set(listResults.map(recordKey))} renderRecords={renderHorizonRecords} linkProject={linkProjectToHorizon} /> : <RecordList
          page={currentList}
          rows={showUncoveredProjects ? uncoveredProjects : listResults}
          currentRecord={desktopEditor && currentList === 'inbox.txt' && editingItem?.file === 'inbox.txt' ? recordKey(editingItem) : undefined}
          emptyMessage={showUncoveredProjects
            ? listRows.length ? 'No projects match this filter.' : 'No active projects.'
            : undefined}
          archiveLimit={archiveLimit}
          onShowMoreArchive={() => setArchiveLimit((limit) => limit + archiveBatchSize)}
          useDefaultOrder={!activeFilters.sort || activeFilters.sort === 'default'}
          clearFilters={hasListFilters && (currentList !== 'Next Actions' || listRows.length > 0)
            ? () => updateListOptions(currentList, { sort: activeFilters.sort }) : undefined}
          today={today}
          openReview={(item) => {
            if (fromReview && page.kind === 'list') leaveList(page, 'Home');
            else void launchReview(page, item);
          }}
          edit={(item) => {
            if (currentList === 'projects.txt') {
              projectOrigin.current = null;
              navigate({ kind: 'project', raw: item.raw });
            }
            else edit(item, currentList);
          }}
          move={(item) => move(item, currentList)}
          addSubtask={(item) => addSubtask(item, currentList)}
          lifecycle={(item, action) => lifecycle(item, action, currentList)}
          openAll={actions.all.length ? () => navigate({ ...list('todo.txt'), backTo: 'Next Actions' }) : undefined}
        />}
      </>}
      {closedSource && closedRows.length > 0 && (
        <details key={closedSource} className="closed-list">
          <summary>{closedRows.some((row) => row.record.status === 'cancelled') ? 'Closed' : 'Completed'} ({closedRows.length})</summary>
          {!hasListFilters && <button type="button" className="text-button" onClick={() => archiveList(closedSource, currentList ?? closedSource)}>Archive all</button>}
          <ul className="records">
            {closedRows.map((row) => {
              const priority = closedRecordPriority(row);
              const proof = canReopenAsDuplicate(row) ? state.occurrences?.find((candidate) =>
                candidate.archived === row.raw && retainOccurrenceProof(records, candidate)) : undefined;
              const duplicate = canReopenAsDuplicate(row) && !proof;
              const mail = androidMailReference(row.record.description);
              const description = mail?.title ?? (row.record.description || row.raw);
              return (
                <li key={recordKey(row)} className="record-row">
                  <div className="record-main">
                    <div className="record-summary">
                      <span className="record-title"><bdi>{description}</bdi></span>
                      <small className="record-metadata">
                        {mail && <span>Email · {mail.client}</span>}
                        <span>{closedLabel(row.record, today)}</span>
                        {priority && <span data-tone="priority">({priority})</span>}
                        {row.record.creationDate && <span>Created {formatListDate(row.record.creationDate, today)}</span>}
                        {invalidLeadingDateLabels(row.record).map((label) => <span key={label}>{label}</span>)}
                      </small>
                      <ClosedRecordDiagnostics problems={reviewProblems.get(recordKey(row))} />
                    </div>
                  </div>
                  <div className="record-controls">
                    <button type="button" className="text-button" aria-label={`${duplicate ? 'Duplicate' : 'Reopen'} ${description}`}
                      onClick={() => reopenClosed(row, proof, duplicate)}>{duplicate ? 'Duplicate as new action' : 'Reopen'}</button>
                    <button type="button" className="text-button" aria-label={`Archive ${description}`} onClick={() => archiveLegacy(row)}>Archive</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {currentList === 'inbox.txt' && windowsDesktop && isTauri() && attachments &&
        <div className="desktop-import-row"><DesktopImport onImport={importDesktopFiles} /></div>}
      </div>
      {(shownChecklists || (page.kind === 'checklist' && !desktopReview) || page.kind === 'weeklyReview') && checklists &&
        <footer className="page-footer capture-dock" ref={setChecklistsFooter} />}
      {(currentList && (!windowsDesktop || undoNotice) || page.kind === 'editor' && !desktopEditor || page.kind === 'capture' || !windowsDesktop && page.kind === 'views' && page.editing || page.kind === 'project' && undoNotice) && (
        <footer className={`page-footer${currentList ? ' capture-dock' : ''}`}
          ref={page.kind === 'editor' || page.kind === 'views' && page.editing ? setEditorFooter : undefined}>
          {undoNotice && (currentList || page.kind === 'project') && (
            <div className="notice undo-notice" onFocus={() => holdUndo(true)} onBlur={() => holdUndo(false)}
              onPointerEnter={() => holdUndo(true)} onPointerLeave={() => holdUndo(false)}>
              <span role="status">{undoNotice.message}</span>
              <button type="button" onClick={() => { setUndoHeld(false); void undo(); }}>Undo</button>
            </div>
          )}
          {currentList && !windowsDesktop && <button type="button" className="primary capture-button" {...voice.newItem(() => navigate({ kind: 'capture', from: currentList }))}>
            <Plus aria-hidden size={18} /> New Item
          </button>}
          {currentList && !windowsDesktop && voice.control}
          {page.kind === 'editor' && !desktopEditor && error && <p className="error editor-save-error" role="alert">{error}</p>}
          {page.kind === 'capture' && <button type="submit" form="capture-form" className="primary capture-button editor-save">
            {(captureDestination ?? captureStart(page.from)) === 'inbox.txt' ? 'Save to Inbox' : 'Continue'}
          </button>}
        </footer>
      )}
      {voice.dialog}
    </main>
  );

  return (
    <CalendarTransferContext.Provider value={journal.webdav ? {
      transfers,
      linkToProject: windowsDesktop && projectCalendar.enabled ? async (event, key) => {
        const row = records.find((row) => row.file === 'projects.txt' && row.record.status === 'open' && recordKey(row) === key);
        const account = calendarState?.sourceFor(event.source.calendar)?.account;
        if (!row || !account) throw new Error('The project or calendar changed. Try again.');
        const undo = await projectCalendar.addDroppedEvent(event, account, () => ensureProjectLinkId(row, false));
        return undo ? { title: androidMailTitle(row.record.description) || row.raw, undo } : undefined;
      } : undefined,
      moveToList: (event, copy, drop) => {
        const searchOrigin = page.kind === 'search' ? page : undefined;
        const dragOrigin = drop && (page.kind === 'list' || page.kind === 'context' || page.kind === 'views') ? page : undefined;
        if (windowsDesktop) navigate({ kind: 'editor', from: 'Home', destination: drop?.destination ?? 'inbox.txt', draft: listDraftForEvent(event),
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
      relink, removeExternal, redirect: changeUploadDestination, inspect: inspectFile, remove: deleteFile,
    } : null}>
    <ChecklistsContext.Provider value={checklists ? { files: checklists, open: (path, row) => leaveForm(() => {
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
    {windowsDesktop ? <DesktopFrameWithCalendar narrow={narrowDesktop} today={today}
      lists={[
        { label: 'Home', icon: House, current: currentList === 'Home', open: () => leaveForm(() => navigate(list('Home'))) },
        ...(['inbox.txt', 'Next Actions', 'projects.txt'] as const).map((destination) => ({ label: listTitle(destination),
          icon: destination === 'Next Actions' ? Zap : listIcons[destination],
          current: currentList === destination || destination === 'projects.txt' && page.kind === 'project',
          open: () => leaveForm(() => openHomeList(destination)),
          ...(destination === 'Next Actions' ? { eventDropList: 'todo.txt' as const } : { dropList: destination }) })),
        { label: 'Calendars', icon: CalendarDays, current: !!shownCalendar, open: () => {
          if (page.kind !== 'calendarShortcut') leaveForm(() => navigate({ kind: 'calendarShortcut', back: page }));
        } },
      ]}
      listGroup={[
        ...(['todo.txt', 'waitingfor.txt', 'somedaymaybe.txt', 'ticklers.txt', 'reference.txt', 'horizons.txt', 'done.txt'] as const).map((destination) => ({
          label: listTitle(destination), icon: listIcons[destination], current: currentList === destination, open: () => leaveForm(() => openHomeList(destination)), dropList: destination === 'done.txt' ? undefined : destination,
        })),
        ...(checklists ? [{ label: 'Checklists', icon: ClipboardCheck,
          current: page.kind === 'checklists', open: () => leaveForm(() => navigate({ kind: 'checklists' })) }] : []),
      ]}
      contexts={contextEntries.map((context) => ({ label: `@${context.name}`, context,
        current: desktopContext?.name === context.name,
        count: actions.next.filter(({ record }) => record.contexts.includes(context.name)).length,
        open: () => leaveForm(() => navigate({ kind: 'context', name: context.name })),
      }))}
      contextActions={{ ...contextActions, onManage: () => leaveForm(() => openDesktopSettings('Contexts')) }}
      lock={lockNow}
      settings={{ label: 'Settings', icon: Settings, current: page.kind === 'settings', open: () => {
        if (page.kind !== 'settings') leaveForm(openDesktopSettings);
      } }}
      help={{ current: page.kind === 'help', open: () => leaveForm(() => openDesktopHelp(currentList ?? 'Home')) }}
      views={{ active: page.kind === 'views', toggle: () => {
        if (page.kind === 'views') navigate(viewsOrigin.current);
        else leaveForm(() => {
          viewsOrigin.current = page;
          navigate({ kind: 'views' });
        });
      } }}
      calendar={desktopSettingsOpen ? undefined : {
        workspace: page,
        open: shownCalendar ? false : projectCalendarPane ? projectCalendarPaneOpen
          : currentList === 'Next Actions' ? nextActionsCalendarPaneOpen : calendarPaneOpen,
        mainOpen: !!shownCalendar,
        nextActions: page.kind === 'list' && page.name === 'Next Actions' && !subset,
        toggle: (open) => {
          if (projectCalendarPane) setProjectCalendarPaneOpen(open);
          else if (currentList === 'Next Actions') setNextActionsCalendarPaneOpen(open);
          else setCalendarPaneOpen(open);
        },
        toggleMain: () => leaveForm(() => navigate(shownCalendar ? shownCalendar.back ?? list('Home') : { kind: 'calendarShortcut', back: page })),
        acceptsTask: canMoveToCalendar,
        onOpenDay: (date, connectOnOpen) => {
          if (page.kind !== 'calendarShortcut') leaveForm(() => navigate({ kind: 'calendarShortcut', back: page, connectOnOpen, range: { mode: 'day', date } }));
        },
      }}
      review={!desktopSettingsOpen && desktopReview && <>{checklistBody}<footer className="desktop-review-actions" ref={setReviewFooter} /></>}
      editor={desktopEditor && <>
        <div className="desktop-editor-content">{editorForm}</div>
        <footer className="desktop-editor-actions" ref={setEditorFooter}>
          {error && <p className="error editor-save-error" role="alert">{error}</p>}
        </footer>
      </>}>
      {workspace}
    </DesktopFrameWithCalendar> : workspace()}
    <UnsavedChangesDialog />
    </TaskRemindersProvider>
    </RecordDiagnosticsContext.Provider>
    </ActiveProjectsContext.Provider>
    </ChecklistsContext.Provider>
    </AttachmentsContext.Provider>
    </CalendarTransferContext.Provider>
  );
}

const noCalendars: CalendarAccount = { endpoint: '', username: '', revision: '', calendars: [], defaultCalendar: null };

/** Keeps the Android Overview widget in step with Home, for today and the next days. */
function OverviewWidget({ today, counts }: { today: string; counts?: OverviewCounts[] }) {
  const state = useCalendar();
  const account = state?.account ?? undefined;
  const shown = useShownCalendars(account ?? noCalendars);
  const { events, preparing } = useCalendarFeed(account, state?.sync.cache ?? emptyCalendarCache, today, offsetDays(today, overviewDays), !!account);
  const format = useTimeFormat();
  const appearance = useSyncExternalStore(watchAppearance, readAppearance);
  const ready = state?.account === null || !!state?.sync.ready && !preparing;
  useEffect(() => {
    if (!counts) return;
    // A calendar that cannot be read must not hold back the list counts.
    const timer = window.setTimeout(() => void publishOverview(appearance, counts.map((day, index) => {
      const date = offsetDays(today, index);
      return { ...day, date, ...overviewEvents(events, shown.calendars, date, (time) => formatTime(time, format)) };
    })).catch(() => undefined), ready ? 300 : 10_000);
    return () => window.clearTimeout(timer);
  }, [today, counts, ready, events, shown, format, appearance]);
  return null;
}

function CalendarNotifications({ today, onError }: { today: string; onError: (message: string) => void }) {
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
          at >= cutoff || (windowsDesktop && at + minutes * 60_000 > now);
        const reminders = feed.events.flatMap((event) => event.reminders.filter((reminder) => current(reminder) && reminder.at < horizon)
          .map(({ at, localStart, minutes }) => ({ key: JSON.stringify([event.key, localStart ? { start: localStart, minutes } : at]),
            at, title: androidMailTitle(event.title), displayTime: event.allDay ? 'All day' : eventTimeLabel(event),
            localStart, minutesBefore: localStart ? minutes : undefined, start: at + minutes * 60_000 })));
        reminders.sort((a, b) => a.at - b.at);
        await publishCalendarReminders(reminders.slice(0, 250));
        if (!signal.aborted) onError('');
      }).catch(() => {
        if (!signal.aborted) onError('Calendar reminders could not be scheduled.');
      });
    return () => controller.abort();
  }, [account, ready, onError, resources, today, reminderFormat]);
  return null;
}

function captureStart(from: ListPage): EditableFile {
  return from === 'Home' || from === 'done.txt' ? 'inbox.txt' : from === 'Next Actions' ? 'todo.txt' : from;
}

/** BF-19: the primary action sits in the page footer, as in the editor; this form only holds the fields. */
function CaptureForm({ from, onCancel, onSave, onDestination, onDetails }: {
  from: ListPage;
  onCancel: () => void;
  onSave: (value: string, destination: EditableFile) => void;
  onDestination: (destination: EditableFile) => void;
  onDetails: (description: string) => void;
}) {
  const [description, setDescription] = useState('');
  const [destination, setDestination] = useState<EditableFile>(captureStart(from));
  useUnsavedChanges(description.trim() !== '');

  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(description, destination);
  }

  return (
    <form className="editor" id="capture-form" onSubmit={submit}>
      <button type="button" className="text-button" data-android-back onClick={onCancel}><ArrowLeft aria-hidden size={18} /> Cancel</button>
      <h1>New Item</h1>
      <label>Description<input dir="auto" value={description} onChange={(event) => setDescription(event.currentTarget.value)} required autoFocus /></label>
      <label>Destination
        <Select label="Destination" value={destination} onChange={(value) => {
          setDestination(value as EditableFile);
          onDestination(value as EditableFile);
        }}>
          {editableFiles.map((file) => <option key={file} value={file}>{listNames[file]}</option>)}
        </Select>
      </label>
      {destination === 'inbox.txt' && <button type="button" className="text-button" onClick={() => onDetails(description)}>More details</button>}
    </form>
  );
}

function OpenWeeklyReviewDialog({ choice, busy, onSelect, onCancel }: {
  choice: ReviewChoice; busy: boolean; onSelect: (fresh: boolean) => void; onCancel: () => void;
}) {
  const dialog = useModalDialog(choice.trigger);
  return <dialog ref={dialog} className="compact-dialog" aria-labelledby="open-review-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id="open-review-title">Your previous review is still open.</h2>
    <div className="record-controls">
      <button type="button" className="primary" autoFocus disabled={busy} onClick={() => onSelect(false)}>Continue open review</button>
      <button type="button" className="text-button" aria-describedby="fresh-review-note" disabled={busy} onClick={() => onSelect(true)}>Start a new review</button>
    </div>
    <p id="fresh-review-note" className="quiet-text">Starting a new review clears the current checkmarks.</p>
  </dialog>;
}

function RecordList({ page, rows, currentRecord, today, edit, openReview, move, addSubtask, lifecycle, openAll, useDefaultOrder, clearFilters, emptyMessage,
  archiveLimit, onShowMoreArchive }: {
  page: Exclude<ListPage, 'Home'>;
  rows: Row[];
  currentRecord?: string;
  today: string;
  useDefaultOrder: boolean;
  clearFilters?: () => void;
  emptyMessage?: string;
  edit: (row: Row) => void;
  openReview?: (row: Row) => void;
  move: (row: Row) => void;
  addSubtask: (row: Row) => void;
  lifecycle: (row: Row, action: LifecycleAction) => void;
  openAll?: () => void;
  archiveLimit: number;
  onShowMoreArchive: () => void;
}) {
  const archiveRows = useRef<HTMLUListElement>(null);
  if (!rows.length) {
    if (emptyMessage) return <p className="empty" role="status">{emptyMessage}</p>;
    if (clearFilters) return <div className="empty"><p>No records match these filters.</p>
      <button type="button" className="text-button" onClick={clearFilters}>Clear filters</button></div>;
    return page === 'Next Actions' && openAll ? (
      <section className="empty-actions" aria-labelledby="no-available-actions">
        <h2 id="no-available-actions">No available actions</h2>
        <p>Your open actions are blocked or scheduled for later.</p>
        <button type="button" className="text-button" onClick={openAll}>View All Actions <ChevronRight aria-hidden size={16} /></button>
      </section>
    ) : <p className="empty">Nothing here.</p>;
  }

  const actionList = page === 'todo.txt' || page === 'Next Actions';
  const children = new Map<string, Row[]>();

  function renderRows(items: Row[], nested = false) {
    return (
      <ul className={nested ? 'records subtask-list' : 'records'} ref={page === 'done.txt' ? archiveRows : undefined}
        id={page === 'done.txt' ? 'archive-records' : undefined}>
        {items.map((row) => {
          const key = recordKey(row);
          const subtasks = children.get(key);
          return <RecordRow key={key} row={row} current={key === currentRecord || undefined} today={today} edit={edit} move={move} addSubtask={addSubtask}
            openReview={page === 'Next Actions' && weeklyReview(row)?.path === samplePath ? openReview : undefined}
            lifecycle={lifecycle} compact={actionList} showParent={actionList && !nested}
            subtasks={subtasks && { count: subtasks.length, render: () => renderRows(subtasks, true) }} />;
        })}
      </ul>
    );
  }

  if (page === 'ticklers.txt' && useDefaultOrder) {
    const start = (row: Row) => metadataValues(row, 't').find(isCalendarDate) ?? '9999-99-99';
    return renderRows([...rows].sort((a, b) => start(a).localeCompare(start(b))));
  }
  if (page === 'done.txt') {
    const ordered = useDefaultOrder ? [...rows].sort((a, b) =>
      (b.record.closureDate ?? '').localeCompare(a.record.closureDate ?? '')) : rows;
    const shown = ordered.slice(0, archiveLimit);
    return <>
      {renderRows(shown)}
      {rows.length > archiveBatchSize && <div className="archive-list-progress">
        <p className="quiet-text" role="status">Showing {shown.length} of {rows.length}</p>
        {shown.length < rows.length && <button type="button" className="text-button" aria-controls="archive-records"
          onClick={() => {
            onShowMoreArchive();
            requestAnimationFrame(() => (archiveRows.current?.children.item(shown.length) as HTMLElement | null)?.focus());
          }}>Show more</button>}
      </div>}
    </>;
  }
  if (page !== 'todo.txt') return renderRows(rows);
  const visible = new Set(rows.map(recordKey));
  const roots = rows.filter((row) => {
    if (!row.parent || !visible.has(row.parent.key)) return true;
    const siblings = children.get(row.parent.key) ?? [];
    siblings.push(row);
    children.set(row.parent.key, siblings);
    return false;
  });
  return renderRows(roots);
}

// @design-system FC-18389
function RecordRow({ row, current, today, edit, openReview, move, addSubtask, lifecycle, compact = false, showParent = false, showFiles = true, project, subtasks }: {
  row: Row;
  current?: boolean;
  openReview?: (row: Row) => void;
  today: string;
  edit: (row: Row) => void;
  move: (row: Row) => void;
  addSubtask: (row: Row) => void;
  lifecycle: (row: Row, action: LifecycleAction) => void;
  compact?: boolean;
  showParent?: boolean;
  showFiles?: boolean;
  /** The project page already names this tag. */
  project?: string;
  subtasks?: { count: number; render: () => ReactNode };
}) {
  const mail = windowsDesktop ? mailReference(row.record.description) : undefined;
  const androidMail = androidMailReference(row.record.description);
  const title = (mail ?? androidMail)?.title ?? (row.record.description || row.raw);
  const isProject = row.file === 'projects.txt';
  const isArchived = row.file === 'done.txt';
  const suggestedTag = isProject ? projectSuggestion(title) : undefined;
  const detailsId = useId();
  const subtasksId = useId();
  const activeProjects = useContext(ActiveProjectsContext);
  const problems = useContext(RecordDiagnosticsContext)?.get(recordKey(row));
  const needsReview = !isArchived && !!problems?.length;
  const reminder = useTaskReminder(row);
  const [expanded, setExpanded] = useState(true);
  const due = dueDate(row);
  const starts = row.file === 'todo.txt' ? metadataValues(row, 't') : [];
  const startDate = starts.length === 1 && isCalendarDate(starts[0]) ? starts[0] : undefined;
  const startsReason = startDate !== undefined && row.reason === `Starts ${startDate}`;
  const showAndroidStart = isAndroidApp && startDate !== undefined && (!!due || startsReason);
  const pairedDates = showAndroidStart && !!due;
  const details: { text: string; tone?: 'due' | 'project' | 'context' | 'priority' | 'attention'; projectTag?: string }[] = [];
  const blockedProjectPrefix = 'Blocked project: ';
  function addReason(text: string, tone?: 'attention') {
    const tagEnd = text.indexOf(' · ', blockedProjectPrefix.length);
    const tag = text.startsWith(blockedProjectPrefix + '+') && tagEnd >= 0
      ? text.slice(blockedProjectPrefix.length + 1, tagEnd) : undefined;
    details.push({ text, tone, projectTag: tag && activeProjects?.has(tag) ? `+${tag}` : undefined });
  }
  if (androidMail) details.push({ text: `Email · ${androidMail.client}` });
  if (showAndroidStart) details.push({ text: `Starts ${formatListDate(startDate, today, pairedDates)}` });
  if ((row.file === 'todo.txt' || row.file === 'waitingfor.txt') && due) {
    details.push({ text: `${due < today ? 'Overdue' : 'Due'} ${formatListDate(due, today, pairedDates)}`, tone: due <= today ? 'due' : undefined });
  }
  if (!isArchived && dueBeforeStart(row.record)) details.push({ text: 'Due date is before the start date' });
  const deadlineWarning = dueDateWarning(row);
  if (deadlineWarning) details.push({ text: deadlineWarning });
  const priority = row.record.status === 'open' ? row.record.priority : closedRecordPriority(row);
  if (priority) details.push({ text: `(${priority})`, tone: 'priority' });
  if (!isArchived) {
    const minutes = estimate(row);
    const energy = energyLevels.filter(({ context }) => row.record.contexts.includes(context)).at(-1);
    const planning = [Number.isFinite(minutes) ? `${minutes} min` : '', energy ? `${energy.label} energy` : ''].filter(Boolean).join(' · ');
    if (planning) details.push({ text: planning });
  }
  for (const tag of row.record.contexts.filter((name) => !isEnergyContext(name))) {
    details.push({ text: `@${tag}`, tone: 'context' });
  }
  for (const tag of row.record.projects) {
    if (tag === project || isProject && (tag.toLowerCase() === title.toLowerCase() || tag.toLowerCase() === suggestedTag)) continue;
    const closed = activeProjects && !isProject && !isArchived && row.record.status === 'open' && !activeProjects.has(tag);
    details.push({ text: closed ? `+${tag} · no active project` : `+${tag}`, tone: 'project' });
  }
  for (const { key, value } of row.record.metadata) {
    if (!presentedFields.has(key) && !(isProject && key === 'area')) details.push({ text: `${key}:${value}` });
  }
  if (showParent && row.parent) details.push({ text: `Subtask of ${row.parent.title}` });
  if (row.warning) details.push({ text: row.warning });
  if ('relationshipWarning' in row.record && typeof row.record.relationshipWarning === 'string' &&
    row.record.relationshipWarning !== row.warning) details.push({ text: row.record.relationshipWarning });
  if (row.reason && !(showAndroidStart && startsReason) && !(subtasks && row.reason === 'Open subtasks')) {
    addReason(row.reason, isProject && row.needsAttention ? 'attention' : undefined);
  }
  if (row.completionBlock && row.completionBlock !== row.reason) addReason(row.completionBlock);
  if (row.file === 'todo.txt') {
    const [value] = metadataValues(row, 'rec');
    // A list names a repeat only when it cannot run.
    const problem = value === undefined ? undefined : recurrenceProblem(row);
    if (value !== undefined && (problem || !parseRecurrence(value))) details.push({ text: problem?.label ?? 'Repeat not supported' });
  }
  if (row.file === 'waitingfor.txt') {
    const [person] = metadataValues(row, 'who');
    if (person) details.push({ text: displayMetadataValue('who', person) });
    if (row.record.creationDate) details.push({ text: `Since ${formatListDate(row.record.creationDate, today)}` });
  }
  if (row.file === 'ticklers.txt') {
    const dates = metadataValues(row, 't');
    details.push(dates.length === 1 && isCalendarDate(dates[0])
      ? { text: formatListDate(dates[0], today) } : { text: 'Invalid or missing reminder date' });
  }
  if (row.file === 'done.txt') {
    const origin = archiveOrigin(row);
    details.unshift({ text: row.record.status === 'open' ? 'Unrecognized archive entry' : closedLabel(row.record, today) },
    ...row.record.creationDate ? [{ text: `Created ${formatListDate(row.record.creationDate, today)}` }] : [],
    { text: origin ? listNames[origin] : 'Unknown original list' });
  }
  for (const label of invalidLeadingDateLabels(row.record)) details.push({ text: label });
  const paths = metadataValues(row, 'file');
  const canMove = !isArchived && row.file !== 'horizons.txt' && (!isProject || row.record.status === 'open');
  const attachmentContext = useContext(AttachmentsContext);
  const opensReview = !!openReview;
  const rowAffordances = (windowsDesktop || isAndroidApp) &&
    canMove && row.record.status === 'open' && !isProject && !opensReview;
  const sources = row.file === 'inbox.txt' && row.record.status === 'open' ? metadataValues(row, 'url') : [];
  const singleSource = isAndroidApp && sources.length === 1 ? webLocation(sources[0]) : undefined;
  const showMove = canMove && (!compact || rowAffordances);
  const singleFile = rowAffordances && showFiles && row.file !== 'waitingfor.txt' && !subtasks && !mail &&
    !row.record.metadata.some(({ key }) => key === 'path' || key === 'url') && attachmentContext
    ? singleMediaLink(row, paths, attachmentContext) : undefined;
  const mediaPath = singleFile && attachmentPath(singleFile);
  const inlineFile = row.file === 'todo.txt' && (!compact || !mediaPath || (!isAudioPath(mediaPath) && !isPhotoPath(mediaPath)))
    ? undefined : singleFile;
  const capturePath = rowAffordances && showFiles && row.file !== 'waitingfor.txt' && !subtasks && !mail && attachmentContext
    ? capturedMediaPath(row) : undefined;
  if (inlineFile && startDate && !showAndroidStart) {
    const text = startDate === today ? 'Starts today' : `Starts ${formatListDate(startDate, today)}`;
    const reason = startsReason && details.find(item => item.text === row.reason);
    if (reason) reason.text = text;
    else details.unshift({ text });
  }
  const completion = (row.file === 'todo.txt' || row.file === 'waitingfor.txt') && (
    <button type="button" className="completion-button"
      data-completion-record={recordKey(row)}
      aria-label={`${row.file === 'waitingfor.txt' ? 'Resolve' : 'Complete'} ${title}`}
      disabled={!!row.completionBlock} aria-describedby={row.completionBlock ? detailsId : undefined}
      onClick={() => lifecycle(row, 'complete')}>
      <Circle aria-hidden size={21} />
    </button>
  );
  const RecordIcon = isProject || opensReview ? ChevronRight : Pencil;
  const recordTitle = <span className="record-title"><bdi>{title}</bdi></span>;
  const summary = <>
    {isProject ? <span className="list-name"><Folder className="tile-icon" aria-hidden size={16} />{recordTitle}</span> : recordTitle}
    {(details.length > 0 || needsReview || reminder.label) && <small id={detailsId} className="record-metadata">
      {needsReview && <span className="record-review-warning">Record details need review</span>}
      {reminder.label && <span className="task-reminder"><Bell aria-label="Reminder" size={14} />{reminder.label}</span>}
      {details.map(({ text, tone, projectTag }, index) => <span data-tone={tone} key={index}>{projectTag
        ? <>{blockedProjectPrefix}<span data-tone="project">{projectTag}</span>{text.slice(blockedProjectPrefix.length + projectTag.length)}</>
        : text}</span>)}
    </small>}
  </>;

  const moveButton = showMove && <button type="button" className="text-button aligned-row-move"
    aria-label={`Move item: ${title}`} onClick={() => move(row)}>Move</button>;
  const recordActions = <>
    {opensReview && <button type="button" className="text-button" onClick={() => edit(row)}>Edit item</button>}
    {reminder.open && canRemind(row) && <button type="button" className="text-button" onClick={(event) => {
      const menu = event.currentTarget.closest<HTMLDetailsElement>('details.row-menu');
      if (menu) { menu.open = false; menu.querySelector('summary')?.focus({ preventScroll: true }); }
      reminder.open!(row);
    }}>Remind me</button>}
    {weeklyReview(row) && <button type="button" className="text-button" onClick={() => lifecycle(row, 'skipReview')}>Skip this week</button>}
    {compact && row.file === 'todo.txt' && <button type="button" className="text-button" onClick={() => addSubtask(row)}>Add subtask</button>}
    {compact && canMove && !showMove && <button type="button" className="text-button" onClick={() => move(row)}>Move</button>}
    {row.file === 'projects.txt' && <button type="button" className="text-button" disabled={!!row.completionBlock}
      onClick={() => lifecycle(row, 'complete')}>Complete project</button>}
    {row.warning && metadataValues(row, 'parent').length > 0 && (
      <button type="button" className="text-button" onClick={() => lifecycle(row, 'unlinkParent')}>Remove parent link</button>
    )}
    {!isArchived && (['t', 'due'] as const).flatMap((key) => {
      const dates = metadataValues(row, key);
      return dates.length > 1 ? dates.map((date, index) => (
        <button key={`${key}-${index}`} type="button" className="text-button"
          onClick={() => lifecycle(row, { keep: key, index })}>Keep {key === 't' ? 'start' : 'due'} date {date}</button>
      )) : [];
    })}
    {!!row.missingPrerequisites?.length && (
      <button type="button" className="text-button" onClick={() => lifecycle(row, 'unlinkMissing')}>Remove dependency</button>
    )}
    {(row.file === 'todo.txt' || row.file === 'projects.txt' || row.file === 'waitingfor.txt') && (
      <button type="button" className="text-button destructive-action" onClick={() => lifecycle(row, 'cancel')}>{row.file === 'projects.txt' ? 'Cancel project' : 'Cancel item'}</button>
    )}
    <button type="button" className="text-button destructive-action"
      onClick={() => lifecycle(row, capturePath ? 'deleteCapture' : 'delete')}>{isProject ? 'Delete project' : 'Delete item'}</button>
  </>;

  if (inlineFile && attachmentContext) {
    return <RecordFileLink key={inlineFile} row={row} index={0} path={inlineFile} context={attachmentContext} inline={{
      title, summary, move: moveButton, actions: recordActions, completion,
      deleteCapture: capturePath ? () => lifecycle(row, 'deleteCapture') : undefined,
      edit: <button type="button" className="record-open" onClick={() => edit(row)}
        data-desktop-record={windowsDesktop ? recordKey(row) : undefined} aria-label={`Edit ${title}`} aria-current={current}
        aria-describedby={details.length || needsReview || reminder.label ? detailsId : undefined}>
        <Pencil className="record-open-icon" aria-hidden size={16} />
      </button>,
    }} />;
  }

  return (
    <li className={`record-row${isArchived ? ' archive-record-row' : compact ? ' compact-row' : ''}${rowAffordances ? ' aligned-row-affordances' : ''}`}
      data-event-drop-project={windowsDesktop && isProject && row.record.status === 'open' ? recordKey(row) : undefined}
      tabIndex={isArchived ? -1 : undefined}>
      <div className="record-main">
        {completion}
        <div className={`record-summary${windowsDesktop && sources.length ? ' record-summary-with-source' : ''}`}>
          {row.file === 'done.txt' ? summary : singleSource ? (
            <div className="record-capture-open">
              <a className="record-capture-source" href={sources[0]} target="_blank" rel="noopener noreferrer"
                aria-label={`Open source for ${title} at ${singleSource.hostname}`} onClick={openCapturedLink}>
                <span className="record-open-copy">{summary}<small className="record-capture-host">{singleSource.hostname}</small></span>
              </a>
              <button type="button" className="record-open record-capture-edit" aria-label={`Edit ${title}`} onClick={() => edit(row)}>
                <Pencil className="record-open-icon" aria-hidden size={16} />
              </button>
            </div>
          ) : (
            <button type="button" className={`record-open${pairedDates && rowAffordances ? ' record-open-with-paired-dates' : ''}`} onClick={() => (openReview ?? edit)(row)}
              data-desktop-record={windowsDesktop && !opensReview && row.record.status === 'open' ? recordKey(row) : undefined}
              aria-label={`${isProject ? 'Open project' : opensReview ? 'Open' : 'Edit'} ${title}`}
              aria-current={current}
              aria-describedby={details.length || needsReview || reminder.label ? detailsId : undefined}>
              <span className="record-open-copy">{summary}</span>
              {rowAffordances ? <span className="aligned-row-edit-icon" aria-hidden><Pencil className="record-open-icon" size={16} /></span>
                : <RecordIcon className="record-open-icon" aria-hidden size={16} />}
            </button>
          )}
          {isArchived && <ClosedRecordDiagnostics problems={problems} />}
          <RecordLocations row={row} mail={mail} sources={!singleSource && sources.length ? sources : undefined} />
          {showFiles && <RecordFileLinks row={row} paths={paths} checklistShortcut={opensReview ? samplePath : undefined} />}
          {subtasks && <button type="button" className="text-button subtask-disclosure" aria-expanded={expanded} aria-controls={subtasksId}
            onClick={() => setExpanded(!expanded)}>
            <ChevronRight className={expanded ? 'expanded' : undefined} aria-hidden size={16} />
            {subtasks.count} {subtasks.count === 1 ? 'subtask' : 'subtasks'}
          </button>}
        </div>
      </div>
      <div className="record-controls">
        {isArchived && row.record.status !== 'open' && archiveOrigin(row) && (
          <button type="button" className="text-button" onClick={() => lifecycle(row, 'restore')}>
            {canRestoreAsDuplicate(row) && !row.verifiedSuccessor ? 'Duplicate as new action' : 'Restore'}
          </button>
        )}
        {!compact && row.file === 'todo.txt' && <button className="text-button" aria-label={`Add subtask to ${title}`} onClick={() => addSubtask(row)}>Subtask</button>}
        {moveButton}
        <RowActions title={title}>{recordActions}</RowActions>
      </div>
      {subtasks && <div className="subtask-children" id={subtasksId} hidden={!expanded}>
        {expanded && subtasks.render()}
      </div>}
    </li>
  );
}

function closedLabel({ status, closureDate }: LocatedRecord['record'], today: string) {
  const date = closureDate && formatListDate(closureDate, today);
  if (status === 'cancelled') return date ? `Cancelled ${date}` : 'Cancelled';
  return date ? `Closed ${date}` : 'Completed';
}

function ClosedRecordDiagnostics({ problems }: { problems?: readonly string[] }) {
  if (!problems?.length) return null;
  return <details className="closed-record-diagnostics">
    <summary className="record-review-warning">Record details need review</summary>
    <ul>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
  </details>;
}

function webLocation(value: string) {
  if (!/^https?:\/\//iu.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url;
  } catch {
    // Keep malformed imported values visible so the user can edit them.
  }
}

function openCapturedLink(event: ReactMouseEvent<HTMLAnchorElement>) {
  if (!isTauri()) return;
  const url = event.currentTarget.getAttribute('href');
  if (!url) return;
  event.preventDefault();
  void openExternalLink(url).catch(() => undefined);
}

function RecordLocations({ row, mail, sources }: { row: LocatedRecord; mail?: MailReference; sources?: string[] }) {
  const menuGroup = useId();
  const [mailError, setMailError] = useState<{ id: string; message: string }>();
  const [mailOpening, setMailOpening] = useState(false);
  const links = row.file === 'reference.txt' || row.file === 'todo.txt' || row.file === 'projects.txt'
    ? metadataValues(row, 'url') : sources ?? [];
  const paths = metadataValues(row, 'path');
  if (!links.length && !paths.length && !mail) return null;
  const origins = paths.length ? externalPathOrigins(row.record.metadata) : undefined;
  const host = pathSystem(import.meta.env?.TAURI_ENV_PLATFORM ?? (windowsDesktop ? 'windows' : undefined));
  const hasOpener = windowsDesktop && isTauri();
  return <div className={`record-locations${sources?.length ? ' record-inbox-source' : ''}`}>
    {mail && <div>
      <button type="button" className="text-button record-mail-link" aria-disabled={mailOpening || undefined} onClick={async () => {
        if (mailOpening) return;
        setMailError(undefined);
        setMailOpening(true);
        try {
          if (!hasOpener) throw new Error(`Open ${mail.client} links in the Windows app.`);
          if (mail.client === 'MailCraft') await openMailCraftMessage(mail.messageId, mail.title);
          else await openThunderbirdMessage(mail.messageId);
        } catch (failure) {
          setMailError({ id: mail.messageId, message: failure instanceof Error
            ? failure.message : `Windows could not open this ${mail.client} link.` });
        } finally { setMailOpening(false); }
      }}>Open in {mail.client}</button>
      {mailError?.id === mail.messageId && <p className="error" role="alert">{mailError.message}</p>}
    </div>}
    {links.map((url, index) => {
      const location = webLocation(url);
      if (location) {
        return <a key={index} href={url} target="_blank" rel="noopener noreferrer" onClick={sources ? openCapturedLink : undefined}
          aria-label={sources ? `Open source for ${androidMailTitle(row.record.description)} at ${location.hostname}` : undefined}>
          {sources ? location.hostname : url}
        </a>;
      }
      return <small key={index}>Invalid web link: {url}</small>;
    })}
    {paths.map((value, index) => {
      return <ExternalFile key={`path-${index}:${value}`} row={row} index={index} value={value} group={menuGroup}
        path={describeExternalPath(value, origins?.get(value), host, hasOpener)} />;
    })}
  </div>;
}
