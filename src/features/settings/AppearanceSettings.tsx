// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { readAppearance, setAppearance, watchAppearance } from '../../design/appearance.ts';
import type { Appearance } from '../../design/appearance.ts';

export function AppearanceSettings({ desktop = false }: { desktop?: boolean }) {
  const [theme, setTheme] = useState(readAppearance);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => watchAppearance(setTheme), []);
  function choose(next: Appearance) {
    setSaving(true);
    setProblem('');
    void setAppearance(next).catch(() => setProblem('The theme could not be saved. Try again.')).finally(() => setSaving(false));
  }
  return <section className="settings-section" aria-labelledby="appearance-heading">
    <h2 id="appearance-heading">Appearance</h2>
    <label className="query-search settings-line theme-setting">Theme
      <Select label="Theme" value={theme} busy={saving} onChange={(value) => choose(value as Appearance)}>
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
        <option value="amoled">{desktop ? 'True black' : 'AMOLED Black'}</option>
      </Select>
    </label>
    {problem && <><p className="error" role="alert">{problem}</p>
      <button type="button" className="text-button" disabled={saving} onClick={() => choose(theme)}>Retry</button></>}
  </section>;
}
