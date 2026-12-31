// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { calendarMoveListDestinations, eventListFieldLoss, transferableRecord, transferListDestinations } from '../../application/calendarTransfers.ts';
import { resolveTransferProjectIds } from '../../application/transferProjects.ts';
import { canMoveRecordTo, editableFiles } from '../../application/recordEditor.ts';
import { indexIdentities, locateSelection, metadataValues, recordKey } from '../../core/rules/relationships.ts';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { RecordEditor } from './RecordEditor.tsx';
import { capturedMediaPath } from './Attachments.tsx';
import { isDesktop } from '../../platform/windows.ts';
import type { CollectionShell } from './useCollectionShell.ts';

export function EditorHost({ model }: { model: CollectionShell['editor'] }) {
  const { page, editingItem, inTransfer, activeObservation, records, reviewProblems, checkingTransferProjects,
    retryCalendarProjects, today, savedContexts, state, navigate, setError,
    canMoveToCalendar, setPage, actions, saving, editorFooter, cannotSaveTransfer, lifecycle, attachments,
    journal, backFromEditor, applyEditor, edit, addSubtask, returnAfterSubtaskChange } = model;
  const calendar = useCalendar();
  const [reload, setReload] = useState(0);
  if (page.kind !== 'editor') return null;
  const editableOriginal = editingItem?.record.status === 'open' &&
    editingItem.file === page.destination && !page.shared && !page.calendarTransfer && !inTransfer(editingItem)
    ? editingItem : undefined;
  const current = editingItem && locateSelection(records, editingItem);
  const stale = !!editingItem && !current;
  const saved = editableOriginal && current;
  const action = saved?.file === 'todo.txt' ? saved : undefined;
  const ids = stale && editingItem ? metadataValues(editingItem, 'id') : [];
  const match = ids.length === 1 ? indexIdentities(records).resolve(ids[0]) : undefined;
  const latest = match && match.file === editingItem?.file && match.record.status === 'open' && !inTransfer(match)
    ? match : undefined;
  const { parentEditor } = page;
  let depth = 0;
  for (let parent = parentEditor; parent; parent = parent.parentEditor) depth++;
  const observedProjectIds = activeObservation?.observed?.links.map(({ project }) => project) ?? [];
  const calendarProjects = resolveTransferProjectIds(records, observedProjectIds);
  const editorProblems = editingItem && records.some((row) => row.file === editingItem.file && row.line === editingItem.line && row.raw === editingItem.raw)
    ? reviewProblems.get(recordKey(editingItem)) : undefined;
  return (
    <RecordEditor
      key={`${depth}-${reload}`}
      stale={stale}
      openLatest={latest && (() => {
        setError('');
        setReload(value => value + 1);
        edit(latest, page.from, page.fromProject, page.returnTo, parentEditor);
      })}
      resume={page.resume}
      rebaseAfterSubtaskChange={page.subtaskChange}
      nested={!!page.parentEditor}
      openSubtask={action && ((resume, child) => {
        if (saving.current) return;
        const parent = { ...page, resume };
        if (child) edit(child, page.from, page.fromProject, page.returnTo, parent);
        else addSubtask(action, page.from, page.fromProject, page.returnTo, parent);
      })}
      formId="record-editor"
      destination={page.destination}
      item={page.item}
      draft={page.draft}
      seedRaw={page.shared?.raw}
      startInPlainText={page.startInPlainText}
      problems={editorProblems}
      initialUploads={page.shared?.uploads}
      calendarTransfer={!!page.calendarTransfer}
      calendarName={page.calendarTransfer && calendar?.account?.calendars.find(({ url }) => url === page.calendarTransfer?.event.source.calendar)?.name}
      calendarCopy={page.calendarTransfer?.copy}
      copyItem={page.copyItem}
      calendarOccurrenceDate={page.calendarTransfer?.event.recurring ? page.calendarTransfer.event.date : undefined}
      calendarDueDate={page.destination === 'ticklers.txt' ? undefined : page.calendarTransfer?.event.lastDate}
      calendarFieldLoss={page.calendarTransfer && eventListFieldLoss(page.calendarTransfer.event, page.calendarTransfer.copy)}
      calendarProjects={calendarProjects}
      calendarProjectsChecking={checkingTransferProjects}
      calendarProjectsError={activeObservation?.error}
      retryCalendarProjects={retryCalendarProjects}
      today={today}
      records={records}
      savedContexts={savedContexts}
      initialProject={page.initialProject}
      initialContext={page.initialContext}
      focusField={page.focusField}
      listMoveAvailable={!!saved && editableFiles.some((file) => file !== saved.file && canMoveRecordTo(saved.file, file))}
      moveItem={saved && ((description, toCalendar) => {
        const item = saved;
        if (toCalendar) {
          try {
            transferableRecord(state.collection, item, true);
            navigate({ kind: 'moveToCalendar', from: page.from, fromProject: page.fromProject, item, draft: description, returnTo: page.returnTo });
          } catch (failure) { if (failure instanceof Error) setError(failure.message); }
        } else navigate({ kind: 'chooseMove', from: page.from, fromProject: page.fromProject, item, draft: description,
          desktopTrigger: page.desktopTrigger, returnTo: page.returnTo, parentEditor: page.parentEditor });
      })}
      desktopCalendarWritable={!page.parentEditor && isDesktop && canMoveToCalendar}
      openDetails={page.openDetails}
      destinationOptions={page.calendarTransfer
        ? page.calendarTransfer.copy ? transferListDestinations : calendarMoveListDestinations : undefined}
      changeDestination={page.chooseDestination || isDesktop && page.calendarTransfer
        ? (destination) => setPage({ ...page, destination }) : undefined}
      parent={page.parent}
      subtasks={page.item ? actions.childrenOf.get(recordKey(page.item)) : undefined}
      canGoBack={() => !saving.current}
      actionsTarget={editorFooter}
      submitLabel={page.copyItem ? 'Copy' : page.calendarTransfer ? page.calendarTransfer.copy ? 'Copy to list' : 'Move' : page.item && page.item.file !== page.destination ? 'Move' : 'Save'}
      submitDisabled={stale || cannotSaveTransfer}
      onDelete={saved && ((afterDelete) => lifecycle(saved, attachments && journal.webdav && capturedMediaPath(saved) ? 'deleteCapture' : 'delete',
        page.from, page.fromProject, page.returnTo, afterDelete, parentEditor &&
          ((collection) => returnAfterSubtaskChange(parentEditor, collection))))}
      onCancel={(description) => backFromEditor(page, description)}
      onError={setError}
      onSave={(raw, remove, links, staged, newProjects, confirmedCalendarFields) =>
        applyEditor(page, raw, remove, links, staged, newProjects, confirmedCalendarFields)}
    />
  );
}
