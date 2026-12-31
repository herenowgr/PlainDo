// SPDX-License-Identifier: MIT

const refresh = new EventTarget();
let subscribers = 0;
const forward = (event: Event) => refresh.dispatchEvent(new Event(event.type));

export function watchCalendarRefresh(listener: () => void, online = true) {
  refresh.addEventListener('focus', listener);
  refresh.addEventListener('visibilitychange', listener);
  if (online) refresh.addEventListener('online', listener);
  if (subscribers++ === 0) {
    window.addEventListener('focus', forward);
    window.addEventListener('online', forward);
    document.addEventListener('visibilitychange', forward);
  }
  return () => {
    refresh.removeEventListener('focus', listener);
    refresh.removeEventListener('visibilitychange', listener);
    if (online) refresh.removeEventListener('online', listener);
    if (--subscribers === 0) {
      window.removeEventListener('focus', forward);
      window.removeEventListener('online', forward);
      document.removeEventListener('visibilitychange', forward);
    }
  };
}
