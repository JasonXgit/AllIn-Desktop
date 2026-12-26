// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the app's data (chats, pictures, sign-ins) used to be in %APPDATA%\AllIn. Moves it once to a folder with the
// name people know. Runs before logging and the config exist, so it uses neither.

import { existsSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

export const OLD_FOLDER = 'AllIn';
export const NEW_FOLDER = 'Ohana Messenger';

/** Holds the key of the message database: the folder with this file is the one in use. */
const MARKER = 'config.json';
const TRIES = 10;
const WAIT_MS = 300;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Returns the data folder to use. Never deletes or merges data; when the move fails, the old folder stays in use. */
export function getDataFolder(
  appData: string,
  { tries = TRIES, waitMs = WAIT_MS } = {}
): string {
  const oldPath = join(appData, OLD_FOLDER);
  const newPath = join(appData, NEW_FOLDER);

  if (existsSync(join(newPath, MARKER)) || !existsSync(join(oldPath, MARKER))) {
    return newPath;
  }

  for (let attempt = 1; ; attempt += 1) {
    try {
      if (existsSync(newPath)) {
        // Without the marker it holds no chats (Electron can make it by itself), but it is in the way.
        try {
          rmdirSync(newPath);
        } catch {
          renameSync(newPath, `${newPath}.unused-${Date.now()}`);
        }
      }
      // On the same drive, so this moves everything or nothing.
      renameSync(oldPath, newPath);
      return newPath;
    } catch (error) {
      // Another copy may have moved it in the meantime.
      if (existsSync(join(newPath, MARKER))) {
        return newPath;
      }
      // The version before the update may still be closing, or a virus scanner is reading a file.
      if (attempt >= tries) {
        // oxlint-disable-next-line no-console
        console.error('Data folder not moved, trying again next time', error);
        return oldPath;
      }
      sleep(waitMs);
    }
  }
}
