// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: small settings file for AllIn's extra features, kept next to Signal's own config in the data folder.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { createLogger } from '../../ts/logging/log.std.ts';

const log = createLogger('AllIn/settings');

export type AllInSettings = {
  /** Off = keep the Google Voice sign-in but hide its texts and stop checking for new ones. */
  gvEnabled: boolean;
  /** Off = keep the ESPN sign-in but hide the Fantasy Football row. */
  fantasyEnabled: boolean;
  gvNotifications: boolean;
  /** Timestamp of the newest incoming text already notified (or skipped); 0 until the first check. */
  gvNotifiedUpTo: number;
  /** The Media row in Chats (movies, TV shows, music). Off until switched on. */
  mediaEnabled: boolean;
  /** API keys for the media servers, encrypted with Windows' own protection (safeStorage), base64. */
  mediaKeys: Partial<Record<'movies' | 'tv' | 'music', string>>;
  /** The server said this Google account may use Media (checked at sign-in and when Media opens). */
  mediaAllowed: boolean;
  /** Books asked for on this computer, newest first. */
  bookRequests: Array<{
    id: string;
    title: string;
    author: string;
    format: string;
    requestedAt: number;
  }>;
};

const DEFAULTS: AllInSettings = {
  gvEnabled: true,
  fantasyEnabled: true,
  gvNotifications: true,
  gvNotifiedUpTo: 0,
  mediaEnabled: false,
  mediaKeys: {},
  mediaAllowed: false,
  bookRequests: [],
};

let cached: AllInSettings | undefined;

function path(): string {
  return join(app.getPath('userData'), 'allin.json');
}

export function getSettings(): AllInSettings {
  if (!cached) {
    try {
      cached = { ...DEFAULTS, ...JSON.parse(readFileSync(path(), 'utf8')) };
    } catch {
      cached = { ...DEFAULTS };
    }
  }
  return cached as AllInSettings;
}

export function updateSettings(changes: Partial<AllInSettings>): void {
  cached = { ...getSettings(), ...changes };
  try {
    writeFileSync(path(), JSON.stringify(cached, null, 2));
  } catch (error) {
    log.warn('Could not save settings', error);
  }
}
