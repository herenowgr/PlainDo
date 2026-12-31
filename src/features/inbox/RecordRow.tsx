// SPDX-License-Identifier: MIT
import { Bell, ChevronRight, Circle, Folder, Pencil } from 'lucide-react';
import { RowActions } from './RowActions.tsx';
import { createContext, useContext, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { canRemind } from '../../application/taskReminders.ts';
import { useTaskReminder } from '../reminders/TaskReminders.tsx';
import { listNames, projectSuggestion } from '../../application/recordEditor.ts';
import { pathOriginField } from '../../application/externalPaths.ts';
import { archiveOrigin, canRestoreAsDuplicate } from '../../application/recordLifecycle.ts';
import { recurrenceProblem } from '../../application/recurringActions.ts';
import { displayMetadataValue } from '@plaindo/gtdtxt-core/parser/tokens';
import { samplePath } from '../../application/checklists.ts';
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { energyLevels, isEnergyContext } from '@plaindo/gtdtxt-core/rules/energy';
import { metadataValues } from '@plaindo/gtdtxt-core/rules/nextActions';
import { recordKey } from '../../core/rules/relationships.ts';
import { parseRecurrence } from '@plaindo/gtdtxt-core/rules/recurrence';
import { dueDate, dueDateWarning, estimate } from '@plaindo/gtdtxt-core/rules/views';
import { androidMailReference, isAndroidApp } from '../../platform/androidApp.ts';
import { formatListDate } from '../calendar/dayLabels.ts';
import { AttachmentsContext, capturedMediaPath, RecordFileLink, RecordFileLinks, singleMediaLink } from './Attachments.tsx';
import { weeklyReview, weeklyReviewField, weeklyReviewRun } from '../../core/models/weeklyReview.ts';
import { desktopAdapter, isDesktop } from '../../platform/windows.ts';
import { mailReference } from '../../application/mailReference.ts';
import { attachmentPath } from '@plaindo/gtdtxt-core/models/attachments';
import { isAudioPath } from './AudioPlayer.tsx';
import { isPhotoPath } from './PhotoThumbnail.tsx';
import { dueBeforeStart, invalidLeadingDateLabels } from '../../application/recordDiagnostics.ts';
import { webLocation, openCapturedLink, RecordLocations } from './RecordLocations.tsx';
import { RecordDiagnosticsContext, closedRecordPriority, closedLabel, ClosedRecordDiagnostics } from './ClosedRecordDiagnostics.tsx';

export type Row = LocatedRecord & {
  reason?: string;
  warning?: string;
  missingPrerequisites?: string[];
  completionBlock?: string;
  verifiedSuccessor?: boolean;
  needsAttention?: boolean;
  availableCount?: number;
  parent?: { key: string; title: string };
};

export type LifecycleAction = 'complete' | 'cancel' | 'delete' | 'deleteCapture' | 'restore' | 'unlinkParent' | 'unlinkMissing' | 'skipReview'
  | { keep: 't' | 'due'; index: number };

/** Lets rows flag tags whose project has closed. */
export const ActiveProjectsContext = createContext<ReadonlySet<string> | null>(null);

/** These fields have dedicated displays. Other fields are shown as stored. */
const presentedFields = new Set(['due', 't', 'rec', 'who', 'h', 'url', 'file', 'path', pathOriginField, 'id', 'parent', 'after', 'from', 'pri', 'status', 'est', weeklyReviewField, weeklyReviewRun]);

// @design-system FC-18389
export function RecordRow({ row, current, today, edit, editProject, openReview, move, addSubtask, lifecycle, compact = false, showParent = false, showFiles = true, project, subtasks }: {
  row: Row;
  current?: boolean;
  openReview?: (row: Row) => void;
  today: string;
  edit: (row: Row) => void;
  editProject?: (row: Row) => void;
  move: (row: Row, copy?: boolean) => void;
  addSubtask: (row: Row) => void;
  lifecycle: (row: Row, action: LifecycleAction) => void;
  compact?: boolean;
  showParent?: boolean;
  showFiles?: boolean;
  /** The project page already names this tag. */
  project?: string;
  subtasks?: { count: number; render: () => ReactNode };
}) {
  const mail = desktopAdapter?.mail ? mailReference(row.record.description) : undefined;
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
  const details: { text: ReactNode; tone?: 'due' | 'project' | 'context' | 'priority' | 'attention' }[] = [];
  const blockedProjectPrefix = 'Blocked project: ';
  function addReason(text: string, tone?: 'attention') {
    const tagEnd = text.indexOf(' · ', blockedProjectPrefix.length);
    const tag = text.startsWith(blockedProjectPrefix + '+') && tagEnd >= 0
      ? text.slice(blockedProjectPrefix.length + 1, tagEnd) : undefined;
    details.push({ text: tag && activeProjects?.has(tag)
      ? <>{blockedProjectPrefix}<span data-tone="project">+{tag}</span>{text.slice(tagEnd)}</>
      : text, tone: text.startsWith('Blocked by ') ? 'attention' : tone });
  }
  if (androidMail) details.push({ text: `Email · ${androidMail.client}` });
  if (showAndroidStart) details.push({ text: `Starts ${formatListDate(startDate, today, pairedDates)}` });
  if (row.file === 'todo.txt' && due) {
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
    const closed = activeProjects && !isProject && !isArchived && row.file !== 'somedaymaybe.txt'
      && row.record.status === 'open' && !activeProjects.has(tag);
    details.push(closed
      ? { text: <><span data-tone="project">+{tag}</span> · no active project</> }
      : { text: `+${tag}`, tone: 'project' });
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
  if (isProject && row.availableCount && !row.reason) {
    details.push({ text: `${row.availableCount} available` });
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
    if (due) details.unshift({ text: `Follow up ${formatListDate(due, today)}`, tone: due <= today ? 'due' : undefined });
    else if (row.record.creationDate) details.unshift({ text: `Since ${formatListDate(row.record.creationDate, today)}` });
    if (person) details.unshift({ text: displayMetadataValue('who', person) });
  }
  if (row.file === 'ticklers.txt') {
    const dates = metadataValues(row, 't');
    details.push(dates.length === 1 && isCalendarDate(dates[0])
      ? { text: `Returns to Inbox ${formatListDate(dates[0], today)}` } : { text: 'Invalid or missing reminder date' });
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
  const rowAffordances = (isDesktop || isAndroidApp) &&
    canMove && row.record.status === 'open' && !isProject && !opensReview;
  const alignedRow = rowAffordances || row.file === 'horizons.txt';
  const sources = row.file === 'inbox.txt' && row.record.status === 'open' ? metadataValues(row, 'url') : [];
  const singleSource = isAndroidApp && sources.length === 1 ? webLocation(sources[0]) : undefined;
  const showMove = isDesktop && canMove && (!compact || rowAffordances);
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
  const recordTitle = <span className="record-title"><bdi>{title}</bdi></span>;
  const summary = <>
    {isProject && <Folder className="tile-icon" aria-hidden size={16} />}
    {recordTitle}
    {(details.length > 0 || needsReview || reminder.label) && <small id={detailsId} className="record-metadata">
      {needsReview && <span className="record-review-warning">Record details need review</span>}
      {reminder.label && <span className="task-reminder"><Bell aria-label="Reminder" size={14} />{reminder.label}</span>}
      {details.map(({ text, tone }, index) => <span data-tone={tone} key={index}>{text}</span>)}
    </small>}
  </>;

  const moveButton = showMove && <button type="button" className="text-button aligned-row-move"
    aria-label={`Move item: ${title}`} onClick={() => move(row)}>Move</button>;
  const canCopy = canMove && row.file === 'somedaymaybe.txt' && row.record.status === 'open';
  const menuMove = canCopy ? <>
    <button type="button" className="text-button" onClick={() => move(row)}>Move to…</button>
    <button type="button" className="text-button" onClick={() => move(row, true)}>Copy to…</button>
  </> : !isDesktop && canMove && <button type="button" className="text-button" onClick={() => move(row)}>Move to…</button>;
  const reminderAction = reminder.open && canRemind(row) && <button type="button" className="text-button" onClick={(event) => {
      const menu = event.currentTarget.closest<HTMLDetailsElement>('details.row-menu');
      if (menu) { menu.open = false; menu.querySelector('summary')?.focus({ preventScroll: true }); }
      reminder.open!(row);
    }}>Remind me</button>;
  const recordActions = <>
    {opensReview && <button type="button" className="text-button" onClick={() => edit(row)}>Edit item</button>}
    {!inlineFile && reminderAction}
    {weeklyReview(row) && <button type="button" className="text-button" onClick={() => lifecycle(row, 'skipReview')}>Skip this week</button>}
    {compact && row.file === 'todo.txt' && <button type="button" className="text-button" onClick={() => addSubtask(row)}>Add subtask</button>}
    {isDesktop && compact && canMove && !canCopy && !showMove && <button type="button" className="text-button" onClick={() => move(row)}>Move</button>}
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
      title, summary, move: moveButton, completion,
      menuMove: <>{!isDesktop && <button type="button" className="text-button" onClick={(event) => {
        event.currentTarget.closest('details')?.querySelector('summary')?.focus({ preventScroll: true });
        edit(row);
      }}>Edit</button>}{menuMove}{reminderAction}</>,
      actions: recordActions,
      deleteCapture: capturePath ? () => lifecycle(row, 'deleteCapture') : undefined,
      edit: isDesktop && <button type="button" className="record-open" onClick={() => edit(row)}
        data-desktop-record={recordKey(row)} aria-label={`Edit ${title}`} aria-current={current}
        aria-describedby={details.length || needsReview || reminder.label ? detailsId : undefined}>
        <Pencil className="record-open-icon" aria-hidden size={16} />
      </button>,
    }} />;
  }

  return (
    <li className={`record-row${isArchived ? ' archive-record-row' : compact ? ' compact-row' : ''}${alignedRow || editProject ? ' aligned-row-affordances' : ''}`}
      data-event-drop-project={isDesktop && isProject && row.record.status === 'open' ? recordKey(row) : undefined}
      tabIndex={isArchived ? -1 : undefined}>
      <div className="record-main">
        {completion}
        <div className={`record-summary${isDesktop && sources.length ? ' record-summary-with-source' : ''}`}>
          {row.file === 'done.txt' ? summary : singleSource ? (
            <div className="record-capture-open">
              <a className="record-capture-source" href={sources[0]} target="_blank" rel="noopener noreferrer"
                aria-label={`Open source for ${title} at ${singleSource.hostname}`} onClick={openCapturedLink}>
                <span className="record-open-copy">{summary}<small className="record-capture-host">{singleSource.hostname}</small></span>
              </a>
              <button type="button" className="record-open record-capture-edit"
                data-android-record={!isDesktop ? recordKey(row) : undefined} aria-label={`Edit ${title}`} onClick={() => edit(row)}>
                <Pencil className="record-open-icon" aria-hidden size={16} />
              </button>
            </div>
          ) : (
            <button type="button" className="record-open" onClick={() => (openReview ?? edit)(row)}
              data-desktop-record={isDesktop && !opensReview && row.record.status === 'open' ? recordKey(row) : undefined}
              data-android-record={!isDesktop && !opensReview && row.record.status === 'open' ? recordKey(row) : undefined}
              aria-label={`${isProject ? 'Open project' : opensReview ? 'Open' : 'Edit'} ${title}`}
              aria-current={current}
              aria-describedby={details.length || needsReview || reminder.label ? detailsId : undefined}>
              <span className="record-open-copy">{summary}</span>
              {opensReview && <ChevronRight className="record-open-icon" aria-hidden size={16} />}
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
        {editProject && <button type="button" className="text-button desktop-row-edit"
          aria-label={`Edit ${title}`} onClick={() => editProject(row)}><Pencil aria-hidden size={16} /></button>}
        {moveButton}
        <RowActions title={title} record={recordKey(row)}>{menuMove}{recordActions}</RowActions>
      </div>
      {subtasks && <div className="subtask-children" id={subtasksId} hidden={!expanded}>
        {expanded && subtasks.render()}
      </div>}
    </li>
  );
}
