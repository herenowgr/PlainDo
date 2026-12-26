// SPDX-License-Identifier: MIT
import { readChecklist, sampleTemplatePath } from '../../application/checklists.ts';
import type { ChecklistFiles, ChecklistText } from '../../application/checklists.ts';
import { occupiedAttachmentPaths, redirectLocalFileLinks, referencedAttachmentPaths } from '../../application/attachments.ts';
import { fileLinkForPath } from '../../core/models/attachments.ts';
import { checklistItems, isChecklistPath, isTemplatePath, weeklyReviewTemplate } from '../../core/models/checklists.ts';
import { appendChecklistItems, checklistDraft, rebaseChecklistChecks, withoutChecklistBom } from '../../core/models/checklistChecks.ts';
import type { ChecklistCheck, PendingChecklistChecks } from '../../core/models/checklistChecks.ts';
import { advanceJournal } from '../../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../../repository/localJournal.ts';
import { isStrongEtag } from '../etag.ts';
import type { DavAccount } from './types.ts';

const operations = new WeakMap<JournalStore, Promise<unknown>>();
// Matches the Android DAV adapter's read limit for text files.
const fitsTextLimit = (text: string) => new TextEncoder().encode(text).byteLength <= 10 * 1024 * 1024;

function serialize<T>(store: JournalStore, work: () => Promise<T>): Promise<T> {
  const task = (operations.get(store) ?? Promise.resolve()).catch(() => undefined).then(work);
  operations.set(store, task);
  return task.finally(() => {
    if (operations.get(store) === task) operations.delete(store);
  });
}

function matchingAccount(journal: JournalDocument | null, account: DavAccount): journal is JournalDocument {
  return journal?.webdav?.account.endpoint === account.endpoint && journal.webdav.account.username === account.username;
}

async function updateChecklistJournal(
  store: JournalStore, account: DavAccount, change: (journal: JournalDocument) => JournalDocument,
) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const journal = await store.read();
    if (!matchingAccount(journal, account)) throw new Error('The saved WebDAV collection changed.');
    const next = change(journal);
    if (next === journal) return journal;
    const result = await store.compareAndWrite(journal.revision, next);
    if (result.saved && result.current) return result.current;
  }
  throw new Error('The collection changed while saving the checklist. Try again.');
}

function updateChecks(
  store: JournalStore, account: DavAccount, change: (jobs: PendingChecklistChecks[]) => PendingChecklistChecks[],
) {
  return updateChecklistJournal(store, account, (journal) => {
    const jobs = journal.checklistChecks ?? [];
    const next = change(jobs);
    return next === jobs ? journal : advanceJournal(journal, { checklistChecks: next });
  });
}

function pendingText(job: PendingChecklistChecks) {
  return {
    path: job.path, text: checklistDraft(job),
    etag: job.base.etag, pending: true as const, ...(job.conflict && { conflict: true as const }),
    ...(job.attempt && { confirming: true as const }),
    ...(job.remove && { removing: true as const }),
    ...(job.create && { creating: true as const }),
  };
}

type ChecklistEdit = { checks: readonly ChecklistCheck[] } | { append: string };

function editChecklistDraft(job: PendingChecklistChecks, edit: ChecklistEdit): PendingChecklistChecks {
  const additions = (job.additions ?? []).map((item) => ({ ...item }));
  const changes = new Map(job.changes.map((change) => [change.line, change]));
  if ('append' in edit) additions.push({ text: edit.append, checked: false });
  else {
    const baseLines = new Set(checklistItems(withoutChecklistBom(job.base.text)).map(({ line }) => line));
    const appendedLines = additions.length
      ? checklistItems(withoutChecklistBom(checklistDraft(job))).slice(-additions.length).map(({ line }) => line) : [];
    for (const change of edit.checks) {
      if (baseLines.has(change.line)) {
        changes.set(change.line, change);
        continue;
      }
      const index = appendedLines.indexOf(change.line);
      if (index < 0) throw new Error('This checklist item is no longer available.');
      additions[index].checked = change.checked;
    }
  }
  const next = { ...job, id: crypto.randomUUID(), changes: [...changes.values()], additions };
  if (!fitsTextLimit(checklistDraft(next))) throw new Error('This checklist exceeds the 10 MB limit.');
  return next;
}

