// SPDX-License-Identifier: MIT
import {
  Archive, ArrowLeft, Bell, BookOpen, Bookmark, CalendarDays, ChevronRight, Circle, CircleHelp, ClipboardCheck, Compass, Ellipsis, Folder, House, Hourglass,
  Inbox, ListChecks, Pencil, Plus, Search, Settings, Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Select } from '../../design/Select.tsx';
import { isTauri } from '@tauri-apps/api/core';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, PointerEvent, ReactNode } from 'react';
import { version as appVersion } from '../../../package.json';
import { captureInInbox } from '../../application/inboxFlow.ts';
import { dueReminderCounts } from '../../application/reminders.ts';
import { prepareSharedRecord } from '../../application/sharedCapture.ts';
import { beginMoveToCalendar, beginMoveToList, calendarFieldLoss, eventDraftForRecord, eventListFieldLoss, listDraftForEvent, transferableRecord, transferListDestinations } from '../../application/calendarTransfers.ts';
import { canWriteCalendar } from '../../calendar/calendars.ts';
import { isAndroidCalendarAddress } from '../../calendar/androidEvents.ts';
import type { CalendarOccurrence, EventDraft } from '../../calendar/events.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { CalendarConnection, CalendarHome } from '../calendar/CalendarHome.tsx';
import type { CalendarRange } from '../calendar/CalendarEvents.tsx';
import { CalendarTransferContext, useTransferCalendarResources } from '../calendar/CalendarTransferContext.tsx';
import { EventEditor } from '../calendar/EventEditor.tsx';
import { canMoveRecordTo, editableFiles, FieldError, listNames, projectSuggestion, saveRecord } from '../../application/recordEditor.ts';
import { addContext, changeContext, contextCatalog } from '../../application/contextCatalog.ts';
import { ContextSettings } from '../settings/ContextSettings.tsx';
import type { EditableFile, RelationshipDraft } from '../../application/recordEditor.ts';
import { addStagedUploads, externalLocation, occupiedAttachmentPaths, redirectUpload, replaceFileLink, unusedQueuedUploads } from '../../application/attachments.ts';
import {
  archiveClosedRecord, archiveOrigin, canRestoreAsDuplicate, closeRecordChange, closureImpact,
  deleteRecord, deletionImpact, keepDateValue, removeMissingPrerequisites, removeParentLink, restoreRecord,
} from '../../application/recordLifecycle.ts';
import type { DescendantChoice } from '../../application/recordLifecycle.ts';
import { recurrenceProblem, unchangedSuccessor } from '../../application/recurringActions.ts';
import { displayMetadataValue } from '../../core/parser/tokens.ts';
import type { OccurrenceProof } from '../../application/recurringActions.ts';
import { activateTicklers, holdRestoredTicklers, retainedTicklerHold } from '../../application/ticklers.ts';
import { memoryChecklistFiles, readChecklist, samplePath } from '../../application/checklists.ts';
import { withChecklistChecks } from '../../sync/webdav/checklists.ts';
import { configureWeeklyReview, openWeeklyReviews, reviewSettings, skipWeeklyReview } from '../../application/weeklyReview.ts';
import type { WeeklyReviewSettings as ReviewSettings } from '../../application/weeklyReview.ts';
import { acknowledgeScheduledReset, openReviewSession, readReviewSession, ReviewOfflineError, weeklyOccurrenceKey, writeReviewSession } from '../../application/weeklyReviewSession.ts';
import type { ReviewDestination, ReviewOccurrence, ReviewSession, ReviewSessionState } from '../../application/weeklyReviewSession.ts';
import type { ChecklistFiles } from '../../application/checklists.ts';
import { ChecklistScreen, ChecklistsContext, ChecklistsScreen } from '../checklists/Checklists.tsx';
import { withoutChecklistBom } from '../../core/models/checklistChecks.ts';
import { checklistItems } from '../../core/models/checklists.ts';
import { isCalendarDate, localDate, readRecords } from '../../core/models/collection.ts';
import type { Collection, LocatedRecord } from '../../core/models/collection.ts';
import { energyLevels, isEnergyContext } from '../../core/rules/energy.ts';
import type { AttachmentUpload } from '../../core/models/attachments.ts';
import { collectionFiles } from '../../core/models/document.ts';
import { parseDocument } from '../../core/parser/parseDocument.ts';
import { omitMetadata } from '../../core/serializer/recordText.ts';
import type { CollectionFile } from '../../core/models/document.ts';
import { actionViews, metadataValues, projectDetails } from '../../core/rules/nextActions.ts';
import { recordKey } from '../../core/rules/relationships.ts';
import { parseRecurrence } from '../../core/rules/recurrence.ts';
import { dueDate, dueDateWarning, isViewSort, selectViewRows } from '../../core/rules/views.ts';
import type { CustomView, ViewFilters } from '../../core/rules/views.ts';
import { BrandHeading } from '../../design/BrandHeading.tsx';
import { previewJournalStore } from '../../platform/journalStore.ts';
import { readReviewStep, saveReviewStep } from '../../platform/reviewPosition.ts';
import type { ReviewStep } from '../../platform/reviewPosition.ts';
import { publishCalendarReminders, publishReminders } from '../../platform/reminders.ts';
import { collectCalendarFeed, offsetDays } from '../../calendar/events.ts';
import { androidEntries, removeSharedDraft } from '../../platform/androidApp.ts';
import type { AndroidShortcut, SharedDraft } from '../../platform/androidApp.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { advanceJournal, journalChange, openJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore, Operation, WeeklyReviewRequest } from '../../repository/localJournal.ts';
import { readPreview } from '../../repository/previewCollection.ts';
import type { PreviewState } from '../../repository/previewCollection.ts';
import { horizons, RecordEditor } from './RecordEditor.tsx';
import { CompletionDialog, DestructiveDialog } from './LifecyclePanel.tsx';
import type { DestructiveRequest, LifecycleRequest, RecurrenceSelection } from './LifecyclePanel.tsx';
import { MyViews, ResultRows, SavedViewScreen, SearchScreen, ViewEditor, ViewLink } from './QueryScreens.tsx';
import type { SearchSource } from './QueryScreens.tsx';
import { FilterFields, FilterPanel, QuickFilters } from './ViewFilters.tsx';
import { AttachmentsContext, PendingFileDestinations, RecordFileLinks } from './Attachments.tsx';
import { ReminderSettings } from '../settings/ReminderSettings.tsx';
import { AppearanceSettings } from '../settings/AppearanceSettings.tsx';
import { WeeklyReviewSettings } from '../settings/WeeklyReviewSettings.tsx';
import { Help } from '../help/Help.tsx';
import type { StorageProvider } from '../../application/storageSwitch.ts';
import { weeklyReview, weeklyReviewDays, weeklyReviewField, weeklyReviewRun } from '../../core/models/weeklyReview.ts';
import { useModalDialog } from '../useModalDialog.ts';
import { SharedCapture } from './SharedCapture.tsx';
import { undoNoticeTimeout } from '../../design/undoTimeout.ts';
import { groupedUndo } from '../../application/undoGroup.ts';
import { DesktopFrame, useNarrowDesktop } from '../desktop/DesktopFrame.tsx';
import { windowsDesktop } from '../../platform/windows.ts';
import { openExternalLocation, preflightFolderWrite, stageDesktopFile } from '../../platform/localFolder.ts';
import { DesktopImport } from '../desktop/DesktopImport.tsx';
import { DesktopToday } from '../desktop/DesktopToday.tsx';
import { DesktopFilters } from '../desktop/DesktopFilters.tsx';
import { DesktopSettings, DesktopSettingsCategories } from '../desktop/DesktopSettings.tsx';
import type { DesktopSetting } from '../desktop/DesktopSettings.tsx';
import { DesktopHelp } from '../desktop/DesktopHelp.tsx';
import { DesktopReference } from '../desktop/DesktopReference.tsx';
import { relocateDesktopFile } from '../desktop/relocateFile.ts';
import { DesktopViewEditor, desktopViewIcon, savedDesktopViewIcons, writeDesktopViewIcon } from '../desktop/DesktopViewEditor.tsx';
import type { DesktopViewIcon } from '../desktop/DesktopViewEditor.tsx';
import { readAppearance } from '../../design/appearance.ts';
import { DesktopCalendarMove, DesktopMove } from '../desktop/DesktopMove.tsx';
import { attachmentPath } from '../../core/models/attachments.ts';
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
type SearchPage = { kind: 'search'; from: ReturnType<typeof list> | ContextPage | { kind: 'project'; raw: string } | { kind: 'views'; id?: string } };
type QueryPage = SearchPage | ContextPage | { kind: 'views'; id?: string; editing?: boolean; filters?: ViewFilters; origin?: SearchPage | ContextPage | ReturnType<typeof list> };
type CalendarPage = { kind: 'calendarShortcut'; back?: Page; connectOnOpen?: boolean; range?: CalendarRange };
type ListScreen = { kind: 'list'; name: ListPage; backTo?: ListPage; subset?: OverviewSubset };

type Page =
  | CalendarPage
  | ListScreen
  | QueryPage
  | { kind: 'closedRecord'; source: LocatedRecord; from: QueryPage }
  | { kind: 'project'; raw: string }
  | { kind: 'capture'; from: ListPage }
  | { kind: 'share'; from: ListPage; draft: SharedDraft }
  | { kind: 'checklists'; back?: ReviewPage }
  | { kind: 'checklist'; path: string; back: Page; review?: ReturnType<typeof weeklyReview>; session?: ReviewSession; notice?: string }
  | { kind: 'settings'; from: ListPage; section?: DesktopSetting; calendarOrigin?: CalendarPage }
  | { kind: 'weeklyReview'; from: ListPage }
  | { kind: 'help'; from: ListPage }
  | { kind: 'chooseMove'; from: ListPage; item: LocatedRecord; fromProject?: string; draft?: string; desktopTrigger?: HTMLButtonElement }
  | { kind: 'moveToCalendar'; from: ListPage; item: LocatedRecord; fromProject?: string; draft?: string; date?: string; time?: string }
  | { kind: 'chooseCalendarList'; event: CalendarOccurrence; copy: boolean; returnTo?: QueryPage | CalendarPage }
  | { kind: 'editor'; from: ListPage; item?: LocatedRecord; destination: EditableFile; draft?: string;
      fromProject?: string; initialProject?: string; initialContext?: string; openDetails?: boolean; startInPlainText?: boolean; chooseDestination?: boolean; focusField?: string; parent?: LocatedRecord; returnTo?: QueryPage | ReviewPage | CalendarPage | ListScreen;
      desktopTrigger?: HTMLButtonElement;
      calendarTransfer?: { event: CalendarOccurrence; id: string; copy: boolean };
      shared?: { draft: SharedDraft; raw: string; uploads: AttachmentUpload[] } };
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
type LifecycleAction = 'complete' | 'cancel' | 'delete' | 'restore' | 'unlinkParent' | 'unlinkMissing' | 'skipReview'
  | { keep: 't' | 'due'; index: number };

const PendingTransfersContext = createContext<ReadonlyMap<string, 'to-calendar' | 'to-list'> | null>(null);
const RecordDiagnosticsContext = createContext<ReadonlyMap<string, readonly string[]> | null>(null);

function transferKey(row: Pick<LocatedRecord, 'file' | 'raw'>) {
  return `${row.file}\n${row.raw}`;
}

const transferLock = 'This item is part of a calendar transfer. Wait for it to finish, or stop the transfer from Home.';

/** BF-22: one short tick on completion, skipped when the system asks for reduced motion. */
function completionHaptic() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try { navigator.vibrate?.(12); } catch { /* not available */ }
}

/** Tags of open projects, so rows can point out tags whose project has closed (BF-11). */
const ActiveProjectsContext = createContext<ReadonlySet<string> | null>(null);

