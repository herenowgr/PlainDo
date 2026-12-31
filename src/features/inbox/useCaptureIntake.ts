// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { localDate } from '@plaindo/gtdtxt-core/models/collection';
import type { Collection, LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import { importDesktopFiles as importFiles } from '../../application/captureFiles.ts';
import { captureInInbox } from '../../application/inboxFlow.ts';
import type { ReminderActivation } from '../../application/reminderActivation.ts';
import type { useTaskReminders } from '../../application/taskReminders.ts';
import type { useTransferCalendarResources } from '../calendar/CalendarTransferContext.tsx';
import type { StartupScreen } from '../settings/startupScreen.ts';
import { saveRecord } from '../../application/recordEditor.ts';
import type { EditableFile } from '../../application/recordEditor.ts';
import { discardSharedCapture, saveSharedCapture, type ShareProgress } from '../../application/sharedCapture.ts';
import { addVoiceNote, queueVoiceNotes } from '../../application/voiceNote.ts';
import { androidEntries, removeSharedDraft } from '../../platform/androidApp.ts';
import type { AndroidShortcut, SharedDraft } from '../../platform/androidApp.ts';
import { takeAndroidReminderActivation, takeDesktopReminderActivation } from '../../platform/reminders.ts';
import { discardVoiceRecording, stageVoiceRecording } from '../../platform/voiceRecorder.ts';
import type { AttachmentService } from '../../platform/webdav.ts';
import { hasReminders, isDesktop } from '../../platform/windows.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { canOpenCaptureEntry, list } from './page.ts';
import type { ListPage, ListScreen, Page } from './page.ts';
import { useVoiceRecorder } from './VoiceRecorder.tsx';
import type { SharedCaptureEdits } from './SharedCapture.tsx';

type Shortcut = { name: AndroidShortcut; initial: boolean };
type SharePage = Extract<Page, { kind: 'share' }>;

type CaptureIntakeOptions = {
  page: Page;
  covered: boolean;
  reminders: boolean;
  reminderActivation?: ReminderActivation;
  reminderCalendar?: { ready: boolean };
  reminderLoadError?: string;
  reminderResources: ReturnType<typeof useTransferCalendarResources>;
  reminderCollection: string;
  taskReminders: ReturnType<typeof useTaskReminders>;
  records: readonly LocatedRecord[];
  startupScreen: StartupScreen;
  store: JournalStore;
  journal: JournalDocument;
  attachments?: AttachmentService;
  today: string;
  receive: (journal: JournalDocument) => void;
  onError: (message: string) => void;
  onInbox: () => void;
  onReminderEntry: (entry: ReminderActivation) => void;
  onReminder: (entry: ReminderActivation, from: ListScreen) => void;
  onType: (from: ListPage) => void;
  onShortcut: (shortcut: Shortcut, from: ListScreen, voice: ReturnType<typeof useVoiceRecorder>) => void;
  onShare: (draft: SharedDraft, from: ListPage) => void;
  onEditor: (page: Extract<Page, { kind: 'editor' }>) => void;
  onImportResult: (result: Awaited<ReturnType<typeof importFiles>>) => void;
  onDiscard: (from: ListPage) => void;
  commitInbox: (collection: Collection, uploads?: AttachmentUpload[], id?: string) => Promise<boolean | undefined>;
  saveInbox: (change: (current: JournalDocument) => Collection, message: string, uploads?: AttachmentUpload[], id?: string) => Promise<boolean>;
};

export function useCaptureIntake({
  page, covered, reminders, reminderActivation, reminderCalendar, reminderLoadError, reminderResources, reminderCollection,
  taskReminders, records, startupScreen, store, journal, attachments, today, receive, onError, onInbox, onReminderEntry, onReminder,
  onType, onShortcut, onShare, onEditor, onImportResult, onDiscard, commitInbox, saveInbox,
}: CaptureIntakeOptions) {
  const [sharedDrafts, setSharedDrafts] = useState<SharedDraft[]>([]);
  const [sharedEdits, setSharedEdits] = useState(() => new Map<string, SharedCaptureEdits>());
  const [shortcut, setShortcut] = useState<Shortcut>();
  const presentedShares = useRef(new Set<string>());
  const [enqueueVoice] = useState(queueVoiceNotes);
  const importing = useRef(false);
  const acceptedShares = journal.acceptedShares;

  useEffect(() => {
    if (!reminders) return;
    let active = true;
    function read(initial: boolean) {
      void androidEntries().then((entries) => {
        if (!active) return;
        setSharedDrafts(entries.drafts);
        if (entries.shortcut) setShortcut({ name: entries.shortcut, initial });
        if (entries.problem) onError(entries.problem);
      }).catch(() => { if (active) onError('Shared items could not be opened. Try again.'); });
    }
    read(true);
    const onEntries = () => read(false);
    window.addEventListener('plaindo:entries', onEntries);
    return () => { active = false; window.removeEventListener('plaindo:entries', onEntries); };
  }, [reminders]);

  useEffect(() => {
    if (!isTauri() || covered || !hasReminders) return;
    let active = true;
    let release: (() => void) | undefined;
    const read = () => {
      if (!isDesktop && document.hidden) return;
      const activation = isDesktop ? takeDesktopReminderActivation() : takeAndroidReminderActivation();
      void activation.then((entry) => {
        if (active && entry) onReminderEntry(entry);
      }).catch(() => undefined);
    };
    if (isDesktop) void listen('plaindo:reminder-activation', read).then((unlisten) => {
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
    onType: source => onType(source === 'list' && page.kind === 'list' ? page.name : 'Home'),
    saved: onInbox,
    onError,
  });

  const unfiled = sharedDrafts.filter(({ id }) => !acceptedShares?.includes(id));
  useEffect(() => {
    for (const draft of sharedDrafts) {
      if (acceptedShares?.includes(draft.id)) void finishShare(draft.id).catch(() => undefined);
    }
  }, [sharedDrafts, acceptedShares]);

  useEffect(() => {
    // External entry actions can leave a browsing screen or an empty New Item. Drafts and open forms stay.
    if (!canOpenCaptureEntry(page, covered, !!(shortcut || reminderActivation))) return;
    if (reminderActivation?.kind === 'event' && reminderCalendar && !reminderCalendar.ready && !reminderLoadError) return;
    function openEntry() {
      // Home opens Calendar in place. A widget or reminder may leave it unless an event is being edited.
      const homeCalendar = page.kind === 'list' && page.name === 'Home' && (shortcut || reminderActivation);
      const calendar = page.kind === 'calendarShortcut' || homeCalendar ? ':not(.calendar-workspace:not(:has(form)))' : '';
      if (document.querySelector(`dialog[open]${calendar}`) || (page.kind !== 'list' && document.querySelector('form.editor:not(#capture-form)')) ||
        document.querySelector<HTMLInputElement>('#capture-form input')?.value) return;
      observer.disconnect();
      const from = page.kind === 'list' ? page : list('Home');
      if (reminderActivation) {
        onReminder(reminderActivation, from);
        return;
      }
      if (shortcut) {
        setShortcut(undefined);
        onShortcut(shortcut, from, voice);
        return;
      }
      const incoming = unfiled.find(({ id }) => !presentedShares.current.has(id));
      if (incoming) openShare(incoming, from.name);
    }
    const observer = new MutationObserver(openEntry);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    openEntry();
    return () => observer.disconnect();
  }, [shortcut, sharedDrafts, acceptedShares, page, startupScreen, covered, reminderActivation, reminderCalendar, reminderLoadError, reminderResources, reminderCollection, taskReminders, records]);

  function openShare(draft: SharedDraft, from: ListPage) {
    presentedShares.current.add(draft.id);
    onShare(draft, from);
  }

  function rememberShare(id: string, edits: SharedCaptureEdits) {
    setSharedEdits((drafts) => new Map(drafts).set(id, edits));
  }

  async function finishShare(id: string) {
    await removeSharedDraft(id);
    setSharedEdits((drafts) => {
      if (!drafts.has(id)) return drafts;
      const remaining = new Map(drafts);
      remaining.delete(id);
      return remaining;
    });
    setSharedDrafts((drafts) => drafts.filter((draft) => draft.id !== id));
  }

  async function saveShared({ draft, from }: SharePage, description: string, links: string[], destination: EditableFile, progress: ShareProgress) {
    const result = await saveSharedCapture(draft, description, links, destination, {
      read: () => store.read(), journal, attachments, today: localDate, commit: commitInbox, finish: finishShare, progress,
      onAccepted: (saved) => { receive(saved); onInbox(); },
    });
    if (result.kind === 'editor') {
      rememberShare(draft.id, { description, destination });
      onEditor({ kind: 'editor', from, destination, shared: { draft, raw: result.raw, uploads: result.uploads } });
    }
  }

  async function discardShared({ draft, from }: SharePage) {
    await discardSharedCapture(draft, finishShare, attachments && ((id) => attachments.discard(id)));
    onDiscard(from);
  }

  function saveVoiceNote(name: string) {
    return enqueueVoice(() => addVoiceNote(name, {
      read: () => store.read(),
      stage: stageVoiceRecording,
      discardRecording: discardVoiceRecording,
      discardStaged: attachments && ((id) => attachments.discard(id)),
      save: (raw, upload) => saveInbox((current) => current.acceptedShares?.includes(upload.id) ? current.snapshot.collection
        : saveRecord(current.snapshot.collection, { destination: 'inbox.txt', raw }), 'Added to Inbox', [upload], upload.id),
    }));
  }

  async function importDesktopFiles(paths?: string[]) {
    if (!attachments || !journal.webdav || importing.current) return;
    importing.current = true;
    try {
      onImportResult(await importFiles(paths, journal, journal.webdav.account.endpoint, attachments, today, () => onError(''),
        (change) => saveInbox(change, 'Imported into Inbox')));
    } finally {
      importing.current = false;
    }
  }

  function capture(from: ListPage, description: string, destination: EditableFile) {
    if (destination !== 'inbox.txt') {
      onEditor({ kind: 'editor', from, destination, draft: description });
      return;
    }
    try {
      void commitInbox(captureInInbox(journal.snapshot.collection, description, localDate()));
    } catch (failure) {
      if (failure instanceof Error) onError(failure.message);
    }
  }

  return { voice, unfiled, openShare, sharedEdits, rememberShare, finishShare, saveShared, discardShared, importDesktopFiles, capture };
}

export function useDesktopDrop(button: RefObject<HTMLButtonElement | null>, importFiles: (paths: string[]) => Promise<void>,
  setOver: (over: boolean) => void) {
  useEffect(() => {
    let active = true;
    const listening = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!active) return;
      if (payload.type === 'leave') { setOver(false); return; }
      const { x, y } = payload.position;
      const target = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
      const applies = !!target && !!button.current?.contains(target);
      setOver(applies && payload.type !== 'drop');
      if (applies && payload.type === 'drop' && payload.paths.length) void importFiles(payload.paths);
    });
    void listening.catch(() => undefined);
    return () => { active = false; void listening.then((unlisten) => unlisten()).catch(() => undefined); };
  }, []);
}
