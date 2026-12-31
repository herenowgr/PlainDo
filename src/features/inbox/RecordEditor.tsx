// SPDX-License-Identifier: MIT
import type { SubtaskReturn } from './page.ts';
import { EditorSubtasks, restoreSubtaskFocus } from './EditorSubtasks.tsx';
import { X } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { desktopAdapter, isDesktop } from '../../platform/windows.ts';
import { androidMailReference, androidMailTitle } from '../../platform/androidApp.ts';
import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { EditorDelete } from '../../design/EditorDelete.tsx';
import { FieldLossConfirmation } from '../../design/FieldLossConfirmation.tsx';
import { Select } from '../../design/Select.tsx';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { useUnsavedChanges } from '../../design/UnsavedChanges.tsx';
import { leaveForm } from '../../application/unsavedChanges.ts';
import {
  editableFields, FieldError, fieldValue, incompatibleFields, rebaseDraftPrerequisites,
} from '../../application/recordEditor.ts';
import type { EditableFile, Fields, RelationshipDraft } from '../../application/recordEditor.ts';
import { dueBeforeStart, mergePrerequisiteFields } from '../../application/recordDiagnostics.ts';
import { addExternalLink, discardEditorUploads, externalLocation, pickExternalLink } from '../../application/attachments.ts';
import { editorProjects, newContextTag, newProjectDraft, recordDraft, uniqueUrlDraft } from '../../application/recordDraft.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import type { AttachmentUpload } from '@plaindo/gtdtxt-core/models/attachments';
import { attachmentPath, fileLinkForPath, normalizeAttachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import { parseRecord } from '@plaindo/gtdtxt-core/parser/parseDocument';
import { localMidnight } from '../../calendar/events.ts';
import { energyLevels, isEnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import type { EnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import { horizonLevel } from '../../core/rules/relationships.ts';
import { RelationshipFields } from './RelationshipFields.tsx';
import { RepeatField } from './RepeatField.tsx';
import { listTitle } from './listLabels.ts';
import { TaskReminderRow } from '../reminders/TaskReminders.tsx';
import { OriginalGtdLine } from './OriginalGtdLine.tsx';
import { AttachmentEditorControls, AttachmentsContext } from './Attachments.tsx';
import { ChecklistLinkControl, ChecklistsContext } from '../checklists/Checklists.tsx';

type Field = keyof Fields;

const horizons = {
  '2': 'Areas of Focus',
  '3': 'Goals',
  '4': 'Vision',
  '5': 'Purpose & Principles',
};

const fieldLabels: Record<Field, string> = {
  projects: 'Projects',
  contexts: 'Contexts',
  priority: 'Priority',
  t: 'Start date',
  due: 'Due date',
  est: 'Estimate',
  rec: 'Repeat',
  who: 'Waiting for',
  h: 'Horizon',
  url: 'URLs',
  file: 'Files',
};

const mainFields = new Set<Field>(['projects', 'contexts', 'priority', 'due', 'who', 'h']);
const editorFieldTones: Partial<Record<Field, string>> = {
  projects: 'project', contexts: 'context', priority: 'priority', due: 'due', url: 'link', file: 'link',
  est: 'planning', t: 'planning',
};

export function RecordEditor({
  formId, destination, item, draft, seedRaw, initialUploads, today, records, savedContexts, initialProject, initialContext, openDetails, startInPlainText, problems = [], changeDestination, destinationOptions, focusField, moveItem, listMoveAvailable, desktopCalendarWritable, parent, subtasks, resume, nested, openSubtask, calendarName = 'Calendar', calendarTransfer = false, calendarCopy = false, copyItem = false, calendarOccurrenceDate, calendarDueDate, calendarFieldLoss = [], calendarProjects = [], calendarProjectsChecking = false, calendarProjectsError, retryCalendarProjects, canGoBack, actionsTarget, submitLabel, submitDisabled, stale, openLatest, onDelete, onCancel, onError, onSave,
  rebaseAfterSubtaskChange,
}: {
  formId: string;
  destination: EditableFile;
  item?: LocatedRecord;
  draft?: string;
  seedRaw?: string;
  initialUploads?: AttachmentUpload[];
  today: string;
  records: LocatedRecord[];
  savedContexts: readonly string[];
  initialProject?: string;
  initialContext?: string;
  openDetails?: boolean;
  startInPlainText?: boolean;
  problems?: readonly string[];
  focusField?: string;
  moveItem?: (description: string, calendar: boolean) => void;
  listMoveAvailable: boolean;
  desktopCalendarWritable?: boolean;
  changeDestination?: (file: EditableFile) => void;
  destinationOptions?: readonly EditableFile[];
  parent?: LocatedRecord;
  subtasks?: LocatedRecord[];
  resume?: SubtaskReturn;
  rebaseAfterSubtaskChange?: boolean;
  nested?: boolean;
  openSubtask?: (draft: SubtaskReturn, child?: LocatedRecord) => void;
  calendarName?: string;
  calendarTransfer?: boolean;
  calendarCopy?: boolean;
  copyItem?: boolean;
  calendarOccurrenceDate?: string;
  calendarDueDate?: string;
  calendarFieldLoss?: readonly string[];
  calendarProjects?: readonly { project: string; tag?: string; title?: string }[];
  calendarProjectsChecking?: boolean;
  calendarProjectsError?: string;
  retryCalendarProjects?: () => void;
  canGoBack?: () => boolean;
  actionsTarget: HTMLElement | null;
  submitLabel: string;
  submitDisabled?: boolean;
  stale?: boolean;
  openLatest?: () => void;
  onDelete?: (afterDelete: () => void) => void;
  onCancel: (description?: string) => void;
  onError: (message: string) => void;
  onSave: (raw: string, removeIncompatible: boolean, links: RelationshipDraft, staged: AttachmentUpload[], newProjects: readonly string[], confirmedCalendarFields: boolean) => void;
}) {
  const original = item?.raw ?? seedRaw ?? '';
  const sourceFile = item?.file ?? destination;
  const initialRecord = item?.record ?? (seedRaw ? parseRecord(seedRaw, sourceFile) : null);
  const initialDescription = initialRecord?.description ?? '';
  const mailDescription = item ? initialDescription : calendarTransfer ? draft ?? '' : '';
  const mail = androidMailReference(mailDescription);
  const suffix = mail ? mailDescription.slice(mail.title.length) : '';
  const [text, setText] = useState(() => {
    if (resume) return resume.text;
    const value = draft ?? initialDescription;
    return suffix && value.endsWith(suffix) ? value.slice(0, -suffix.length) : value;
  });
  const description = text + suffix;
  const [fields, setFields] = useState<Fields>(resume?.fields ?? {});
  const [calendarReminderDate, setCalendarReminderDate] = useState('');
  const [calendarProject, setCalendarProject] = useState('');
  const [energy, setEnergy] = useState<EnergyContext | '' | undefined>(resume?.energy);
  const [links, setLinks] = useState<RelationshipDraft>(resume?.links ?? (parent ? { parent } : {}));
  const [externalEdits, setExternalEdits] = useState<SubtaskReturn['externalEdits']>(resume?.externalEdits ?? { removed: [], added: [] });
  const [duplicateUrl, setDuplicateUrl] = useState(false);
  const [raw, setRaw] = useState<string | undefined>(resume ? resume.raw : startInPlainText ? original : undefined);
  const files = useRef<HTMLDetailsElement>(null);
  const rawInput = useRef<HTMLTextAreaElement>(null);
  const plainTextStart = useRef<string>(resume ? resume.plainTextStart : startInPlainText ? original : undefined);
  const draftSource = useRef(item);
  useLayoutEffect(() => {
    const previous = draftSource.current;
    draftSource.current = item;
    if (!rebaseAfterSubtaskChange || !previous || !item || previous.raw === item.raw) return;
    // Undo can change the source while the parent editor still owns unsaved input.
    const prerequisites = rebaseDraftPrerequisites(previous, item);
    if (!prerequisites) return;
    plainTextStart.current = prerequisites.line(plainTextStart.current);
    setRaw(prerequisites.line);
    setLinks(prerequisites.links);
  }, [item, rebaseAfterSubtaskChange]);
  const [confirmDiscard, setConfirmDiscard] = useState<() => void>();
  const [removeIncompatible, setRemoveIncompatible] = useState(false);
  const [staged, setStaged] = useState<AttachmentUpload[]>(resume?.staged ?? initialUploads ?? []);
  const [newProjects, setNewProjects] = useState<Record<string, string>>(resume?.newProjects ?? {});
  const [newContexts, setNewContexts] = useState<string[]>(resume?.newContexts ?? []);
  const [tagEditor, setTagEditor] = useState<'project' | 'context'>();
  const [fieldError, setFieldError] = useState<{ field: string; message: string }>();
  const errorId = (field: string) => `${formId}-${field}-error`;
  const fieldProps = (field: string) => fieldError?.field === field
    ? { id: `${formId}-${field}`, 'aria-invalid': true as const, 'aria-describedby': errorId(field) }
    : { id: `${formId}-${field}` };
  const fieldMessage = (field: string) => fieldError?.field === field
    ? <p className="error field-error" id={errorId(field)} role="alert">{fieldError.message}</p> : null;

  useLayoutEffect(() => {
    if (!fieldError) return;
    const control = document.getElementById(`${formId}-${fieldError.field}`);
    if (!control) return;
    const details = control.closest<HTMLDetailsElement>('.record-editor-details');
    if (details) details.open = true;
    control.focus();
    const message = document.getElementById(`${control.id}-error`);
    const reveal = () => {
      if (document.activeElement === control) message?.scrollIntoView({ block: 'nearest' });
    };
    reveal();
    window.visualViewport?.addEventListener('resize', reveal);
    return () => window.visualViewport?.removeEventListener('resize', reveal);
  }, [fieldError, formId]);

  function report(failure: unknown) {
    if (!(failure instanceof Error)) return;
    if (failure instanceof FieldError && (raw === undefined || failure.field === 'projects')) {
      const field = raw === undefined ? failure.field : 'raw';
      setFieldError({ field, message: failure.message });
      onError('');
      return;
    }
    setFieldError(undefined);
    onError(failure.message);
  }
  const attachments = useContext(AttachmentsContext);
  const checklists = useContext(ChecklistsContext);
  const moving = !!item && item.file !== destination;
  const name = listTitle(destination);
  const { projects, projectOwners } = editorProjects(records);
  const {
    inbox, projectWaiting, originalContexts, calendarTickler, calendarProjectTags, chooseCalendarProject, destinationFields,
    getValue, line, saveLine,
  } = recordDraft({
    destination, sourceFile, original, initialRecord, initialProject, initialContext, newProjects, projectOwners,
    text, description, fields, energy, externalEdits, mail: !!mail, createdOn: item ? undefined : today,
    calendarTransfer, calendarCopy, calendarProjects, calendarProjectsChecking, calendarProjectsError,
    calendarProject, calendarDueDate, calendarReminderDate,
  });
  const candidate = raw === undefined ? item?.record ?? null : parseRecord(raw, sourceFile);
  const canMergePrerequisites = item && !moving && links.after === undefined &&
    (destination === 'todo.txt' || destination === 'projects.txt') &&
    mergePrerequisiteFields(raw ?? original) !== undefined;
  const hasDiagnostics = problems.length > 0 || canMergePrerequisites;
  const incompatible = moving ? incompatibleFields(candidate, destination) : [];
  const heading = useRef<HTMLHeadingElement>(null);
  const calendarLossNotice = useRef<HTMLParagraphElement>(null);
  const hasCalendarFieldLoss = calendarFieldLoss.length > 0;
  const losesOnlySchedule = calendarFieldLoss.length === 1 && calendarFieldLoss[0].startsWith('Calendar schedule · ');
  useEffect(() => {
    if (calendarCopy && hasCalendarFieldLoss) calendarLossNotice.current?.focus();
  }, [calendarCopy, hasCalendarFieldLoss]);
  useEffect(() => {
    if (resume) return restoreSubtaskFocus(formId, resume);
    if (focusField) {
      const target = document.getElementById(`${formId}-${focusField}`);
      const details = target?.closest<HTMLDetailsElement>('details');
      if (details) details.open = true;
      target?.focus();
    } else if (item && !startInPlainText) heading.current?.focus();
  }, [item, focusField, formId, startInPlainText, resume]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitDisabled) return;
    try {
      setFieldError(undefined);
      const next = saveLine(raw, plainTextStart.current);
      onSave(next, removeIncompatible, links, staged, Object.values(newProjects), true);
    } catch (failure) {
      report(failure);
    }
  }

  function openPlainText() {
    try {
      const current = line();
      plainTextStart.current = current;
      setRaw(current);
      setFieldError(undefined);
      onError('');
    } catch (failure) {
      report(failure);
    }
  }

  function reviewDraft() {
    if (description !== initialRecord?.description || Object.keys(fields).length || energy !== undefined || changedExternalLinks ||
      links.parent !== undefined || links.after !== undefined || links.area !== undefined || staged.length || Object.keys(newProjects).length) {
      return line();
    }
    return original;
  }

  function reviewOriginalLine(mergePrerequisites = false) {
    try {
      const current = raw ?? reviewDraft();
      const next = mergePrerequisites ? mergePrerequisiteFields(current) : current;
      if (next === undefined) return;
      if (raw === undefined) plainTextStart.current = current;
      else rawInput.current?.focus();
      setRaw(next);
      setFieldError(undefined);
      onError('');
    } catch (failure) {
      report(failure);
    }
  }

  function discardStaged() {
    discardEditorUploads(attachments?.service, staged, initialUploads);
  }

  function leave() {
    if (canGoBack && !canGoBack()) return;
    if (nested && !moving) {
      if (unsaved) leaveForm(onCancel, { discard: discardStaged });
      else onCancel();
    } else if (!moving) leaveForm(onCancel);
    else if (otherChanges) setConfirmDiscard(() => () => onCancel(description));
    else onCancel(description);
  }

  /** Move carries only the description, so other changes need an answer first. */
  function openMove(calendar: boolean) {
    if (canGoBack && !canGoBack()) return;
    const open = () => moveItem?.(description, calendar);
    if (otherChanges) setConfirmDiscard(() => open);
    else open();
  }

  const filePaths = getValue('file').split('\n').filter(Boolean);
  const existingExternalLinks = initialRecord?.metadata.filter(({ key }) => key === 'path').map(({ value }) => value) ?? [];
  const changedExternalLinks = externalEdits.added.length > 0 || externalEdits.removed.length > 0;
  const otherChanges = (raw !== undefined && raw !== plainTextStart.current) || Object.keys(fields).length > 0 ||
    energy !== undefined || calendarReminderDate !== '' || changedExternalLinks ||
    links.parent !== parent || links.after !== undefined || links.area !== undefined ||
    staged.length !== (initialUploads?.length ?? 0) || staged.some(({ id }) => !initialUploads?.some((upload) => upload.id === id)) ||
    Object.keys(newProjects).length > 0;
  // Text typed on the New Item screen is not saved anywhere yet. Text from an event or a share still exists there.
  const savedDescription = item ? item.record.description : calendarTransfer || seedRaw ? draft ?? initialRecord?.description ?? '' : '';
  const unsaved = otherChanges || description !== savedDescription;
  useUnsavedChanges(unsaved, discardStaged);
  const canChooseLocation = !!desktopAdapter?.externalPaths && isTauri() &&
    (destination === 'todo.txt' || destination === 'projects.txt' || destination === 'reference.txt');
  const externalLinks = [
    ...existingExternalLinks.flatMap((value, index) => externalEdits.removed.includes(index) ? [] : [{
      key: `original-${index}`, value, remove: () => setExternalEdits((state) => ({ ...state, removed: [...state.removed, index], alreadyLinked: false })),
    }]),
    ...externalEdits.added.map((value) => ({
      key: `added-${value}`, value, remove: () => setExternalEdits((state) => ({ ...state, added: state.added.filter((link) => link !== value), alreadyLinked: false })),
    })),
  ];
  const fileLabelTone = filePaths.length > 0 || (canChooseLocation && externalLinks.length > 0) ? 'link' : '';

  async function chooseExternalLocation(directory: boolean) {
    onError('');
    setExternalEdits((previous) => previous.alreadyLinked ? { ...previous, alreadyLinked: false } : previous);
    try {
      const link = await pickExternalLink(directory);
      if (link) setExternalEdits((previous) => addExternalLink(existingExternalLinks, previous, link));
    } catch (failure) {
      report(failure);
    }
  }
  const isAction = destination === 'todo.txt';
  const schedule: Field[][] = isAction && !isDesktop ? [['priority', 'rec'], ['t', 'due']]
    : !isDesktop && destinationFields.includes('priority') && destinationFields.includes('due') ? [['priority', 'due']] : [];
  const scheduledFields = schedule.flat();
  const primaryFields = destinationFields.filter((field) =>
    (!isDesktop || (field !== 'priority' && field !== 'file')) &&
    !scheduledFields.includes(field) &&
    (mainFields.has(field) || (inbox && field === 'url') || (destination === 'ticklers.txt' && field === 't') || (destination === 'projects.txt' && field === 'file')));
  const optionalFields = destinationFields.filter((field) =>
    !primaryFields.includes(field) && !scheduledFields.includes(field) && !(isAction && field === 'est'));
  const projectTags = getValue('projects').split(/\s+/u).filter(Boolean);
  const contextTags = getValue('contexts').split(/\s+/u).filter(Boolean);
  const updateTags = (field: 'projects' | 'contexts', tags: string[]) => {
    if (fieldError?.field === field) setFieldError(undefined);
    setFields((previous) => ({ ...previous, [field]: tags.join(' ') }));
  };

  function addTag(name: string, projectDescription: string) {
    if (tagEditor === 'project') {
      const { tag, project } = newProjectDraft(name, projectDescription, projects, newProjects, today);
      setNewProjects((previous) => ({ ...previous, [tag]: project }));
      if (!projectTags.includes(tag)) updateTags('projects', isAction ? [tag] : [...projectTags, tag]);
    } else {
      const context = newContextTag(name);
      if (!savedContexts.includes(context) && !newContexts.includes(context)) setNewContexts([...newContexts, context]);
      if (!contextTags.includes(`@${context}`)) updateTags('contexts', [...contextTags, `@${context}`]);
    }
    setTagEditor(undefined);
  }

  function renderField(field: Field) {
    if (field === 'projects' && initialProject && !projectWaiting) return <>
      <p className="editor-project-destination" {...fieldProps('projects')} tabIndex={-1}>
        <span className="editor-picker-label" data-editor-tone="project">Project</span>
        <span>+{initialProject}</span>
      </p>
      {fieldMessage('projects')}
    </>;
    if (field === 'projects' && calendarProjectTags.length) {
      if (!chooseCalendarProject) return null;
      return <div className="editor-contexts" {...fieldProps('projects')} tabIndex={-1}>
        <span className="editor-picker-label">Project</span>
        <Select label="Project" value={calendarProject} onChange={(value) => { setCalendarProject(value); setFieldError(undefined); }}>
          <option value="" disabled>Choose a project</option>
          {calendarProjects.map(({ project, tag, title }) => tag && <option key={project} value={tag}>{title}</option>)}
        </Select>
        {fieldMessage('projects')}
      </div>;
    }
    if (field === 'projects' && isAction) {
      const options = [...projectOwners].filter(([, titles]) => titles.length === 1)
        .map(([tag, titles]) => ({ tag, title: titles[0] }));
      for (const [tag, line] of Object.entries(newProjects)) {
        options.push({ tag, title: androidMailTitle(parseRecord(line, 'projects.txt')?.description ?? '') || `+${tag}` });
      }
      options.sort((left, right) => left.tag.localeCompare(right.tag));
      const [tag, ...otherTags] = projectTags;
      const unresolved = !!tag && (otherTags.length > 0 || !options.some((option) => option.tag === tag));
      const selected = unresolved ? 'unresolved' : tag ? `+${tag}` : '';
      return <div className="editor-contexts" {...fieldProps('projects')} tabIndex={-1}>
        <label><span className="editor-picker-label" data-editor-tone={tag ? 'project' : ''}>Project</span>
          <Select label="Project" value={selected} onChange={(value) => {
            if (value === 'new') setTagEditor('project');
            else updateTags('projects', value ? [value.slice(1)] : []);
          }}>
            <option value="">None</option>
            {unresolved && <option value="unresolved">{`Unresolved project: ${projectTags.map((entry) => '+' + entry).join(', ')}`}</option>}
            {options.map(({ tag, title }) => <option value={`+${tag}`} key={tag}>{title}</option>)}
            <option value="new">New project</option>
          </Select>
        </label>
        {fieldMessage('projects')}
      </div>;
    }
    if (field === 'projects' && destination !== 'projects.txt') {
      const eligible = projectWaiting ? [...projectOwners].filter(([, titles]) => titles.length === 1).map(([tag]) => tag) : projects;
      const available = [...new Set([...eligible, ...Object.keys(newProjects)])]
        .filter((tag) => !projectTags.includes(tag)).sort((a, b) => a.localeCompare(b));
      if (isDesktop && !projectWaiting) return <label>
        <span data-editor-tone={projectTags.length ? 'project' : ''}>Project</span>
        <select {...fieldProps('projects')} value={projectTags[0] ?? ''} onChange={(event) => {
          const chosen = event.currentTarget.value;
          if (chosen === 'new-project') { setTagEditor('project'); return; }
          updateTags('projects', chosen ? [...new Set([chosen, ...projectTags.slice(1)])] : projectTags.slice(1));
        }}>
          <option value="">None</option>
          {[...new Set([...projectTags, ...available])].map((tag) => {
            const title = androidMailTitle(records.find(({ file, record }) => file === 'projects.txt' && record.projects[0] === tag)?.record.description ?? '');
            return <option key={tag} value={tag}>{title ?? `+${tag}`}</option>;
          })}
          <option value="new-project">New project</option>
        </select>
        {projectTags.slice(1).length > 0 && <span className="record-controls">{projectTags.slice(1).map((tag) => <button type="button"
          className="text-button" key={tag} aria-label={`Remove project +${tag}`} onClick={() => updateTags('projects', projectTags.filter((current) => current !== tag))}>+{tag} ×</button>)}</span>}
        {fieldMessage('projects')}
      </label>;
      return <div className="editor-contexts" {...fieldProps('projects')} tabIndex={-1}>
        <span className="editor-picker-label" data-editor-tone={projectTags.length ? 'project' : ''}>Projects</span>
        <Select label="Choose project" onChange={(value) => {
          if (value === 'new') setTagEditor('project');
          else updateTags('projects', [...projectTags, value.slice(1)]);
        }}>
          <option value="new">New project</option>
          {available.map((tag) => <option value={`+${tag}`} key={tag}>+{tag}</option>)}
        </Select>
        {projectTags.length > 0 && <div className="record-controls">{[...new Set(projectTags)].map((tag) => tag === initialProject
          ? <span key={tag} data-editor-tone="project">+{tag}</span>
          : <button type="button" className="text-button" key={tag} aria-label={`Remove project +${tag}`}
            onClick={() => updateTags('projects', projectTags.filter((entry) => entry !== tag))}>+{tag} ×</button>
        )}</div>}
        {fieldMessage('projects')}
      </div>;
    }
    if (field === 'contexts') {
      const options = [...new Set([...savedContexts.map((name) => `@${name}`), ...newContexts.map((name) => `@${name}`), ...contextTags])]
        .sort((a, b) => a.localeCompare(b));
      const checked = new Map(options.map((tag) => [tag, contextTags.includes(tag)]));
      if (isDesktop) return <label>
        <span data-editor-tone={contextTags.length ? 'context' : ''}>Context</span>
        <select {...fieldProps('contexts')} value={contextTags[0] ?? ''} onChange={(event) => {
          const chosen = event.currentTarget.value;
          if (chosen === 'new') { setTagEditor('context'); return; }
          updateTags('contexts', chosen ? [...new Set([chosen, ...contextTags.slice(1)])] : contextTags.slice(1));
        }}>
          <option value="">None</option>
          {options.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          <option value="new">New context</option>
        </select>
        {contextTags.slice(1).length > 0 && <span className="record-controls">{contextTags.slice(1).map((tag) => <button type="button"
          className="text-button" key={tag} aria-label={`Remove context ${tag}`} onClick={() => updateTags('contexts', contextTags.filter((current) => current !== tag))}>{tag} ×</button>)}</span>}
        {fieldMessage('contexts')}
      </label>;
      return <div className="editor-contexts" {...fieldProps('contexts')} tabIndex={-1}>
        <span className="editor-picker-label" data-editor-tone={contextTags.length ? 'context' : ''}>{isDesktop ? 'Context' : 'Contexts'}</span>
        <Select label="Choose context" checkedOptions={checked} onChange={(tag) => {
          if (tag === 'new') setTagEditor('context');
          else updateTags('contexts', checked.get(tag) ? contextTags.filter((entry) => entry !== tag) : [...contextTags, tag]);
        }}>
          <option value="new">New context</option>
          {options.map((tag) => <option value={tag} key={tag}>{tag}</option>)}
        </Select>
        {fieldMessage('contexts')}
      </div>;
    }
    if (field === 'rec') return (
      <div className="editor-repeat" {...fieldProps('rec')} tabIndex={-1}>
        <RepeatField value={getValue(field)} onChange={(value) => { setFieldError(undefined); setFields((previous) => ({ ...previous, rec: value })); }} />
        {fieldMessage('rec')}
      </div>
    );
    if (field === 'file') return (
      <section className="attachment-controls" aria-label="Files">
        {((destination === 'projects.txt' && (attachments || checklists || filePaths.length > 0)) ||
          (!isDesktop && (inbox || fileLabelTone))) && <h2 className="editor-files-heading" data-editor-tone={fileLabelTone}>Files</h2>}
        {filePaths.length > 0 && <ul className="records">
          {filePaths.map((path, index) => {
            const name = path.split('/').at(-1) || path;
            return <li className="editor-file" key={`${index}:${path}`}>
              <span title={path}>{name}</span>
              <button type="button" className="text-button" aria-label={`Remove link to ${name}`}
                onClick={() => setFields((previous) => ({
                  ...previous, file: filePaths.filter((_, position) => position !== index).join('\n'),
                }))}>{isDesktop ? 'Remove link' : 'Remove'}</button>
            </li>;
          })}
        </ul>}
        {(attachments || canChooseLocation) && <AttachmentEditorControls paths={filePaths} staged={staged}
          onExternalLocation={canChooseLocation ? chooseExternalLocation : undefined} onAdd={(path, file) => {
          const literal = attachmentPath(path);
          if (!literal || filePaths.some((value) => normalizeAttachmentPath(value) === literal)) return;
          setFields((previous) => ({ ...previous, file: [...filePaths, literal].join('\n') }));
          if (file) setStaged((previous) => [...previous, { id: file.id, path, state: 'queued' }]);
        }} />}
        {checklists && <ChecklistLinkControl files={checklists.files} linked={filePaths.flatMap((path) => normalizeAttachmentPath(path) ?? [])} onLink={(path) => {
          if (fileLinkForPath(path) && !filePaths.some((value) => normalizeAttachmentPath(value) === path)) {
            setFields((previous) => ({ ...previous, file: [...filePaths, path].join('\n') }));
          }
        }} />}
        {canChooseLocation && externalLinks.length > 0 && <ul className="records">
          {externalLinks.map(({ key, value, remove }) => {
            const label = externalLocation(value) ?? value;
            return <li className="editor-file" key={key}>
              <span>{label}</span>
              <button type="button" className="text-button" aria-label={`Remove link to ${label}`} onClick={remove}>Remove link</button>
            </li>;
          })}
        </ul>}
        {canChooseLocation && <small className="editor-link-notice" role="status">{externalEdits.alreadyLinked ? 'Already linked' : ''}</small>}
      </section>
    );
    return (
      <EditorField
        field={field}
        destination={destination}
        value={getValue(field)}
        requireDestinationFields={!item || moving}
        control={fieldProps(field)}
        error={fieldMessage(field)}
        notice={field === 'url' ? <small className="editor-link-notice" role="status">{duplicateUrl ? 'Already added' : ''}</small> : undefined}
        onBlur={field === 'url' ? (value) => {
          const originalUrls = fieldValue(initialRecord, 'url');
          const unique = uniqueUrlDraft(value, originalUrls);
          if (unique === value) return;
          setFields((previous) => {
            if (unique !== originalUrls) return { ...previous, url: unique };
            const next = { ...previous };
            delete next.url;
            return next;
          });
          setDuplicateUrl(true);
        } : undefined}
        onChange={(value) => {
          if (fieldError?.field === field) setFieldError(undefined);
          if (field === 'url') setDuplicateUrl(false);
          if (field === 't' && calendarTickler) setCalendarReminderDate(value);
          else setFields((previous) => ({ ...previous, [field]: value }));
        }}
      />
    );
  }

  const group = openSubtask && <EditorSubtasks rows={subtasks} open={(scrollTop, child) =>
    openSubtask({ unsaved, text, fields, energy, links, externalEdits, staged, newProjects, newContexts,
      raw, plainTextStart: plainTextStart.current, filesOpen: files.current?.open, scrollTop, childLine: child?.line }, child)} />;
  const moveToList = listMoveAvailable && <button type="button" className="text-button" onClick={() => openMove(false)}>Move to list</button>;
  const deleteAction = onDelete && <EditorDelete label={destination === 'projects.txt' ? 'Delete project' : 'Delete item'} onClick={() => {
    if (!canGoBack || canGoBack()) onDelete(discardStaged);
  }} />;
  const mergePrerequisites = canMergePrerequisites && <button type="button" className="text-button"
    onClick={() => reviewOriginalLine(true)}>Merge prerequisite fields</button>;

  return <>
    <form className="editor record-editor" id={formId} onSubmit={submit} onInvalid={(event) => {
      const details = (event.target as HTMLElement).closest<HTMLDetailsElement>('.record-editor-details');
      if (details) details.open = true;
    }}>
      {isDesktop ? <header className="desktop-record-heading">
        <div className="editor-heading">
          <h2 tabIndex={-1} ref={heading}>{calendarTransfer ? calendarCopy ? 'Copy to list' : 'Move' : moving ? `${copyItem ? 'Copy' : 'Move'} to ${name}` : item ? item.record.description
            : parent ? 'New subtask' : initialProject ? destination === 'waitingfor.txt' ? 'Add waiting item' : 'New Action' : 'New Item'}</h2>
          {moveToList}
        </div>
        <button type="button" className="desktop-icon-button" aria-label="Close editor" data-android-back onClick={leave}>
          <X aria-hidden size="1.05em" />
        </button>
      </header> : <header className="editor-heading">
        <h1 tabIndex={-1} ref={heading}>{moving || calendarTransfer ? `${calendarCopy || copyItem ? 'Copy' : 'Move'} to ${name}` : item
          ? destination === 'projects.txt' ? 'Edit project' : 'Edit item'
          : parent ? 'New subtask'
            : initialProject ? destination === 'waitingfor.txt' ? 'New waiting item' : 'New Action' : `New item in ${name}`}</h1>
        {moveToList}
      </header>}
      {stale && <div className="settings-import-warning" role="alert">
        This item changed or is no longer available.
        {openLatest ? <button type="button" className="text-button" onClick={() => {
          if (unsaved) leaveForm(openLatest, { discard: discardStaged });
          else openLatest();
        }}>Open latest version</button> : ' Return to the list to check the latest items.'}
      </div>}
      <fieldset disabled={stale} style={{ display: 'contents' }}>
      {dueBeforeStart(raw === undefined ? initialRecord : candidate, raw === undefined
        ? { due: fields.due ?? calendarDueDate, t: fields.t } : undefined) &&
        <p className="quiet-text">Due date is before the start date.</p>}
      {calendarTransfer && <p>{calendarCopy
        ? <>The original event and its links stay in <strong>{calendarName}</strong>.</>
        : <>Moving to <strong>{name}</strong> removes this {calendarOccurrenceDate ? 'occurrence' : 'event'} from <strong>{calendarName}</strong>.</>}</p>}
      {calendarProjectsChecking && <p className="quiet-text" role="status">Checking project links…</p>}
      {calendarProjectsError && <p role="status">
        {calendarCopy ? 'Project links could not be checked.' : calendarProjectsError}
        {' '}<button className="text-button" type="button" onClick={retryCalendarProjects}>Try again</button>
      </p>}
      {!!calendarProjectTags.length && !chooseCalendarProject && <p className="quiet-text">
        {calendarProjectTags.length === 1 ? 'Project' : 'Projects'} · {calendarProjects.flatMap(({ title }) => title ?? []).join(', ')}
      </p>}
      {hasCalendarFieldLoss && !calendarCopy && <FieldLossConfirmation fields={calendarFieldLoss} focusOnMount />}
      {calendarCopy && hasCalendarFieldLoss && <p className="quiet-text" tabIndex={-1} ref={calendarLossNotice}>
        {losesOnlySchedule ? <>The calendar schedule will be left out.</>
          : <>Left out of the list record: {calendarFieldLoss.join(', ')}.</>}
      </p>}
      {!calendarCopy && calendarOccurrenceDate && <p className="quiet-text">
        <strong>Recurring event</strong> · Selected occurrence <time dateTime={calendarOccurrenceDate}>
          {localMidnight(calendarOccurrenceDate).toLocaleDateString(undefined, { dateStyle: 'medium' })}
        </time>. Only this occurrence moves. The rest of the series stays in Calendar.
      </p>}
      {calendarProjects.some(({ tag }) => !tag) && <p className="quiet-text">Links to unavailable projects are kept.</p>}
      {chooseCalendarProject && <p className="quiet-text">This action can keep one project. The other links are kept.</p>}
      {calendarTransfer && !hasCalendarFieldLoss && <p>{calendarCopy
        ? 'Review the event details in the task description.'
        : 'Review the event details in the description before saving the list record.'}</p>}
      {raw === undefined ? (
        <>
          <label>{mail ? 'Subject' : 'Description'}<input dir="auto" {...fieldProps('description')} value={text} onChange={(event) => {
            if (fieldError?.field === 'description') setFieldError(undefined);
            setText(event.currentTarget.value);
          }} required autoFocus={!item && !hasCalendarFieldLoss} /></label>
          {mail && <small className="record-metadata">Email · {mail.client}</small>}
          {fieldMessage('description')}
          {hasDiagnostics && (moving && problems.length <= 1 && !canMergePrerequisites
            ? <p className="record-editor-warning">{problems[0]}</p>
            : <details className="record-editor-details record-editor-issues">
              <summary className="record-editor-warning">{problems[0] ?? 'Prerequisite fields need review'}</summary>
              <div className="editor">
                {problems.length > 1 && <ul>{problems.slice(1).map((problem, index) => <li key={index}>{problem}</li>)}</ul>}
                {!moving && <>
                  <OriginalGtdLine line={original} file={sourceFile} record={initialRecord} />
                  <button type="button" className="text-button" onClick={() => reviewOriginalLine()}>Edit original line</button>
                </>}
                {mergePrerequisites}
              </div>
            </details>)}
          {changeDestination && <label>{calendarTransfer ? 'Destination' : 'Save to'}<select value={destination} onChange={(event) => changeDestination(event.currentTarget.value as EditableFile)}>
            {(destinationOptions ?? Object.keys(editableFields) as EditableFile[]).map((file) => <option key={file} value={file}>{listTitle(file)}</option>)}
          </select></label>}
          {inbox ? <div className="editor" role="group" aria-label="Inbox details" style={{ justifySelf: 'stretch' }}>
            {renderField('contexts')}{renderField('url')}
          </div> : primaryFields.map((field) => <Fragment key={field}>
              {renderField(field)}
              {isAction && field === 'contexts' && <div className="editor-scheduling">
                {renderField('est')}
                <EnergyField contexts={originalContexts} value={energy} onChange={(value) => {
                  if (fieldError?.field === 'contexts') setFieldError(undefined);
                  setEnergy(value);
                }} />
              </div>}
            </Fragment>)}
          {schedule.map(([left, right]) => <div key={left} className="editor-scheduling">
            {renderField(left)}{renderField(right)}
          </div>)}
          {item && !moving && !calendarTransfer && <TaskReminderRow row={item} />}
          <details className="record-editor-details">
            <summary>More details</summary>
            <div className="editor">
              {optionalFields.filter((field) => !isDesktop || field !== 'file').map((field) => <Fragment key={field}>{renderField(field)}</Fragment>)}
              {(destination === 'todo.txt' || destination === 'projects.txt' || destination === 'horizons.txt') && (
                <RelationshipFields subtasks={group} records={records} item={item} destination={destination} links={links}
                  horizon={fields.h ?? (item ? String(horizonLevel(item) ?? '') : getValue('h'))}
                  control={fieldProps} error={fieldMessage} onChange={(next) => {
                    if (fieldError?.field === 'parent' || fieldError?.field === 'after' || fieldError?.field === 'area') setFieldError(undefined);
                    setLinks(next);
                  }} />
              )}
              {item && !moving && !hasDiagnostics && <OriginalGtdLine line={original} file={sourceFile} record={initialRecord} />}
              {links.parent === undefined && links.after === undefined && links.area === undefined ? (
                <button type="button" className="text-button" onClick={openPlainText}>Edit as plain text</button>
              ) : (
                <button type="button" className="text-button" onClick={() => setLinks({})}>Reset relationship changes</button>
              )}
            </div>
          </details>
          {isDesktop && (attachments || checklists || filePaths.length > 0 || canChooseLocation) && <details className="record-editor-details" ref={files} open={resume?.filesOpen ?? (openDetails || undefined)}>
            <summary><span data-editor-tone={fileLabelTone}>Files and checklists</span></summary>
            {renderField('file')}
          </details>}
        </>
      ) : (
        <>
          {!item && <p className="quiet-text">Enter one GTD.txt line. Save creates the item. After saving, open the item to edit its line again.</p>}
          <label>GTD.txt line<textarea {...fieldProps('raw')} ref={rawInput} className="raw-line" dir="ltr" value={raw} onChange={(event) => {
            setRaw(event.currentTarget.value);
            setFieldError(undefined);
            setRemoveIncompatible(false);
          }} rows={4} spellCheck={false} required autoFocus /></label>
          {fieldMessage('raw')}
          {problems.length > 0 && <ul className="record-editor-warning">{problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>}
          {mergePrerequisites}
          <button type="button" className="text-button" onClick={() => { setRaw(undefined); setFieldError(undefined); setRemoveIncompatible(false); onError(''); }}>Discard plain-text edits</button>
          {group}
        </>
      )}
      {moveItem && desktopCalendarWritable && <div className="desktop-editor-move">
        <button type="button" className="desktop-plain-button" onClick={() => openMove(true)}>Move to Calendar</button>
      </div>}
      {incompatible.length > 0 && (
        <label className="confirmation">
          <input type="checkbox" checked={removeIncompatible} onChange={(event) => setRemoveIncompatible(event.currentTarget.checked)} required />
          Remove unsupported fields ({incompatible.map(({ key, value }) => `${key}:${value}`).join(', ')})
        </label>
      )}
      </fieldset>
      {!isDesktop && deleteAction}
    </form>
    {actionsTarget && createPortal(<div className="record-controls editor-actions">
      {isDesktop && deleteAction}
      <button type="button" className="text-button" data-android-back onClick={leave}>{moving ? 'Back' : 'Cancel'}</button>
      <button type="submit" form={formId} className="primary" disabled={submitDisabled}>{submitLabel}</button>
    </div>, actionsTarget)}
    {tagEditor && <NewTagDialog kind={tagEditor} onAdd={addTag} onCancel={() => setTagEditor(undefined)} />}
    {confirmDiscard && <CompactDialog title="Discard other changes?" onCancel={() => setConfirmDiscard(undefined)}>
      <p>The description from the form will carry over. Changes to other fields and plain-text edits will be discarded.</p>
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back autoFocus onClick={() => setConfirmDiscard(undefined)}>Keep editing</button>
        <button type="button" className="text-button destructive-action" onClick={() => {
          if (canGoBack && !canGoBack()) return;
          discardStaged();
          confirmDiscard();
        }}>{moving ? 'Discard and go back' : 'Discard and move'}</button>
      </div>
    </CompactDialog>}
  </>;
}

function NewTagDialog({ kind, onAdd, onCancel }: {
  kind: 'project' | 'context'; onAdd: (name: string, description: string) => void; onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  return <CompactDialog title={kind === 'project' ? 'New project' : 'New context'} onCancel={onCancel}>
    <form className="editor" onSubmit={(event) => {
      event.preventDefault();
      try { onAdd(name, description); }
      catch (failure) { if (failure instanceof Error) setError(failure.message); }
    }}>
      <label>Name<input value={name} autoFocus autoCapitalize={kind === 'context' ? 'off' : undefined}
        onChange={(event) => { setName(event.currentTarget.value); setError(''); }} /></label>
      {kind === 'project' && <label>Project description<input value={description}
        onChange={(event) => { setDescription(event.currentTarget.value); setError(''); }} /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="record-controls">
        <button type="button" className="text-button" data-android-back onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary">{kind === 'project' ? 'Add project' : 'Add context'}</button>
      </div>
    </form>
  </CompactDialog>;
}

function EnergyField({ contexts, value, onChange }: {
  contexts: readonly string[];
  value: EnergyContext | '' | undefined;
  onChange: (value: EnergyContext | '' | undefined) => void;
}) {
  const existing = energyLevels.filter(({ context }) => contexts.includes(context));
  const multiple = existing.length > 1;
  const selectedEnergy = value ?? (multiple ? 'existing' : existing[0]?.context ?? '');

  return (
    <label><span data-editor-tone={selectedEnergy ? 'planning' : ''}>Energy required</span>
      <Select label="Energy required" value={selectedEnergy} onChange={(selected) => {
        onChange(selected === '' || isEnergyContext(selected) ? selected : undefined);
      }}>
        <option value="">Unspecified</option>
        {energyLevels.map(({ context, label }) => <option key={context} value={context}>{label}</option>)}
        {multiple && <option value="existing">{existing.map(({ label }) => label).join(', ')} (existing)</option>}
      </Select>
    </label>
  );
}

function EditorField({
  field, destination, value, requireDestinationFields, control, error, notice, onBlur, onChange,
}: {
  field: Field;
  destination: EditableFile;
  value: string;
  requireDestinationFields: boolean;
  control?: { id: string; 'aria-invalid'?: true; 'aria-describedby'?: string };
  error?: ReactNode;
  notice?: ReactNode;
  onBlur?: (value: string) => void;
  onChange: (value: string) => void;
}) {
  const required = requireDestinationFields && (
    destination === 'ticklers.txt' && field === 't' ||
    destination === 'horizons.txt' && field === 'h' ||
    destination === 'projects.txt' && field === 'projects'
  );
  const label = destination === 'ticklers.txt' && field === 't' ? 'Reminder date'
    : destination === 'projects.txt' && field === 'projects' ? 'Project tag'
      : isDesktop && field === 'due' ? 'Due' : fieldLabels[field];
  const options = field === 'h'
    ? Object.entries(horizons).map(([key, title]) => [key, `H${key} · ${title}`])
    : field === 'priority' ? [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => [letter, letter]) : undefined;
  const placeholder: Partial<Record<Field, string>> = { est: '30m or 1.5h', rec: '1w or +1m' };

  return <>
    <label>
      <span data-editor-tone={value.trim() ? editorFieldTones[field] ?? 'metadata' : ''}>{label}</span>
      {options ? (
        <Select label={label} value={value} onChange={onChange}>
          <option value="">{required ? 'Select' : 'None'}</option>
          {value && !options.some(([key]) => key === value) && <option value={value}>{value} (invalid)</option>}
          {options.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </Select>
      ) : field === 'url' || field === 'file' ? (
        <textarea {...control} value={value} onChange={(event) => onChange(event.currentTarget.value)}
          onBlur={onBlur ? (event) => onBlur(event.currentTarget.value) : undefined} rows={2} placeholder="One per line" />
      ) : (
        <input
          {...control}
          type={field === 't' || field === 'due' ? 'date' : 'text'}
          value={value}
          required={required}
          placeholder={placeholder[field]}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
      {error}
    </label>
    {notice}
  </>;
}
