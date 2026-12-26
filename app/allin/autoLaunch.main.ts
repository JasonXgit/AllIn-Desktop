// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the program was AllIn.exe until it got the name Ohana Messenger.exe. Windows' "start at sign-in" entry still
// points at the old file then, and the app would no longer start by itself.

import { dirname, join } from 'node:path';
import type { App, Settings } from 'electron';

const OLD_EXE = 'AllIn.exe';

/** Points an existing entry at this program. Leaves it alone when there is none, or when it is switched off. */
export function moveAutoLaunch(
  app: Pick<App, 'getLoginItemSettings' | 'setLoginItemSettings'>,
  execPath: string,
  settings: Settings
): boolean {
  const oldPath = join(dirname(execPath), OLD_EXE);
  if (execPath.toLowerCase() === oldPath.toLowerCase()) {
    return false;
  }
  const old = app.getLoginItemSettings({ ...settings, path: oldPath });
  if (!old.openAtLogin) {
    return false;
  }
  app.setLoginItemSettings({
    ...settings,
    openAtLogin: true,
    // Switched off in Windows' Task Manager: stays off.
    enabled: old.executableWillLaunchAtLogin,
  });
  return true;
}
