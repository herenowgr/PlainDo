// SPDX-License-Identifier: MIT
import { ChevronRight } from 'lucide-react';
import { useRef } from 'react';
import { samplePath } from '../../application/checklists.ts';
import { isCalendarDate } from '@plaindo/gtdtxt-core/models/collection';
import { metadataValues } from '@plaindo/gtdtxt-core/rules/nextActions';
import { recordKey } from '../../core/rules/relationships.ts';
import { weeklyReview } from '../../core/models/weeklyReview.ts';
import type { ListPage } from './page.ts';
import { RecordRow } from './RecordRow.tsx';
import type { Row, LifecycleAction } from './RecordRow.tsx';

export const archiveBatchSize = 50;

export function RecordList({ page, rows, currentRecord, today, edit, editProject, openReview, move, addSubtask, lifecycle, openAll, useDefaultOrder, clearFilters, emptyMessage,
  archiveLimit, onShowMoreArchive }: {
  page: Exclude<ListPage, 'Home'>;
  rows: Row[];
  currentRecord?: string;
  today: string;
  useDefaultOrder: boolean;
  clearFilters?: () => void;
  emptyMessage?: string;
  edit: (row: Row) => void;
  editProject?: (row: Row) => void;
  openReview?: (row: Row) => void;
  move: (row: Row, copy?: boolean) => void;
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
          return <RecordRow key={key} row={row} current={key === currentRecord || undefined} today={today} edit={edit} move={move} addSubtask={addSubtask}
            editProject={editProject}
            openReview={page === 'Next Actions' && weeklyReview(row)?.path === samplePath ? openReview : undefined}
            lifecycle={lifecycle} compact={actionList} showParent={actionList && !nested}
            subtasks={subtasks && { count: subtasks.length, render: () => renderRows(subtasks, true) }} />;
        })}
      </ul>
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
