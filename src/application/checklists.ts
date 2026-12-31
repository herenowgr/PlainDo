// SPDX-License-Identifier: MIT
import {
  appendChecklistItem, availableChecklistPath, checklistFolder, checklistItems, checklistName, isChecklistPath, isTemplatePath, reapplyCheck, templateCopy, templateFolder,
  uncheckAll, uncheckedTemplateText, UnrepresentableChecklistItemError, weeklyReviewTemplate,
} from '@plaindo/gtdtxt-core/models/checklists';
import type { ChecklistItem } from '@plaindo/gtdtxt-core/models/checklists';
import type { AttachmentEntry } from '@plaindo/gtdtxt-core/models/attachments';
import { applyChecklistChecks, rebaseChecklistChecks, toggleChecklistItem, uncheckVisibleItems, withoutChecklistBom } from '../core/models/checklistChecks.ts';
import type { ChecklistCheck } from '../core/models/checklistChecks.ts';

export type TextResponse = { status: number; text?: string; etag?: string; malformed?: boolean; cached?: boolean; pending?: true; conflict?: true; confirming?: true; removing?: true; creating?: true; offline?: true };
export type TextCondition = { etag: string } | { create: true };
export type AttachmentListing = { entries: AttachmentEntry[]; cached?: boolean; unavailable?: boolean };

/** File access the checklist screens need. WebDAV and the device folder both provide it. */
export type ChecklistFiles = {
  list(folder: string): Promise<AttachmentListing>;
  readText(path: string): Promise<TextResponse>;
  /** The copy saved on this device, without contacting the server. Only WebDAV keeps one. */
  readSavedText?(path: string): Promise<TextResponse>;
  writeText(path: string, body: string, condition: TextCondition): Promise<TextResponse>;
  deleteText(path: string, etag: string): Promise<TextResponse>;
  queueChecks?(current: ChecklistText, changes: readonly ChecklistCheck[]): Promise<ChecklistText>;
  queueAppend?(current: ChecklistText, item: string): Promise<ChecklistText>;
  queueDelete?(path: string, version: ChecklistDeletion): Promise<void>;
  queueCreate?(path: string, text: string): Promise<void>;
  renameCreation?(path: string, destination: string): Promise<void>;
  queueWeeklyTemplate?(): Promise<void>;
  pendingWeeklyTemplate?: boolean;
  pendingCreations?: readonly { path: string; conflict?: true }[];
  pendingDeletions?: readonly string[];
  discardChecks?(path: string): Promise<void>;
};

export type ChecklistText = { path: string; text: string; etag?: string; cached?: true; pending?: true; conflict?: true; confirming?: true; removing?: true; creating?: true };
export type ChecklistDeletion = { etag: string; cached?: true; text?: string };
type ChecklistDirectory = 'checklists' | 'templates';
export type ChecklistDirectoryState = 'fresh' | 'cached' | 'unavailable';
export type ChecklistIndex = Record<ChecklistDirectory, string[]> & {
  state?: Record<ChecklistDirectory, ChecklistDirectoryState>;
};

export const sampleTemplatePath = `${templateFolder}/weekly-review.txt`;
export const samplePath = `${checklistFolder}/weekly-review.txt`;

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Checklists directly in `checklists/` and templates in `checklists/templates/`. Other subfolders are ignored. */
export async function listChecklists(files: ChecklistFiles, onChecklists?: (paths: string[], state: ChecklistDirectoryState) => void): Promise<ChecklistIndex> {
  async function read(folder: string) {
    const listing = await files.list(folder);
    const state: ChecklistDirectoryState = listing.unavailable ? 'unavailable' : listing.cached ? 'cached' : 'fresh';
    const paths = listing.entries
      .filter(({ path, directory }) => !directory && path.startsWith(`${folder}/`) && !path.slice(folder.length + 1).includes('/') &&
        isChecklistPath(path))
      .map(({ path }) => path).sort(byName);
    return { paths, state };
  }
  const [checklists, templates] = await Promise.all([
    read(checklistFolder).then((result) => {
      onChecklists?.(result.paths, result.state);
      return result;
    }),
    read(templateFolder),
  ]);
  return {
    checklists: checklists.paths, templates: templates.paths,
    ...(checklists.state !== 'fresh' || templates.state !== 'fresh'
      ? { state: { checklists: checklists.state, templates: templates.state } } : {}),
  };
}