/** Present pending edits alongside the ordinary native checklist adapter. */
export function withChecklistChecks(
  files: ChecklistFiles, store: JournalStore, account: DavAccount, jobs: readonly PendingChecklistChecks[],
  receive: (journal: JournalDocument) => void,
): ChecklistFiles {
  const hasPending = (path: string) => jobs.some((job) => job.path === path);
  const requireCurrent = (path: string) => {
    if (hasPending(path)) throw new Error('Sync the pending checklist changes first.');
  };
  function queue(current: ChecklistText, edit: ChecklistEdit) {
    if (!isChecklistPath(current.path) || isTemplatePath(current.path) || !isStrongEtag(current.etag)) {
      throw new Error('Refresh this checklist before changing an item.');
    }
    const etag = current.etag;
    return serialize(store, async () => {
      const journal = await updateChecks(store, account, (entries) => {
        const previous = entries.find((entry) => entry.path === current.path);
        if (previous?.remove) throw new Error('This file is waiting to be deleted.');
        if (previous?.attempt) throw new Error('Wait for WebDAV to confirm the previous checklist write.');
        if (previous?.conflict || (previous ? checklistDraft(previous) !== current.text : current.pending)) {
          throw new Error('Refresh this checklist before changing another item.');
        }
        const job = previous ?? { id: '', path: current.path, base: { text: current.text, etag }, changes: [] };
        const next = editChecklistDraft(job, edit);
        return [...entries.filter((entry) => entry.path !== current.path), next];
      });
      receive(journal);
      const job = journal.checklistChecks?.find(({ path }) => path === current.path);
      if (!job) throw new Error('The checklist change could not be saved.');
      return pendingText(job);
    });
  }
  return {
    ...files,
    pendingCreations: jobs.filter(({ create, provisionWeeklyTemplate }) => create && !provisionWeeklyTemplate).map(({ path, conflict }) => ({ path, conflict })),
    pendingWeeklyTemplate: jobs.some(({ provisionWeeklyTemplate }) => provisionWeeklyTemplate),
    pendingDeletions: jobs.filter(({ remove }) => remove).map(({ path }) => path),
    async readText(path) {
      const job = jobs.find((entry) => entry.path === path);
      return job && !job.provisionWeeklyTemplate ? { status: 200, ...pendingText(job) } : files.readText(path);
    },
    ...(files.readSavedText && {
      // Pending changes are already on this device, so readText shows them at once.
      readSavedText: async (path: string) => hasPending(path) ? { status: 404 } : files.readSavedText!(path),
    }),
    async writeText(path, body, condition) {
      if ('create' in condition && hasPending(path)) return { status: 412 };
      requireCurrent(path);
      return files.writeText(path, body, condition);
    },
    async deleteText(path, etag) {
      requireCurrent(path);
      return files.deleteText(path, etag);
    },
    async discardChecks(path) {
      await serialize(store, async () => {
        receive(await updateChecklistJournal(store, account, (journal) => {
          const entry = journal.checklistChecks?.find((job) => job.path === path && (job.conflict || job.remove));
          if (!entry) return journal;
          const link = fileLinkForPath(path);
          if (entry.create && link && referencedAttachmentPaths(journal).has(link)) {
            throw new Error('This draft is linked in your lists or Undo history. Rename it to preserve the link.');
          }
          return advanceJournal(journal, { checklistChecks: journal.checklistChecks?.filter((job) => job.id !== entry.id) });
        }));
      });
    },
    async queueDelete(path, version) {
      if (!isChecklistPath(path) || !isStrongEtag(version.etag) || typeof version.text !== 'string') {
        throw new Error('Reconnect to WebDAV to check the file version before deleting it.');
      }
      const base = { etag: version.etag, text: version.text };
      await serialize(store, async () => {
        receive(await updateChecks(store, account, (entries) => {
          if (entries.some((entry) => entry.path === path)) throw new Error('Sync the pending checklist changes first.');
          return [...entries, { id: crypto.randomUUID(), path, base, changes: [], remove: true }];
        }));
      });
    },
    async queueCreate(path, text) {
      const link = fileLinkForPath(path);
      if (!isChecklistPath(path) || !link || !fitsTextLimit(text)) throw new Error('Choose a valid checklist name and keep the file under 10 MB.');
      await serialize(store, async () => {
        receive(await updateChecklistJournal(store, account, (journal) => {
          const entries = journal.checklistChecks ?? [];
          if (entries.some((entry) => entry.path === path) || occupiedAttachmentPaths(journal).has(link)) {
            throw new Error('This name is reserved by a link or a pending change. Choose a different name.');
          }
          return advanceJournal(journal, {
            checklistChecks: [...entries, { id: crypto.randomUUID(), path, base: { text, etag: '' }, changes: [], create: 'queued' }],
          });
        }));
      });
    },
    async queueWeeklyTemplate() {
      await serialize(store, async () => {
        receive(await updateChecks(store, account, (entries) =>
          entries.some(({ path }) => path === sampleTemplatePath) ? entries : [...entries, {
            id: crypto.randomUUID(), path: sampleTemplatePath, base: { text: weeklyReviewTemplate, etag: '' },
            changes: [], create: 'queued', provisionWeeklyTemplate: true,
          }]));
      });
    },
    async renameCreation(path, destination) {
      const from = fileLinkForPath(path);
      const to = fileLinkForPath(destination);
      if (!from || !to || !isChecklistPath(destination) || isTemplatePath(path) !== isTemplatePath(destination) || path === destination) {
        throw new Error('Choose a different name.');
      }
      await serialize(store, async () => {
        receive(await updateChecklistJournal(store, account, (journal) => {
          const entries = journal.checklistChecks ?? [];
          const previous = entries.find((entry) => entry.path === path && entry.create && entry.conflict);
          if (!previous) throw new Error('This draft no longer needs a new name.');
          if (entries.some((entry) => entry.path === destination) || occupiedAttachmentPaths(journal).has(to)) {
            throw new Error('This name is reserved by a link or a pending change. Choose a different name.');
          }
          const next = { ...previous, id: crypto.randomUUID(), path: destination, create: 'queued' as const, conflict: undefined };
          return advanceJournal(journal, {
            ...redirectLocalFileLinks(journal, from, to),
            checklistChecks: entries.map((entry) => entry === previous ? next : entry),
          });
        }));
      });
    },
    async queueChecks(current: ChecklistText, requested: readonly ChecklistCheck[]) {
      return queue(current, { checks: requested });
    },
    async queueAppend(current, item) {
      return queue(current, { append: item });
    },
  };
}

