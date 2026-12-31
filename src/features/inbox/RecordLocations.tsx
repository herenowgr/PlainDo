// SPDX-License-Identifier: MIT
import { isTauri } from '@tauri-apps/api/core';
import { useId, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { describeExternalPath, externalPathOrigins, pathSystem } from '../../application/externalPaths.ts';
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { metadataValues } from '@plaindo/gtdtxt-core/rules/nextActions';
import { androidMailTitle, openExternalLink } from '../../platform/androidApp.ts';
import { ExternalFile } from './FileRow.tsx';
import { desktopAdapter } from '../../platform/windows.ts';
import { openMailCraftMessage, openThunderbirdMessage } from '../../platform/localFolder.ts';
import type { MailReference } from '../../application/mailReference.ts';

export function webLocation(value: string) {
  if (!/^https?:\/\//iu.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url;
  } catch {
    // Keep malformed imported values visible so the user can edit them.
  }
}

export function openCapturedLink(event: ReactMouseEvent<HTMLAnchorElement>) {
  if (!isTauri()) return;
  const url = event.currentTarget.getAttribute('href');
  if (!url) return;
  event.preventDefault();
  void openExternalLink(url).catch(() => undefined);
}

export function RecordLocations({ row, mail, sources }: { row: LocatedRecord; mail?: MailReference; sources?: string[] }) {
  const menuGroup = useId();
  const [mailError, setMailError] = useState<{ id: string; message: string }>();
  const [mailOpening, setMailOpening] = useState(false);
  const links = row.file === 'reference.txt' || row.file === 'todo.txt' || row.file === 'projects.txt'
    ? metadataValues(row, 'url') : sources ?? [];
  const paths = metadataValues(row, 'path');
  if (!links.length && !paths.length && !mail) return null;
  const origins = paths.length ? externalPathOrigins(row.record.metadata) : undefined;
  const host = pathSystem(import.meta.env?.TAURI_ENV_PLATFORM ?? desktopAdapter?.externalPaths);
  const hasOpener = !!desktopAdapter?.externalPaths && isTauri();
  return <div className={`record-locations${sources?.length ? ' record-inbox-source' : ''}`}>
    {mail && <div>
      <button type="button" className="text-button record-mail-link" aria-disabled={mailOpening || undefined} onClick={async () => {
        if (mailOpening) return;
        setMailError(undefined);
        setMailOpening(true);
        try {
          if (!hasOpener) throw new Error(`Open ${mail.client} links in the Windows app.`);
          if (mail.client === 'MailCraft') await openMailCraftMessage(mail.messageId, mail.title);
          else await openThunderbirdMessage(mail.messageId);
        } catch (failure) {
          setMailError({ id: mail.messageId, message: failure instanceof Error
            ? failure.message : `Windows could not open this ${mail.client} link.` });
        } finally { setMailOpening(false); }
      }}>Open in {mail.client}</button>
      {mailError?.id === mail.messageId && <p className="error" role="alert">{mailError.message}</p>}
    </div>}
    {links.map((url, index) => {
      const location = webLocation(url);
      if (location) {
        return <a key={index} href={url} target="_blank" rel="noopener noreferrer" onClick={sources ? openCapturedLink : undefined}
          aria-label={sources ? `Open source for ${androidMailTitle(row.record.description)} at ${location.hostname}` : undefined}>
          {sources ? location.hostname : url}
        </a>;
      }
      return <small key={index}>Invalid web link: {url}</small>;
    })}
    {paths.map((value, index) => {
      return <ExternalFile key={`path-${index}:${value}`} row={row} index={index} value={value} group={menuGroup}
        path={describeExternalPath(value, origins?.get(value), host, hasOpener)} />;
    })}
  </div>;
}
