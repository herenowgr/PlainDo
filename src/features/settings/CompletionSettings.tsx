// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { archiveOnCompletion, saveArchiveOnCompletion } from './completion.ts';

export function CompletionSettings({ desktop = false }: { desktop?: boolean }) {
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

  return <div className={desktop ? 'desktop-preference-row' : 'completion-settings'}>
    <label className="query-search settings-line">
      After completion
      <Select label="After completion" value={archive ? 'archive' : 'keep'} onChange={change}>
        <option value="keep">Keep in list</option>
        <option value="archive">Move to Archive</option>
      </Select>
    </label>
    {problem && <p className="error" role="alert">{problem}</p>}
  </div>;
}
