// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { archiveOnCompletion, saveArchiveOnCompletion } from './completion.ts';

export function CompletionSettings() {
  const [archive, setArchive] = useState(archiveOnCompletion);
  const [problem, setProblem] = useState('');

  function change(value: string) {
    const next = value === 'archive';
    try {
      saveArchiveOnCompletion(next);
      setArchive(next);
      setProblem('');
    } catch {
      setProblem('Could not save your completion preference. Try again.');
    }
  }

  const keepLabel = 'Keep in list';
  const archiveLabel = 'Move to Archive';
  return <div>
    <Select label="Completed items" value={archive ? 'archive' : 'keep'} rowValue={archive ? archiveLabel : keepLabel} onChange={change}>
      <option value="keep">{keepLabel}</option>
      <option value="archive">{archiveLabel}</option>
    </Select>
    {problem && <p className="error" role="alert">{problem}</p>}
  </div>;
}
