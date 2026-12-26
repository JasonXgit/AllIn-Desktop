// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: self-updates from this fork's GitHub Releases. Signal's own updater is off (config/production.json:
// updatesEnabled false) because it would install real Signal over AllIn.
//
// Every release is tagged v<signal version>-allin.<build>, and the build that made this copy is stamped into
// config/production.json as "allinBuild" by .github/workflows/allin-release.yml. When GitHub has a higher build,
// the installer is downloaded, checked against GitHub's SHA-256, and installed on the user's say-so.

import { createHash } from 'node:crypto';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, dialog } from 'electron';
import type { BrowserWindow } from 'electron';
import config from '../config.main.ts';
import { createLogger } from '../../ts/logging/log.std.ts';

const log = createLogger('AllIn/Updater');

const LATEST_RELEASE =
  'https://api.github.com/repos/JasonXgit/AllIn-Desktop/releases/latest';
const FIRST_CHECK_MS = 2 * 60 * 1000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

type Release = {
  tag_name?: string;
  assets?: Array<{
    name?: string;
    browser_download_url?: string;
    digest?: string;
  }>;
};

let busy = false;
let declinedBuild = 0;

function currentBuild(): number {
  return config.has('allinBuild') ? Number(config.get('allinBuild')) : 0;
}

function buildOf(tag: string | undefined): number {
  const match = /-allin\.(\d+)$/.exec(tag ?? '');
  return match ? Number(match[1]) : 0;
}

type Asset = NonNullable<Release['assets']>[number];

function installerPath(build: number): string {
  return join(tmpdir(), `Ohana-Messenger-update-${build}.exe`);
}

/** Removes downloaded installers; each is a few hundred MB. */
async function deleteInstallers(): Promise<void> {
  try {
    const names = await readdir(tmpdir());
    await Promise.all(
      names
        .filter(name => /^(?:AllIn|Ohana-Messenger)-update-\d+\.exe$/.test(name))
        .map(name =>
          rm(join(tmpdir(), name), { force: true }).catch(error =>
            log.warn(`Could not delete ${name}`, error)
          )
        )
    );
  } catch (error) {
    log.warn('Could not delete old installers', error);
  }
}

/** Downloads and checks the installer; returns where it is. (On its own, so its bytes are freed afterwards.) */
async function downloadInstaller(
  asset: Asset,
  build: number
): Promise<string | undefined> {
  if (!asset.browser_download_url) {
    return undefined;
  }
  if (!asset.digest?.startsWith('sha256:')) {
    log.warn('GitHub gave no SHA-256 for the installer, ignoring it');
    return undefined;
  }
  const download = await fetch(asset.browser_download_url);
  if (!download.ok) {
    log.warn(`Download failed: ${download.status}`);
    return undefined;
  }
  const bytes = Buffer.from(await download.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (asset.digest !== `sha256:${sha256}`) {
    log.warn('Downloaded installer does not match GitHub, ignoring it');
    return undefined;
  }
  const installer = installerPath(build);
  await writeFile(installer, bytes);
  return installer;
}

/** Starts [file] on its own, so it goes on after AllIn closes. Rejects when Windows can't start it. */
export function startInstaller(
  file: string,
  args: ReadonlyArray<string>
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function check(getMainWindow: () => BrowserWindow | undefined) {
  const installed = currentBuild();
  if (busy || installed === 0 || !app.isPackaged) {
    return;
  }
  busy = true;
  try {
    const response = await fetch(LATEST_RELEASE, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) {
      log.warn(`GitHub answered ${response.status}`);
      return;
    }
    const release = (await response.json()) as Release;
    const latest = buildOf(release.tag_name);
    if (latest <= installed || latest === declinedBuild) {
      return;
    }
    const asset = release.assets?.find(a => a.name?.endsWith('.exe'));
    if (!asset?.browser_download_url) {
      return;
    }

    log.info(`Build ${latest} is available (installed: ${installed}); downloading`);
    const installer = await downloadInstaller(asset, latest);
    if (!installer) {
      return;
    }

    const window = getMainWindow();
    const options = {
      type: 'info' as const,
      title: 'Ohana Messenger update',
      message: 'A new version of Ohana Messenger is ready.',
      detail: `Build ${latest} is downloaded. Ohana Messenger will close, update and open again.`,
      buttons: ['Install and restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
    };
    // A dialog attached to a hidden window (AllIn closed to the tray, or started minimized at login) is hidden too,
    // and would wait forever; show it on its own unless the window is on screen.
    const onScreen =
      window != null && window.isVisible() && !window.isMinimized();
    log.info(`Asking to install build ${latest} (window on screen: ${onScreen})`);
    const { response: choice } = onScreen
      ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options);
    if (choice !== 0) {
      declinedBuild = latest;
      await deleteInstallers();
      return;
    }

    log.info(`Installing build ${latest}`);
    // NSIS: /S installs silently over the current copy; --force-run starts AllIn again afterwards.
    try {
      await startInstaller(installer, ['/S', '--force-run']);
    } catch (error) {
      // Deleted by a cleanup while the question was waiting, or blocked by a virus scanner: stay open and say so.
      log.error('Could not start the installer', error);
      dialog.showErrorBox(
        'Ohana Messenger update',
        'The update could not be started. Ohana Messenger tries again in a few hours.'
      );
      return;
    }
    app.quit();
  } catch (error) {
    log.warn('Update check failed', error);
  } finally {
    busy = false;
  }
}

export function startUpdater(
  getMainWindow: () => BrowserWindow | undefined
): void {
  log.info(`AllIn build ${currentBuild() || 'unknown'}`);
  // Left by the update that started this copy, or by one that never got an answer.
  void deleteInstallers();
  setTimeout(() => void check(getMainWindow), FIRST_CHECK_MS);
  setInterval(() => void check(getMainWindow), CHECK_EVERY_MS);
}
