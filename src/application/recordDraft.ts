// SPDX-License-Identifier: MIT
import { draftActionContexts, draftRecordLine, editableFields, FieldError, fieldValue, projectSuggestion } from '@plaindo/gtdtxt-core/editor';
import type { EditableFile, Fields } from '@plaindo/gtdtxt-core/editor';
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { isSavedContext } from '@plaindo/gtdtxt-core/models/contexts';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { encodeMetadataValue } from '@plaindo/gtdtxt-core/parser/tokens';
import { isEnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import type { EnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import { androidMailTitle } from '../platform/androidApp.ts';
import { desktopAdapter, isDesktop } from '../platform/windows.ts';
import { editExternalPaths, removeObsoletePathOrigins } from './externalPaths.ts';

type Field = keyof Fields;

/** Retain occurrences that already existed in the record and discard only newly added duplicates. */
export function uniqueUrlDraft(value: string, original: string): string {
  const originalCounts = new Map<string, number>();
  for (const entry of original.split(/\r?\n/u)) {
    const url = encodeMetadataValue('url', entry);
    if (url) originalCounts.set(url, (originalCounts.get(url) ?? 0) + 1);
  }

  const seen = new Map<string, number>();
  const entries = value.split(/\r?\n/u);
  const accepted = entries.filter((entry) => {
    const url = encodeMetadataValue('url', entry);
    if (!url) return true;
    const count = (seen.get(url) ?? 0) + 1;
    seen.set(url, count);
    return count <= (originalCounts.get(url) ?? 1);
  });
  return accepted.length === entries.length ? value : accepted.join('\n');
}

export function editorProjects(records: readonly LocatedRecord[]) {
  const projectOwners = new Map<string, string[]>();
  const projects = new Set<string>();
  for (const { file, record } of records) {
    const [tag] = record.projects;
    if (file !== 'projects.txt' || record.status !== 'open' || !tag) continue;
    projects.add(tag);
    if (record.projects.length !== 1) continue;
    const titles = projectOwners.get(tag);
    const title = androidMailTitle(record.description) || `+${tag}`;
    if (titles) titles.push(title);
    else projectOwners.set(tag, [title]);
  }
  return { projects, projectOwners };
}

export function recordDraft({
  destination, sourceFile, original, initialRecord, initialProject, initialContext, newProjects, projectOwners,
  text, description, fields, energy, externalEdits, mail, createdOn,
  calendarTransfer, calendarCopy, calendarProjects, calendarProjectsChecking, calendarProjectsError,
  calendarProject, calendarDueDate, calendarReminderDate,
}: {
  destination: EditableFile;
  sourceFile: LocatedRecord['file'];
  original: string;
  initialRecord: LocatedRecord['record'] | null;
  initialProject?: string;
  initialContext?: string;
  newProjects: Readonly<Record<string, string>>;
  projectOwners: ReadonlyMap<string, string[]>;
  text: string;
  description: string;
  fields: Fields;
  energy?: EnergyContext | '';
  externalEdits: { removed: number[]; added: string[] };
  mail: boolean;
  createdOn?: string;
  calendarTransfer: boolean;
  calendarCopy: boolean;
  calendarProjects: readonly { tag?: string }[];
  calendarProjectsChecking: boolean;
  calendarProjectsError?: string;
  calendarProject: string;
  calendarDueDate?: string;
  calendarReminderDate: string;
}) {
  const inbox = destination === 'inbox.txt';
  const projectWaiting = !!initialProject && destination === 'waitingfor.txt';
  const originalContexts = initialRecord?.contexts ?? (initialContext ? [initialContext] : []);
  const calendarTickler = calendarTransfer && !calendarCopy && destination === 'ticklers.txt';
  const calendarProjectTags = calendarProjects.flatMap(({ tag }) => tag ?? []);
  const chooseCalendarProject = destination === 'todo.txt' && calendarProjectTags.length > 1;
  const calendarProjectValue = chooseCalendarProject ? calendarProject : calendarProjectTags.join(' ');
  // A tickler can carry the fields its Inbox item needs later. Core reads and keeps them already.
  const destinationFields: readonly Field[] = inbox ? ['contexts', 'url', 'file']
    : destination === 'projects.txt' ? [...editableFields[destination], 'url']
    : destination === 'ticklers.txt' ? [...editableFields[destination], 'projects', 'contexts', 'url', 'file']
    : sourceFile === 'projects.txt' && destination === 'somedaymaybe.txt'
      ? editableFields[destination].filter((field) => field !== 'projects')
      : editableFields[destination];
  function getValue(field: Field) {
    if (field === 'projects' && initialProject) return projectWaiting ? fields.projects ?? initialProject : initialProject;
    if (field === 'projects' && calendarProjectTags.length) return calendarProjectValue;
    if (field === 'due' && calendarDueDate) return fields.due ?? calendarDueDate;
    if (field === 't' && calendarTickler) return calendarReminderDate;
    if (field === 'contexts') {
      return fields.contexts ?? originalContexts.filter((context) => destination !== 'todo.txt' || !isEnergyContext(context))
        .map((context) => `@${context}`).join(' ');
    }
    const stored = fieldValue(initialRecord, field);
    if (destination === 'projects.txt' && field === 'projects' && !stored) {
      return fields[field] ?? projectSuggestion(text);
    }
    return fields[field] ?? stored;
  }

  function line() {
    if (mail && !text.trim()) throw new FieldError('description', 'Enter a subject.');
    const active: Fields = {};
    for (const field of destinationFields) {
      active[field] = field === 'contexts' && destination === 'todo.txt'
        ? draftActionContexts(originalContexts, fields.contexts, energy)
        : getValue(field);
    }
    if (active.url !== undefined && fields.url !== undefined) {
      active.url = uniqueUrlDraft(active.url, fieldValue(initialRecord, 'url'));
    }
    if (active.est !== undefined && fields.est !== undefined && /^[0-9]+[.,][0-9]+h$/u.test(active.est.trim())) {
      const minutes = Math.round(Number(active.est.trim().slice(0, -1).replace(',', '.')) * 60);
      if (!Number.isSafeInteger(minutes) || minutes < 1) throw new FieldError('est', 'Enter at least one minute.');
      active.est = `${minutes}m`;
    }
    // The Windows file controls are also visible in lists such as Inbox, which have no structured fields.
    if (isDesktop && fields.file !== undefined) active.file = fields.file;
    if (calendarProjectTags.length) active.projects = calendarProjectValue;
    const draft = draftRecordLine(original, description, active, createdOn, sourceFile);
    return editExternalPaths(draft, externalEdits.removed, externalEdits.added, desktopAdapter?.externalPaths);
  }

  function saveLine(raw: string | undefined, plainTextStart: string | undefined) {
    if (calendarProjectsChecking || calendarProjectsError && !calendarCopy) {
      throw new Error('Check the original event’s project links before saving.');
    }
    const next = raw === undefined ? line() : removeObsoletePathOrigins(plainTextStart ?? original, raw);
    if (calendarProjectTags.length) {
      const tags = parseRecord(next, destination)?.projects ?? [];
      if (chooseCalendarProject ? !calendarProject || tags.length !== 1 || tags[0] !== calendarProject
        : calendarProjectTags.some((tag) => !tags.includes(tag))) {
        throw new FieldError('projects', chooseCalendarProject ? 'Choose one of the linked projects for this action.' : 'Keep the linked project tags in the record.');
      }
    }
    if (calendarTickler) {
      const dates = parseRecord(next, destination)?.metadata.filter(({ key }) => key === 't') ?? [];
      if (dates.length !== 1 || !isCalendarDate(dates[0].value)) throw new FieldError('t', 'Choose one valid reminder date.');
    }
    if (initialProject) {
      const tags = parseRecord(next)?.projects ?? [];
      if (projectWaiting) {
        if (!tags.includes(initialProject)) throw new FieldError('projects', `Keep +${initialProject} on this waiting item.`);
        if (new Set(tags).size !== tags.length || tags.some((tag) => tag !== initialProject &&
          projectOwners.get(tag)?.length !== 1 && !Object.hasOwn(newProjects, tag))) {
          throw new FieldError('projects', 'Choose each active project only once.');
        }
      } else if (tags.length !== 1 || tags[0] !== initialProject) {
        throw new FieldError('projects', `Keep +${initialProject} as the only project tag for this item.`);
      }
      if (projectOwners.get(initialProject)?.length !== 1) throw new FieldError('projects', 'This project is no longer available.');
    }
    return next;
  }

  return { inbox, projectWaiting, originalContexts, calendarTickler, calendarProjectTags, chooseCalendarProject, destinationFields, getValue, line, saveLine };
}

export function newProjectDraft(name: string, projectDescription: string, projects: ReadonlySet<string>,
  newProjects: Readonly<Record<string, string>>, today: string) {
  const tag = projectSuggestion(name);
  if (!tag || !projectDescription.trim()) throw new Error('Enter a project name and description.');
  if (projects.has(tag) || Object.hasOwn(newProjects, tag)) throw new Error('That project tag is already in use.');
  const project = draftRecordLine('', projectDescription, { projects: tag }, today, 'projects.txt');
  return { tag, project };
}

export function newContextTag(name: string) {
  const context = name.trim().replace(/^@/u, '');
  if (isEnergyContext(context)) throw new Error('Choose an energy level in Energy required.');
  if (!isSavedContext(context)) throw new Error('Enter a single context name without spaces.');
  return context;
}
