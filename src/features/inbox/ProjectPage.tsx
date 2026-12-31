// SPDX-License-Identifier: MIT
import { Ellipsis, Plus } from 'lucide-react';
import { BackButton } from '../../design/BackButton.tsx';
import { projectFileRows, selectOpenProject } from '../../application/recordScreenData.ts';
import { horizonLinks } from '../../core/rules/relationships.ts';
import { ProjectCalendarLinksPanel } from '../projects/ProjectCalendarLinksPanel.tsx';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { metadataValues } from '@plaindo/gtdtxt-core/rules/nextActions';
import { recordKey } from '../../core/rules/relationships.ts';
import { androidMailReference, androidMailTitle } from '../../platform/androidApp.ts';
import { RecordFileLinks } from './Attachments.tsx';
import type { ReactNode } from 'react';
import { isDesktop } from '../../platform/windows.ts';
import { list } from './page.ts';
import { RowActions } from './RowActions.tsx';
import { RecordRow } from './RecordRow.tsx';
import type { Row } from './RecordRow.tsx';
import { RecordLocations } from './RecordLocations.tsx';
import { closeRowMenus } from './rowMenuFocus.ts';
import type { CollectionShell } from './useCollectionShell.ts';

type ProjectModel = CollectionShell['project'];

function projectControls({ projectOrigin, navigate, edit, setReferenceFiles }: ProjectModel,
  project: LocatedRecord, detail: ReturnType<ProjectModel['projectCoverageFor']>): {
  tag?: ReactNode;
  headerActions?: ReactNode;
  sectionAction?: ReactNode;
  files: ReactNode;
} {
  const newAction = () => navigate({
    kind: 'editor', from: 'projects.txt', fromProject: project.raw, destination: 'todo.txt', initialProject: detail.tag,
  });
  const sectionAction = detail.tag && <button type="button" className="text-button section-action" onClick={newAction}>
    <Plus aria-hidden size="1em" /> New Action
  </button>;
  if (!isDesktop) {
    const paths = metadataValues(project, 'file');
    return {
      tag: detail.tag && <p className="destination">+{detail.tag}</p>,
      sectionAction,
      files: paths.length > 0 && <section aria-labelledby="project-files-heading">
        <h2 id="project-files-heading">Files</h2>
        <RecordFileLinks row={project} paths={paths} />
      </section>,
    };
  }
  const projectFiles = projectFileRows(project, detail);
  return {
    sectionAction,
    headerActions: <button type="button" className="text-button project-header-actions"
      onClick={() => edit(project, 'projects.txt', project.raw, projectOrigin.current ?? undefined)}>Edit project</button>,
    files: projectFiles.length > 0 && <section aria-labelledby="project-files-heading">
      <div className="title-row"><h2 id="project-files-heading">Files</h2>
        <button type="button" className="text-button" onClick={() => { setReferenceFiles(true); navigate(list('reference.txt')); }}>Open Reference files</button>
      </div>
      {projectFiles.map(({ row, paths }) => <div className="desktop-project-files" key={recordKey(row)}>
        <div className="title-row"><span>{row === project ? 'Project files' : row.record.description || row.raw}</span>
          {row !== project && <button type="button" className="text-button" onClick={() => edit(row, 'projects.txt', project.raw)}>Open item</button>}
        </div>
        <RecordFileLinks row={row} paths={paths} />
      </div>)}
    </section>,
  };
}

