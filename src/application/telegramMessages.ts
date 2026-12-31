// SPDX-License-Identifier: MIT
import { draftRecordLine } from './recordEditor.ts';
import { inboxRecord } from './inboxFlow.ts';
import { plainDescription } from './sharedCapture.ts';

export const telegramAudioFolder = 'files/audio';
const telegramImageFolder = 'files/images';
/** The Bot API does not let a bot download a larger file. */
export const telegramDownloadLimit = 20 * 1024 * 1024;

type TelegramFile = { file: string; extension: string; size?: number };
/** `saved`: the private copy is complete, and the item waits for the other photos of its album. */
type TelegramImage = TelegramFile & { name?: string; album?: string; saved?: true };
type TelegramAttachment = TelegramFile & { extension: 'pdf' | 'mp4'; name?: string };
const attachmentFormats = {
  pdf: { folder: 'files/documents', label: 'PDF' },
  mp4: { folder: 'files/videos', label: 'Video' },
};

/** One message of the owner, reduced to what its Inbox record needs. */
export type TelegramItem = {
  bot: number;
  owner: number;
  message: number;
  /** Seconds since 1970, when the message was sent. */
  sent: number;
  /** The user typed it, so tags and fields work as in Quick Capture. Other text stays plain. */
  typed: boolean;
  text: string;
  links: string[];
  audio?: TelegramFile;
  /** An image. Its text is the caption, which can be empty. */
  image?: TelegramImage;
  /** A PDF or a video saved as an ordinary attachment. */
  attachment?: TelegramAttachment;
  /** This device's random value in the shared import state. */
  claim: string;
  claimed: boolean;
  /** Saved while pairing, so `owner` is only the sender until the pairing ends. */
  pairing?: true;
  /** Private copy of the file on this device. */
  upload: string;
};

export type TelegramState = {
  bot?: number;
  items: TelegramItem[];
  /** Milliseconds since 1970 of the last successful check. Saved about once an hour. */
  checked?: number;
  /** Telegram asked PlainDo to wait until this time. */
  retryAt?: number;
  /** Messages sent before this time may be missing. */
  gap?: number;
};

const id = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
const time = (value: unknown) => value === undefined || (typeof value === 'number' && Number.isFinite(value));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

const isTelegramFile = (value: TelegramFile) => !!value && typeof value.file === 'string' && value.file.length > 0 &&
  /^[a-z0-9]{2,5}$/u.test(value.extension) && time(value.size);
const optionalText = (value: unknown) => value === undefined || typeof value === 'string';

function isTelegramItem(item: TelegramItem) {
  return !!item && id(item.bot) && id(item.owner) && id(item.message) && id(item.sent) && typeof item.typed === 'boolean' &&
    typeof item.text === 'string' && Array.isArray(item.links) && item.links.every((link) => typeof link === 'string') &&
    typeof item.claim === 'string' && uuid.test(item.claim) && typeof item.claimed === 'boolean' &&
    (item.pairing === undefined || item.pairing === true) &&
    typeof item.upload === 'string' && uuid.test(item.upload) &&
    (item.audio === undefined || isTelegramFile(item.audio)) &&
    (item.image === undefined || (isTelegramFile(item.image) && optionalText(item.image.name) && optionalText(item.image.album))) &&
    (item.attachment === undefined || (isTelegramFile(item.attachment) && optionalText(item.attachment.name) &&
      (item.attachment.extension === 'pdf' || item.attachment.extension === 'mp4')));
}

export function isTelegramState(value: TelegramState) {
  return !!value && (value.bot === undefined || id(value.bot)) && Array.isArray(value.items) && value.items.every(isTelegramItem) &&
    new Set(value.items.map(({ bot, message }) => `${bot}:${message}`)).size === value.items.length &&
    time(value.checked) && time(value.retryAt) && time(value.gap);
}

type Entity = { type?: string; offset?: number; length?: number; url?: string };
type Media = { file_id?: string; file_size?: number; duration?: number; mime_type?: string; file_name?: string; title?: string };
type PhotoSize = { file_id?: string; file_size?: number; width?: number; height?: number };
export type TelegramMessage = {
  message_id?: number;
  date?: number;
  from?: { id?: number };
  chat?: { id?: number; type?: string };
  forward_origin?: unknown;
  text?: string;
  entities?: Entity[];
  caption?: string;
  caption_entities?: Entity[];
  voice?: Media;
  audio?: Media;
  document?: Media;
  video?: Media;
  video_note?: Media;
  /** The same photo in several sizes. */
  photo?: PhotoSize[];
  /** Photos sent together arrive as separate messages with the same value. */
  media_group_id?: string;
} & Record<string, unknown>;
export type TelegramUpdate = { update_id: number; message?: TelegramMessage };

