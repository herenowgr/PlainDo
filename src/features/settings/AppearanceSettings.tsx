// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { Select } from '../../design/Select.tsx';
import { readAppearance, setAppearance, watchAppearance } from '../../design/appearance.ts';
import type { Appearance } from '../../design/appearance.ts';
import { saveTimeFormat, useTimeFormat } from '../../design/timeFormat.ts';
import { saveVoiceRecordingSetting, useVoiceRecordingSetting } from '../../platform/voiceRecorder.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import { readStartupScreen, saveStartupScreen } from './startupScreen.ts';
import type { StartupScreen } from './startupScreen.ts';

export function AppearanceSettings({ desktop = false }: { desktop?: boolean }) {
  const [theme, setTheme] = useState(readAppearance);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [startup, setStartup] = useState(readStartupScreen);
  const [startupProblem, setStartupProblem] = useState('');
  const timeFormat = useTimeFormat();
  const [timeProblem, setTimeProblem] = useState('');
  const voice = useVoiceRecordingSetting();
  const [voiceProblem, setVoiceProblem] = useState('');
  useEffect(() => watchAppearance(setTheme), []);
  function choose(next: Appearance) {
    setSaving(true);
    setProblem('');
    void setAppearance(next).catch(() => setProblem('The theme could not be saved. Try again.')).finally(() => setSaving(false));
  }
  function chooseStartup(next: StartupScreen) {
    try {
      saveStartupScreen(next);
      setStartup(next);
      setStartupProblem('');
    } catch {
      setStartupProblem('The startup screen could not be saved. Try again.');
    }
  }
  function chooseTime(value: string) {
    try {
      saveTimeFormat(value === '12' ? '12' : '24');
      setTimeProblem('');
    } catch {
      setTimeProblem('The time format could not be saved. Try again.');
    }
  }
  function chooseVoice(value: string) {
    setVoiceProblem('');
    void saveVoiceRecordingSetting(value !== 'off').catch(() => setVoiceProblem('The voice recording setting could not be saved. Try again.'));
  }
  return <SettingsGroup title="Appearance" id="appearance-heading" focusable={desktop}>
    <label className="query-search settings-line theme-setting">Theme
      <Select label="Theme" value={theme} busy={saving} onChange={(value) => choose(value as Appearance)}>
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
        <option value="amoled">{desktop ? 'True black' : 'True Black'}</option>
      </Select>
    </label>
    {problem && <><p className="error" role="alert">{problem}</p>
      <button type="button" className="text-button" disabled={saving} onClick={() => choose(theme)}>Retry</button></>}
    <label className="query-search settings-line theme-setting">Startup screen
      <Select label="Startup screen" value={startup} busy={false}
        onChange={(value) => chooseStartup(value === 'nextActions' ? 'nextActions' : 'home')}>
        <option value="home">Home</option>
        <option value="nextActions">Next Actions</option>
      </Select>
    </label>
    {startupProblem && <p className="error" role="alert">{startupProblem}</p>}
    <label className="query-search settings-line theme-setting">Time format
      <Select label="Time format" value={timeFormat} busy={false} onChange={chooseTime}>
        <option value="24">24-hour</option>
        <option value="12">12-hour</option>
      </Select>
    </label>
    {timeProblem && <p className="error" role="alert">{timeProblem}</p>}
    {voice.supported && <label className="query-search settings-line theme-setting">Voice recording
      <Select label="Voice recording" value={voice.enabled ? 'hold' : 'off'} busy={false} onChange={chooseVoice}>
        <option value="hold">Hold New Item to record</option>
        <option value="off">Off</option>
      </Select>
    </label>}
    {voiceProblem && <p className="error" role="alert">{voiceProblem}</p>}
  </SettingsGroup>;
}
