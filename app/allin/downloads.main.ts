// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: where Media downloads may come from, and what they are called on this computer.

import { existsSync } from 'node:fs';
import { join, parse } from 'node:path';

/** Only the family's own file hosts are downloaded from. */
const DOWNLOAD_HOSTS = new Set(['files.jason.ky', 'books2.jason.ky']);

export function isFamilyFile(url: string): boolean {
  try {
    const { protocol, host } = new URL(url);
    return protocol === 'https:' && DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

/** [name] without folders and without anything Windows doesn't allow in a file name. */
export function safeFileName(name: string): string {
  const safe = name
    .slice(name.lastIndexOf('/') + 1)
    // oxlint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim();
  if (!safe) {
    return 'download';
  }
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? `_${safe}` : safe;
}

/** Paths of downloads in progress, which may not have made their file yet. */
const given = new Set<string>();

/** A path for [name] in [folder] that isn't taken: "Book.epub", then "Book (1).epub", like a browser. */
export function freePath(
  folder: string,
  name: string,
  taken: (path: string) => boolean = existsSync
): string {
  const { name: base, ext } = parse(name);
  let path = join(folder, name);
  for (let i = 1; taken(path) || given.has(path.toLowerCase()); i += 1) {
    path = join(folder, `${base} (${i})${ext}`);
  }
  given.add(path.toLowerCase());
  return path;
}

/** The download to [path] ended. */
export function releasePath(path: string): void {
  given.delete(path.toLowerCase());
}