export function ProjectPage({ model }: { model: ProjectModel }) {
  const { page, records, projectCoverageFor, hasScheduledCalendarStep, navigate, projectCalendar, projectCalendarId,
    actions, today, edit, move, addSubtask, lifecycle, projectOrigin, projectMenuTrigger,
    setChoosingProjectEvent, formatProjectSchedule, choosingProjectEvent, linkProjectEvents } = model;
  if (page.kind !== 'project') return null;
  const project = selectOpenProject(records, page.raw);
  const projectMail = project && androidMailReference(project.record.description);
  const projectArea = project && horizonLinks(records, project).area;
  const areaId = projectArea?.record.status === 'open' ? metadataValues(projectArea, 'id')[0] : undefined;
  const detail = project ? projectCoverageFor(project, hasScheduledCalendarStep(project)) : undefined;
  const { tag, headerActions, sectionAction, files } = project && detail ? projectControls(model, project, detail) : {};
  const openWaiting = project && detail?.tag ? () => navigate({
    kind: 'editor', from: 'projects.txt', fromProject: project.raw, destination: 'waitingfor.txt', initialProject: detail.tag,
  }) : undefined;
  const linkedProjectEvents = projectCalendar.rows(project && projectCalendarId(project));
  const projectCompletionBlock = project && actions.completionBlock(project);

  function projectActionList(project: LocatedRecord, rows: readonly Row[]) {
    return <ul className="records">
      {rows.map((row) => <RecordRow key={recordKey(row)} row={row} today={today} compact project={project.record.projects[0]} showFiles={!isDesktop}
        edit={(item) => edit(item, 'projects.txt', project.raw)}
        move={(item, copy) => move(item, 'projects.txt', project.raw, undefined, copy)}
        addSubtask={(item) => addSubtask(item, 'projects.txt', project.raw)}
        lifecycle={(item, action) => lifecycle(item, action, 'projects.txt', project.raw)} />)}
    </ul>;
  }

  const menuItems = project && <>
    {!isDesktop && <button type="button" className="text-button" onClick={() => move(project, 'projects.txt', project.raw)}>Move to…</button>}
    <button type="button" className="text-button" onClick={() => edit(project, 'projects.txt', project.raw, projectOrigin.current ?? undefined)}>Edit project</button>
    {isDesktop && <button type="button" className="text-button" onClick={() => move(project, 'projects.txt', project.raw)}>Move</button>}
    {projectCalendar.enabled && <button type="button" className="text-button" onClick={() => {
      closeRowMenus();
      setChoosingProjectEvent(true);
    }}>Link calendar event</button>}
    {openWaiting && !detail?.waiting.length && <button type="button" className="text-button" onClick={openWaiting}>Add waiting item</button>}
    <button type="button" className="text-button" disabled={!!projectCompletionBlock}
      onClick={() => lifecycle(project, 'complete', 'projects.txt', project.raw)}>Complete project</button>
    <button type="button" className="text-button destructive-action" onClick={() => lifecycle(project, 'cancel', 'projects.txt', project.raw)}>Cancel project</button>
    <button type="button" className="text-button destructive-action" onClick={() => lifecycle(project, 'delete', 'projects.txt', project.raw)}>Delete project</button>
  </>;

  return (
    <div className="groups project-detail">
      <header className="project-header">
        <div className="title-row">
          <BackButton data-android-back onClick={() => navigate(projectOrigin.current ?? list('projects.txt'))}>
            {isDesktop || projectOrigin.current ? 'Back' : 'Projects'}
          </BackButton>
          {project && (isDesktop ? <details className="row-menu project-menu">
            <summary ref={projectMenuTrigger} aria-label="Project actions"><Ellipsis aria-hidden size={20} /></summary>
            <div className="row-menu-content">{menuItems}</div>
          </details> : <RowActions label="Project actions" trigger={projectMenuTrigger} record={recordKey(project)}>{menuItems}</RowActions>)}
        </div>
        {project && detail ? (
          <div className="project-summary">
            {projectArea && areaId && <button type="button" className="text-button project-area" onClick={() => navigate({
              kind: 'list', name: 'horizons.txt', projectArea: { id: areaId, from: page },
            })}>{projectArea.record.description || projectArea.raw}</button>}
            <h1 tabIndex={-1}>
              <span>{projectMail?.title ?? (project.record.description || project.raw)}</span>
            </h1>
            {headerActions}
            {projectMail && <small className="record-metadata">Email · {projectMail.client}</small>}
            {tag}
            {detail.schedule && detail.schedule.kind !== 'calendar' && <p className="quiet-text">{formatProjectSchedule(detail.schedule)}</p>}
            {(projectCompletionBlock || detail.reason) && <p className="error">{projectCompletionBlock || detail.reason}</p>}
          </div>
        ) : <p className="empty">This project is unavailable.</p>}
      </header>
      {project && detail && <section aria-labelledby="project-available-heading">
        <div className="title-row project-section-heading section-action-heading">
          <h2 id="project-available-heading">Available actions</h2>
          {sectionAction}
        </div>
        {detail.available.length
          ? projectActionList(project, detail.available)
          : detail.needsAttention && !detail.reason && !projectCompletionBlock
            ? <p className="project-section-empty" data-project-attention>Needs a next step</p>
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
      {files}
    </div>
  );
}
