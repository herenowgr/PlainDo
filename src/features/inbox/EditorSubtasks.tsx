// SPDX-License-Identifier: MIT
import { Plus } from 'lucide-react';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { androidMailTitle } from '../../platform/androidApp.ts';
import type { SubtaskReturn } from './page.ts';

function viewport(group: HTMLElement) {
  return group.closest<HTMLElement>('.desktop-editor-content, .page-content');
}

export function restoreSubtaskFocus(formId: string, resume: SubtaskReturn) {
  const group = document.getElementById(formId)?.querySelector<HTMLElement>('.editor-subtasks');
  if (!group) return;
  const details = group.closest('details');
  if (details) details.open = true;
  const row = group.querySelector<HTMLButtonElement>(`[data-child-line="${resume.childLine}"]`);
  (row ?? group.querySelector<HTMLButtonElement>('.text-button'))?.focus({ preventScroll: true });
  viewport(group)?.scrollTo(0, resume.scrollTop);
}

export function EditorSubtasks({ rows, open }: {
  rows?: LocatedRecord[];
  open: (scrollTop: number, child?: LocatedRecord) => void;
}) {
  function visit(button: HTMLButtonElement, child?: LocatedRecord) {
    open(viewport(button)?.scrollTop ?? 0, child);
  }

  return <section className="editor-subtasks" aria-label="Subtasks">
    <h2 className="editor-files-heading">Subtasks</h2>
    {rows?.map(row => <button key={row.line} type="button" data-child-line={row.line}
      onClick={event => visit(event.currentTarget, row)}>
      {androidMailTitle(row.record.description) || row.raw}
    </button>)}
    <button type="button" className="text-button" onClick={event => visit(event.currentTarget)}>
      <Plus aria-hidden size="1em" /> Add subtask
    </button>
  </section>;
}