const otherTypes: readonly (readonly [string, string])[] = [
  ['photo', 'photo'], ['video', 'video'], ['animation', 'animation'], ['video_note', 'video message'], ['document', 'file'],
  ['sticker', 'sticker'], ['contact', 'contact'], ['venue', 'place'], ['location', 'location'], ['poll', 'poll'], ['dice', 'dice'],
  ['story', 'story'], ['paid_media', 'media'], ['checklist', 'checklist'], ['game', 'game'], ['invoice', 'invoice'],
];
const extensions = new Set(['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac']);
const mimeExtensions: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac',
  'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/x-flac': 'flac',
};
// SVG is left out, because it can contain scripts.
const imageExtensions: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic',
  'image/heif': 'heif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-ms-bmp': 'bmp', 'image/tiff': 'tiff',
};

function webLink(value: string | undefined) {
  if (!value || !/^https?:\/\/[^\s]+$/iu.test(value)) return undefined;
  try { new URL(value); } catch { return undefined; }
  return value;
}

/** Moves web addresses out of the text, including the ones hidden behind linked text. */
function splitLinks(text: string, entities: Entity[] = []) {
  const links: string[] = [];
  const add = (value: string) => { if (!links.includes(value)) links.push(value); };
  let rest = text;
  // Offsets count UTF-16 units, as JavaScript strings do. Going backwards keeps the earlier ones valid.
  for (const { type, offset, length } of [...entities].sort((a, b) => (b.offset ?? 0) - (a.offset ?? 0))) {
    if (offset === undefined || length === undefined || (type !== 'url' && type !== 'text_link')) continue;
    const shown = text.slice(offset, offset + length);
    // An address inside the text is replaced by a mark, so punctuation around it does not become a description.
    if (webLink(shown)) rest = rest.slice(0, offset) + '\u0000' + rest.slice(offset + length);
  }
  for (const { type, offset, length, url } of [...entities].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0))) {
    const link = type === 'text_link' ? webLink(url)
      : type === 'url' && offset !== undefined && length !== undefined ? webLink(text.slice(offset, offset + length)) : undefined;
    if (link) add(link);
  }
  const words = rest.split(/[\s\u0001-\u001f\u007f-\u009f]+/u).flatMap((word) => {
    if (word.includes('\u0000')) {
      const around = word.replaceAll('\u0000', '');
      return /[\p{L}\p{N}]/u.test(around) ? [around] : [];
    }
    const link = webLink(word);
    if (link) add(link);
    return word && !link ? [word] : [];
  });
  return { text: words.join(' '), links };
}

const two = (value: number) => String(value).padStart(2, '0');
export function sentAt(sent: number) {
  const date = new Date(sent * 1000);
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return { day, clock: `${two(date.getHours())}:${two(date.getMinutes())}`,
    stamp: `${day}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}` };
}
/** The date the message was sent, in this device's time zone. */
export const telegramDay = ({ sent }: Pick<TelegramItem, 'sent'>) => sentAt(sent).day;
export const telegramFile = ({ audio, image, attachment }: TelegramItem) => image ?? audio ?? attachment;
export function telegramFilePath(item: TelegramItem) {
  const { extension } = telegramFile(item)!;
  const folder = item.image ? telegramImageFolder : item.audio ? telegramAudioFolder
    : attachmentFormats[item.attachment!.extension].folder;
  return `${folder}/${sentAt(item.sent).stamp}.${extension}`;
}

export function lengthLabel(seconds: number | undefined) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  return minutes < 60 ? ` (${minutes}:${two(whole % 60)})` : ` (${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(whole % 60)})`;
}

