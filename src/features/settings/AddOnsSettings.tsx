// SPDX-License-Identifier: MIT
import { desktopAdapter } from '../../platform/windows.ts';
import { useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink } from 'lucide-react';
import type { TelegramState } from '../../application/telegramMessages.ts';
import { MailCraftAddOn } from './MailCraftSettings.tsx';
import { TelegramOwner, TelegramSettings, useTelegramSummary } from '../telegram/TelegramSettings.tsx';
import { startTelegramSetup } from '../telegram/telegramStore.ts';
import { isTelegramPairing } from '../../platform/telegram.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import './add-ons.css';

const addOnsUrl = 'https://github.com/herenowgr/PlainDO-addons';
const addOnsPage = 'https://plaindo.eu/add-ons';
const browserAndMailAddOns = [
  { name: 'Chrome', description: 'Save a page or selected text to Inbox.',
    href: 'https://chromewebstore.google.com/detail/plaindo-quick-capture/edjddkfmjdceffmdjailplmdmilgkbkg' },
  { name: 'Firefox', description: 'Save a page or selected text to Inbox.', href: `${addOnsPage}#firefox` },
  { name: 'Thunderbird', mail: true, description: 'Save an email to Inbox with a link to the original.', href: `${addOnsPage}#thunderbird` },
];

/** Windows: Settings → Add-ons. */
export function DesktopAddOnsSettings({ deviceFolder, saved }: { deviceFolder: boolean; saved?: TelegramState }) {
  const telegram = useTelegramSummary(saved);
  const [opened, setOpened] = useState<boolean>();
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState('');
  const details = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  // A problem shows its details until the user closes them.
  const open = telegram.ready && (opened ?? (!telegram.setup && telegram.attention));
  const pairing = open && isTelegramPairing(telegram.setup) ? telegram.setup : null;
  const action = open ? 'Close' : telegram.setup ? 'Continue' : telegram.connected ? 'Manage' : 'Connect';

  async function toggleTelegram() {
    setProblem('');
    if (open || telegram.setup || telegram.connected) {
      setOpened(!open);
      return;
    }
    setStarting(true);
    try { await startTelegramSetup(); setOpened(true); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'Telegram setup could not be opened. Try again.'); }
    finally { setStarting(false); }
  }

  function closeSetup() {
    setOpened(false);
    requestAnimationFrame(() => toggle.current?.focus());
  }

  return <>
    <div className="title-row section-action-heading">
      <h2 id="desktop-setting-heading" tabIndex={-1}>Add-ons</h2>
      <a className="text-button section-action add-on-more" href={addOnsPage} target="_blank" rel="noreferrer">All add-ons <ExternalLink aria-hidden size="1em" /></a>
    </div>
    {desktopAdapter?.mail && <MailCraftAddOn helperUrl={`${addOnsUrl}/releases`} />}
    {desktopAdapter?.telegram && <>
    {pairing ? <TelegramOwner key={pairing.id} pairing={pairing} desktop onCancel={closeSetup} /> :
    <div className="desktop-preference-row add-on-row">
      <div><h3>Telegram</h3><p>{telegram.label ? 'Send text, voice messages and photos to Inbox.' : 'Telegram is available in the PlainDo app.'}</p></div>
      {telegram.label && <strong role="status">{telegram.label}</strong>}
      <button ref={toggle} type="button" className="text-button add-on-toggle" disabled={!telegram.ready || starting}
        aria-label={`${action} Telegram`}
        aria-expanded={open} aria-controls={open ? details : undefined} onClick={() => void toggleTelegram()}>
        <ChevronRight aria-hidden size={18} />
      </button>
    </div>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {open && !pairing && <div id={details} className="add-on-details">
      <TelegramSettings desktop deviceFolder={deviceFolder} saved={saved} onCancel={closeSetup} />
    </div>}
    </>}
    <h3>Extensions</h3>
    {browserAndMailAddOns.filter((item) => !item.mail || desktopAdapter?.mail).map(({ name, description, href }) => <div key={name} className="desktop-preference-row add-on-row">
      <div><h3>{name}</h3><p>{description}</p></div>
      <a className="text-button desktop-secondary-button" href={href} target="_blank" rel="noreferrer"
        aria-label={`Get add-on for ${name}`}>Get add-on <ExternalLink aria-hidden size="1em" /></a>
    </div>)}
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
