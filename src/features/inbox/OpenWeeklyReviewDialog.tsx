// SPDX-License-Identifier: MIT
import type { ReviewOccurrence, ReviewSessionState } from '../../application/weeklyReviewSession.ts';
import { useModalDialog } from '../useModalDialog.ts';
import type { Page } from './page.ts';

export type ReviewChoice = { before: ReviewSessionState; occurrence: ReviewOccurrence; back: Page; trigger: HTMLElement | null };

export function OpenWeeklyReviewDialog({ choice, busy, onSelect, onCancel }: {
  choice: ReviewChoice; busy: boolean; onSelect: (fresh: boolean) => void; onCancel: () => void;
}) {
  const dialog = useModalDialog(choice.trigger);
  return <dialog ref={dialog} className="compact-dialog" aria-labelledby="open-review-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id="open-review-title">Your previous review is still open.</h2>
    <div className="record-controls">
      <button type="button" className="primary" autoFocus disabled={busy} onClick={() => onSelect(false)}>Continue open review</button>
      <button type="button" className="text-button" aria-describedby="fresh-review-note" disabled={busy} onClick={() => onSelect(true)}>Start a new review</button>
    </div>
    <p id="fresh-review-note" className="quiet-text">Starting a new review clears the current checkmarks.</p>
  </dialog>;
}
