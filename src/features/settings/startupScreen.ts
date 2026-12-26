// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';

export type StartupScreen = 'home' | 'nextActions';

const startupScreenKey = 'plaindo.startupScreen';

export function readStartupScreen(): StartupScreen {
  try {
    return localStorage.getItem(startupScreenKey) === 'nextActions' ? 'nextActions' : 'home';
  } catch {
    return 'home';
  }
}

// One startup consumption per app frontend document: module state lives as long as this document,
// so a real page reload starts fresh while later workspace remounts in the same live app open on Home.
let startupConsumed = false;

export function useStartupScreen(): StartupScreen {
  // Pure lazy initializer: StrictMode may call it twice before commit, and both calls agree.
  const [screen] = useState<StartupScreen>(() => startupConsumed ? 'home' : readStartupScreen());
  // Mark consumed only after commit; repeated StrictMode effect runs are idempotent.
  useEffect(() => {
    startupConsumed = true;
  }, []);
  return screen;
}

export function saveStartupScreen(next: StartupScreen): void {
  localStorage.setItem(startupScreenKey, next);
}
