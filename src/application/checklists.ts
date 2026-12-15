// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import {
  appendChecklistItem, availableChecklistPath, checklistFolder, checklistName, isChecklistPath, isTemplatePath, reapplyCheck, setChecked, templateCopy, templateFolder,
  uncheckAll, uncheckedTemplateText, weeklyReviewTemplate,
} from '../core/models/checklists.ts';
import type { AttachmentEntry } from '../core/models/attachments.ts';

export type TextResponse = { status: number; text?: string; etag?: string; malformed?: boolean };
export type TextCondition = { etag: string } | { create: true };

/** File access the checklist screens need. WebDAV and the device folder both provide it. */
export type ChecklistFiles = {
  list(folder: string): Promise<{ entries: AttachmentEntry[]; cached?: boolean }>;
  readText(path: string): Promise<TextResponse>;
  writeText(path: string, body: string, condition: TextCondition): Promise<TextResponse>;
  deleteText(path: string, etag: string): Promise<TextResponse>;
};

export type ChecklistText = { path: string; text: string; etag?: string };
export type ChecklistIndex = { checklists: string[]; templates: string[] };

export const sampleTemplatePath = `${templateFolder}/weekly-review.txt`;
export const samplePath = `${checklistFolder}/weekly-review.txt`;

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Checklists directly in `checklists/` and templates in `checklists/templates/`. Other subfolders are ignored. */
export async function listChecklists(files: ChecklistFiles, onChecklists?: (paths: string[]) => void): Promise<ChecklistIndex> {
  const pick = (entries: AttachmentEntry[], folder: string) => entries
    .filter(({ path, directory }) => !directory && path.startsWith(`${folder}/`) && !path.slice(folder.length + 1).includes('/') &&
      isChecklistPath(path))
    .map(({ path }) => path).sort(byName);
  const [checklists, templates] = await Promise.all([
    files.list(checklistFolder).then(({ entries }) => {
      const paths = pick(entries, checklistFolder);
      onChecklists?.(paths);
      return paths;
    }),
    files.list(templateFolder).then(({ entries }) => pick(entries, templateFolder)),
  ]);
  return { checklists, templates };
}

export async function readChecklist(files: ChecklistFiles, path: string): Promise<(ChecklistText & { etag: string }) | null> {
  if (!isChecklistPath(path)) throw new Error('This is not a checklist in the checklists folder.');
  const response = await files.readText(path);
  if (response.status === 404) return null;
  if (response.malformed) throw new Error(`${path} is not valid UTF-8 text.`);
  if (response.status !== 200 || response.text === undefined || !response.etag) throw new Error('The checklist could not be read. Try again.');
  return { path, text: response.text, etag: response.etag };
}

export type ChecklistChange = (text: string) => string | undefined;
export type ChecklistResult = { checklist: ChecklistText; outcome: 'saved' | 'reloaded' | 'missing' };

/**
 * Writes a change on the version the app read. If the file changed in the meantime, the change is
 * applied to the new version when `rebase` can find its place, and written on that version instead.
 * Otherwise the new version is returned unchanged, so the user sees it and can check again.
 */
export async function changeChecklist(
  files: ChecklistFiles, current: ChecklistText, change: ChecklistChange, rebase: (latest: string) => string | undefined,
): Promise<ChecklistResult> {
  const observed = current.etag ? current : await readChecklist(files, current.path);
  if (!observed) return { checklist: current, outcome: 'missing' };
  let base = observed;
  let next = base === current ? change(base.text) : rebase(base.text);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (next === undefined || next === base.text) return { checklist: base, outcome: attempt || base !== current ? 'reloaded' : 'saved' };
    if (!base.etag) throw new Error('Refresh the checklist before making another change.');
    const response = await files.writeText(base.path, next, { etag: base.etag });
    if (response.status >= 200 && response.status < 300) {
      const saved = { path: base.path, text: next, etag: response.etag };
      if (saved.etag) return { checklist: saved, outcome: 'saved' };
      // Some WebDAV servers omit the new ETag after accepting the write. Never replay it.
      try {
        const latest = await readChecklist(files, base.path);
        if (!latest) return { checklist: saved, outcome: 'missing' };
        return { checklist: latest, outcome: latest.text === next ? 'saved' : 'reloaded' };
      } catch {
        return { checklist: saved, outcome: 'saved' };
      }
    }
    if (response.status !== 412) throw new Error('The checklist could not be saved. Try again.');
    const latest = await readChecklist(files, base.path);
    if (!latest) return { checklist: base, outcome: 'missing' };
    base = latest;
    next = rebase(latest.text);
    if (next === undefined) return { checklist: latest, outcome: 'reloaded' };
  }
  throw new Error('The checklist keeps changing. Try again.');
}

