// SPDX-License-Identifier: MIT
import type { ReactNode } from 'react';
import type { ImportProblem } from '../../sync/webdav/importCheck.ts';

export function CollectionDiagnostics({ problems, action }: {
  problems: readonly ImportProblem[];
  action?: (problem: ImportProblem) => ReactNode;
}) {
  if (!problems.length) return null;
  const records = new Map<string, ImportProblem[]>();
  for (const problem of problems) {
    const key = `${problem.file}:${problem.line ?? ''}`;
    const entry = records.get(key);
    if (entry) entry.push(problem);
    else records.set(key, [problem]);
  }
  return <details className="collection-diagnostics">
    <summary>Collection diagnostics ({problems.length})</summary>
    <ul className="records">
      {[...records].map(([key, entries]) => {
        const [record] = entries;
        return <li key={key}>
          <strong>{record.file}{record.line !== undefined && ` · line ${record.line}`}</strong>
          {entries.map(({ problem }, index) => <p key={index}>{problem}</p>)}
          {action?.(record)}
        </li>;
      })}
    </ul>
  </details>;
}
