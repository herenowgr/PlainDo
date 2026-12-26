// SPDX-License-Identifier: MIT
import { Select } from '../../design/Select.tsx';

export function RepeatField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const partial = /^(\+?)(\d*)([dwmy])$/u.exec(value);
  const mode = !value ? 'none' : partial ? (partial[1] === '+' ? 'scheduled' : 'completion') : 'invalid';
  const interval = partial?.[2] ?? '1';
  const unit = partial?.[3] ?? 'w';
  const prefix = mode === 'scheduled' ? '+' : '';

  return (
    <div className="repeat-fields">
      <label><span data-editor-tone={value ? 'planning' : ''}>Repeat</span>
        <Select label="Repeat" value={mode} onChange={(next) => {
          if (next === 'none') onChange('');
          else onChange(`${next === 'scheduled' ? '+' : ''}${interval || '1'}${unit}`);
        }}>
          <option value="none">Never</option>
          <option value="completion">After completion</option>
          <option value="scheduled">On schedule</option>
          {mode === 'invalid' && <option value="invalid">Invalid interval ({value})</option>}
        </Select>
      </label>
      {partial && (
        <div className="repeat-interval">
          <label><span data-editor-tone={interval ? 'planning' : ''}>Every</span>
            <input type="number" min="1" step="1" value={interval} required
              onChange={(event) => onChange(`${prefix}${event.currentTarget.value}${unit}`)} />
          </label>
          <label><span data-editor-tone="planning">Interval unit</span>
            <Select label="Interval unit" value={unit} onChange={(value) => onChange(`${prefix}${interval}${value}`)}>
              <option value="d">Days</option>
              <option value="w">Weeks</option>
              <option value="m">Months</option>
              <option value="y">Years</option>
            </Select>
          </label>
        </div>
      )}
    </div>
  );
}