export function checkItem(files: ChecklistFiles, current: ChecklistText, line: number, checked: boolean) {
  return changeChecklist(files, current, (text) => setChecked(text, line, checked),
    (latest) => reapplyCheck(current.text, line, checked, latest));
}

export function uncheckEverything(files: ChecklistFiles, current: ChecklistText) {
  return changeChecklist(files, current, uncheckAll, uncheckAll);
}

export async function addChecklistItem(files: ChecklistFiles, current: ChecklistText, value: string) {
  const item = value.trim();
  if (!item || /[\r\n]/u.test(item)) throw new Error('Enter one checklist item.');
  if (!isChecklistPath(current.path) || isTemplatePath(current.path)) throw new Error('Open a checklist to add items.');
  const append = (text: string) => appendChecklistItem(text, item);
  const result = await changeChecklist(files, current, append, append);
  if (result.outcome === 'missing') throw new Error('This checklist was removed. Close this form and refresh the checklist.');
  return result.checklist;
}

/**
 * Copies a template to an unused path in `checklists/` and returns that path. The copy is
 * written only if the path does not exist yet, so no file is ever replaced, and has no checks.
 */
export async function createFromTemplate(files: ChecklistFiles, template: string, name: string, known: ReadonlySet<string>) {
  const source = await readChecklist(files, template);
  if (!source) throw new Error('This template is no longer in the checklists folder.');
  return createNamedChecklist(files, name, templateCopy(source.text), known);
}

/** Saves a new checklist or template from one item per line. A template starts unchecked. */
export async function createNamedChecklist(
  files: ChecklistFiles, name: string, text: string, known: ReadonlySet<string>, asTemplate = false,
) {
  const folder = asTemplate ? templateFolder : checklistFolder;
  const kind = asTemplate ? 'template' : 'checklist';
  const body = asTemplate ? uncheckedTemplateText(text) : text;
  const taken = new Set(known);
  for (let attempt = 0; attempt < 20; attempt++) {
    const path = availableChecklistPath(name, taken, folder);
    if (!path) throw new Error(`Enter a name for the ${kind}.`);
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
  if (response.status !== 200 || !response.etag) throw new Error('The file version could not be read. Try again.');
  return response.etag;
}

export async function deleteChecklist(files: ChecklistFiles, path: string, etag: string) {
  if (!isChecklistPath(path)) throw new Error('Choose a checklist or template.');
  const { status } = await files.deleteText(path, etag);
  if (status === 412) return false;
  if (status === 404 || status === 200 || status === 204) return true;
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
  const response = await files.writeText(path, templateCopy(source.text), { create: true });
  if (response.status === 412) return false;
  if (response.status < 200 || response.status >= 300) throw new Error('The checklist could not be created. Try again.');
  return true;
}

/** Creates an unchecked copy, using an existing saved Weekly Review template if available. */
export async function createWeeklyReviewChecklist(files: ChecklistFiles, index: ChecklistIndex) {
  const saved = index.templates.includes(sampleTemplatePath) ? await readChecklist(files, sampleTemplatePath) : null;
  return createNamedChecklist(files, checklistName(samplePath), templateCopy(saved?.text ?? weeklyReviewTemplate), new Set(index.checklists));
}

/** Installs the standard template once, keeping an existing copy as it is. */
export async function ensureWeeklyReviewTemplate(files: ChecklistFiles) {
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