function audioIn(message: TelegramMessage) {
  if (message.voice?.file_id) return { media: message.voice, voice: true, extension: 'ogg' };
  const media = message.audio ?? (/^audio\//iu.test(message.document?.mime_type ?? '') ? message.document : undefined);
  if (!media?.file_id) return undefined;
  const named = /\.([A-Za-z0-9]{2,5})$/u.exec(media.file_name ?? '')?.[1].toLowerCase();
  // Telegram sends MP3 and M4A as audio, so MP3 is the fallback for a file without a name or type.
  return { media, voice: false, extension: named && extensions.has(named) ? named
    : mimeExtensions[media.mime_type?.toLowerCase() ?? ''] ?? 'mp3' };
}

function imageIn({ photo, document }: TelegramMessage): (Media & { extension: string }) | undefined {
  const area = ({ width = 0, height = 0 }: PhotoSize) => width * height;
  const largest = Array.isArray(photo) ? photo.filter(({ file_id }) => file_id).sort((a, b) => area(b) - area(a))[0] : undefined;
  if (largest) return { file_id: largest.file_id, file_size: largest.file_size, extension: 'jpg' };
  // An image sent as a file keeps its original quality.
  const extension = imageExtensions[document?.mime_type?.toLowerCase() ?? ''];
  return document?.file_id && extension ? { ...document, extension } : undefined;
}

function attachmentIn({ document, video, animation, video_note }: TelegramMessage): TelegramAttachment | undefined {
  if (!video && (animation !== undefined || video_note !== undefined)) {
    if (animation !== undefined || typeof video_note?.file_id !== 'string' || !video_note.file_id) return undefined;
    return { file: video_note.file_id, extension: 'mp4',
      ...(typeof video_note.file_size === 'number' && { size: video_note.file_size }) };
  }
  const media = video ?? document;
  if (typeof media?.file_id !== 'string' || !media.file_id) return undefined;
  const filename = typeof media.file_name === 'string' ? media.file_name.split(/[\\/]/u).at(-1) ?? '' : '';
  const mime = typeof media.mime_type === 'string' ? media.mime_type.split(';', 1)[0].trim().toLowerCase() : '';
  const unspecified = !mime || mime === 'application/octet-stream';
  const pdf = !video && (mime === 'application/pdf' || unspecified && /\.pdf$/iu.test(filename));
  const mp4 = mime === 'video/mp4' || unspecified && /\.mp4$/iu.test(filename);
  if (!pdf && !mp4) return undefined;
  const name = splitLinks(filename.replace(/\.[^.]*$/u, '')).text;
  return { file: media.file_id, extension: pdf ? 'pdf' : 'mp4',
    ...(typeof media.file_size === 'number' && { size: media.file_size }), ...(name && { name }) };
}

/** What one message adds to Inbox, or undefined for messages that are not the owner's notes. */
export function telegramItem(message: TelegramMessage | undefined, bot: number, owner: number,
  random: () => string = () => crypto.randomUUID()): TelegramItem | undefined {
  if (!message || message.chat?.type !== 'private' || message.chat.id !== owner || message.from?.id !== owner ||
    !id(message.message_id) || !id(message.date)) return undefined;
  const sent = message.date!;
  const base = { bot, owner, message: message.message_id!, sent, claim: random(), claimed: false, upload: random() };
  if (typeof message.text === 'string') {
    const command = message.entities?.some(({ type, offset }) => type === 'bot_command' && offset === 0);
    if (command && message.forward_origin === undefined) return undefined;
    const { text, links } = splitLinks(message.text, message.entities);
    if (!text && !links.length) return undefined;
    return { ...base, typed: message.forward_origin === undefined, text: text || 'Shared link', links };
  }
  const { text: caption, links } = splitLinks(message.caption ?? '', message.caption_entities);
  const audio = audioIn(message);
  if (audio) {
    const { media, voice, extension } = audio;
    const name = splitLinks(media.title || (media.file_name ?? '').replace(/\.[^.]*$/u, '')).text;
    return { ...base, typed: false, links,
      text: caption || (!voice && name) || `${voice ? 'Voice note' : 'Audio'} ${sentAt(sent).clock}${lengthLabel(media.duration)}`,
      audio: { file: media.file_id!, extension, ...(typeof media.file_size === 'number' && { size: media.file_size }) } };
  }
  const image = imageIn(message);
  if (image) {
    const name = splitLinks((image.file_name ?? '').replace(/\.[^.]*$/u, '')).text;
    return { ...base, typed: false, links, text: caption, image: { file: image.file_id!, extension: image.extension,
      ...(typeof image.file_size === 'number' && { size: image.file_size }), ...(name && { name }),
      ...(typeof message.media_group_id === 'string' && { album: message.media_group_id }) } };
  }
  const attachment = attachmentIn(message);
  if (attachment) return { ...base, typed: false, links, text: caption, attachment };
  const other = otherTypes.find(([key]) => message[key] !== undefined);
  // Notices such as a pinned message carry nothing the user wrote.
  if (!other && !caption) return undefined;
  return { ...base, typed: false, links, text: `${caption ? caption + ' ' : ''}(Telegram ${other?.[1] ?? 'message'}, not imported)` };
}

/** The Inbox line of one message, or of the photos sent together. `files` are the saved files. A missing one is mentioned in the text. */
export function telegramRecord(items: readonly TelegramItem[], files: readonly string[] = []): string {
  const [item] = items;
  const day = telegramDay(item);
  const links = [...new Set(items.flatMap(({ links }) => links))];
  if (item.typed) return inboxRecord(item.text, day) + links.map((link) => ` url:${link}`).join('');
  const caption = items.find(({ text }) => text)?.text ?? (items.length === 1 ? item.image?.name ?? item.attachment?.name : undefined);
  const label = item.attachment ? attachmentFormats[item.attachment.extension].label : items.length > 1 ? 'Photos' : 'Photo';
  const text = caption ?? `${label} ${sentAt(item.sent).clock}`;
  const fallback = caption === undefined || (!!item.audio && /^(?:Voice note|Audio) \d\d:\d\d(?: \([\d:]+\))?$/u.test(text));
  const missing = telegramFile(item) ? items.length - files.length : 0;
  const note = !missing ? '' : items.length === 1 ? ' (not downloaded, open it in Telegram)'
    : ` (${missing} of ${items.length} photos not downloaded, open them in Telegram)`;
  return draftRecordLine('', (fallback ? text : plainDescription(text)) + note, { url: links.join('\n'), file: files.join('\n') }, day);
}
