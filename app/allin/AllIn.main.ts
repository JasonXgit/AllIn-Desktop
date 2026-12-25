// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: main-process side of AllIn's extra tabs (Google Voice, Fantasy Football). Registers one ipcMain handler
// per AllInApi method (channel `allin:<name>`) and forwards events to the window on `allin:event`.

import { app, ipcMain, safeStorage, shell } from 'electron';
import type {
  BrowserWindow,
  DownloadItem,
  Event as ElectronEvent,
} from 'electron';
import { createLogger } from '../../ts/logging/log.std.ts';
import type {
  AllInApi,
  AllInEvent,
  BookStatus,
  EspnLeagueEntry,
  MediaSection,
  RequestEntry,
} from '../../ts/allin/types.std.ts';
import {
  GV_PARTITION,
  GV_SIGN_IN_URL,
  downloadAttachment,
  getThread,
  hasGoogleVoiceSession,
  listThreads,
  markRead,
  newTransactionId,
  sendSms,
} from './GoogleVoiceApi.main.ts';
import {
  getLiveStatus,
  requestCheck,
  setKnownNames,
  setOpenThread,
  toSummary,
  toThread,
  updateMonitor,
} from './GoogleVoice.main.ts';
import {
  ESPN_PARTITION,
  ESPN_SIGN_IN_URL,
  hasEspnSession,
  league,
  myLeagues,
} from './EspnApi.main.ts';
import {
  MEDIA_SERVERS,
  add as mediaAdd,
  checkKey as mediaCheckKey,
  details as mediaDetails,
  image as mediaImage,
  isTracked as mediaIsTracked,
  track as mediaSetTracked,
  search as mediaSearch,
  searchNow as mediaSearchNow,
} from './MediaApi.main.ts';
import type { MediaServer } from './MediaApi.main.ts';
import {
  myRequests as mediaMyRequests,
  requestFiles as mediaRequestFiles,
} from './MediaApi.main.ts';
import {
  bookFileName,
  bookFileUrl,
  bookRecord,
  bookState,
  bookStatuses,
  requestBook,
  searchBooks,
} from './BooksApi.main.ts';
import { freePath, isFamilyFile, releasePath, safeFileName } from './downloads.main.ts';
import { sign, warmUp } from './WaaSigner.main.ts';
import { startUpdater } from './Updater.main.ts';
import { getSettings, updateSettings } from './settings.main.ts';
import {
  clearSession,
  getCookie,
  getSession,
  signIn,
} from './WebSession.main.ts';

const log = createLogger('AllIn');

const MEDIA_SECTIONS: ReadonlyArray<MediaSection> = ['movies', 'tv', 'music'];

function isMediaSection(value: unknown): value is MediaSection {
  return MEDIA_SECTIONS.includes(value as MediaSection);
}

/** The saved key for [section], decrypted; undefined when signed out (or it can't be read any more). */
function mediaKey(section: MediaSection): string | undefined {
  const saved = getSettings().mediaKeys[section];
  if (!saved) {
    return undefined;
  }
  try {
    return safeStorage.decryptString(Buffer.from(saved, 'base64'));
  } catch {
    return undefined;
  }
}

function mediaServer(section: MediaSection): MediaServer {
  if (!isMediaSection(section)) {
    throw new Error('Unknown media section');
  }
  const apiKey = mediaKey(section);
  if (!apiKey) {
    throw new Error(`Sign in to ${new URL(MEDIA_SERVERS[section]).host} in Settings first.`);
  }
  return { url: MEDIA_SERVERS[section], apiKey };
}

/** The media sites' Google sign-in (oauth2-proxy at arr.jason.ky) keeps its cookie here. */
const MEDIA_PARTITION = 'persist:allin-media';

function mediaHost(section: MediaSection): string {
  return new URL(MEDIA_SERVERS[section]).host;
}

/**
 * Reads [section]'s API key the way its own web page does: once signed in with Google, the site hands the page its
 * settings (initialize.json in current versions, initialize.js in older ones), which include the key.
 */
async function readMediaKey(section: MediaSection): Promise<string | undefined> {
  const media = getSession(MEDIA_PARTITION);
  for (const file of ['initialize.json', 'initialize.js']) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const response = await media.fetch(`${MEDIA_SERVERS[section]}/${file}`, {
        redirect: 'manual',
        headers: { Accept: 'application/json, text/javascript' },
      });
      if (!response.ok) {
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const text = await response.text();
      const match = /["']?apiKey["']?\s*:\s*["']([A-Za-z0-9]{16,64})["']/.exec(text);
      if (match?.[1]) {
        return match[1];
      }
    } catch (error) {
      log.warn(`Media: couldn't read ${file} from ${mediaHost(section)}`, error);
    }
  }
  return undefined;
}

