// SPDX-License-Identifier: MIT
import { ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { finishedUpdate, useUpdateButton } from '../../platform/appInstall.ts';

// Read once at startup, so a remounted toolbar still shows it and a later one does not.
let finished: string | null | undefined;

/** The only place that shows a new version on desktop. Each step waits for the user. */
export function UpdateButton() {
  const update = useUpdateButton();
  const [updated, setUpdated] = useState(() => finished === undefined ? finished = finishedUpdate() : finished);
  useEffect(() => {
    if (!updated) return;
    const timer = window.setTimeout(() => { finished = null; setUpdated(null); }, 8000);
    return () => window.clearTimeout(timer);
  }, [updated]);
  const note = update?.note || (updated ? `Updated to ${updated}` : '');
  return <>
    <span className="desktop-update-note" role="status">{note}</span>
    {update && (update.run
      ? <button type="button" className="desktop-update-button" title={`New version ${update.version}`} onClick={update.run}>
        {update.label}{update.external && <ExternalLink aria-hidden size="1em" />}
      </button>
      : <span className="desktop-update-progress">{update.label}</span>)}
  </>;
}
