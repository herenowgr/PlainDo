// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';

/** The current time, renewed every minute and when PlainDo returns to the screen. */
export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const renew = () => { if (!document.hidden) setNow(new Date()); };
    const timer = window.setInterval(renew, 60_000);
    document.addEventListener('visibilitychange', renew);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', renew); };
  }, []);
  return now;
}

export const deviceTimeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The device's time zone, checked every minute and when PlainDo returns to the screen. */
export function useTimeZone() {
  const [zone, setZone] = useState(deviceTimeZone);
  useEffect(() => {
    const check = () => { if (!document.hidden) setZone(deviceTimeZone()); };
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, []);
  return zone;
}
