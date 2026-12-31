// SPDX-License-Identifier: MIT

export type MailClient = 'Thunderbird' | 'MailCraft';
export type MailReference = { title: string; messageId: string; client: MailClient };

// Earlier captures used a Greek label. Moving a calendar event back to a list can add a space after the colon.
const referenceSuffix = / — (?:Open in|Άνοιγμα στο) (Thunderbird|MailCraft) \(mid: ?((?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+(?:@(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+)?)\)$/u;
const thunderbirdPath = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:%2F[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$/u;

/** Reads the link that the PlainDo Capture Helper adds to the subject of a saved email. */
export function mailReference(description: string): MailReference | undefined {
  const match = referenceSuffix.exec(description);
  if (!match || match.index === 0) return undefined;
  if (!match[2].includes('@') && !(match[1] === 'Thunderbird' && thunderbirdPath.test(match[2]))) return undefined;
  const title = description.slice(0, match.index);
  try {
    const messageId = decodeURIComponent(match[2]);
    if (messageId.length <= 996 && /^[\x21-\x7e]+$/u.test(messageId) && !/%[0-9a-f]{2}/iu.test(messageId)) {
      return { title, messageId, client: match[1] as MailClient };
    }
  } catch {
    // Keep an invalid reference visible as part of the description.
  }
  return undefined;
}
