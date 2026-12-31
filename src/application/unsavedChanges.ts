// SPDX-License-Identifier: MIT

/** A form with typed text that is not saved yet. `discard` cleans up what the form staged. */
export type UnsavedForm = { discard?: () => void; desktopEvent?: boolean };
export type LeaveRequest = { leave: () => void; only?: UnsavedForm };

const forms = new Set<UnsavedForm>();
const listeners = new Set<() => void>();
let request: LeaveRequest | undefined;

function setRequest(next: LeaveRequest | undefined) {
  request = next;
  for (const listener of listeners) listener();
}

export function holdUnsavedForm(form: UnsavedForm) {
  forms.add(form);
  return () => { forms.delete(form); };
}

export const pendingLeave = () => request;

export function watchPendingLeave(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Leaves at once when nothing is unsaved. Otherwise it waits for the answer to the discard question. */
export function leaveForm(leave: () => void, only?: UnsavedForm) {
  if (only || forms.size) setRequest({ leave, only });
  else leave();
}

export function leaveDesktopEvent(leave: () => void) {
  const form = [...forms].find(({ desktopEvent }) => desktopEvent);
  if (form) leaveForm(leave, form);
  else leave();
}

export function keepEditing() {
  setRequest(undefined);
}

export function discardAndLeave() {
  const { leave, only } = request ?? {};
  if (only) only.discard?.();
  else {
    for (const form of forms) form.discard?.();
    forms.clear();
  }
  setRequest(undefined);
  leave?.();
}