export async function syncChecklistChecks(
  store: JournalStore, account: DavAccount, files: ChecklistFiles, receive: (journal: JournalDocument) => void,
) {
  const current = await store.read();
  if (!matchingAccount(current, account)) return;
  for (const pending of current.checklistChecks ?? []) {
    if ((pending.remove || pending.create) && pending.conflict) continue;
    const deletion = pending.remove ? await files.readText(pending.path) : undefined;
    const remote = pending.remove || pending.create ? null : await readChecklist(files, pending.path);
    if (remote?.cached || deletion?.cached) continue;
    await serialize(store, async () => {
      const latest = await store.read();
      if (!matchingAccount(latest, account)) return;
      const job = latest.checklistChecks?.find(({ id }) => id === pending.id);
      if (!job) return;
      const markConflict = async () => {
        if (!job.conflict) receive(await updateChecks(store, account, (jobs) =>
          jobs.map((entry) => entry.id === job.id ? { ...entry, conflict: true } : entry)));
      };
      const complete = async () => receive(await updateChecks(store, account, (jobs) =>
        jobs.filter(({ id }) => id !== job.id)));
      if (job.create) {
        if (job.conflict) return;
        const observed = await files.readText(job.path);
        if (observed.cached) return;
        if (observed.status === 200) {
          if (job.provisionWeeklyTemplate && isStrongEtag(observed.etag)) return complete();
          if (job.create === 'sending' && observed.text === job.base.text && isStrongEtag(observed.etag)) return complete();
          return markConflict();
        }
        if (observed.status !== 404) throw new Error('WebDAV could not check the name of the pending file.');
        if (job.create === 'queued') receive(await updateChecks(store, account, (jobs) =>
          jobs.map((entry) => entry.id === job.id ? { ...entry, create: 'sending' } : entry)));
        const result = await files.writeText(job.path, job.base.text, { create: true });
        if (result.status === 412) {
          if (job.provisionWeeklyTemplate) {
            const existing = await files.readText(job.path);
            if (existing.status === 200 && !existing.cached && isStrongEtag(existing.etag)) return complete();
            return;
          }
          return markConflict();
        }
        if (result.status < 200 || result.status >= 300) throw new Error('The pending file could not be created.');
        if (isStrongEtag(result.etag)) return complete();
        const saved = await files.readText(job.path);
        if (!saved.cached && saved.status === 200 && isStrongEtag(saved.etag) && saved.text === job.base.text) return complete();
        return;
      }
      if (job.remove && deletion) {
        if (job.conflict) return;
        if (deletion.status === 404) return complete();
        if (deletion.status !== 200) throw new Error('The file version could not be read before deletion.');
        if (deletion.etag !== job.base.etag) return markConflict();
        const { status } = await files.deleteText(job.path, job.base.etag);
        if (status === 412) return markConflict();
        if (status !== 404 && status !== 200 && status !== 204) throw new Error('The file could not be deleted.');
        return complete();
      }
      let target: string | undefined;
      if (remote && job.attempt) {
        if (remote.text === job.attempt.text || remote.etag === job.attempt.etag) target = job.attempt.text;
      } else if (remote) {
        const rebased = rebaseChecklistChecks(job.base.text, job.changes, remote.text);
        if (rebased !== undefined) target = appendChecklistItems(rebased, job.additions ?? []);
      }
      if (target === undefined || !remote || !fitsTextLimit(target)) {
        return markConflict();
      }
      if (target !== remote.text) {
        const newAttempt = !job.attempt && !!job.additions?.length;
        if (newAttempt) receive(await updateChecks(store, account, (jobs) =>
          jobs.map((entry) => entry.id === job.id ? { ...entry, attempt: { etag: remote.etag, text: target } } : entry)));
        const result = await files.writeText(job.path, target, { etag: remote.etag });
        if (result.status === 412) {
          if (newAttempt) receive(await updateChecks(store, account, (jobs) =>
            jobs.map((entry) => entry.id === job.id ? { ...entry, attempt: undefined } : entry)));
          return;
        }
        if (result.status < 200 || result.status >= 300) throw new Error('The checklist changes could not be synced.');
        if (!isStrongEtag(result.etag)) {
          const saved = await readChecklist(files, job.path);
          if (!saved || saved.cached || saved.text !== target) return;
        }
      }
      await complete();
    });
  }
}
