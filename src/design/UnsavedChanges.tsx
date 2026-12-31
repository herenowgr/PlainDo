// SPDX-License-Identifier: MIT
import { createContext, useContext, useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import { discardAndLeave, holdUnsavedForm, keepEditing, pendingLeave, watchPendingLeave } from '../application/unsavedChanges.ts';
import { CompactDialog } from './CompactDialog.tsx';

export const DesktopEventDraft = createContext(false);

/** While `unsaved` is true, leaving through `leaveForm` asks first. */
export function useUnsavedChanges(unsaved: boolean, discard?: () => void) {
  const discardForm = useEffectEvent(() => discard?.());
  const desktopEvent = useContext(DesktopEventDraft);
  useEffect(() => unsaved ? holdUnsavedForm({ discard: () => discardForm(), desktopEvent }) : undefined, [unsaved, desktopEvent]);
}

/** Mounted once, after every other dialog, so Escape and Android Back reach it first. */
export function UnsavedChangesDialog() {
  const request = useSyncExternalStore(watchPendingLeave, pendingLeave);
  return request && <CompactDialog title="Discard changes?" onCancel={keepEditing}>
    <p>Your changes are not saved.</p>
    <div className="record-controls discard-draft-actions">
      <button type="button" className="text-button" data-android-back autoFocus onClick={keepEditing}>Keep editing</button>
      <button type="button" className="text-button destructive-action" onClick={discardAndLeave}>Discard</button>
    </div>
  </CompactDialog>;
}
