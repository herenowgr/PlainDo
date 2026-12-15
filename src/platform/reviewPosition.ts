// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { invoke, isTauri } from '@tauri-apps/api/core';

const scope = 'review-positions';
const key = (run: string) => `plaindo.weekly-review-step.${run}`;
export type ReviewStep = { text: string; occurrence: number };
type Positions = { revision: number; steps: Record<string, ReviewStep | string> };

function savedStep(step: ReviewStep | string | undefined) {
  return typeof step === 'string' ? { text: step, occurrence: 0 } : step;
}

export async function readReviewStep(run: string) {
  if (!isTauri()) {
    const stored = localStorage.getItem(key(run));
    if (!stored) return undefined;
    return savedStep(stored.startsWith('{') ? JSON.parse(stored) : stored);
  }
  const saved = await invoke<Positions | null>('read_local_journal', { scope });
  return savedStep(saved?.steps[run]);
}

export async function saveReviewStep(run: string, step?: ReviewStep) {
  if (!isTauri()) {
    if (step === undefined) localStorage.removeItem(key(run));
    else localStorage.setItem(key(run), JSON.stringify(step));
    return;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const saved = await invoke<Positions | null>('read_local_journal', { scope });
    const previous = savedStep(saved?.steps[run]);
    if (previous?.text === step?.text && previous?.occurrence === step?.occurrence) return;
    const expected = saved?.revision ?? null;
    const steps = { ...saved?.steps };
    if (step === undefined) delete steps[run];
    else steps[run] = step;
    const next = { format: 1, revision: (expected ?? -1) + 1, steps };
    const result = await invoke<{ saved: boolean }>('commit_local_journal', { scope, expected, next });
    if (result.saved) return;
  }
  throw new Error('Could not save the Weekly Review position.');
}