/** Fields the lists already present in their own way; any other field is shown as it is (BF-01). */
function undoSnapshotKey({ undo, occurrences, ticklerHold }: PreviewState) {
  // The native journal can reorder JSON object keys as it acknowledges pending writes.
  return JSON.stringify([undo, occurrences, ticklerHold], (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([first], [second]) => first.localeCompare(second)))
      : value);
}

const presentedFields = new Set(['due', 't', 'rec', 'who', 'h', 'url', 'file', 'path', 'id', 'parent', 'after', 'from', 'pri', 'status', 'est', weeklyReviewField, weeklyReviewRun]);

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
// Kept from the NineLists name on purpose, so existing installs keep their sort choices.
const sortStorageKey = 'ninelists.list-sort.v1';

function savedListOptions(): ListOptions {
  try {
    const saved: Record<string, unknown> = JSON.parse(localStorage.getItem(sortStorageKey) ?? '{}');
    return Object.fromEntries([...collectionFiles, 'Next Actions'].flatMap((name) =>
      isViewSort(saved?.[name]) ? [[name, { sort: saved[name] }]] : []));
  } catch { return {}; }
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
  if (windowsDesktop && name === 'horizons.txt') return 'Horizons of Focus';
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

export function CollectionPreview({ initial, store, syncPanel, attachments, checklists: checklistFiles, calendar, calendarSettings, storage, openDesktopSetup }: {
  initial: JournalDocument;
  /** Where the lists live; Help words its storage topics to match (DS-WORD-01). */
  storage?: StorageProvider;
  store: JournalStore;
  attachments?: AttachmentService;
  /** Checklist files of the storage. The test collection keeps them in memory. */
  checklists?: ChecklistFiles;
  calendar?: ReactNode;
  calendarSettings?: ReactNode;
  openDesktopSetup?: (reset: boolean, trigger: HTMLButtonElement) => void;
  syncPanel?: (journal: JournalDocument, receive: (journal: JournalDocument) => void, surface: 'home' | 'list' | 'views' | 'settings' | null,
    reportUnreadableList: (file: CollectionFile | undefined) => void) => ReactNode;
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
  const undoDeadline = Math.max(noticeUntil ?? 0, undoResume);
  const holdUndo = (held: boolean) => {
    setUndoHeld(held);
    if (!held) setUndoResume(Date.now() + undoNoticeTimeout());
  };
  const saving = useRef(false);
  const dragged = useRef<{ item: LocatedRecord; pointer: number; x: number; y: number; active: boolean;
    frame: HTMLElement; target?: HTMLElement; opened?: HTMLDetailsElement }>(undefined);
  const suppressDragClick = useRef(false);
  const [page, setPage] = useState<Page>(list('Home'));
  const [calendarPaneOpen, setCalendarPaneOpen] = useState(true);
  const [contextFilters, setContextFilters] = useState<Record<string, ViewFilters>>({});
  const viewsOrigin = useRef<Page>(list('Home'));
  const desktopSettingsOrigin = useRef<Page>(list('Home'));
  const desktopHelpOrigin = useRef<Page>(list('Home'));
  // DS-UNDO-02: an editor opened from the list pauses the notice, so moves made one after another can join it.
  const undoPaused = undoHeld || page.kind === 'editor' || page.kind === 'capture';
  const undoNotice = noticeUntil && noticeUntil !== expiredNotice && (undoPaused || undoDeadline > Date.now()) ? state.undo : null;
  const [captureDestination, setCaptureDestination] = useState<EditableFile>();
  const listPosition = useRef<{ key: string; top: number; trigger: HTMLElement | null }>(undefined);
  const editorFocusReturn = useRef<{ trigger?: HTMLButtonElement; key: string }>(undefined);
  const [recordDialog, setRecordDialog] = useState<{
    item: LocatedRecord; from: ListPage; fromProject?: string;
    request: DestructiveRequest | (LifecycleRequest & { kind: 'complete' }); trigger: HTMLElement | null;
  }>();
  const [listOptions, setListOptions] = useState<ListOptions>(savedListOptions);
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
  const [shortcut, setShortcut] = useState<AndroidShortcut>();
  const presentedShares = useRef(new Set<string>());
  const receive = (next: JournalDocument) => setJournal((current) => current.revision > next.revision ? current : next);
  const calendarState = useCalendar();
  const [moveConnect, setMoveConnect] = useState<HTMLButtonElement>();
  const canMoveToCalendar = !!calendarState?.account?.calendars.some((entry) => entry.visible && canWriteCalendar(entry));
  const transfers = journal.calendarTransfers;
  const allRecords = useMemo(() => readRecords(state.collection), [state.collection]);
  const [weeklyRow] = openWeeklyReviews(allRecords);
  const weeklySettings = reviewSettings(weeklyRow);
  // BF-06: records in a calendar transfer stay visible with a label, and are locked until it finishes.
  const records = allRecords;
  const reviewProblems = useMemo(() => recordDiagnostics(records, collectionProblems), [records, collectionProblems]);
  const transferRows = useMemo(() => new Map((transfers ?? []).map((item) =>
    [transferKey(item.record), item.direction] as const)), [transfers]);
  const inTransfer = (row: Pick<LocatedRecord, 'file' | 'raw'>) => transferRows.has(transferKey(row));
  const actions = useMemo(() => actionViews(records, today, availability), [records, today, availability]);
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
  useEffect(() => {
    if (!reminders) return;
    let active = true;
    function read() {
      void androidEntries().then((entries) => {
        if (!active) return;
        setSharedDrafts(entries.drafts);
        if (entries.shortcut) setShortcut(entries.shortcut);
        if (entries.problem) setError(entries.problem);
      }).catch(() => { if (active) setError('Shared items could not be opened. Try again.'); });
    }
    read();
    window.addEventListener('plaindo:entries', read);
    return () => { active = false; window.removeEventListener('plaindo:entries', read); };
  }, [reminders]);

  const unfiled = sharedDrafts.filter(({ id }) => !journal.acceptedShares?.includes(id));
  useEffect(() => {
    for (const draft of sharedDrafts) {
      if (journal.acceptedShares?.includes(draft.id)) void removeSharedDraft(draft.id).catch(() => undefined);
    }
  }, [sharedDrafts, journal.acceptedShares]);

  useEffect(() => {
    if (page.kind !== 'list') return;
    function openEntry() {
      if (page.kind !== 'list' || document.querySelector('dialog[open]')) return;
      observer.disconnect();
      if (shortcut) {
        setShortcut(undefined);
        if (shortcut === 'new') navigate({ kind: 'capture', from: page.name });
        if (shortcut === 'next') navigate(list('Next Actions'));
        if (shortcut === 'calendar') navigate({ kind: 'calendarShortcut' });
        if (shortcut === 'search') navigate({ kind: 'search', from: page });
        return;
      }
      const incoming = unfiled.find(({ id }) => !presentedShares.current.has(id));
      if (incoming) {
        presentedShares.current.add(incoming.id);
        navigate({ kind: 'share', from: page.name, draft: incoming });
      }
    }
    const observer = new MutationObserver(openEntry);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    openEntry();
    return () => observer.disconnect();
  }, [shortcut, sharedDrafts, page]);

  useEffect(() => {
    if (!reminders || document.hidden) return;
    let active = true;
    const alert = state.undo?.ticklerAlert;
    const activation = alert?.day === today && state.undo?.activated?.length
      ? { ...alert, count: state.undo.activated.length } : undefined;
    void publishReminders(dueReminderCounts(records, today), activation).then(() => {
      if (active) setReminderError('');
    }).catch(() => { if (active) setReminderError('Reminders could not be refreshed. Reopen PlainDo to retry.'); });
    return () => { active = false; };
  }, [records, reminders, resume, state.undo, today]);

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
        .find((button) => !button.closest('dialog') && !button.disabled && button.offsetParent !== null);
      if (back) { event.preventDefault(); back.click(); }
    };
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    window.plainDoBack = () => {
      const dialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
      if (dialog) {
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
        case 'share':
          shell.current?.querySelector<HTMLButtonElement>('[data-android-back]')?.click(); break;
        case 'capture':
          navigate(list(page.from)); break;
        case 'settings':
          closeSettings(page); break;
        case 'weeklyReview':
          navigate({ kind: 'settings', from: page.from }); break;
        case 'help':
          navigate(windowsDesktop ? desktopHelpOrigin.current : { kind: 'settings', from: page.from }); break;
        case 'chooseCalendarList':
          navigate(page.returnTo ?? list('Home')); break;
        case 'views':
          navigate(page.origin ?? (page.editing ? { kind: 'views', id: page.id } : page.id ? { kind: 'views' } : list('Home'))); break;
        case 'editor':
          if (page.item && page.item.file !== page.destination) {
            document.querySelector<HTMLButtonElement>('#record-editor [data-android-back]')?.click();
          } else backFromEditor(page);
          break;
        case 'moveToCalendar':
          navigate({ ...page, kind: 'chooseMove' }); break;
        case 'chooseMove':
          closeMoveChooser(page); break;
      }
      return true;
    };
    return () => { delete window.plainDoBack; };
  }, [page]);

  function updateListOptions(name: ListPage, options: ViewFilters) {
    if (name === 'done.txt') setArchiveLimit(archiveBatchSize);
    const next = { ...listOptions, [name]: options };
    setListOptions(next);
    try { localStorage.setItem(sortStorageKey, JSON.stringify(Object.fromEntries(Object.entries(next).map(([key, value]) => [key, value.sort])))); }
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

  async function saveContext(name: string | null, replacement: string | null, confirmedCount?: number) {
    if (saving.current) throw new Error('Another change is being saved. Try again.');
    saving.current = true;
    try {
      const current = await store.read();
      if (!current) throw new Error('Could not open the collection.');
      const proposed = name === null ? addContext(current, replacement ?? '') : changeContext(current, name, replacement, confirmedCount);
      if (proposed === current) return;
      const result = await store.compareAndWrite(current.revision, proposed).catch(() => store.compareAndWrite(current.revision, proposed));
      if (result.current) receive(result.current);
      if (!result.saved) throw new Error('The collection changed. Review the context and try again.');
    } finally { saving.current = false; }
  }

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
      navigate({ kind: 'settings', from });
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
    if (reviewReturn.current?.name === from.name) {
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

  async function launchReview(back: Page, row?: LocatedRecord, choice?: ReviewChoice, fresh = false) {
    if (!checklists || changingReview.current) return;
    changingReview.current = true;
    setReviewBusy(true);
    setError('');
    const selected = choice?.occurrence ?? (row && weeklyReview(row));
    const key = selected ? weeklyOccurrenceKey(selected) : !row && !choice ? reviewRequest?.occurrence : undefined;
    try {
      const today = localDate();
      const latest = key && await store.read();
      const occurrence = latest ? openWeeklyReviews(readRecords(latest.snapshot.collection)).map(weeklyReview)
        .find((review) => review && review.path === samplePath && weeklyOccurrenceKey(review) === key && review.date <= today) : undefined;
      if (key && !occurrence) throw new Error('The scheduled review changed. Open the latest action.');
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
      if (reviewRequest) await saveReviewRequest(reviewRequest, undefined);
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
          closed = closeRecordChange(current.snapshot.collection, row, { ...availability, outcome: 'completed', date: localDate() });
        } catch (failure) {
          if (before.session?.finishing) await writeReviewSession(checklists, before, { ...before.session, finishing: undefined });
          throw failure;
        }
        const { collection, proof } = closed;
        const candidates = [...(current.snapshot.occurrences ?? []), ...(proof ? [proof] : [])];
        const records = readRecords(collection);
        const result = await store.compareAndWrite(current.revision, journalChange(current, {
          ...current.snapshot, collection, occurrences: candidates.filter((candidate) => unchangedSuccessor(records, candidate)), undo: null,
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

  async function persist(next: PreviewState, kind: Operation, staged: AttachmentUpload[] = [], shareId?: string): Promise<boolean> {
    if (saving.current) {
      if (kind !== 'activateTicklers') setError('Another change is being saved. Try again.');
      return false;
    }
    saving.current = true;
    try {
      if (windowsDesktop && storage === 'folder' && journal.webdav && kind !== 'activateTicklers') {
        const changed = collectionFiles.filter((file) => next.collection[file] !== journal.snapshot.collection[file]);
        await preflightFolderWrite(journal.webdav.account.endpoint, changed);
      }
      let base = journal;
      for (let attempt = 0; attempt < (windowsDesktop ? 4 : 1); attempt++) {
        const proposed = { ...journalChange(base, next, kind), uploads: addStagedUploads(base, next.collection, staged) };
        if (shareId) proposed.acceptedShares = [...(base.acceptedShares ?? []), shareId];
        const unused = unusedQueuedUploads(proposed);
        if (unused.length) proposed.uploads = proposed.uploads?.filter((upload) => !unused.includes(upload));
        const result = await store.compareAndWrite(base.revision, proposed).catch(() =>
          store.compareAndWrite(base.revision, proposed));
        if (result.current) receive(result.current);
        if (result.saved) {
          const remaining = new Set(proposed.uploads?.map(({ id }) => id));
          for (const { id } of [...unused, ...staged]) {
            if (!remaining.has(id)) void attachments?.discard(id).catch(() => undefined);
          }
          return true;
        }
        const current = result.current;
        // A Windows folder refresh can acknowledge the previous move while Undo is being applied.
        // Retry against that newer journal only when the collection and its Undo snapshot are unchanged.
        if (!windowsDesktop || !current || current.token !== base.token ||
          collectionFiles.some((file) => current.snapshot.collection[file] !== base.snapshot.collection[file]) ||
          undoSnapshotKey(current.snapshot) !== undoSnapshotKey(base.snapshot)) break;
        base = current;
      }
      setError('The collection changed in another window. Review the latest data and try again.');
      return false;
    } catch (failure) {
      setError((windowsDesktop || staged.length) && failure instanceof Error ? failure.message : 'The collection could not be saved. Try again.');
      return false;
    } finally {
      saving.current = false;
    }
  }

  function browse(name: ListPage, projectRaw?: string): Page {
    return projectRaw === undefined ? list(name) : { kind: 'project', raw: projectRaw };
  }

  function rememberDesktopRecordFocus(item?: LocatedRecord, trigger?: HTMLButtonElement) {
    if (windowsDesktop && item) editorFocusReturn.current = { trigger, key: recordKey(item) };
  }

  function closeMoveChooser(chooser: Extract<Page, { kind: 'chooseMove' }>) {
    rememberDesktopRecordFocus(chooser.item, chooser.desktopTrigger);
    navigate(browse(chooser.from, chooser.fromProject));
  }

  function backFromEditor(editor: Extract<Page, { kind: 'editor' }>, draft?: string) {
    if (saving.current) return;
    const { destination, from, fromProject, item, returnTo, shared, desktopTrigger } = editor;
    if (item && item.file !== destination) {
      navigate({ kind: 'chooseMove', from, fromProject, item, draft, desktopTrigger });
    } else {
      rememberDesktopRecordFocus(item, desktopTrigger);
      navigate(shared ? { kind: 'share', from, draft: shared.draft } : returnTo ?? browse(from, fromProject));
    }
  }

  async function commit(collection: Collection, message: string, pageAfter: Page, proof?: OccurrenceProof, staged?: AttachmentUpload[], shareId?: string) {
    const changed = collectionFiles.some((file) => collection[file] !== state.collection[file]);
    if (!changed) {
      navigate(pageAfter);
      return;
    }
    const candidates = [...(state.occurrences ?? []), ...(proof ? [proof] : [])];
    const updatedRows = candidates.length ? readRecords(collection) : [];
    const occurrences = candidates.filter((candidate) => unchangedSuccessor(updatedRows, candidate));
    if (await persist({
      collection, occurrences, ticklerHold: retainedTicklerHold(collection, localDate(), state.ticklerHold),
      undo: { ...groupedUndo(state.undo, !!undoNotice, snapshot(), message), noticeUntil: Date.now() + undoNoticeTimeout() },
    }, 'edit', staged, shareId)) {
      navigate(pageAfter);
      if (shareId) void finishShare(shareId).catch(() => undefined);
      return true;
    }
    return false;
  }

  async function finishShare(id: string) {
    await removeSharedDraft(id);
    setSharedDrafts((drafts) => drafts.filter((draft) => draft.id !== id));
  }

  async function saveShared(page: Extract<Page, { kind: 'share' }>, description: string, links: string[], destination: EditableFile) {
    const { draft, from } = page;
    if (draft.files.length && !attachments) throw new Error('Shared files cannot be saved in the test collection. Discard this share and share the text alone.');
    const files = [];
    for (const file of draft.files) files.push((await attachments!.stageSharedFile(draft.id, file.id)).file);
    const { raw, uploads } = prepareSharedRecord(description, links, files, occupiedAttachmentPaths(journal), localDate());
    if (destination !== 'inbox.txt') {
      navigate({ kind: 'editor', from, destination, shared: { draft, raw, uploads } });
      return;
    }
    const collection = saveRecord(state.collection, { destination, raw });
    await commit(collection, 'Added to Inbox', list('inbox.txt'), undefined, uploads, draft.id);
  }

  async function discardShared(page: Extract<Page, { kind: 'share' }>) {
    await finishShare(page.draft.id);
    for (const { id } of page.draft.files) void attachments?.discard(id).catch(() => undefined);
    navigate(list(page.from));
  }

  async function importDesktopFiles(paths?: string[]) {
    if (!attachments || !journal.webdav) return;
    const occupied = occupiedAttachmentPaths(journal);
    const chosen = await (paths ? Promise.resolve(undefined) : attachments.pick()).catch((failure) => {
      setError(failure instanceof Error ? failure.message : 'The file picker could not be opened.');
      return undefined;
    });
    const sources = paths ?? (chosen?.file ? [undefined] : []);
    if (!sources.length) return;
    setError('');
    let collection = state.collection;
    let focusItem: LocatedRecord | undefined;
    const failures: string[] = [];
    for (const source of sources) {
      let stagedId: string | undefined;
      try {
        const file = source ? (await stageDesktopFile(source)).file : chosen?.file;
        if (!file) continue;
        stagedId = file.id;
        await preflightFolderWrite(journal.webdav.account.endpoint, ['inbox.txt']);
        let imported = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const { raw, uploads } = prepareSharedRecord(file.name, [], [file], occupied, today);
          const path = attachmentPath(uploads[0].path);
          if (!path) throw new Error('The imported file name is invalid.');
          if (await attachments.upload(file.id, path, false) === 'collision') continue;
          collection = saveRecord(collection, { destination: 'inbox.txt', raw });
          focusItem = readRecords(collection).find((row) => row.file === 'inbox.txt' && metadataValues(row, 'file').includes(uploads[0].path));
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
    if (collection !== state.collection) {
      const saved = await commit(collection, 'Imported into Inbox', focusItem ? {
        kind: 'editor', from: 'inbox.txt', destination: 'inbox.txt', item: focusItem, openDetails: true,
      } : list('inbox.txt'));
      if (!saved) setError('The copied file is in files/, and the collection could not save the Inbox item.');
    }
    if (failures.length) setError([...new Set(failures)].join(' '));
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
      if (staged.length) throw new Error('Save the move before attaching new files to the record.');
      void saveTransfer((current) => beginMoveToList(current, account, event, id, destination, raw, links, newProjects, confirmedCalendarFields))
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

  async function relink(row: LocatedRecord, index: number, path: string | null) {
    try {
      const collection = replaceFileLink(state.collection, row, index, path);
      if (collection[row.file] === state.collection[row.file]) return true;
      const saved = await persist({ ...state, collection, undo: {
        ...snapshot(), message: path ? 'File link updated' : 'File link removed', noticeUntil: Date.now() + undoNoticeTimeout(),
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
    if (!state.undo) return;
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
  const desktopSettingsOpen = windowsDesktop && page.kind === 'settings';
  const desktopViewOrigin = windowsDesktop && page.kind === 'views' && page.editing ? page.origin : undefined;
  const desktopContext = page.kind === 'context' ? page : desktopViewOrigin?.kind === 'context' ? desktopViewOrigin : desktopEditor && page.returnTo?.kind === 'context' ? page.returnTo : undefined;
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
  const currentList = page.kind === 'list' ? page.name : desktopViewOrigin?.kind === 'list' ? desktopViewOrigin.name : (desktopEditor && !desktopContext && !shownSearch && !shownCalendar) || desktopMove ? page.from
    : reviewOrigin?.kind === 'list' ? reviewOrigin.name : null;
  const fromReview = !!currentList && reviewReturn.current?.name === currentList;
  const dueReview = windowsDesktop && currentList === 'Home' && !reviewActive
    ? openWeeklyReviews(records).find((row) => {
      const review = weeklyReview(row);
      return review?.path === samplePath && review.date <= today;
    }) : undefined;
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
      const detail = projectDetails(row, records, actions);
      return { ...row, completionBlock: actions.completionBlock(row),
        needsAttention: detail.needsAttention,
        reason: detail.reason || (detail.needsAttention ? windowsDesktop ? 'Needs a next step' : 'Needs an available action or waiting item' : undefined) };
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
  const projectCoverageMessage = allActiveProjectsCovered ? 'All active projects have a next action or a waiting item.' : '';
  const projectAvailabilityFilter = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  const shell = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [checklistsFooter, setChecklistsFooter] = useState<HTMLElement | null>(null);
  const [reviewFooter, setReviewFooter] = useState<HTMLElement | null>(null);
  const homeOrigin = useRef<{ list: ListPage; scrollTop: number } | null>(null);
  const wasHome = useRef(true);
  const settingsOrigin = useRef<number | null>(null);
  const queryReturn = useRef<{ page: QueryPage; key: string; top: number } | null>(null);
  const projectOrigin = useRef<QueryPage | null>(null);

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
    if (page.kind === 'settings') shell.current?.querySelector<HTMLElement>('#settings-heading')?.focus();
    if (page.kind === 'weeklyReview') shell.current?.querySelector<HTMLElement>('#weekly-review-heading')?.focus();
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
    const heading = header.current?.querySelector('h1');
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
  }, [currentList]);

  // The pane can close without changing currentList. Restore the record after route-level focus handling.
  useLayoutEffect(() => {
    const origin = editorFocusReturn.current;
    if (!origin) return;
    editorFocusReturn.current = undefined;
    const trigger = origin.trigger?.isConnected ? origin.trigger : shell.current?.querySelector<HTMLButtonElement>(
      `[data-desktop-record="${CSS.escape(origin.key)}"], [data-query-record="${CSS.escape(origin.key)}"]`,
    );
    if (trigger) trigger.focus({ preventScroll: true });
    else if (document.activeElement === document.body) header.current?.querySelector('h1')?.focus();
  }, [page]);

  function openHomeList(name: ListPage) {
    if (name === 'done.txt') setArchiveLimit(archiveBatchSize);
    homeOrigin.current = { list: name, scrollTop: content.current?.scrollTop ?? 0 };
    navigate(list(name));
  }

  const matchingProjects = page.kind === 'project'
    ? records.filter((row) => row.file === 'projects.txt' && row.raw === page.raw && row.record.status === 'open')
    : [];
  const project = matchingProjects.length === 1 ? matchingProjects[0] : undefined;
  const detail = project ? projectDetails(project, records, actions) : undefined;
  const projectCompletionBlock = project && actions.completionBlock(project);
  const projectFiles = windowsDesktop && project && detail ? [project, ...detail.available, ...detail.blocked, ...detail.waiting]
    .map((row) => ({ row, paths: metadataValues(row, 'file') })).filter(({ paths }) => paths.length > 0) : [];

  function edit(item: LocatedRecord, from: ListPage, fromProject?: string, returnTo?: QueryPage) {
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

  function move(item: LocatedRecord, from: ListPage, fromProject?: string) {
    if (inTransfer(item)) { setError(transferLock); return; }
    const desktopTrigger = windowsDesktop && document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined;
    navigate({ kind: 'chooseMove', from, item, fromProject, desktopTrigger });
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

  function addSubtask(parent: LocatedRecord, from: ListPage, fromProject?: string) {
    if (inTransfer(parent)) { setError(transferLock); return; }
    navigate({ kind: 'editor', from, destination: 'todo.txt', parent, fromProject });
  }

  function applyClose(
    item: LocatedRecord, outcome: 'completed' | 'cancelled', from: ListPage, fromProject?: string,
    descendants?: DescendantChoice, cancelExclusive?: boolean, recurrence?: RecurrenceSelection,
  ) {
    try {
      const { collection, proof } = closeRecordChange(state.collection, item, { ...availability, outcome, date: localDate(), descendants, cancelExclusive, recurrence });
      const message = proof ? 'Completed · next occurrence created'
        : outcome === 'completed' ? 'Completed and archived' : 'Cancelled and archived';
      if (outcome === 'completed') completionHaptic();
      void commit(collection, message, browse(from, item.file === 'projects.txt' ? undefined : fromProject), proof);
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function applyDelete(item: LocatedRecord, from: ListPage, fromProject?: string) {
    try {
      void commit(deleteRecord(state.collection, item, true), item.file === 'projects.txt' ? 'Project deleted' : 'Item deleted',
        browse(from, item.file === 'projects.txt' ? undefined : fromProject));
    } catch (failure) {
      if (failure instanceof Error) setError(failure.message);
    }
  }

  function lifecycle(item: LocatedRecord, action: LifecycleAction, from: ListPage, fromProject?: string) {
    if (inTransfer(item)) { setError(transferLock); return; }
    function confirmRecord(request: NonNullable<typeof recordDialog>['request']) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const menu = active?.closest('details');
      if (menu) menu.open = false;
      setError('');
      setRecordDialog({ item, from, fromProject, request, trigger: menu?.querySelector('summary') ?? active });
    }
    try {
      if (typeof action === 'object') {
        void commit(keepDateValue(state.collection, item, action.keep, action.index),
          action.keep === 't' ? 'Start date kept' : 'Due date kept', browse(from, fromProject));
      } else if (action === 'skipReview') {
        void commit(skipWeeklyReview(state.collection, item, localDate()), 'Weekly Review rescheduled', browse(from, fromProject));
      } else if (action === 'unlinkParent') {
        void commit(removeParentLink(state.collection, item), 'Parent link removed', browse(from, fromProject));
      } else if (action === 'unlinkMissing') {
        if (unconfirmedList) throw new Error(`Sync ${unconfirmedList} before removing an unconfirmed prerequisite.`);
        void commit(removeMissingPrerequisites(state.collection, item), 'Dependency removed', browse(from, fromProject));
      } else if (action === 'restore') {
        const destination = archiveOrigin(item);
        if (!destination) throw new Error('This archive entry has no valid original list.');
        const proof = verified.get(item.raw);
        const duplicate = canRestoreAsDuplicate(item) && !proof;
        const collection = restoreRecord(state.collection, item, duplicate ? { duplicateOn: localDate() } : { proof });
        const destinationName = listTitle(destination);
        const message = duplicate ? `Added as a new action to ${destinationName}` : `Restored to ${destinationName}`;
        void commit(collection, message, list('done.txt'));
      } else if (action === 'delete' || action === 'cancel') {
        const request: DestructiveRequest = action === 'delete'
          ? { kind: 'delete', ...deletionImpact(state.collection, item) }
          : { kind: 'cancel', ...closureImpact(state.collection, item) };
        confirmRecord(request);
      } else {
        const reason = actions.completionBlock(item);
        if (reason) throw new Error(reason);
        const impact = closureImpact(state.collection, item, today, availability);
        if (!impact.descendants && item.file !== 'projects.txt' && !impact.recurrenceWarning && !impact.recurrenceChoices) {
          applyClose(item, 'completed', from, fromProject);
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

  // Closed lines (`x …`) that another tool left outside done.txt: shown in their
  // own list and in the Archive, so they can be archived with the right from:.
  const legacy = currentList && currentList !== 'Home' && currentList !== 'Next Actions' && !showUncoveredProjects
    ? selectViewRows(records.filter((row) => row.file !== 'done.txt' && row.record.status !== 'open' &&
      (currentList === 'done.txt' || row.file === currentList || (currentList === 'todo.txt' && row.file === 'todo.txt'))), activeFilters, today)
    : [];

  const settingsButton = currentList && (
    <button type="button" className="text-button header-settings" aria-label="Settings" data-open-settings onClick={() => {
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
    .filter((row) => projectDetails(row, records, actions).needsAttention).length : 0;
  const homeOverdueCount = windowsDesktop && currentList === 'Home' ? actions.next.filter(actionOverdue).length : 0;
  const homeFollowUpCount = windowsDesktop && currentList === 'Home' ? listRecords(records, 'waitingfor.txt').filter(followUpToday).length : 0;

  const editingItem = page.kind === 'editor' ? page.item : undefined;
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
          calendarOccurrence={page.calendarTransfer?.event.recurring}
          calendarDueDate={page.calendarTransfer?.event.lastDate}
          calendarFieldLoss={page.calendarTransfer && eventListFieldLoss(page.calendarTransfer.event, page.calendarTransfer.copy)}
          today={today}
          records={records}
          savedContexts={savedContexts}
          initialProject={page.initialProject}
          initialContext={page.initialContext}
          focusField={page.focusField}
          desktopMoveItem={windowsDesktop && page.item && page.item.file === page.destination ? (description, toCalendar) => {
            const item = page.item!;
            if (toCalendar) {
              try {
                transferableRecord(state.collection, item, true);
                navigate({ kind: 'moveToCalendar', from: page.from, fromProject: page.fromProject, item, draft: description });
              } catch (failure) { if (failure instanceof Error) setError(failure.message); }
            } else navigate({ kind: 'chooseMove', from: page.from, fromProject: page.fromProject, item, draft: description, desktopTrigger: page.desktopTrigger });
          } : undefined}
          desktopCalendarWritable={canMoveToCalendar}
          openDetails={page.openDetails}
          destinationOptions={page.calendarTransfer ? transferListDestinations : undefined}
          changeDestination={page.chooseDestination || windowsDesktop && page.calendarTransfer
            ? (destination) => setPage({ ...page, destination }) : undefined}
          parent={page.parent}
          subtasks={page.item ? actions.childrenOf.get(recordKey(page.item)) : undefined}
          canGoBack={() => !saving.current}
          onCancel={(description) => backFromEditor(page, description)}
          onError={setError}
          onSave={(raw, remove, links, staged, newProjects, confirmedCalendarFields) =>
            applyEditor(page, raw, remove, links, staged, newProjects, confirmedCalendarFields)}
        />
  );

  function closeSettings(settings: Extract<Page, { kind: 'settings' }>) {
    if (settings.calendarOrigin) navigate(settings.calendarOrigin);
    else if (settings.section) navigate({ kind: 'settings', from: settings.from });
    else navigate(windowsDesktop ? desktopSettingsOrigin.current : list(settings.from));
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
          openStep: (destination, step) => void openReviewStep(checklistReview, destination, step),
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

  const workspace = (
    <main className="shell workspace" ref={shell} inert={desktopEditor || undefined}
      onPointerDown={windowsDesktop ? startRecordDrag : undefined} onPointerMove={windowsDesktop ? trackRecordDrag : undefined}
      onPointerUp={windowsDesktop ? (event) => endRecordDrag(event, true) : undefined}
      onPointerCancel={windowsDesktop ? (event) => endRecordDrag(event) : undefined}
      onLostPointerCapture={windowsDesktop ? (event) => endRecordDrag(event) : undefined}
      onClickCapture={windowsDesktop ? (event) => {
        if (suppressDragClick.current && event.detail) { event.preventDefault(); event.stopPropagation(); suppressDragClick.current = false; }
      } : undefined}>
      <div className={desktopSettingsOpen && page.section ? 'page-content desktop-settings-section' : 'page-content'} ref={content}>
      <p className="projects-coverage-announcement" role="status">{projectCoverageMessage}</p>
      {currentList && (
        <header className={`page-header${windowsDesktop ? ' desktop-list-header' : ''}`} ref={header}>
          {currentList !== 'Home' && (
            <div className="title-row desktop-list-back">
              <button type="button" className={windowsDesktop ? 'text-button desktop-back' : 'text-button'}
                onClick={() => page.kind === 'list' && (windowsDesktop ? navigate(list('Home')) : leaveList(page, 'Home'))}>
                <ArrowLeft aria-hidden size="1em" /> {windowsDesktop ? 'Back to Home' : fromReview ? 'Weekly Review' : 'Home'}
              </button>
              {!windowsDesktop && settingsButton}
            </div>
          )}
          <div className="title-row desktop-list-title">
            {currentList === 'Home' && !windowsDesktop ? <BrandHeading tabIndex={-1} /> : <h1 tabIndex={-1}>{subset === 'overdue' ? 'Overdue next actions' : subset === 'follow-ups' ? 'Follow-ups today' : currentList === 'Home' ? 'Home' : listTitle(currentList)}</h1>}
            {!syncPanel && <span className="preview-label">Test collection</span>}
            <div className="desktop-list-tools">
            <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: windowsDesktop && page.kind === 'list' ? page : list(currentList) })}>
              <Search aria-hidden size={18} /> Search
            </button>
            {windowsDesktop && <button type="button" className="primary desktop-new-item" onClick={() => navigate({
              kind: 'editor', from: currentList, destination: captureStart(currentList), chooseDestination: true,
              returnTo: page.kind === 'list' ? page : undefined,
            })}>
              New Item
            </button>}
            {currentList === 'Home' && !windowsDesktop && settingsButton}
            </div>
          </div>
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
        onSelect={(fresh) => void launchReview(reviewChoice.back, undefined, reviewChoice, fresh)} />}
      {page.kind === 'settings' && <header className="page-header">
        <button type="button" className="text-button" data-android-back onClick={() => closeSettings(page)}><ArrowLeft aria-hidden size={18} /> Back</button>
        <h1 id="settings-heading" tabIndex={-1}>{page.section ?? 'Settings'}</h1>
      </header>}
      {desktopSettingsOpen && page.section && <DesktopSettingsCategories active={page.section}
        open={(section) => navigate({ ...page, section })} />}
      {syncPanel?.(journal, receive, currentList === 'Home' ? 'home' : currentList ? 'list' :
        page.kind === 'views' ? 'views' : page.kind === 'settings' && (!windowsDesktop || page.section === 'Storage') ? 'settings' : null,
        reportUnreadableList)}
      {storage === 'webdav' && page.kind === 'list' && page.name === 'Home' && <CollectionDiagnostics problems={collectionProblems} action={({ file, line, text }) => {
        const row = records.find((item) => item.file === file && item.line === (line ?? 0) - 1 && item.raw === text);
        const destination = row?.file;
        if (!row || !destination || destination === 'done.txt' || row.record.status !== 'open') return <p>Edit this line in the source file, then refresh.</p>;
        return <button type="button" className="text-button" aria-label={`Review ${file}, line ${line}`} onClick={() => {
          if (inTransfer(row)) { setError(transferLock); return; }
          navigate({ kind: 'editor', from: 'Home', item: row, destination, startInPlainText: true });
        }}>Review line</button>;
      }} />}
      {page.kind === 'settings' && windowsDesktop && (page.section === 'Calendar' ? calendarSettings
        : page.section === 'Contexts' ? <ContextSettings entries={contexts} onChange={saveContext} onAdd={(name) => saveContext(null, name)} />
          : page.section === 'Appearance' ? <AppearanceSettings desktop />
            : !page.section && <DesktopSettings folder={journal.webdav?.account.endpoint.split(/[\\/]/u).at(-1)}
              setup={openDesktopSetup}
              calendars={calendarState?.sources.flatMap(({ account }) => account ? [account.provider === 'local' ? 'Local calendar' : 'CalDAV'] : []).join(' · ') || 'Not connected'}
              contexts={contexts.filter(({ name }) => !isEnergyContext(name)).length}
              schedule={weeklySettings.enabled ? weeklyReviewDays[weeklySettings.day] : 'Off'}
              appearance={{ system: 'System', light: 'Light', dark: 'Dark', amoled: 'True black' }[readAppearance()]}
              open={(section) => {
                if (section === 'Help') { desktopHelpOrigin.current = page; navigate({ kind: 'help', from: page.from }); }
                else if (section === 'Weekly Review') navigate({ kind: 'weeklyReview', from: page.from });
                else navigate({ ...page, section });
              }} />)}
      {page.kind === 'settings' && !windowsDesktop && <>
        {calendarSettings}
        {checklists && <section className="settings-section">
          <button type="button" className="list-link" onClick={() => navigate({ kind: 'weeklyReview', from: page.from })}>
            Weekly Review <span>{weeklySettings.enabled ? weeklyReviewDays[weeklySettings.day] : 'Off'} <ChevronRight aria-hidden size={16} /></span>
          </button>
        </section>}
        <ContextSettings entries={contexts} onChange={saveContext} onAdd={(name) => saveContext(null, name)} />
        <AppearanceSettings desktop={windowsDesktop} />
        {reminders && <ReminderSettings syncProblem={reminderError || calendarReminderError} />}
        <section className="settings-section">
          <button type="button" className="list-link" onClick={() => navigate({ kind: 'help', from: page.from })}>
            Help <ChevronRight aria-hidden size={16} />
          </button>
        </section>
        <p className="settings-version">PlainDo {appVersion}</p>
      </>}
      {page.kind === 'help' && (windowsDesktop ? <DesktopHelp onBack={() => navigate(desktopHelpOrigin.current)} />
        : <Help storage={storage} onBack={() => navigate({ kind: 'settings', from: page.from })} />)}
      {page.kind === 'weeklyReview' && checklists && <WeeklyReviewSettings initial={weeklySettings} footer={checklistsFooter}
        onBack={() => navigate({ kind: 'settings', from: page.from })}
        onSave={(settings) => saveWeeklyReview(settings, page.from)} />}
      {currentList === 'Home' && <PendingFileDestinations />}
      {currentList && unfiled[0] && <button className="text-button" type="button" onClick={() => {
        presentedShares.current.add(unfiled[0].id);
        navigate({ kind: 'share', from: currentList, draft: unfiled[0] });
      }}>Open shared item{unfiled.length > 1 ? ` (${unfiled.length})` : ''}</button>}

      {shownChecklists && checklists && <ChecklistsScreen files={checklists} footer={checklistsFooter}
        backLabel={shownChecklists.back ? 'Weekly Review' : 'Home'}
        reviewProgress={reviewActive ? reviewProgress : undefined}
        reviewAction={windowsDesktop && !shownChecklists.back && <button type="button" className="text-button desktop-secondary-button"
          disabled={reviewBusy || !!desktopReview} onClick={() => void launchReview(shownChecklists)}>
          <ClipboardCheck aria-hidden size="1.1em" /> {reviewActive ? 'Continue Weekly Review' : 'Start Weekly Review'}
        </button>}
        onOpen={(path, notice) => navigate({ kind: 'checklist', path, notice, back: shownChecklists })} onBack={() => navigate(shownChecklists.back ?? list('Home'))} />}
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
        <ViewEditor key={page.id ?? 'new'} view={activeView} initialFilters={page.filters} records={records} matchRecords={matchRecords}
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
        <button type="button" className="text-button" onClick={() => navigate(list('Home'))}>
          <ArrowLeft aria-hidden size={18} /> Home
        </button>
        <div className="title-row">
          <h1 tabIndex={-1}>@{desktopContext.name}</h1>
          <button type="button" className="text-button search-trigger" onClick={() => navigate({ kind: 'search', from: desktopContext })}>
            <Search aria-hidden size={18} /> Search
          </button>
          <button type="button" className="primary desktop-new-item" onClick={() => navigate({
            kind: 'editor', from: 'Next Actions', destination: 'todo.txt', initialContext: desktopContext.name, returnTo: desktopContext,
          })}>New Item</button>
        </div>
        <DesktopFilters key={desktopContext.name} quick={false} filters={selectedContextFilters} records={contextRows} matches={contextMatches.length}
          onChange={(filters) => setContextFilters({ ...contextFilters, [desktopContext.name]: filters })}
          onSave={() => navigate({ kind: 'views', editing: true, origin: desktopContext,
            filters: { ...selectedContextFilters, sources: ['todo.txt'], availableOnly: true, context: desktopContext.name } })} />
        {contextMatches.length > 0 && <ResultRows rows={contextMatches} explainAvailability={explainAvailability} onOpen={(item) => openResult(item, desktopContext)} showSource={false} />}
      </section>}
      {page.kind === 'closedRecord' && <section className="query-screen">
        <button type="button" className="text-button" onClick={() => navigate(page.from)}><ArrowLeft aria-hidden size={18} /> Back</button>
        <h1 tabIndex={-1}>{page.source.record.description}</h1>
        <p>{listTitle(page.source.file)}</p>
        {records.some((row) => recordKey(row) === recordKey(page.source) && row.raw === page.source.raw)
          ? <pre className="view-record-text">{page.source.raw}</pre> : <p>This record changed. Return to the results to see the latest version.</p>}
        <button type="button" className="text-button" onClick={() => {
          if (page.source.file === 'done.txt') setArchiveLimit(archiveBatchSize);
          navigate(list(page.source.file));
        }}>Open original list</button>
      </section>}

      {recordDialog && (recordDialog.request.kind === 'complete' ? (
        <CompletionDialog item={recordDialog.item} request={recordDialog.request} trigger={recordDialog.trigger}
          onCancel={() => setRecordDialog(undefined)} onClose={(choice, exclusive, recurrence) => {
            setRecordDialog(undefined);
            applyClose(recordDialog.item, 'completed', recordDialog.from, recordDialog.fromProject, choice, exclusive, recurrence);
          }} />
      ) : <DestructiveDialog item={recordDialog.item} request={recordDialog.request} trigger={recordDialog.trigger}
        onDismiss={() => setRecordDialog(undefined)} onConfirm={(exclusive) => {
          const { item, request, from, fromProject } = recordDialog;
          setRecordDialog(undefined);
          if (request.kind === 'delete') applyDelete(item, from, fromProject);
          else if (request.kind === 'cancel') applyClose(item, 'cancelled', from, fromProject, request.descendants ? 'cancel' : undefined, exclusive);
        }} />)}
      {page.kind === 'capture' && (
        <CaptureForm from={page.from} onCancel={() => navigate(list(page.from))} onDestination={setCaptureDestination}
          onSave={(value, destination) => capture(page.from, value, destination)} />
      )}
      {page.kind === 'share' && <SharedCapture key={page.draft.id} draft={page.draft}
        onBack={() => navigate(list(page.from))} onDiscard={() => discardShared(page)}
        onSave={(description, links, destination) => saveShared(page, description, links, destination)} />}
      {shownCalendar && (calendarState
        ? <CalendarHome reviewRange={shownCalendar.range} connectOnOpen={shownCalendar.connectOnOpen}
          shortcutClose={() => navigate(shownCalendar.back ?? list('Home'))}
          onManage={windowsDesktop ? (range) => navigate({
            kind: 'settings', from: 'Home', section: 'Calendar', calendarOrigin: { ...shownCalendar, range },
          }) : undefined} />
        : <section className="query-screen">
          <button type="button" className="text-button" onClick={() => navigate(shownCalendar.back ?? list('Home'))}>
            <ArrowLeft aria-hidden size={18} /> {shownCalendar.back ? 'Weekly Review' : 'Home'}
          </button>
          <h1>Calendar</h1>
          <p>Calendar is unavailable in the test collection.</p>
        </section>)}
      {page.kind === 'chooseMove' && !windowsDesktop && (
        <div>
          <button type="button" className="text-button" data-android-back onClick={() => navigate(browse(page.from, page.fromProject))}><ArrowLeft aria-hidden size={18} /> Cancel</button>
          <h1 id="move-destination-heading" tabIndex={-1}>Move to</h1>
          <ul className="records destination-list">
            {editableFiles.filter((file) => canMoveRecordTo(page.item.file, file)).map((destination) => (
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
        close={() => closeMoveChooser(page)}
        destinations={[
          ...editableFiles.filter((file) => canMoveRecordTo(page.item.file, file) && file !== page.item.file)
            .map((file) => ({ value: file, label: listTitle(file) })),
          ...(page.item.file !== 'projects.txt' && journal.webdav && calendarState ? [{ value: 'calendar' as const, label: 'Calendar' }] : []),
        ]}
        choose={(destination) => {
          if (destination !== 'calendar') navigate({ ...page, kind: 'editor', destination,
            focusField: destination === 'ticklers.txt' && !page.item.record.metadata.some(({ key }) => key === 't') ? 't' : undefined });
          else openCalendarTransfer(page, document.querySelector<HTMLButtonElement>('.desktop-move-form button[type=submit]'));
        }}>
        {moveConnect && <CalendarConnection needsWritable trigger={moveConnect} onClose={() => setMoveConnect(undefined)}
          onDone={() => { setMoveConnect(undefined); navigate({ ...page, kind: 'moveToCalendar' }); }} />}
      </DesktopMove>}
      {page.kind === 'moveToCalendar' && calendarState?.account && (() => {
        const cancel = () => navigate(windowsDesktop ? browse(page.from, page.fromProject) : { ...page, kind: 'chooseMove' });
        const fields = calendarFieldLoss(page.item);
        const eventEditor = <EventEditor account={calendarState.account} date={page.date ?? today}
          initialDraft={calendarMoveDraft(page)}
          onCancel={cancel} fieldLoss={windowsDesktop || fields.length ? fields : undefined} mobileTransfer={!windowsDesktop}
          onSave={() => navigate(list('Home'))} saveEvent={calendarState.sync.save}
          transfer={async (id, draft: EventDraft) => {
            const account = calendarState.sourceFor(draft.calendar)?.account;
            if (!account) throw new Error('Reconnect the calendar account before moving the record.');
            await saveTransfer((current) => beginMoveToCalendar(current, account, page.item, id, draft, true));
          }}
        />;
        return windowsDesktop ? <DesktopCalendarMove close={cancel}>{eventEditor}</DesktopCalendarMove> : eventEditor;
      })()}
      {page.kind === 'chooseCalendarList' && <section>
        <button type="button" className="text-button" onClick={() => navigate(page.returnTo ?? list('Home'))}><ArrowLeft aria-hidden size={18} /> Cancel</button>
        <h1>{page.copy ? 'Copy to list' : 'Move to list'}</h1>
        <ul className="records destination-list">
          {transferListDestinations.map((destination) => <li key={destination}>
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
              <button type="button" className={windowsDesktop ? 'text-button desktop-back' : 'text-button'} data-android-back onClick={() => navigate(projectOrigin.current ?? list('projects.txt'))}>
                <ArrowLeft aria-hidden size={18} /> {windowsDesktop || projectOrigin.current ? 'Back' : 'Projects'}
              </button>
              {project && <details className="row-menu project-menu">
                <summary aria-label="Project actions"><Ellipsis aria-hidden size={20} /></summary>
                <div className="row-menu-content">
                  <button type="button" className="text-button" onClick={() => edit(project, 'projects.txt', project.raw, projectOrigin.current ?? undefined)}>Edit project</button>
                  <button type="button" className="text-button" onClick={() => move(project, 'projects.txt', project.raw)}>Move to</button>
                  <button type="button" className="text-button" disabled={!!projectCompletionBlock}
                    onClick={() => lifecycle(project, 'complete', 'projects.txt', project.raw)}>Complete project</button>
                  <button type="button" className="text-button destructive-action" onClick={() => lifecycle(project, 'cancel', 'projects.txt', project.raw)}>Cancel project</button>
                  <button type="button" className="text-button destructive-action" onClick={() => lifecycle(project, 'delete', 'projects.txt', project.raw)}>Delete project</button>
                </div>
              </details>}
            </div>
            {project && detail ? (
              <div className="project-summary">
                <h1 tabIndex={-1}>{project.record.description || project.raw}</h1>
                {detail.tag && !windowsDesktop && <p className="destination">+{detail.tag}</p>}
                {!!detail.needsAttention && <p className="project-attention">
                  {detail.blocked.length ? 'No available actions or waiting items.' : 'No actions or waiting items yet.'}
                </p>}
                {(projectCompletionBlock || detail.reason) && <p className="error">{projectCompletionBlock || detail.reason}</p>}
                <div className="project-header-actions">
                  {windowsDesktop && <button type="button" className="text-button" onClick={() => edit(project, 'projects.txt', project.raw, projectOrigin.current ?? undefined)}>Edit project</button>}
                  {detail.tag && <button type="button" className="primary" onClick={() => navigate({
                    kind: 'editor', from: 'projects.txt', fromProject: project.raw, destination: 'todo.txt', initialProject: detail.tag,
                  })}>{!windowsDesktop && <Plus aria-hidden size={18} />}New Action</button>}
                </div>
              </div>
            ) : <p className="empty">This project is unavailable.</p>}
          </header>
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
          {project && detail && ([
            { heading: 'Available actions', rows: detail.available },
            { heading: windowsDesktop ? 'Blocked or scheduled actions' : 'Blocked actions', rows: detail.blocked },
            { heading: 'Waiting For', rows: detail.waiting },
          ] as const).filter(({ heading, rows }) => rows.length > 0 || (heading === 'Waiting For' && detail.tag)).map(({ heading, rows }) => (
            <section key={heading}>
              <div className="title-row">
                <h2>{heading}</h2>
                {heading === 'Waiting For' && detail.tag && <button type="button" className="text-button" onClick={() => navigate({
                  kind: 'editor', from: 'projects.txt', fromProject: project.raw, destination: 'waitingfor.txt', initialProject: detail.tag,
                })}><Plus aria-hidden size={16} /> Add waiting item</button>}
              </div>
              {rows.length > 0 && <ul className="records">
                {rows.map((row) => (
                  <RecordRow key={recordKey(row)} row={row} today={today} compact showFiles={!windowsDesktop}
                    edit={(item) => edit(item, 'projects.txt', project.raw)}
                    move={(item) => move(item, 'projects.txt', project.raw)}
                    addSubtask={(item) => addSubtask(item, 'projects.txt', project.raw)}
                    lifecycle={(item, action) => lifecycle(item, action, 'projects.txt', project.raw)}
                  />
                ))}
              </ul>}
              {heading === 'Waiting For' && !rows.length && windowsDesktop && <p className="quiet-text">No waiting items yet.</p>}
            </section>
          ))}
        </div>
      )}
      {currentList === 'Home' && windowsDesktop && <section className="desktop-overview" aria-label="Collection overview">
        <button type="button" className="list-link" data-home-list="inbox.txt" onClick={() => openHomeList('inbox.txt')}>
          <span className="list-name"><Inbox aria-hidden size="1.1em" />Inbox</span><span className="desktop-overview-status">{count('inbox.txt')} to process <ChevronRight aria-hidden size="1em" /></span>
        </button>
        <button type="button" className="list-link" data-home-list="Next Actions" onClick={() => openHomeList('Next Actions')}>
          <span className="list-name"><Zap aria-hidden size="1.1em" />Next Actions</span><span className="desktop-overview-status">{count('Next Actions')} available <ChevronRight aria-hidden size="1em" /></span>
        </button>
        {homeOverdueCount > 0 && <button type="button" className="list-link desktop-overdue"
          onClick={() => navigate({ ...list('Next Actions'), subset: 'overdue' })}>{homeOverdueCount} overdue <ChevronRight aria-hidden size="1em" /></button>}
        {homeProjectCount > 0 && <button type="button" className="list-link" onClick={() => {
          setUncoveredProjectsOnly(true);
          navigate(list('projects.txt'));
        }}><span className="list-name"><Folder aria-hidden size="1.1em" />Projects</span>
          <span className="desktop-overview-status desktop-needs-step">{homeProjectCount} {homeProjectCount === 1 ? 'needs' : 'need'} a next step <ChevronRight aria-hidden size="1em" /></span></button>}
        {checklists && <button type="button" className="list-link" data-home-list="weekly-review"
          disabled={reviewBusy || !!desktopReview} onClick={() => void launchReview(list('Home'), dueReview)}>
          <span className="list-name"><ClipboardCheck aria-hidden size="1.1em" />Weekly Review</span>
          <span className="desktop-overview-status">{reviewActive ? 'Continue' : dueReview ? 'Due today' : 'Start'} <ChevronRight aria-hidden size="1em" /></span>
        </button>}
        {homeFollowUpCount > 0 && <button type="button" className="list-link"
          onClick={() => navigate({ ...list('waitingfor.txt'), subset: 'follow-ups' })}>
          <span className="list-name"><Hourglass aria-hidden size="1.1em" />Waiting For</span>
          <span className="desktop-overview-status">{homeFollowUpCount} {homeFollowUpCount === 1 ? 'follow-up' : 'follow-ups'} today <ChevronRight aria-hidden size="1em" /></span>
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
          {!windowsDesktop && calendar}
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
                    <span className="list-name"><Icon className="tile-icon" aria-hidden size={20} />{listNames[file]}</span>
                    <ChevronRight aria-hidden size={18} />
                  </button>
                </li>;
              })}
              {checklists && <li>
                <button className="list-link" data-home-list="checklists" onClick={() => navigate({ kind: 'checklists' })}>
                  <span className="list-name"><ClipboardCheck className="tile-icon" aria-hidden size={20} />Checklists</span>
                  <ChevronRight aria-hidden size={18} />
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
      {currentList === 'reference.txt' && windowsDesktop && attachments && <div className="desktop-filter-tools" aria-label="Reference views">
        <button type="button" className="desktop-filter-button" aria-pressed={!referenceFiles} onClick={() => setReferenceFiles(false)}>Records</button>
        <button type="button" className="desktop-filter-button" aria-pressed={referenceFiles} onClick={() => setReferenceFiles(true)}>Files</button>
      </div>}
      {currentList === 'reference.txt' && windowsDesktop && referenceFiles && attachments && journal.webdav &&
        <DesktopReference service={attachments} records={records} moveFile={(source, destination) => relocateDesktopFile({
          source, destination, endpoint: journal.webdav!.account.endpoint, service: attachments, store, receive,
        })} />}
      {currentList && currentList !== 'Home' && !(windowsDesktop && currentList === 'reference.txt' && referenceFiles && attachments) && <>
        {!subset && windowsDesktop && currentList === 'Next Actions' && <DesktopFilters quick filters={activeFilters} records={visibleRows}
          contexts={savedContexts.filter((name) => !isEnergyContext(name))} matches={listResults.length}
          onChange={(filters) => updateListOptions(currentList, filters)}
          onSave={() => navigate({ kind: 'views', editing: true, origin: list(currentList),
            filters: { ...activeFilters, sources: ['todo.txt'], availableOnly: true } })} />}
        {!subset && !windowsDesktop && <FilterPanel active={hasListFilters} resultCount={listResults.length} actions={<>
          <button type="button" className="text-button" onClick={() => updateListOptions(currentList, { sort: activeFilters.sort })}>Clear filters</button>
          <button type="button" className="text-button" onClick={() => navigate({ kind: 'views', editing: true, origin: list(currentList),
            filters: { ...activeFilters, sources: [currentList === 'Next Actions' ? 'todo.txt' : currentList],
              availableOnly: currentList === 'Next Actions' || undefined } })}>Save as view</button>
        </>}>
          <FilterFields records={listRows} filters={activeFilters}
            energy={currentList === 'Next Actions' || currentList === 'todo.txt'} archive={currentList === 'done.txt'}
            onChange={(next) => updateListOptions(currentList, next)} />
        </FilterPanel>}
        {!windowsDesktop && !subset && currentList === 'Next Actions' && listRows.length > 0 && <QuickFilters records={listRows} filters={activeFilters}
          shown={listResults.length} onChange={(next) => updateListOptions(currentList, next)} />}
        {isProjectsList && (windowsDesktop ? <div className="desktop-filter-tools" aria-label="Project view">
          <button type="button" className="desktop-filter-button" aria-pressed={!uncoveredProjectsOnly}
            onClick={() => setUncoveredProjectsOnly(false)}>All projects</button>
          <button type="button" className="desktop-filter-button" ref={projectAvailabilityFilter} aria-pressed={uncoveredProjectsOnly}
            onClick={() => setUncoveredProjectsOnly(true)}>Needs a next step ({uncoveredProjects.length})</button>
        </div> : (
          <div className="quick-filters">
            <button type="button" className="quick-filter project-availability-filter" ref={projectAvailabilityFilter} aria-pressed={uncoveredProjectsOnly}
              onClick={() => setUncoveredProjectsOnly((active) => !active)}>
              Without next action or waiting item <span aria-hidden="true">·</span> {uncoveredProjects.length}
            </button>
          </div>
        ))}
        {allActiveProjectsCovered ? <div className="empty">
          <p>{projectCoverageMessage}</p>
          <button type="button" className="text-button" onClick={() => {
            setUncoveredProjectsOnly(false);
            if (hasListFilters) updateListOptions('projects.txt', { sort: activeFilters.sort });
            projectAvailabilityFilter.current?.focus();
          }}>Show all projects</button>
        </div> : <RecordList
          page={currentList}
          rows={showUncoveredProjects ? uncoveredProjects : listResults}
          emptyMessage={showUncoveredProjects
            ? listRows.length ? 'No projects match this filter.' : 'No active projects.'
            : undefined}
          archiveLimit={archiveLimit}
          onShowMoreArchive={() => setArchiveLimit((limit) => limit + archiveBatchSize)}
          useDefaultOrder={!activeFilters.sort || activeFilters.sort === 'default'}
          clearFilters={hasListFilters && (currentList !== 'Next Actions' || listRows.length > 0)
            ? () => updateListOptions(currentList, { sort: activeFilters.sort }) : undefined}
          today={today}
          edit={(item) => {
            const review = currentList === 'Next Actions' && weeklyReview(item);
            if (review && review.path === samplePath) {
              if (fromReview && page.kind === 'list') leaveList(page, 'Home');
              else void launchReview(page, item);
              return;
            }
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
      {legacy.length > 0 && (
        <section aria-labelledby="legacy-closed">
          <h2 id="legacy-closed">{currentList === 'done.txt' ? 'Closed items outside the Archive' : 'Closed items in this list'}</h2>
          <ul className="records">
            {legacy.map((row) => {
              const priority = closedRecordPriority(row);
              return (
                <li key={recordKey(row)} className="record-row">
                  <div className="record-main">
                    <div className="record-summary">
                      <span className="record-title">{row.record.description || row.raw}</span>
                      <small className="record-metadata">
                        <span>{row.record.status === 'cancelled' ? 'Cancelled' : 'Completed'}</span>
                        {priority && <span data-tone="priority">({priority})</span>}
                        {row.record.closureDate && <span>Closed {row.record.closureDate}</span>}
                        {row.record.creationDate && <span>Created {row.record.creationDate}</span>}
                        {invalidLeadingDateLabels(row.record).map((label) => <span key={label}>{label}</span>)}
                        {currentList === 'done.txt' && <span>{listTitle(row.file)}</span>}
                      </small>
                      <ClosedRecordDiagnostics problems={reviewProblems.get(recordKey(row))} />
                    </div>
                  </div>
                  <button type="button" className="text-button" aria-label={`Archive ${row.record.description || row.raw}`} onClick={() => archiveLegacy(row)}>Archive</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {currentList === 'inbox.txt' && windowsDesktop && isTauri() && attachments &&
        <div className="desktop-import-row"><DesktopImport onImport={importDesktopFiles} /></div>}
      </div>
      {(shownChecklists || (page.kind === 'checklist' && !desktopReview) || page.kind === 'weeklyReview') && checklists &&
        <footer className="page-footer capture-dock" ref={setChecklistsFooter} />}
      {(currentList && (!windowsDesktop || undoNotice) || page.kind === 'editor' && !desktopEditor || page.kind === 'capture' || !windowsDesktop && page.kind === 'views' && page.editing || page.kind === 'project' && undoNotice) && (
        <footer className={`page-footer${currentList ? ' capture-dock' : ''}`}>
          {undoNotice && (currentList || page.kind === 'project') && (
            <div className="notice undo-notice" onFocus={() => holdUndo(true)} onBlur={() => holdUndo(false)}
              onPointerEnter={() => holdUndo(true)} onPointerLeave={() => holdUndo(false)}>
              <span role="status">{undoNotice.message}</span>
              <button type="button" onClick={() => { setUndoHeld(false); void undo(); }}>Undo</button>
            </div>
          )}
          {currentList && !windowsDesktop && <button type="button" className="primary capture-button" onClick={() => navigate({ kind: 'capture', from: currentList })}>
            <Plus aria-hidden size={18} /> New Item
          </button>}
          {page.kind === 'editor' && !desktopEditor && error && <p className="error editor-save-error" role="alert">{error}</p>}
          {page.kind === 'editor' && !desktopEditor && <button type="submit" form="record-editor" className="primary capture-button editor-save">
            {page.calendarTransfer ? page.calendarTransfer.copy ? 'Copy to list' : 'Confirm move to list' : page.item && page.item.file !== page.destination ? 'Move' : 'Save'}
          </button>}
          {page.kind === 'capture' && <button type="submit" form="capture-form" className="primary capture-button editor-save">
            {(captureDestination ?? captureStart(page.from)) === 'inbox.txt' ? 'Save to Inbox' : 'Continue'}
          </button>}
          {!windowsDesktop && page.kind === 'views' && page.editing &&
            <button type="submit" form="view-editor" className="primary capture-button editor-save">Save view</button>}
        </footer>
      )}
    </main>
  );

  return (
    <CalendarTransferContext.Provider value={journal.webdav ? {
      transfers,
      moveToList: (event, copy) => {
        const searchOrigin = page.kind === 'search' ? page : undefined;
        if (windowsDesktop) navigate({ kind: 'editor', from: 'Home', destination: 'inbox.txt', draft: listDraftForEvent(event),
          returnTo: shownCalendar ?? searchOrigin, calendarTransfer: { event, id: crypto.randomUUID(), copy } });
        else navigate({ kind: 'chooseCalendarList', event, copy, returnTo: shownCalendar ?? searchOrigin });
      },
    } : null}>
    {reminders && <CalendarNotifications today={today} onError={setCalendarReminderError} />}
    <AttachmentsContext.Provider value={attachments ? {
      service: attachments, uploads: journal.uploads ?? [], occupied: () => occupiedAttachmentPaths(journal),
      isServerRecord: (row) => !!journal.webdav && parseDocument(journal.webdav.files[row.file].text).lines.some(({ raw }) => raw === row.raw),
      relink, redirect: changeUploadDestination,
    } : null}>
    <ChecklistsContext.Provider value={checklists ? { files: checklists, open: (path, row) => {
      const review = row && weeklyReview(row);
      if (row && review?.path === samplePath && path === samplePath && review.date <= localDate()) {
        void launchReview(page, row);
        return;
      }
      navigate({ kind: 'checklist', path, back: page, review: review?.path === path && review.date <= localDate() ? review : undefined });
    } } : null}>
    <ActiveProjectsContext.Provider value={activeProjects}>
    <PendingTransfersContext.Provider value={transferRows}>
    <RecordDiagnosticsContext.Provider value={reviewProblems}>
    {windowsDesktop ? <DesktopFrame narrow={narrowDesktop}
      lists={[
        { label: 'Home', icon: House, current: currentList === 'Home', open: () => navigate(list('Home')) },
        ...(['inbox.txt', 'Next Actions', 'projects.txt'] as const).map((destination) => ({ label: listTitle(destination),
          icon: destination === 'Next Actions' ? Zap : listIcons[destination],
          current: currentList === destination || destination === 'projects.txt' && page.kind === 'project',
          open: () => openHomeList(destination), dropList: destination === 'Next Actions' ? undefined : destination })),
        { label: 'Calendars', icon: CalendarDays, current: !!shownCalendar, open: () => {
          if (page.kind !== 'calendarShortcut') navigate({ kind: 'calendarShortcut', back: page });
        } },
      ]}
      listGroup={[
        ...(['todo.txt', 'waitingfor.txt', 'somedaymaybe.txt', 'ticklers.txt', 'reference.txt', 'horizons.txt', 'done.txt'] as const).map((destination) => ({
          label: listTitle(destination), icon: listIcons[destination], current: currentList === destination, open: () => openHomeList(destination), dropList: destination === 'done.txt' ? undefined : destination,
        })),
        ...(checklists ? [{ label: 'Checklists', icon: ClipboardCheck,
          current: page.kind === 'checklists', open: () => navigate({ kind: 'checklists' }) }] : []),
      ]}
      contexts={contexts.filter(({ name }) => !isEnergyContext(name)).map(({ name }) => ({ label: `@${name}`,
        current: desktopContext?.name === name,
        count: actions.next.filter(({ record }) => record.contexts.includes(name)).length,
        open: () => navigate({ kind: 'context', name }),
      }))}
      settings={{ label: 'Settings', icon: Settings, current: page.kind === 'settings', open: () => {
        if (page.kind === 'settings') return;
        desktopSettingsOrigin.current = page;
        navigate({ kind: 'settings', from: currentList ?? 'Home' });
      } }}
      help={{ label: 'Help', icon: CircleHelp, current: page.kind === 'help', open: () => {
        if (page.kind === 'help') return;
        desktopHelpOrigin.current = page;
        navigate({ kind: 'help', from: currentList ?? 'Home' });
      } }}
      views={{ active: page.kind === 'views', toggle: () => {
        if (page.kind === 'views') navigate(viewsOrigin.current);
        else {
          viewsOrigin.current = page;
          navigate({ kind: 'views' });
        }
      } }}
      calendar={desktopSettingsOpen ? undefined : { open: calendarPaneOpen && !shownCalendar, mainOpen: !!shownCalendar,
        toggle: () => setCalendarPaneOpen((open) => !open),
        toggleMain: () => navigate(shownCalendar ? shownCalendar.back ?? list('Home') : { kind: 'calendarShortcut', back: page }),
        body: <DesktopToday acceptsTask={canMoveToCalendar} onOpenDay={(date, connectOnOpen) => {
          if (page.kind !== 'calendarShortcut') navigate({ kind: 'calendarShortcut', back: page, connectOnOpen, range: { mode: 'day', date } });
        }} /> }}
      review={!desktopSettingsOpen && desktopReview && <>{checklistBody}<footer className="desktop-review-actions" ref={setReviewFooter} /></>}
      editor={desktopEditor && <>
        <div className="desktop-editor-content">{editorForm}</div>
        <footer className="desktop-editor-actions">
          {error && <p className="error editor-save-error" role="alert">{error}</p>}
          <button type="submit" form="record-editor" className="primary">
            {page.calendarTransfer ? page.calendarTransfer.copy ? 'Copy to list' : 'Confirm move to list' : page.item && page.item.file !== page.destination ? 'Move' : 'Save'}
          </button>
        </footer>
      </>}>
      {workspace}
    </DesktopFrame> : workspace}
    </RecordDiagnosticsContext.Provider>
    </PendingTransfersContext.Provider>
    </ActiveProjectsContext.Provider>
    </ChecklistsContext.Provider>
    </AttachmentsContext.Provider>
    </CalendarTransferContext.Provider>
  );
}

function CalendarNotifications({ today, onError }: { today: string; onError: (message: string) => void }) {
  const state = useCalendar();
  const reminders = state?.caldav.reminders;
  const account = reminders ? reminders.account : state?.account;
  const resources = useTransferCalendarResources(account ?? undefined, reminders?.cache ?? state?.sync.cache, true, true);
  const ready = reminders?.ready ?? (state?.sync.ready && state.loaded);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    const visible = new Set(account?.calendars.filter(({ visible, url }) => visible && !isAndroidCalendarAddress(url)).map(({ url }) => url));
    const until = offsetDays(today, 61);
    void collectCalendarFeed(resources.filter(({ calendar }) => visible.has(calendar)), offsetDays(today, -1), until, signal, true)
      .then(async (feed) => {
        if (!feed || signal.aborted) return;
        const cutoff = Date.now() - 60 * 60_000;
        const horizon = Date.parse(`${until}T00:00:00`);
        const reminders = feed.events.flatMap((event) => event.reminders.filter(({ at }) => at >= cutoff && at < horizon)
          .map(({ at, localStart, minutes }) => ({ key: JSON.stringify([event.key, localStart ? { start: localStart, minutes } : at]),
            at, title: event.title, localStart, minutesBefore: localStart ? minutes : undefined })));
        reminders.sort((a, b) => a.at - b.at);
        await publishCalendarReminders(reminders.slice(0, 250));
        if (!signal.aborted) onError('');
      }).catch(() => {
        if (!signal.aborted) onError('Calendar reminders could not be scheduled.');
      });
    return () => controller.abort();
  }, [account, ready, onError, resources, today]);
  return null;
}

function captureStart(from: ListPage): EditableFile {
  return from === 'Home' || from === 'done.txt' ? 'inbox.txt' : from === 'Next Actions' ? 'todo.txt' : from;
}

/** BF-19: the primary action sits in the page footer, as in the editor; this form only holds the fields. */
function CaptureForm({ from, onCancel, onSave, onDestination }: {
  from: ListPage;
  onCancel: () => void;
  onSave: (value: string, destination: EditableFile) => void;
  onDestination: (destination: EditableFile) => void;
}) {
  const [description, setDescription] = useState('');
  const [destination, setDestination] = useState<EditableFile>(captureStart(from));

  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(description, destination);
  }

  return (
    <form className="editor" id="capture-form" onSubmit={submit}>
      <button type="button" className="text-button" onClick={onCancel}><ArrowLeft aria-hidden size={18} /> Cancel</button>
      <h1>New Item</h1>
      <label>Description<input value={description} onChange={(event) => setDescription(event.currentTarget.value)} required autoFocus /></label>
      <label>Destination
        <Select label="Destination" value={destination} onChange={(value) => {
          setDestination(value as EditableFile);
          onDestination(value as EditableFile);
        }}>
          {editableFiles.map((file) => <option key={file} value={file}>{listNames[file]}</option>)}
        </Select>
      </label>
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

function RecordList({ page, rows, today, edit, move, addSubtask, lifecycle, openAll, useDefaultOrder, clearFilters, emptyMessage,
  archiveLimit, onShowMoreArchive }: {
  page: Exclude<ListPage, 'Home'>;
  rows: Row[];
  today: string;
  useDefaultOrder: boolean;
  clearFilters?: () => void;
  emptyMessage?: string;
  edit: (row: Row) => void;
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
          return <RecordRow key={key} row={row} today={today} edit={edit} move={move} addSubtask={addSubtask}
            opensReview={page === 'Next Actions' && weeklyReview(row)?.path === samplePath}
            lifecycle={lifecycle} compact={actionList} showParent={actionList && !nested}
            subtasks={subtasks && { count: subtasks.length, render: () => renderRows(subtasks, true) }} />;
        })}
      </ul>
    );
  }

  if (page === 'horizons.txt') {
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const [horizon] = metadataValues(row, 'h');
      const key = horizon && Object.hasOwn(horizons, horizon) ? horizon : '';
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return (
      <div className="groups">
        {[...Object.keys(horizons).reverse(), ''].filter((key) => groups.has(key)).map((key) => (
          <section key={key}>
            <h2>{key ? <>{horizons[key as keyof typeof horizons]} <small className="horizon-level">· H{key}</small></> : 'Invalid or missing horizon'}</h2>
            {renderRows(groups.get(key) ?? [])}
          </section>
        ))}
      </div>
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

function RecordRow({ row, today, edit, move, addSubtask, lifecycle, compact = false, showParent = false, opensReview = false, showFiles = true, subtasks }: {
  row: Row;
  opensReview?: boolean;
  today: string;
  edit: (row: Row) => void;
  move: (row: Row) => void;
  addSubtask: (row: Row) => void;
  lifecycle: (row: Row, action: LifecycleAction) => void;
  compact?: boolean;
  showParent?: boolean;
  showFiles?: boolean;
  subtasks?: { count: number; render: () => ReactNode };
}) {
  const title = row.record.description || row.raw;
  const isProject = row.file === 'projects.txt';
  const isArchived = row.file === 'done.txt';
  const suggestedTag = isProject ? projectSuggestion(title) : undefined;
  const detailsId = useId();
  const subtasksId = useId();
  const activeProjects = useContext(ActiveProjectsContext);
  const transfer = useContext(PendingTransfersContext)?.get(transferKey(row));
  const problems = useContext(RecordDiagnosticsContext)?.get(recordKey(row));
  const needsReview = !isArchived && !!problems?.length;
  const [expanded, setExpanded] = useState(true);
  const due = dueDate(row);
  const details: { text: string; tone?: 'due' | 'project' | 'context' | 'priority' }[] = [];
  if ((row.file === 'todo.txt' || row.file === 'waitingfor.txt') && due) {
    details.push({ text: `${due < today ? 'Overdue' : 'Due'} ${due}`, tone: 'due' });
  }
  if (!isArchived && dueBeforeStart(row.record)) details.push({ text: 'Due date is before the start date' });
  const deadlineWarning = dueDateWarning(row);
  if (deadlineWarning) details.push({ text: deadlineWarning });
  const priority = row.record.status === 'open' ? row.record.priority : closedRecordPriority(row);
  if (priority) details.push({ text: `(${priority})`, tone: 'priority' });
  for (const tag of row.record.contexts.filter((name) => !isEnergyContext(name))) {
    details.push({ text: `@${tag}`, tone: 'context' });
  }
  for (const tag of row.record.projects) {
    if (isProject && (tag.toLowerCase() === title.toLowerCase() || tag.toLowerCase() === suggestedTag)) continue;
    const closed = activeProjects && !isProject && !isArchived && row.record.status === 'open' && !activeProjects.has(tag);
    details.push({ text: closed ? `+${tag} · no active project` : `+${tag}`, tone: 'project' });
  }
  if (row.file === 'todo.txt') {
    const energy = energyLevels.find(({ context }) => row.record.contexts.includes(context));
    if (energy) details.push({ text: `${energy.label} energy` });
    const estimate = metadataValues(row, 'est')[0]?.match(/^([1-9]\d*)([mh])$/u);
    if (estimate) details.push({ text: `${estimate[1]} ${estimate[2] === 'h' ? 'h' : 'min'}` });
  }
  for (const { key, value } of row.record.metadata) {
    if (!presentedFields.has(key)) details.push({ text: `${key}:${value}` });
  }
  if (showParent && row.parent) details.push({ text: `Subtask of ${row.parent.title}` });
  if (transfer) details.push({ text: transfer === 'to-calendar' ? 'Moving to calendar · waiting for sync' : 'Moved from calendar · waiting for sync' });
  if (row.warning) details.push({ text: row.warning });
  if ('relationshipWarning' in row.record && typeof row.record.relationshipWarning === 'string' &&
    row.record.relationshipWarning !== row.warning) details.push({ text: row.record.relationshipWarning });
  if (row.reason && !(subtasks && row.reason === 'Open subtasks')) details.push({ text: row.reason });
  if (row.completionBlock && row.completionBlock !== row.reason) details.push({ text: row.completionBlock });
  if (row.file === 'todo.txt') {
    const [value] = metadataValues(row, 'rec');
    const recurrence = value === undefined ? undefined : parseRecurrence(value);
    if (value !== undefined) {
      const problem = recurrenceProblem(row);
      if (problem || !recurrence) details.push({ text: problem?.label ?? 'Repeat not supported' });
      else {
        const unit = { d: 'day', w: 'week', m: 'month', y: 'year' }[recurrence.unit];
        details.push({ text: `Every ${recurrence.interval} ${unit}${recurrence.interval === 1 ? '' : 's'}` });
      }
    }
  }
  if (row.file === 'waitingfor.txt') {
    const [person] = metadataValues(row, 'who');
    if (person) details.push({ text: displayMetadataValue('who', person) });
    if (row.record.creationDate) details.push({ text: `Since ${row.record.creationDate}` });
  }
  if (row.file === 'ticklers.txt') {
    const dates = metadataValues(row, 't');
    details.push(dates.length === 1 && isCalendarDate(dates[0])
      ? { text: dates[0] } : { text: 'Invalid or missing reminder date' });
  }
  if (row.file === 'done.txt') {
    const origin = archiveOrigin(row);
    details.unshift({ text: row.record.status === 'open' ? 'Unrecognized archive entry'
      : row.record.status === 'cancelled' ? 'Cancelled' : 'Completed' },
    ...row.record.closureDate ? [{ text: `Closed ${row.record.closureDate}` }] : [],
    ...row.record.creationDate ? [{ text: `Created ${row.record.creationDate}` }] : [],
    { text: origin ? listNames[origin] : 'Unknown original list' });
  }
  for (const label of invalidLeadingDateLabels(row.record)) details.push({ text: label });
  const paths = metadataValues(row, 'file');
  const canMove = !isArchived && row.file !== 'horizons.txt' && (!isProject || row.record.status === 'open');
  const RecordIcon = isProject || opensReview ? ChevronRight : Pencil;
  const summary = <>
    <span className="record-title">{title}</span>
    {(details.length > 0 || needsReview) && <small id={detailsId} className="record-metadata">
      {needsReview && <span className="record-review-warning">Record details need review</span>}
      {details.map(({ text, tone }, index) => <span data-tone={tone} key={index}>{text}</span>)}
    </small>}
  </>;

  return (
    <li className={isArchived ? 'record-row archive-record-row' : compact ? 'record-row compact-row' : 'record-row'}
      tabIndex={isArchived ? -1 : undefined}>
      <div className="record-main">
        {(row.file === 'todo.txt' || row.file === 'waitingfor.txt') && (
          <button type="button" className="completion-button"
            aria-label={`${row.file === 'waitingfor.txt' ? 'Resolve' : 'Complete'} ${title}`}
            disabled={!!row.completionBlock} aria-describedby={row.completionBlock ? detailsId : undefined}
            onClick={() => lifecycle(row, 'complete')}>
            <Circle aria-hidden size={21} />
          </button>
        )}
        <div className="record-summary">
          {row.file === 'done.txt' ? summary : (
            <button type="button" className="record-open" onClick={() => edit(row)}
              data-desktop-record={windowsDesktop && !opensReview && row.record.status === 'open' ? recordKey(row) : undefined}
              aria-label={`${isProject ? 'Open project' : opensReview ? 'Open' : 'Edit'} ${title}`}
              aria-describedby={details.length || needsReview ? detailsId : undefined}>
              <span className="record-open-copy">{summary}</span>
              <RecordIcon className="record-open-icon" aria-hidden size={16} />
            </button>
          )}
          {isArchived && <ClosedRecordDiagnostics problems={problems} />}
          <RecordLocations row={row} />
          {showFiles && <RecordFileLinks row={row} paths={paths} />}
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
        {!compact && canMove && <button className="text-button" aria-label={`Move to another list: ${title}`} onClick={() => move(row)}>Move to</button>}
        <details className="row-menu">
          <summary aria-label={`More actions for ${title}`}><Ellipsis aria-hidden size={20} /></summary>
          <div className="row-menu-content">
            {weeklyReview(row) && <button type="button" className="text-button" onClick={() => lifecycle(row, 'skipReview')}>Skip this week</button>}
            {compact && row.file === 'todo.txt' && <button type="button" className="text-button" onClick={() => addSubtask(row)}>Add subtask</button>}
            {compact && canMove && <button type="button" className="text-button" onClick={() => move(row)}>Move to</button>}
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
              onClick={() => lifecycle(row, 'delete')}>{isProject ? 'Delete project' : 'Delete item'}</button>
          </div>
        </details>
      </div>
      {subtasks && <div className="subtask-children" id={subtasksId} hidden={!expanded}>
        {expanded && subtasks.render()}
      </div>}
    </li>
  );
}

function ClosedRecordDiagnostics({ problems }: { problems?: readonly string[] }) {
  if (!problems?.length) return null;
  return <details className="closed-record-diagnostics">
    <summary className="record-review-warning">Record details need review</summary>
    <ul>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
  </details>;
}

function RecordLocations({ row }: { row: LocatedRecord }) {
  const [pathError, setPathError] = useState<{ value: string; message: string }>();
  const links = row.file === 'reference.txt' || row.file === 'todo.txt' || row.file === 'projects.txt'
    ? metadataValues(row, 'url') : [];
  const paths = metadataValues(row, 'path');
  if (!links.length && !paths.length) return null;
  return <div className="record-locations">
    {links.map((url, index) => {
      try {
        const { protocol } = new URL(url);
        if (/^https?:\/\//iu.test(url) && (protocol === 'http:' || protocol === 'https:')) {
          return <a key={index} href={url} target="_blank" rel="noopener noreferrer">{url}</a>;
        }
      } catch {
        // Keep malformed imported values visible so the user can edit them.
      }
      return <small key={index}>Invalid web link: {url}</small>;
    })}
    {paths.map((value, index) => {
      const location = externalLocation(value);
      if (location && windowsDesktop && isTauri()) {
        return <div key={`path-${index}`}>
          <button type="button" className="text-button record-external-location" title={value}
            onClick={() => {
              setPathError(undefined);
              void openExternalLocation(location).catch((failure) => {
                if (failure instanceof Error) setPathError({ value, message: failure.message });
              });
            }}>Open external location: {location}</button>
          {pathError?.value === value && <p className="error" role="alert">{pathError.message}</p>}
        </div>;
      }
      return <small key={`path-${index}`} title={value}>
        {location ? `External location: ${location}` : `Invalid external path: ${value}`}
      </small>;
    })}
  </div>;
}
