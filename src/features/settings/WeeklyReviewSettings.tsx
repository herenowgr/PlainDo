// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useState } from 'react';
import type { FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft } from 'lucide-react';
import type { WeeklyReviewSettings as ReviewSettings } from '../../application/weeklyReview.ts';
import { weeklyReviewDays } from '../../core/models/weeklyReview.ts';
import { Select } from '../../design/Select.tsx';

export function WeeklyReviewSettings({ initial, onBack, onSave, footer }: {
  initial: ReviewSettings;
  onBack: () => void;
  onSave: (settings: ReviewSettings) => Promise<void>;
  footer: HTMLElement | null;
}) {
  const [day, setDay] = useState(initial.enabled ? String(initial.day) : 'off');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave({ ...initial, enabled: day !== 'off', day: day === 'off' ? initial.day : Number(day) });
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Weekly Review could not be saved. Try again.'); }
    finally { setBusy(false); }
  }
  return <section className="query-screen">
    <header className="page-header">
      <button type="button" className="text-button" data-android-back disabled={busy} onClick={onBack}>
        <ArrowLeft aria-hidden size={18} /> Settings
      </button>
      <h1 id="weekly-review-heading" tabIndex={-1}>Weekly Review</h1>
    </header>
    <form id="weekly-review-form" className="editor" onSubmit={(event) => void submit(event)} aria-busy={busy}>
      <div className="query-search"><span>Repeat every</span>
        <Select label="Repeat every" value={day} disabled={busy} onChange={setDay}>
          <option value="off">Off</option>
          {weeklyReviewDays.map((name, index) => <option key={name} value={index}>{name}</option>)}
        </Select>
      </div>
    </form>
    {footer && createPortal(<>
      {error && <p className="error editor-save-error" role="alert">{error}</p>}
      <button type="submit" form="weekly-review-form" className="primary capture-button editor-save" disabled={busy}>Save</button>
    </>, footer)}
  </section>;
}
