// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { SettingsRow } from '../../design/SettingsRow.tsx';
import { canPinCalendar, pinCalendar } from '../../platform/androidCalendar.ts';

export function CalendarShortcut() {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    function check() {
      void canPinCalendar().then(({ ok }) => setAvailable(ok)).catch(() => setAvailable(false));
    }
    check();
    window.addEventListener('plaindo:resumed', check);
    return () => window.removeEventListener('plaindo:resumed', check);
  }, []);

  async function add() {
    setBusy(true);
    setFailed(false);
    try {
      // Android confirms the request separately. Cancellation leaves this row unchanged.
      const { ok } = await pinCalendar();
      setFailed(!ok);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  if (!available) return null;
  return <>
    <button type="button" className="list-link settings-row-trigger" aria-label="Add Calendar shortcut to Home Screen"
      disabled={busy} onClick={add}>
      <SettingsRow label={<>Calendar shortcut<small className="calendar-source-label">Open Calendar from your home screen.</small></>}>
        <span className="calendar-shortcut-action">Add</span>
      </SettingsRow>
    </button>
    {failed && <p role="alert" className="error">Could not add the Calendar shortcut. Try again.</p>}
  </>;
}