export async function readChecklist(files: ChecklistFiles, path: string): Promise<(ChecklistText & { etag: string }) | null> {
  if (!isChecklistPath(path)) throw new Error('This is not a checklist in the checklists folder.');
  const response = await files.readText(path);
  if (response.status === 404) return null;
  if (response.malformed) throw new Error(`${path} is not valid UTF-8 text.`);
  if (response.status !== 200 || response.text === undefined || response.etag === undefined ||
    (!response.etag && !response.creating)) throw new Error('The checklist could not be read. Try again.');
  return {
    path, text: response.text, etag: response.etag,
    ...(response.cached && { cached: true }), ...(response.pending && { pending: true }), ...(response.conflict && { conflict: true }),
    ...(response.confirming && { confirming: true }),
    ...(response.removing && { removing: true }),
    ...(response.creating && { creating: true }),
  };
}

type ChecklistChange = (text: string) => string | undefined;
export type ChecklistResult = { checklist: ChecklistText; outcome: 'saved' | 'reloaded' | 'missing' | 'queued' };
// Folder adapters have no WebDAV journal. Keep the uncertain write with the open form's version.
const unconfirmedAppends = new WeakMap<ChecklistText, { etag: string; text: string; item: string }>();

/**
 * Writes a change on the version the app read. If the file changed in the meantime, the change is
 * applied to the new version when `rebase` can find its place, and written on that version instead.
 * Otherwise the new version is returned unchanged, so the user sees it and can check again.
 */
async function changeChecklist(
  files: ChecklistFiles, current: ChecklistText, change: ChecklistChange, rebase: (latest: string) => string | undefined,
  append?: string,
): Promise<ChecklistResult> {
  const prior = append ? unconfirmedAppends.get(current) : undefined;
  const observed = current.etag && !prior ? current : await readChecklist(files, current.path);
  if (!observed) return { checklist: current, outcome: 'missing' };
  if (observed.cached) throw new Error('Reconnect to WebDAV to change this checklist.');
  if (observed.pending) throw new Error('Sync the checklist changes before editing it.');
  if (prior && observed.etag !== prior.etag) {
    if (observed.text === prior.text && append === prior.item) return { checklist: observed, outcome: 'saved' };
    throw new Error('This checklist changed. Reopen it to check whether your item was added before trying again.');
  }
  let base = observed;
  let next = base === current ? change(base.text) : rebase(base.text);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (next === undefined || next === base.text) return { checklist: base, outcome: attempt || base !== current ? 'reloaded' : 'saved' };
    if (!base.etag) throw new Error('Refresh the checklist before making another change.');
    if (append) unconfirmedAppends.set(current, { etag: base.etag, text: next, item: append });
    const response = await files.writeText(base.path, next, { etag: base.etag });
    const accepted = response.status >= 200 && response.status < 300;
    if (!accepted && response.status !== 412) throw new Error('The checklist could not be saved. Try again.');
    if (append) unconfirmedAppends.delete(current);
    if (accepted) {
      const saved = { path: base.path, text: next, etag: response.etag };
      if (saved.etag) return { checklist: saved, outcome: 'saved' };
      // Some WebDAV servers omit the new ETag after accepting the write. Never replay it.
      try {
        const latest = await readChecklist(files, base.path);
        if (!latest) return { checklist: saved, outcome: 'missing' };
        if (latest.cached) return { checklist: saved, outcome: 'saved' };
        return { checklist: latest, outcome: latest.text === next ? 'saved' : 'reloaded' };
      } catch {
        return { checklist: saved, outcome: 'saved' };
      }
    }
    const latest = await readChecklist(files, base.path);
    if (!latest) return { checklist: base, outcome: 'missing' };
    if (latest.cached) throw new Error('Reconnect to WebDAV to change this checklist.');
    base = latest;
    next = rebase(latest.text);
    if (next === undefined) return { checklist: latest, outcome: 'reloaded' };
  }
  throw new Error('The checklist keeps changing. Try again.');
}

const uncheckedPrefixWarning = 'An unchecked item cannot start with “x ” because the line would still be read as checked. Change the text or cancel.';

export function uncheckedItemProblem(value: string) {
  const item = value.trim();
  if (!item || /[\r\n]/u.test(item)) return 'Enter one checklist item.';
  if (item.startsWith('x ')) return uncheckedPrefixWarning;
}

