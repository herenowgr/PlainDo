// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Archive, ArrowLeft, Bell, BookOpen, Bookmark, CalendarDays, CircleHelp, ClipboardCheck, Compass, Folder, Hourglass, House, Inbox, Layers, Settings, Zap } from 'lucide-react';
import { readAppearance } from '../../design/appearance.ts';
import { AppearanceSettings } from '../settings/AppearanceSettings.tsx';
import { CalendarHome } from '../calendar/CalendarHome.tsx';
import { DesktopFrame } from './DesktopFrame.tsx';
import type { DesktopDestination } from './DesktopFrame.tsx';
import { useCalendar } from '../calendar/CalendarContext.tsx';
import { DesktopHelp } from './DesktopHelp.tsx';
import { DesktopSettings } from './DesktopSettings.tsx';
import { DesktopToday } from './DesktopToday.tsx';

const inactive = (label: string, icon: DesktopDestination['icon']): DesktopDestination => ({ label, icon, disabled: true, open: () => undefined });

export function DesktopWelcome({ heading, problem, busy, onChoose, prompt }: {
  heading: RefObject<HTMLHeadingElement | null>;
  problem: string;
  busy: boolean;
  onChoose: () => void;
  prompt?: ReactNode;
}) {
  const [screen, setScreen] = useState<'Home' | 'Settings' | 'Storage' | 'Appearance' | 'Calendar' | 'Help' | 'Calendars'>('Home');
  const [date, setDate] = useState<string>();
  const [connectOnOpen, setConnectOnOpen] = useState(false);
  const [showPane, setShowPane] = useState(true);
  const home = () => { setConnectOnOpen(false); setScreen('Home'); };
  const calendar = useCalendar();
  const settings = () => setScreen('Settings');
  const settingsOpen = screen === 'Settings' || screen === 'Storage' || screen === 'Appearance' || screen === 'Calendar';
  const chooseFolder = <button className="primary desktop-new-item" type="button" onClick={onChoose} disabled={busy}>
    {busy ? 'Checking folder…' : 'Choose folder'}
  </button>;
  return <DesktopFrame
    lists={[
      { label: 'Home', icon: House, current: screen === 'Home', open: home },
      inactive('Inbox', Inbox), inactive('Next Actions', Zap), inactive('Projects', Folder),
      { label: 'Calendars', icon: CalendarDays, current: screen === 'Calendars', open: () => { setDate(undefined); setScreen('Calendars'); } },
    ]}
    contexts={[]}
    listGroup={[
      inactive('All Actions', Layers), inactive('Waiting For', Hourglass), inactive('Someday / Maybe', Bookmark),
      inactive('Ticklers', Bell), inactive('Reference', BookOpen), inactive('Horizons of Focus', Compass),
      inactive('Archive', Archive), inactive('Checklists', ClipboardCheck),
    ]}
    settings={{ label: 'Settings', icon: Settings, current: settingsOpen, open: settings }}
    help={{ label: 'Help', icon: CircleHelp, current: screen === 'Help', open: () => setScreen('Help') }}
    views={{ active: false, disabled: true, toggle: () => undefined }}
    calendar={{ open: showPane && screen !== 'Calendars', mainOpen: screen === 'Calendars', toggle: () => setShowPane(!showPane),
      openInMain: () => { setDate(undefined); setScreen('Calendars'); }, body: <DesktopToday onOpenDay={(day, connect) => {
      setDate(day);
      setConnectOnOpen(!!connect);
      setScreen('Calendars');
    }} /> }}>
    <main className="shell workspace">
      <div className="page-content">
        {screen === 'Home' ? <>
          <header className="page-header"><div className="title-row">
            <h1 ref={heading} tabIndex={-1}>Home</h1>
            {!prompt && chooseFolder}
          </div></header>
          {problem && <p className="error" role="alert">{problem}</p>}
          {prompt ?? <p className="desktop-welcome-hint">Choose the folder that holds your GTD.txt lists.</p>}
        </> : screen === 'Calendars' ? <CalendarHome shortcutClose={home} connectOnOpen={connectOnOpen} reviewRange={date ? { mode: 'day', date } : undefined} />
          : screen === 'Help' ? <DesktopHelp onBack={home} /> : <>
          <header className="page-header">
            <button type="button" className="text-button" onClick={screen === 'Settings' ? home : settings}><ArrowLeft aria-hidden size={18} /> Back</button>
            <h1>{screen}</h1>
          </header>
          {screen === 'Settings' && <DesktopSettings collectionReady={false} contexts={0}
            appearance={{ system: 'System', light: 'Light', dark: 'Dark', amoled: 'True black' }[readAppearance()]}
            calendars={calendar?.sources.flatMap(({ account }) => account ? [account.provider === 'local' ? 'Local calendar' : 'CalDAV'] : []).join(' · ') || 'Not connected'}
            open={(section) => { if (section !== 'Contexts' && section !== 'Weekly Review') setScreen(section); }} />}
          {screen === 'Storage' && <>
            {problem && <p className="error" role="alert">{problem}</p>}
            {prompt ?? <section aria-label="Collection folder">
              <p>Choose the folder that holds your GTD.txt lists.</p>
              {chooseFolder}
            </section>}
          </>}
          {screen === 'Appearance' && <AppearanceSettings desktop />}
          {screen === 'Calendar' && <CalendarHome settings />}
        </>}
      </div>
    </main>
  </DesktopFrame>;
}
