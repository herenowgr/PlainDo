// SPDX-License-Identifier: MIT
import { useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink } from 'lucide-react';
import type { TelegramState } from '../../application/telegramMessages.ts';
import { MailCraftAddOn } from './MailCraftSettings.tsx';
import { TelegramSettings, useTelegramSummary } from '../telegram/TelegramSettings.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import './add-ons.css';

const addOnsUrl = 'https://github.com/herenowgr/PlainDO-addons';

/** Windows: Settings → Add-ons. */
export function DesktopAddOnsSettings({ deviceFolder, saved }: { deviceFolder: boolean; saved?: TelegramState }) {
  const telegram = useTelegramSummary(saved);
  const [opened, setOpened] = useState<boolean>();
  const details = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  // A problem shows its details until the user closes them.
  const open = telegram.ready && (opened ?? telegram.attention);
  return <>
    <div className="desktop-preference-row add-on-row">
      <div><h3>Telegram</h3><p>{telegram.label ? 'Send text, voice messages and photos to Inbox.' : 'Telegram is available in the PlainDo app.'}</p></div>
      {telegram.label && <strong role="status">{telegram.label}</strong>}
      <button ref={toggle} type="button" className="text-button desktop-secondary-button" disabled={!telegram.ready}
        aria-label={`${open ? 'Close' : telegram.connected ? 'Manage' : 'Connect'} Telegram`}
        aria-expanded={open} aria-controls={open ? details : undefined} onClick={() => setOpened(!open)}>
        {open ? 'Close' : telegram.connected ? 'Manage' : 'Connect'}
      </button>
    </div>
    {open && <div id={details} className="add-on-details">
      <TelegramSettings desktop deviceFolder={deviceFolder} saved={saved}
        onCancel={() => { setOpened(false); toggle.current?.focus(); }} />
    </div>}
    <div className="desktop-preference-row add-on-row">
      <div><h3>Thunderbird</h3><p>Save an email to Inbox with a link to the original.</p></div>
      <a className="text-button desktop-secondary-button" href={`${addOnsUrl}/releases`} target="_blank" rel="noreferrer"
        aria-label="Get add-on for Thunderbird">Get add-on <ExternalLink aria-hidden size="1em" /></a>
    </div>
    <MailCraftAddOn helperUrl={`${addOnsUrl}/releases`} />
    <div className="desktop-preference-row add-on-row">
      <a className="text-button add-on-more" href={addOnsUrl} target="_blank" rel="noreferrer">More add-ons <ExternalLink aria-hidden size="1em" /></a>
    </div>
  </>;
}

/** Android: the Add-ons group in Settings. */
export function AddOnsSection({ saved, onOpen }: { saved?: TelegramState; onOpen: () => void }) {
  const { label } = useTelegramSummary(saved);
  return <SettingsGroup title="Add-ons" id="add-ons-heading">
    <button type="button" className="list-link" onClick={onOpen}>
      Telegram <span>{label} <ChevronRight aria-hidden size={16} /></span>
    </button>
  </SettingsGroup>;
}

/** Android: Settings → Add-ons → Telegram. */
export function TelegramScreen({ deviceFolder, saved, onBack }: { deviceFolder: boolean; saved?: TelegramState; onBack: () => void }) {
  return <section className="query-screen">
    <header className="page-header">
      <button type="button" className="text-button" data-android-back onClick={onBack}><ArrowLeft aria-hidden size={18} /> Settings</button>
      <h1 id="telegram-page-heading" tabIndex={-1}>Telegram</h1>
    </header>
    <TelegramSettings desktop={false} deviceFolder={deviceFolder} saved={saved} />
  </section>;
}