/** A checked item whose text would still read as checked, or as a blank line, once unchecked. */
export function needsUncheckCorrection(item: { checked: boolean; text: string }) {
  return item.checked && (item.text.startsWith('x ') || /^[ \t]*$/u.test(item.text));
}

/** The first checked item Core cannot uncheck, from Core's own `uncheckAll` check. */
export function firstUncheckBlocker(text: string): ChecklistItem | undefined {
  try {
    uncheckAll(text);
  } catch (error) {
    if (error instanceof UnrepresentableChecklistItemError) return error.item;
    throw error;
  }
}

/** Names the line the user has to correct, with its text. */
export function uncheckBlockerMessage(item: ChecklistItem, scope = 'Uncheck it individually so you can change its text.') {
  const shown = item.text.trim() ? `“${item.text}”` : 'an item with no text';
  return `Line ${item.line + 1} (${shown}) cannot be unchecked as it is. ${scope}`;
}

/**
 * Keeps Core's error (class and `item`) and adds where to fix it. Use around every
 * Core call that unchecks: template copy, template save, and the Weekly Review reset.
 */
export function explainUncheckError(error: unknown, remedy: string) {
  if (error instanceof UnrepresentableChecklistItemError && !error.message.endsWith(remedy)) {
    error.message = `${error.message}. ${remedy}`;
  }
  return error;
}

function explainedUncheck<T>(run: () => T, remedy: string): T {
  try { return run(); } catch (error) { throw explainUncheckError(error, remedy); }
}

export function correctedUncheck(text: string, line: number, value: string) {
  const problem = uncheckedItemProblem(value);
  if (problem) throw new Error(problem);
  const lines = text.split('\n');
  const selected = lines[line];
  const bom = line === 0 && selected?.startsWith('\uFEFF') ? '\uFEFF' : '';
  const rest = selected?.startsWith(bom + 'x ') ? selected.slice(bom.length + 2).replace(/\r$/u, '') : undefined;
  if (rest === undefined || !needsUncheckCorrection({ checked: true, text: rest })) {
    throw new Error('This checklist changed. Refresh it and try again.');
  }
  lines[line] = bom + value.trim() + (selected.endsWith('\r') ? '\r' : '');
  return lines.join('\n');
}

export async function checkItem(
  files: ChecklistFiles, current: ChecklistText, line: number, checked: boolean, replacement?: string,
): Promise<ChecklistResult> {
  if (replacement !== undefined) {
    return changeChecklist(files, current, (text) => correctedUncheck(text, line, replacement),
      (latest) => latest === current.text ? correctedUncheck(latest, line, replacement) : undefined);
  }
  if (!checked) {
    const blocked = checklistItems(withoutChecklistBom(current.text)).find((item) => item.line === line && needsUncheckCorrection(item));
    if (blocked) throw new Error(`${uncheckBlockerMessage(blocked, '')}${blocked.text.startsWith('x ') ? uncheckedPrefixWarning : 'Change the text or cancel.'}`.trim());
  }
  if ((current.cached || current.pending) && files.queueChecks) {
    return { checklist: await files.queueChecks(current, [{ line, checked }]), outcome: 'queued' };
  }
  return changeChecklist(files, current, (text) => toggleChecklistItem(text, line, checked), (latest) => {
    const rebased = reapplyCheck(withoutChecklistBom(current.text), line, checked, withoutChecklistBom(latest));
    if (rebased === undefined) return;
    return (latest.startsWith('\uFEFF') ? '\uFEFF' : '') + rebased;
  });
}

export async function uncheckEverything(files: ChecklistFiles, current: ChecklistText): Promise<ChecklistResult> {
  const blocked = firstUncheckBlocker(current.text);
  if (blocked) {
    throw new Error(uncheckBlockerMessage(blocked, 'Uncheck items that start with “x ” individually so you can change their text.'));
  }
  const changes = uncheckVisibleItems(current.text);
  if (!changes.length) return { checklist: current, outcome: current.pending ? 'queued' : 'saved' };
  if ((current.cached || current.pending) && files.queueChecks) {
    return { checklist: await files.queueChecks(current, changes), outcome: 'queued' };
  }
  return changeChecklist(files, current, (text) => applyChecklistChecks(text, changes),
    (latest) => rebaseChecklistChecks(current.text, changes, latest));
}

