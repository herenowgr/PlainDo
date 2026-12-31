// SPDX-License-Identifier: MIT
import { collectionFiles } from '../core/models/document.ts';
import { advanceJournal } from '../repository/localJournal.ts';
import type { JournalDocument, JournalStore } from '../repository/localJournal.ts';

// Names used by Dropbox, Nextcloud, ownCloud, Google Drive, OneDrive, Syncthing and Resilio Sync for a second version.
const suffix = /^(?:[ _]?\([^)]*\)|[._ -]+(?:sync-)?conflict.*|[ _].*conflicted copy.*|-(?:desktop|laptop|pc|win)[\w-]*|\.conflict.*)$/iu;

/** Second versions of a list that a folder sync program left beside it. */
export function conflictCopies(paths: readonly string[]): string[] {
  return paths.filter((path) => {
    if (path.includes('/')) return false;
    const name = path.toLowerCase();
    return collectionFiles.some((file) => {
      const stem = file.slice(0, -4);
      if (name === file || !name.startsWith(stem)) return false;
      const rest = path.slice(stem.length);
      if (/^\.txt\.conflict/iu.test(rest)) return true;
      return /\.txt$/iu.test(rest) && suffix.test(rest.slice(0, -4));
    });
  }).sort();
}

/** Report each copy once. PlainDo reads and writes only the standard lists, so the user decides what to keep. */
export async function reportConflictCopies(store: JournalStore, paths: readonly string[]): Promise<JournalDocument | null> {
  const found = conflictCopies(paths);
  for (let attempt = 0; attempt < 8; attempt++) {
    const journal = await store.read();
    if (!journal?.webdav) return journal;
    const { conflictCopies: known = [], notices = [] } = journal.webdav;
    if (JSON.stringify(known) === JSON.stringify(found)) return journal;
    const added = found.filter((path) => !known.includes(path));
    const result = await store.compareAndWrite(journal.revision, advanceJournal(journal, { webdav: { ...journal.webdav,
      conflictCopies: found.length ? found : undefined,
      ...(added.length && { notices: [...notices, ...added.map((path) =>
        `Your folder sync program saved a second version of a list as “${path}”. It may contain changes from another device. ` +
        'PlainDo does not read it. Open it, copy anything missing into the list, then delete it.')] }) } }));
    if (result.saved) return result.current;
  }
  throw new Error('The collection changed while checking the folder. Try again.');
}
