// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the Books tab's server side. Searches LibGen through Jason's Shelfmark (books2.jason.ky) and asks Shelfmark
// to fetch the chosen file into the family's book library. Shelfmark sits behind the family Google sign-in (the same
// _library_auth cookie as the other media sites, no API key), so every call goes through the Media sign-in's
// Electron session. Shelfmark has no accounts of its own, so this computer keeps its own list of what it asked for.
// Same logic as the Android app's BooksApi.kt.

import type {
  BookRelease,
  BookRequest,
  BookStatus,
} from '../../ts/allin/types.std.ts';
import { MediaError } from './MediaApi.main.ts';

export const BOOKS_URL = 'https://books2.jason.ky';
export const BOOKS_HOST = 'books2.jason.ky';

/** fetch() of the Media sign-in session (carries the Google sign-in cookie). */
export type SessionFetch = (url: string, init?: RequestInit) => Promise<Response>;

type Json = Record<string, unknown>;

function obj(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

async function call(
  fetchFn: SessionFetch,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(`${BOOKS_URL}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      // A LibGen search through Shelfmark usually takes a few seconds, but can take up to a minute.
      signal: AbortSignal.timeout(90_000),
    });
  } catch {
    throw new MediaError(`Can't reach ${BOOKS_HOST}. Check the internet connection.`);
  }
  // The gate answers a missing sign-in or missing access with a redirect to my.jason.ky.
  if (response.status >= 300 && response.status < 400) {
    throw new MediaError(
      `${BOOKS_HOST} needs you to sign in again (or this account has no access to books).`
    );
  }
  const text = await response.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    throw new MediaError(
      str(obj(json)?.error) || `${BOOKS_HOST} answered with an error (${response.status}).`
    );
  }
  return json;
}

/**
 * LibGen lists ISBNs and its own ids after the title ("Title 0593135202; 9780593135204 b f 2653664").
 */
export function cleanTitle(title: string): string {
  const cleaned = title
    .replace(/\s+(?:[0-9Xx-]{10,17}[;,]?\s*)+(?:\s*b\s+[a-z]\s+\d+)?\s*$/, '')
    .replace(/\s+b\s+[a-z]\s+\d+\s*$/, '')
    .trim();
  return cleaned || title.trim();
}

/** Searches LibGen for [term]; [format] and [language] narrow it ('any' = no language filter). */
export async function searchBooks(
  fetchFn: SessionFetch,
  term: string,
  format: string,
  language: string
): Promise<Array<BookRelease>> {
  const query = term.trim();
  if (!query) {
    return [];
  }
  const params = new URLSearchParams({
    source: 'libgen',
    content_type: 'ebook',
    query,
    format,
  });
  if (language !== 'any') {
    params.set('lang', language);
  }
  const result = obj(await call(fetchFn, 'GET', `/api/releases?${params}`));
  const releases = Array.isArray(result?.releases) ? result.releases : [];
  return releases
    .map(obj)
    .filter((r): r is Json => r !== undefined)
    .map(r => {
      const extra = obj(r.extra) ?? {};
      return {
        sourceId: str(r.source_id),
        title: cleanTitle(str(r.title)),
        author: str(extra.author).trim().replace(/,+$/, '').trim(),
        format: str(r.format),
        size: str(r.size),
        language: str(r.language),
        raw: r,
      };
    })
    .filter(
      // LibGen's language filter lets a few others through.
      b =>
        b.sourceId &&
        (language === 'any' || !b.language || b.language === language)
    );
}

/**
 * Asks Shelfmark to fetch [release] into the library. The gate in front of Shelfmark reads X-Ohana-Requester (this
 * account's Signal number) and has Jarvis tell them when the book is there; that also works for a book somebody
 * already asked for ([already]), which Shelfmark itself refuses.
 */
export async function requestBook(
  fetchFn: SessionFetch,
  release: BookRelease,
  requester?: string
): Promise<{ request: BookRequest; already: boolean }> {
  const body: Json = {
    ...(obj(release.raw) ?? {}),
    title: release.title,
    content_type: 'ebook',
  };
  if (release.author) {
    body.author = release.author;
  }
  const digits = (requester ?? '').replace(/\D/g, '');
  let already = false;
  try {
    await call(
      fetchFn,
      'POST',
      '/api/releases/download',
      body,
      digits.length >= 8 ? { 'X-Ohana-Requester': digits } : undefined
    );
  } catch (error) {
    if (!(error instanceof MediaError) || !/already in (the )?(download )?queue/i.test(error.message)) {
      throw error;
    }
    already = true;
  }
  return { already, request: bookRecord(release) };
}

/** Shelfmark's download states by id (queued, resolving, locating, downloading, complete, error, cancelled). */
export async function bookStatuses(
  fetchFn: SessionFetch
): Promise<Map<string, BookStatus>> {
  const status = obj(await call(fetchFn, 'GET', '/api/status')) ?? {};
  const result = new Map<string, BookStatus>();
  for (const [state, group] of Object.entries(status)) {
    for (const [id, task] of Object.entries(obj(group) ?? {})) {
      const t = obj(task) ?? {};
      result.set(id, {
        state,
        progress: typeof t.progress === 'number' ? Math.round(t.progress) : undefined,
        message: str(t.status_message),
      });
    }
  }
  return result;
}

/**
 * Shelfmark's state of one file, also when it finished long ago: the snapshot adds its last 200 downloads, which
 * /api/status forgets after an hour. undefined = nobody asked for it lately.
 */
export async function bookState(
  fetchFn: SessionFetch,
  id: string
): Promise<BookStatus | undefined> {
  const snapshot = obj(await call(fetchFn, 'GET', '/api/activity/snapshot'));
  for (const [state, group] of Object.entries(obj(snapshot?.status) ?? {})) {
    const task = obj(obj(group)?.[id]);
    if (task) {
      return { state, progress: undefined, message: str(task.status_message) };
    }
  }
  return undefined;
}

export function bookRecord(release: BookRelease): BookRequest {
  return {
    id: release.sourceId,
    title: release.title,
    author: release.author,
    format: release.format,
    requestedAt: Date.now(),
  };
}

export function bookFileUrl(id: string): string {
  return `${BOOKS_URL}/api/localdownload?id=${encodeURIComponent(id)}`;
}

export function bookFileName(request: BookRequest): string {
  const name = [request.author, request.title]
    .filter(Boolean)
    .join(' - ')
    .replace(/[\\/:*?"<>|]/g, '')
    .slice(0, 120);
  return `${name || 'book'}.${request.format || 'epub'}`;
}