/**
 * Media is only for the Google accounts the server allows (the "ohana_media" flag in the gate's access.json).
 * 200 = allowed; a redirect (sign-in page) or 401/403 = not.
 */
const MEDIA_ACCESS_URL = 'https://my.jason.ky/app/media-access';
const MEDIA_NOT_ALLOWED = 'Media isn’t turned on for this Google account.';

/** fetch() through the Media sign-in session, which carries the Google sign-in cookie. */
function mediaFetch(url: string, init?: RequestInit): Promise<Response> {
  return getSession(MEDIA_PARTITION).fetch(url, init);
}

type MediaAccess = 'allowed' | 'denied' | 'signin' | 'offline';

/** 200 = allowed, 403 = not; a redirect or 401 = the Google sign-in ran out. */
async function serverMediaAccess(): Promise<MediaAccess> {
  try {
    const response = await mediaFetch(MEDIA_ACCESS_URL, {
      redirect: 'manual',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 200) {
      return 'allowed';
    }
    if (response.status === 403) {
      return 'denied';
    }
    if (response.status === 401 || (response.status >= 300 && response.status < 400)) {
      return 'signin';
    }
    return 'offline';
  } catch (error) {
    log.warn('Media: could not check access', error);
    return 'offline';
  }
}

async function signOutOfMedia(): Promise<void> {
  MEDIA_SECTIONS.forEach(s => saveMediaKey(s, undefined));
  updateSettings({ mediaAllowed: false });
  await clearSession(MEDIA_PARTITION);
}

/**
 * Checks the account with the server. Anything but "allowed" signs out of Media, except that an account allowed
 * before stays allowed while the server can't be reached.
 */
async function checkMediaAccess(): Promise<MediaAccess> {
  const access = await serverMediaAccess();
  if (access === 'allowed') {
    if (!getSettings().mediaAllowed) {
      updateSettings({ mediaAllowed: true });
    }
  } else if (access === 'denied' || access === 'signin') {
    await signOutOfMedia();
  }
  return access === 'offline' && !getSettings().mediaAllowed ? 'signin' : access;
}

function requireMediaAllowed(): void {
  if (!getSettings().mediaAllowed) {
    throw new Error(MEDIA_NOT_ALLOWED);
  }
}

let mediaDownloadStart: Promise<unknown> = Promise.resolve();


function saveMediaKey(section: MediaSection, apiKey: string | undefined): void {
  const keys = { ...getSettings().mediaKeys };
  if (apiKey) {
    keys[section] = safeStorage.encryptString(apiKey).toString('base64');
  } else {
    delete keys[section];
  }
  updateSettings({ mediaKeys: keys });
}

type Handlers = {
  [K in keyof AllInApi]: (
    ...args: Parameters<AllInApi[K]>
  ) => ReturnType<AllInApi[K]>;
} & {
  gvSetNames(names: Record<string, string>): Promise<void>;
};

export function initAllIn({
  getMainWindow,
  showWindow,
}: {
  getMainWindow: () => BrowserWindow | undefined;
  showWindow: () => void;
}): void {
  const send = (event: AllInEvent) => {
    getMainWindow()?.webContents.send('allin:event', event);
  };

  const monitorCallbacks = {
    onChanged: () => send({ type: 'gvChanged' }),
    onNotificationClick: (threadId: string) => {
      showWindow();
      send({ type: 'gvOpenThread', threadId });
    },
  };

  const handlers: Handlers = {
    async gvStatus() {
      return {
        signedIn: await hasGoogleVoiceSession(),
        enabled: getSettings().gvEnabled,
        notifications: getSettings().gvNotifications,
        live: getLiveStatus(),
      };
    },
    async gvSignIn() {
      const ok = await signIn({
        partition: GV_PARTITION,
        startUrl: GV_SIGN_IN_URL,
        title: 'Sign in to Google Voice',
        parent: getMainWindow(),
        isSignedIn: async url =>
          new URL(url).host === 'voice.google.com' &&
          (await getCookie(GV_PARTITION, 'https://voice.google.com', 'SAPISID')) != null,
      });
      await updateMonitor(monitorCallbacks);
      return ok;
    },
    async gvSignOut() {
      await clearSession(GV_PARTITION);
      await updateMonitor(monitorCallbacks);
    },
    async gvSetEnabled(enabled) {
      updateSettings({ gvEnabled: enabled });
      await updateMonitor(monitorCallbacks);
    },
    async gvSetNotifications(enabled) {
      updateSettings({ gvNotifications: enabled });
    },
    async gvListThreads() {
      return (await listThreads())
        .filter(thread => thread.isText)
        .map(toSummary)
        .filter(summary => summary !== undefined)
        .sort((a, b) => b.dateMs - a.dateMs);
    },
    async gvGetThread(threadId) {
      warmUp();
      const thread = await getThread(threadId);
      return thread ? toThread(thread) : undefined;
    },
    async gvMarkRead(threadId) {
      await markRead(threadId);
      requestCheck();
    },
    async gvSend(threadId, recipients, text, jpeg, retryId) {
      const transactionId = Number.isSafeInteger(retryId)
        ? retryId
        : newTransactionId();
      const signature = await sign(threadId, [...recipients], String(transactionId));
      if (!signature) {
        log.warn('Sending without a signature');
      }
      // Without a signature, send anyway with the web app's placeholder: Google may still accept it.
      const response = await sendSms(
        threadId,
        text,
        transactionId,
        signature ?? '!',
        jpeg
      );
      requestCheck();
      return {
        messageId: response.threadItemID || undefined,
        signed: signature != null,
      };
    },
    async gvSendNew(recipients, text, jpeg) {
      const transactionId = newTransactionId();
      const signature = await sign('', [...recipients], String(transactionId));
      const response = await sendSms(
        '',
        text,
        transactionId,
        signature ?? '!',
        jpeg,
        recipients
      );
      requestCheck();
      return { threadId: response.threadID || undefined };
    },
    async gvAttachment(attachmentId) {
      const { bytes, mimeType } = await downloadAttachment(attachmentId);
      return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
    },
    async gvSetOpenThread(threadId) {
      setOpenThread(threadId);
    },
    async gvSetNames(names) {
      setKnownNames(names);
    },
    async fantasyStatus() {
      return {
        signedIn: await hasEspnSession(),
        enabled: getSettings().fantasyEnabled,
      };
    },
    async fantasySetEnabled(enabled) {
      updateSettings({ fantasyEnabled: enabled });
    },
    async fantasySignIn() {
      return signIn({
        partition: ESPN_PARTITION,
        startUrl: ESPN_SIGN_IN_URL,
        title: 'Sign in to ESPN',
        parent: getMainWindow(),
        isSignedIn: async () =>
          (await getCookie(ESPN_PARTITION, 'https://fantasy.espn.com', 'espn_s2')) != null,
      });
    },
    async fantasySignOut() {
      await clearSession(ESPN_PARTITION);
    },
    async fantasyLeagues() {
      return myLeagues();
    },
    async fantasyLeague(entry: EspnLeagueEntry) {
      return league(entry);
    },
    async mediaStatus() {
      const anyKey = MEDIA_SECTIONS.some(section => mediaKey(section) != null);
      const access = anyKey ? await checkMediaAccess() : undefined;
      const denied = access === 'denied' ? MEDIA_NOT_ALLOWED : undefined;
      return {
        enabled: getSettings().mediaEnabled,
        signedIn: {
          movies: mediaKey('movies') != null,
          tv: mediaKey('tv') != null,
          music: mediaKey('music') != null,
        },
        allowed: getSettings().mediaAllowed && access !== 'denied',
        denied,
      };
    },
    async mediaSetEnabled(enabled) {
      updateSettings({ mediaEnabled: enabled });
    },
    async mediaSignIn(section, apiKey) {
      if (!isMediaSection(section)) {
        return 'Unknown media section';
      }
      const key = String(apiKey ?? '').trim();
      if (!/^[A-Za-z0-9]{16,64}$/.test(key)) {
        return 'That doesn’t look like an API key: it should be 32 letters and numbers.';
      }
      const error = await mediaCheckKey(section, {
        url: MEDIA_SERVERS[section],
        apiKey: key,
      });
      if (!error) {
        saveMediaKey(section, key);
      }
      return error;
    },
    async mediaGoogleSignIn() {
      const sections = MEDIA_SECTIONS;
      const failed: Array<string> = [];
      let signedInOnce = false;
      for (const section of sections) {
        // eslint-disable-next-line no-await-in-loop
        let key = await readMediaKey(section);
        if (!key) {
          // Not signed in for this site yet: show Google's page. After the first site, Google remembers the
          // account, so the other sites usually pass straight through.
          // eslint-disable-next-line no-await-in-loop
          const ok = await signIn({
            partition: MEDIA_PARTITION,
            startUrl: `${MEDIA_SERVERS[section]}/`,
            title: signedInOnce
              ? `Signing in to ${mediaHost(section)}…`
              : 'Sign in with Google',
            parent: getMainWindow(),
            isSignedIn: async url => new URL(url).host === mediaHost(section),
          });
          if (!ok) {
            if (!signedInOnce) {
              return 'Sign-in was cancelled.';
            }
            failed.push(mediaHost(section));
            continue;
          }
          signedInOnce = true;
          // eslint-disable-next-line no-await-in-loop
          key = await readMediaKey(section);
        }
        signedInOnce = true;
        const error = key
          ? // eslint-disable-next-line no-await-in-loop
            await mediaCheckKey(section, { url: MEDIA_SERVERS[section], apiKey: key })
          : 'no key';
        if (key && !error) {
          saveMediaKey(section, key);
        } else {
          log.warn(`Media: ${mediaHost(section)} sign-in failed: ${error}`);
          failed.push(mediaHost(section));
        }
      }
      if (failed.length === sections.length) {
        return 'Couldn’t sign in. That Google account may not have access to the family media sites.';
      }
      const access = await checkMediaAccess();
      if (access === 'denied') {
        return MEDIA_NOT_ALLOWED;
      }
      if (access !== 'allowed') {
        return access === 'signin'
          ? 'Sign-in didn’t finish. Try again.'
          : 'Can’t reach my.jason.ky. Check the internet connection.';
      }
      return failed.length
        ? `Signed in, except ${failed.join(' and ')}.`
        : undefined;
    },
    async mediaSignOut(section) {
      if (isMediaSection(section)) {
        saveMediaKey(section, undefined);
      }
      if (MEDIA_SECTIONS.every(s => mediaKey(s) == null)) {
        await clearSession(MEDIA_PARTITION);
      }
    },
    async mediaSignOutAll() {
      await signOutOfMedia();
    },
    async mediaSearch(section, term) {
      return mediaSearch(section, mediaServer(section), String(term));
    },
    async mediaDetails(item) {
      return mediaDetails(mediaServer(item.section), item);
    },
    async mediaAdd(item, search, requester) {
      return mediaAdd(
        mediaServer(item.section),
        item,
        search === true,
        typeof requester === 'string' ? requester : undefined
      );
    },
    async mediaTracked(item, requester) {
      return mediaIsTracked(
        mediaServer(item.section),
        item,
        typeof requester === 'string' ? requester : undefined
      );
    },
    async mediaTrack(item, on, requester) {
      return mediaSetTracked(
        mediaServer(item.section),
        item,
        on,
        typeof requester === 'string' ? requester : undefined
      );
    },
    async mediaSearchNow(item, requester) {
      return mediaSearchNow(
        mediaServer(item.section),
        item,
        typeof requester === 'string' ? requester : undefined
      );
    },
    async mediaImage(url) {
      return mediaImage(String(url));
    },
    async booksSearch(term, format, language) {
      requireMediaAllowed();
      return searchBooks(mediaFetch, String(term), String(format || 'epub'), String(language || 'en'));
    },
    async booksState(release) {
      requireMediaAllowed();
      return bookState(mediaFetch, release.sourceId);
    },
    async booksRequest(release, requester) {
      requireMediaAllowed();
      const before = await bookState(mediaFetch, release.sourceId).catch(() => undefined);
      const have = before?.state === 'complete';
      // Something we have isn't downloaded again; it only goes on this computer's list.
      const { request, already } = have
        ? { request: bookRecord(release), already: true }
        : await requestBook(
            mediaFetch,
            release,
            typeof requester === 'string' ? requester : undefined
          );
      const others = getSettings().bookRequests.filter(b => b.id !== request.id);
      updateSettings({ bookRequests: [request, ...others].slice(0, 200) });
      if (!already) {
        return 'Asked for it. It usually arrives in a few minutes: see Requests.';
      }
      return have
        ? 'It’s already in the library. You can download it under Requests.'
        : 'It’s already on its way. Jarvis sends you a Signal message when it’s there.';
    },
    async mediaRequests(requester) {
      requireMediaAllowed();
      const entries: Array<RequestEntry> = [];
      let failure: unknown;
      const phone = typeof requester === 'string' ? requester : '';
      for (const section of MEDIA_SECTIONS) {
        if (mediaKey(section) == null) {
          continue;
        }
        try {
          // eslint-disable-next-line no-await-in-loop
          entries.push(...(await mediaMyRequests(section, mediaServer(section), phone)));
        } catch (error) {
          failure = error;
        }
      }
      const books = getSettings().bookRequests;
      if (books.length) {
        let statuses: Map<string, BookStatus> | undefined;
        try {
          statuses = await bookStatuses(mediaFetch);
        } catch (error) {
          failure = error;
        }
        for (const book of books) {
          const st = statuses?.get(book.id);
          let state: RequestEntry['state'] = 'getting';
          let text = 'Still getting it';
          if (!statuses) {
            text = 'Can’t check right now';
          } else if (!st || st.state === 'complete') {
            // Shelfmark forgets finished downloads after a while; a forgotten one finished.
            state = 'got';
            text = 'Got it';
          } else if (st.state === 'error') {
            state = 'failed';
            text = `Couldn’t get it${st.message && st.message !== 'Error' ? `: ${st.message}` : ''}`;
          } else if (st.state === 'cancelled') {
            state = 'failed';
            text = 'Cancelled';
          } else if (st.state === 'downloading') {
            text = `Downloading now${st.progress !== undefined ? ` (${st.progress}%)` : ''}`;
          }
          entries.push({
            key: `books:${book.id}`,
            kind: 'books',
            libraryId: undefined,
            title: book.title,
            year: undefined,
            posterUrl: undefined,
            state,
            statusText: book.author ? `${text} · ${book.author}` : text,
            addedAt: new Date(book.requestedAt).toISOString(),
            book,
          });
        }
      }
      if (!entries.length && failure) {
        throw failure;
      }
      return entries.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    },
    async mediaFiles(entry) {
      requireMediaAllowed();
      if (entry.book) {
        return entry.state === 'got'
          ? [
              {
                name: bookFileName(entry.book),
                url: bookFileUrl(entry.book.id),
                size: '',
                fromBooks: true,
              },
            ]
          : [];
      }
      if (entry.kind === 'books' || !isMediaSection(entry.kind) || !entry.libraryId) {
        return [];
      }
      return mediaRequestFiles(entry.kind, mediaServer(entry.kind), entry.libraryId);
    },
    async mediaDownload(file) {
      requireMediaAllowed();
      const url = new URL(String(file?.url));
      if (!isFamilyFile(url.toString())) {
        throw new Error('That file isn’t on the family servers.');
      }
      const media = getSession(MEDIA_PARTITION);
      // One start at a time: 'will-download' doesn't say which request it belongs to.
      const start = mediaDownloadStart.then(() => new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          media.removeListener('will-download', onDownload);
          reject(new Error('The download didn’t start. Sign in again in Settings, or try later.'));
        }, 30_000);
        function onDownload(
          event: ElectronEvent,
          item: DownloadItem
        ): void {
          clearTimeout(timer);
          media.removeListener('will-download', onDownload);
          if (
            !isFamilyFile(item.getURL()) ||
            item.getMimeType() === 'text/html'
          ) {
            // Sent on to the sign-in page: that page would be saved as if it were the file.
            event.preventDefault();
            reject(new Error('Your Media sign-in ran out. Sign in again in Settings.'));
            return;
          }
          const target = freePath(
            app.getPath('downloads'),
            safeFileName(file.fromBooks ? file.name : item.getFilename() || file.name)
          );
          item.setSavePath(target);
          item.once('done', (_e, state) => {
            releasePath(target);
            if (state === 'completed') {
              shell.showItemInFolder(target);
            } else {
              log.warn(`Media: download ${state}`);
            }
          });
          resolve(target);
        }
        media.on('will-download', onDownload);
        media.downloadURL(url.toString());
      }));
      mediaDownloadStart = start.catch(() => undefined);
      return start;
    },
  };

  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle(`allin:${name}`, (_event, ...args: Array<unknown>) =>
      (handler as (...a: Array<unknown>) => Promise<unknown>)(...args)
    );
  }

  updateMonitor(monitorCallbacks).catch(error =>
    log.error('Could not start Google Voice', error)
  );
  startUpdater(getMainWindow);
  log.info('AllIn features ready');
}