export async function addChecklistItem(files: ChecklistFiles, current: ChecklistText, value: string) {
  const item = value.trim();
  if (!item || /[\r\n]/u.test(item)) throw new Error('Enter one checklist item.');
  if (!isChecklistPath(current.path) || isTemplatePath(current.path)) throw new Error('Open a checklist to add items.');
  // Unlike a check, an append cannot be safely replayed after a lost response.
  if (files.queueAppend) {
    const observed = current.etag ? current : await readChecklist(files, current.path);
    if (!observed) throw new Error('This checklist was removed. Close this form and refresh the checklist.');
    return files.queueAppend(observed, item);
  }
  const append = (text: string) => appendChecklistItem(text, item);
  const result = await changeChecklist(files, current, append, append, item);
  if (result.outcome === 'missing') throw new Error('This checklist was removed. Close this form and refresh the checklist.');
  return result.checklist;
}

/**
 * Copies a template to an unused path in `checklists/` and returns that path. The copy is
 * written only if the path does not exist yet, so no file is ever replaced, and has no checks.
 */
export async function createFromTemplate(files: ChecklistFiles, template: string, name: string, known: ReadonlySet<string>, offline = false) {
  const source = await readChecklist(files, template);
  if (!source) throw new Error('This template is no longer in the checklists folder.');
  if (source.creating || source.removing) throw new Error('Wait for this template to sync before copying it.');
  const copy = explainedUncheck(() => templateCopy(source.text), `Change that line in ${template}, then copy it again.`);
  return createNamedChecklist(files, name, copy, known, false, offline);
}

/** Saves a new checklist or template from one item per line. A template starts unchecked. */
export async function createNamedChecklist(
  files: ChecklistFiles, name: string, text: string, known: ReadonlySet<string>, asTemplate = false, offline = false,
) {
  const folder = asTemplate ? templateFolder : checklistFolder;
  const kind = asTemplate ? 'template' : 'checklist';
  const body = asTemplate ? explainedUncheck(() => uncheckedTemplateText(text), 'Change that line, then save the template again.') : text;
  const taken = new Set(known);
  for (let attempt = 0; attempt < 20; attempt++) {
    const path = availableChecklistPath(name, taken, folder);
    if (!path) throw new Error(`Enter a name for the ${kind}.`);
    if (offline) {
      if (!files.queueCreate) throw new Error(`Reconnect to create the ${kind}.`);
      await files.queueCreate(path, body);
      return path;
    }
    const response = await files.writeText(path, body, { create: true });
    if (response.status >= 200 && response.status < 300) return path;
    if (response.status !== 412) throw new Error(`The ${kind} could not be created. Try again.`);
    taken.add(path);
  }
  throw new Error(`Choose a different name for the ${kind}.`);
}

/** Gets the version to confirm deletion against, even for an invalid UTF-8 checklist. */
export async function checklistVersion(files: ChecklistFiles, path: string) {
  if (!isChecklistPath(path)) throw new Error('Choose a checklist or template.');
  const response = await files.readText(path);
  if (response.status === 404) return null;
  if (response.cached && !files.queueDelete) throw new Error('Reconnect to WebDAV to check the file version before deleting it.');
  if (response.pending) throw new Error('Sync the checklist changes before deleting it.');
  if (response.status !== 200 || !response.etag) throw new Error('The file version could not be read. Try again.');
  return { etag: response.etag, text: response.text, ...(response.cached && { cached: true }) } satisfies ChecklistDeletion;
}

export async function deleteChecklist(files: ChecklistFiles, path: string, version: ChecklistDeletion | null) {
  if (version === null) return 'deleted';
  if (!isChecklistPath(path)) throw new Error('Choose a checklist or template.');
  if (version.cached) {
    if (!files.queueDelete) throw new Error('Reconnect to WebDAV before deleting this file.');
    await files.queueDelete(path, version);
    return 'queued';
  }
  const { status } = await files.deleteText(path, version.etag);
  if (status === 412) return 'changed';
  if (status === 404 || status === 200 || status === 204) return 'deleted';
  throw new Error('The file could not be deleted. Try again.');
}

/**
 * Creates a checklist that a record links to but that does not exist, at exactly that path, from a
 * template or empty. Returns false if a file appeared there in the meantime; it is left as it is.
 */
export async function createMissingChecklist(files: ChecklistFiles, path: string, template?: string) {
  if (!isChecklistPath(path) || isTemplatePath(path)) throw new Error('Only a checklist in the checklists folder can be created here.');
  const source = template ? await readChecklist(files, template) : { text: '' };
  if (!source) throw new Error('This template is no longer in the checklists folder.');
  const copy = explainedUncheck(() => templateCopy(source.text), `Change that line in ${template}, then create the checklist again.`);
  const response = await files.writeText(path, copy, { create: true });
  if (response.status === 412) return false;
  if (response.status < 200 || response.status >= 300) throw new Error('The checklist could not be created. Try again.');
  return true;
}

/** Creates an unchecked copy, using an existing saved Weekly Review template if available. */
export async function createWeeklyReviewChecklist(files: ChecklistFiles, index: ChecklistIndex, offline = false) {
  const saved = index.templates.includes(sampleTemplatePath) ? await readChecklist(files, sampleTemplatePath) : null;
  if (saved?.creating || saved?.removing) throw new Error('Wait for the Weekly Review template to sync before copying it.');
  const copy = explainedUncheck(() => templateCopy(saved?.text ?? weeklyReviewTemplate), `Change that line in ${sampleTemplatePath}, then create the Weekly Review checklist again.`);
  return createNamedChecklist(files, checklistName(samplePath), copy, new Set(index.checklists), false, offline);
}

/** Installs the standard template once, keeping an existing copy as it is. */
export async function ensureWeeklyReviewTemplate(files: ChecklistFiles, offline = false) {
  if (offline) {
    await files.queueWeeklyTemplate?.();
    return;
  }
  const { status } = await files.writeText(sampleTemplatePath, weeklyReviewTemplate, { create: true });
  if (status !== 412 && (status < 200 || status >= 300)) throw new Error('The Weekly Review template could not be saved to this folder.');
}

/** In-memory files for the test collection and the automated tests. ETags change with every write. */
export function memoryChecklistFiles(initial: Record<string, string> = {}): ChecklistFiles & { files: Map<string, string> } {
  const files = new Map(Object.entries(initial));
  const etags = new Map<string, string>();
  let version = 0;
  const etag = (path: string) => {
    if (!etags.has(path)) etags.set(path, `"m${++version}"`);
    return etags.get(path)!;
  };
  return {
    files,
    async list(folder) {
      const prefix = `${folder}/`;
      const entries = new Map<string, boolean>();
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        const slash = rest.indexOf('/');
        entries.set(prefix + (slash < 0 ? rest : rest.slice(0, slash)), slash >= 0);
      }
      return { entries: [...entries].map(([path, directory]) => ({ path, directory })) };
    },
    async readText(path) {
      const text = files.get(path);
      return text === undefined ? { status: 404 } : { status: 200, text, etag: etag(path) };
    },
    async writeText(path, body, condition) {
      const exists = files.has(path);
      if ('create' in condition ? exists : !exists || etag(path) !== condition.etag) return { status: 412 };
      files.set(path, body);
      etags.set(path, `"m${++version}"`);
      return { status: exists ? 204 : 201, etag: etags.get(path) };
    },
    async deleteText(path, expected) {
      if (!files.has(path)) return { status: 404 };
      if (etag(path) !== expected) return { status: 412 };
      files.delete(path);
      etags.delete(path);
      return { status: 204 };
    },
  };
}

export function provisionWeeklyReviewTemplate(files: ChecklistFiles, index: ChecklistIndex) {
  const state = index.state?.templates ?? 'fresh';
  if (state === 'unavailable' || index.templates.includes(sampleTemplatePath) ||
      files.pendingWeeklyTemplate || files.pendingCreations?.some(({ path }) => path === sampleTemplatePath)) return;
  return ensureWeeklyReviewTemplate(files, state === 'cached').then(() => state === 'fresh');
}

export async function loadChecklist(files: ChecklistFiles, path: string,
  prepareSession?: () => Promise<{ checklist: ChecklistText | null; notice?: string }>,
  prepareReview?: () => Promise<string | undefined>) {
  if (prepareSession) return prepareSession();
  const notice = prepareReview ? await prepareReview() : undefined;
  return { checklist: await readChecklist(files, path), notice };
}

export function checklistOperations() {
  let read = 0;
  let writing = false;
  return {
    get writing() { return writing; },
    beginRead() {
      const current = ++read;
      return () => current === read && !writing;
    },
    beginWrite() {
      if (writing) return false;
      writing = true;
      read++;
      return true;
    },
    endWrite() {
      read++;
      writing = false;
    },
  };
}

export function discardChecklistChanges(files: ChecklistFiles, path: string) {
  return files.discardChecks?.(path);
}
