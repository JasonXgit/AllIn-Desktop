// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the Media tab's server side. Searches Jason's Radarr (movies.jason.ky), Sonarr (tv.jason.ky) and Lidarr
// (music.jason.ky), says whether something is already there, and adds it to the request list with the same
// settings the server's own request site (Seerr) uses. Same logic as the Android app's MediaApi.kt.
//
// The sites ask browsers for a Google sign-in, but their /api paths only need the app's own API key (X-Api-Key).
// Cloudflare refuses some user agents (Python's, for one), so requests name the app.
//
// No Electron imports here, so this file can be tried out on its own with Node.

import type {
  MediaItem,
  MediaSection,
  MediaState,
  RequestEntry,
  RequestFile,
} from '../../ts/allin/types.std.ts';

export type MediaServer = Readonly<{ url: string; apiKey: string }>;

export const MEDIA_SERVERS: Readonly<Record<MediaSection, string>> = {
  movies: 'https://movies.jason.ky',
  tv: 'https://tv.jason.ky',
  music: 'https://music.jason.ky',
};

const API_PREFIX: Readonly<Record<MediaSection, string>> = {
  movies: '/api/v3',
  tv: '/api/v3',
  music: '/api/v1',
};

/** The folders the request site adds to; the first folder is used if one of these is gone. */
const PREFERRED_ROOT: Readonly<Record<MediaSection, string>> = {
  movies: '/mnt/Main/Movies',
  tv: '/mnt/VolumeExp/Shows',
  music: '/mnt/Main/Music',
};
const PREFERRED_QUALITY = 'Any';
const PREFERRED_METADATA = 'Standard';

const USER_AGENT = 'OhanaMessenger/1.0';
const MAX_RESULTS = 30;

export class MediaError extends Error {}

type Json = Record<string, unknown>;

function obj(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function arr(value: unknown): Array<unknown> {
  return Array.isArray(value) ? value : [];
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function host(section: MediaSection): string {
  return new URL(MEDIA_SERVERS[section]).host;
}

async function call(
  section: MediaSection,
  server: MediaServer,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown
): Promise<unknown> {
  const url = `${server.url.replace(/\/+$/, '')}${API_PREFIX[section]}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        'X-Api-Key': server.apiKey,
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new MediaError(`Can't reach ${host(section)}. Check the internet connection.`);
  }

  const text = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new MediaError(`${host(section)} refused the key. Sign in again in Settings.`);
  }
  if (response.status >= 300 && response.status < 400) {
    throw new MediaError(`${host(section)} sent a sign-in page instead of an answer.`);
  }
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    // The servers explain refused adds as [{ errorMessage }].
    const messages = arr(json)
      .map(e => str(obj(e)?.errorMessage))
      .filter(Boolean);
    throw new MediaError(
      messages[0] || `${host(section)} answered with an error (${response.status}).`
    );
  }
  return json;
}

/** Checks a key; returns an error message, or undefined when it works. */
export async function checkKey(
  section: MediaSection,
  server: MediaServer
): Promise<string | undefined> {
  try {
    await call(section, server, 'GET', '/system/status');
    return undefined;
  } catch (error) {
    return error instanceof MediaError ? error.message : String(error);
  }
}

function poster(raw: Json, kind: 'poster' | 'cover'): string | undefined {
  const images = arr(raw.images).map(obj).filter(i => i !== undefined);
  const url =
    str(raw.remotePoster) ||
    str(raw.remoteCover) ||
    str(images.find(i => str(i.coverType) === kind)?.remoteUrl) ||
    str(images.find(i => str(i.coverType) === 'poster')?.remoteUrl);
  if (!url.startsWith('http')) {
    return undefined;
  }
  // TMDB serves full-size originals unless asked for a smaller copy.
  return url.replace('image.tmdb.org/t/p/original/', 'image.tmdb.org/t/p/w342/');
}

function yearOf(raw: Json, dateField?: string): number | undefined {
  const year = num(raw.year);
  if (year) {
    return year;
  }
  const date = dateField ? str(raw[dateField]) : '';
  const parsed = Number(date.slice(0, 4));
  return parsed > 1800 ? parsed : undefined;
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

const STATE_TEXT: Readonly<Record<MediaState, string>> = {
  have: 'We have it',
  partial: 'We have some of it',
  wanted: "On the request list, but it hasn't downloaded yet",
  none: "Not on the request list yet",
};

function item(
  section: MediaSection,
  type: MediaItem['type'],
  raw: Json,
  fields: Omit<MediaItem, 'section' | 'type' | 'raw' | 'stateText'> & {
    stateText?: string;
  }
): MediaItem {
  return {
    section,
    type,
    raw,
    ...fields,
    stateText: fields.stateText ?? STATE_TEXT[fields.state],
  };
}

function libraryId(raw: Json): number | undefined {
  const id = num(raw.id);
  return id && id > 0 ? id : undefined;
}

function movieItem(raw: Json): MediaItem {
  const id = libraryId(raw);
  const hasFile = raw.hasFile === true || (num(raw.movieFileId) ?? 0) > 0;
  const runtime = num(raw.runtime) ?? 0;
  const subtitle = [
    runtime > 0 ? `${Math.floor(runtime / 60)}h ${runtime % 60}m` : '',
    str(raw.studio),
  ]
    .filter(Boolean)
    .join(' · ');
  return item('movies', 'movie', raw, {
    key: `movie:${num(raw.tmdbId) ?? str(raw.title)}`,
    title: str(raw.title) || 'Untitled',
    year: yearOf(raw),
    subtitle,
    overview: str(raw.overview),
    posterUrl: poster(raw, 'poster'),
    libraryId: id,
    state: id ? (hasFile ? 'have' : 'wanted') : 'none',
  });
}

function seriesItem(raw: Json): MediaItem {
  const id = libraryId(raw);
  const stats = obj(raw.statistics);
  const seasons =
    num(stats?.seasonCount) ??
    arr(raw.seasons).filter(s => (num(obj(s)?.seasonNumber) ?? 0) > 0).length;
  const files = num(stats?.episodeFileCount) ?? 0;
  const episodes = num(stats?.episodeCount) ?? 0;
  let state: MediaState = 'none';
  let stateText: string | undefined;
  if (id) {
    if (files === 0) {
      state = 'wanted';
    } else if (files >= episodes) {
      state = 'have';
      stateText = `We have all ${plural(files, 'episode')}`;
    } else {
      state = 'partial';
      stateText = `We have ${files.toLocaleString('en-US')} of ${plural(episodes, 'episode')}`;
    }
  }
  return item('tv', 'series', raw, {
    key: `series:${num(raw.tvdbId) ?? str(raw.title)}`,
    title: str(raw.title) || 'Untitled',
    year: yearOf(raw),
    subtitle: [str(raw.network), seasons > 0 ? plural(seasons, 'season') : '']
      .filter(Boolean)
      .join(' · '),
    overview: str(raw.overview),
    posterUrl: poster(raw, 'poster'),
    libraryId: id,
    state,
    stateText,
  });
}

function musicState(
  id: number | undefined,
  raw: Json,
  monitoredMatters: boolean
): { state: MediaState; stateText?: string } {
  if (!id) {
    return { state: 'none' };
  }
  const stats = obj(raw.statistics);
  const files = num(stats?.trackFileCount) ?? 0;
  const tracks = num(stats?.trackCount) ?? 0;
  if (files === 0) {
    // An album of an artist on the server is listed even if nobody asked for it.
    return { state: monitoredMatters && raw.monitored !== true ? 'none' : 'wanted' };
  }
  if (files >= tracks) {
    return { state: 'have', stateText: `We have all ${plural(files, 'track')}` };
  }
  return {
    state: 'partial',
    stateText: `We have ${files.toLocaleString('en-US')} of ${plural(tracks, 'track')}`,
  };
}

function artistItem(raw: Json): MediaItem {
  const id = libraryId(raw);
  return item('music', 'artist', raw, {
    key: `artist:${str(raw.foreignArtistId) || str(raw.artistName)}`,
    title: str(raw.artistName) || 'Unknown artist',
    year: undefined,
    subtitle: ['Artist', str(raw.disambiguation)].filter(Boolean).join(' · '),
    overview: str(raw.overview),
    posterUrl: poster(raw, 'poster'),
    libraryId: id,
    ...musicState(id, raw, false),
  });
}

function albumItem(raw: Json): MediaItem {
  const id = libraryId(raw);
  const artist = obj(raw.artist);
  return item('music', 'album', raw, {
    key: `album:${str(raw.foreignAlbumId) || str(raw.title)}`,
    title: str(raw.title) || 'Untitled',
    year: yearOf(raw, 'releaseDate'),
    subtitle: [str(raw.albumType) || 'Album', str(artist?.artistName)]
      .filter(Boolean)
      .join(' · '),
    overview: str(raw.overview),
    posterUrl: poster(raw, 'cover'),
    libraryId: id,
    ...musicState(id, raw, true),
  });
}

export async function search(
  section: MediaSection,
  server: MediaServer,
  term: string
): Promise<Array<MediaItem>> {
  const q = encodeURIComponent(term.trim());
  if (!q) {
    return [];
  }
  let items: Array<MediaItem>;
  if (section === 'movies') {
    items = arr(await call(section, server, 'GET', `/movie/lookup?term=${q}`))
      .map(obj)
      .filter(o => o !== undefined)
      .map(movieItem);
  } else if (section === 'tv') {
    items = arr(await call(section, server, 'GET', `/series/lookup?term=${q}`))
      .map(obj)
      .filter(o => o !== undefined)
      .map(seriesItem);
  } else {
    items = arr(await call(section, server, 'GET', `/search?term=${q}`))
      .map(obj)
      .map(result => {
        const artist = obj(result?.artist);
        if (artist) {
          return artistItem(artist);
        }
        const album = obj(result?.album);
        return album ? albumItem(album) : undefined;
      })
      .filter(i => i !== undefined);
  }

  const seen = new Set<string>();
  items = items
    .filter(i => !seen.has(i.key) && seen.add(i.key))
    .slice(0, MAX_RESULTS);

  // Search results don't carry episode or track counts: look those up for what's on the server.
  return Promise.all(
    items.map(async i =>
      i.libraryId && i.type !== 'movie' ? details(server, i).catch(() => i) : i
    )
  );
}

/** [item] with its library state read again from the server. */
export async function details(
  server: MediaServer,
  current: MediaItem
): Promise<MediaItem> {
  if (!current.libraryId) {
    return current;
  }
  const { section } = current;
  const path = {
    movie: '/movie/',
    series: '/series/',
    artist: '/artist/',
    album: '/album/',
  }[current.type];
  const raw = obj(await call(section, server, 'GET', `${path}${current.libraryId}`));
  if (!raw) {
    return current;
  }
  // Keep search-result fields the library record lacks (the album's artist, posters).
  const merged = { ...obj(current.raw), ...raw };
  const fresh = {
    movie: movieItem,
    series: seriesItem,
    artist: artistItem,
    album: albumItem,
  }[current.type](merged);
  return {
    ...fresh,
    key: current.key,
    posterUrl: fresh.posterUrl ?? current.posterUrl,
    subtitle: fresh.subtitle || current.subtitle,
  };
}

type Defaults = {
  qualityProfileId: number;
  rootFolderPath: string;
  metadataProfileId?: number;
};

function trimSlash(path: string): string {
  return path.replace(/\/+$/, '');
}

async function defaults(
  section: MediaSection,
  server: MediaServer
): Promise<Defaults> {
  const profiles = arr(await call(section, server, 'GET', '/qualityprofile'))
    .map(obj)
    .filter(o => o !== undefined);
  const roots = arr(await call(section, server, 'GET', '/rootfolder'))
    .map(obj)
    .filter(o => o !== undefined);
  const profile =
    profiles.find(p => str(p.name) === PREFERRED_QUALITY) ?? profiles[0];
  const root =
    roots.find(r => trimSlash(str(r.path)) === PREFERRED_ROOT[section]) ??
    roots[0];
  if (!profile || !root) {
    throw new MediaError(`${host(section)} has no quality profile or folder set up.`);
  }
  const result: Defaults = {
    qualityProfileId: num(profile.id) ?? 1,
    rootFolderPath: str(root.path),
  };
  if (section === 'music') {
    const metadata = arr(await call(section, server, 'GET', '/metadataprofile'))
      .map(obj)
      .filter(o => o !== undefined);
    const chosen =
      metadata.find(p => str(p.name) === PREFERRED_METADATA) ?? metadata[0];
    result.metadataProfileId = num(chosen?.id) ?? 1;
  }
  return result;
}

function withoutId(raw: Json): Json {
  const { id: _id, ...rest } = raw;
  return rest;
}

async function command(
  section: MediaSection,
  server: MediaServer,
  body: Json
): Promise<void> {
  await call(section, server, 'POST', '/command', body);
}

/** Where a tag for [current] goes: movies and shows carry it themselves, music on the artist. */
function tagTarget(
  current: MediaItem,
  raw: Json
): { path: string; idsField: string; id: number } | undefined {
  const [path, idsField, id] = {
    movie: ['/movie', 'movieIds', current.libraryId ?? libraryId(raw)] as const,
    series: ['/series', 'seriesIds', current.libraryId ?? libraryId(raw)] as const,
    artist: ['/artist', 'artistIds', current.libraryId ?? libraryId(raw)] as const,
    album: [
      '/artist',
      'artistIds',
      num(raw.artistId) || libraryId(obj(raw.artist) ?? {}),
    ] as const,
  }[current.type];
  return id ? { path, idsField, id } : undefined;
}

async function findTag(
  section: MediaSection,
  server: MediaServer,
  label: string
): Promise<number | undefined> {
  const tags = arr(await call(section, server, 'GET', '/tag')).map(obj);
  return num(tags.find(t => str(t?.label) === label)?.id);
}

function trackLabel(requester: string | undefined): string {
  const digits = (requester ?? '').replace(/\D/g, '');
  if (digits.length < 8) {
    throw new MediaError('This computer doesn\u2019t know your Signal number, so it can\u2019t track.');
  }
  return `track-${digits}`;
}

/** Whether [requester] tracks [current] (music: its artist). */
export async function isTracked(
  server: MediaServer,
  current: MediaItem,
  requester: string | undefined
): Promise<boolean> {
  const label = trackLabel(requester);
  const target = tagTarget(current, obj(current.raw) ?? {});
  if (!target) {
    return false;
  }
  const tagId = await findTag(current.section, server, label);
  if (!tagId) {
    return false;
  }
  const record = obj(
    await call(current.section, server, 'GET', `${target.path}/${target.id}`)
  );
  return arr(record?.tags).includes(tagId);
}

/**
 * Starts or stops tracking [current] with a "track-<phone digits>" tag: media-notify then sends a Signal message
 * every time something new (episodes, albums, a better copy of a movie) arrives. Unlike the request tag, errors show.
 */
export async function track(
  server: MediaServer,
  current: MediaItem,
  on: boolean,
  requester: string | undefined
): Promise<boolean> {
  const { section } = current;
  const label = trackLabel(requester);
  const target = tagTarget(current, obj(current.raw) ?? {});
  if (!target) {
    throw new MediaError('It isn\u2019t on the request list yet.');
  }
  let tagId = await findTag(section, server, label);
  if (!tagId && on) {
    tagId = num(obj(await call(section, server, 'POST', '/tag', { label }))?.id);
  }
  if (tagId) {
    await call(section, server, 'PUT', `${target.path}/editor`, {
      [target.idsField]: [target.id],
      tags: [tagId],
      applyTags: on ? 'add' : 'remove',
    });
  }
  // Read it back, so the button never claims something the server didn't do.
  const now = await isTracked(server, current, requester);
  if (now !== on) {
    throw new MediaError(`${host(section)} didn\u2019t save it. Try again later.`);
  }
  return now;
}

/**
 * Marks [current] on its server with a "req-<phone digits>" tag for whoever asked for it, so the family's
 * media-notify service (server-mini) can send them a Signal message from Jarvis when it lands in the library.
 * Movies and shows carry the tag themselves; for music it goes on the artist (Lidarr tags only artists).
 * Never fails the request: a tag that can't be set only means no message later.
 */
async function tagRequester(
  server: MediaServer,
  current: MediaItem,
  requester: string | undefined,
  added?: Json
): Promise<void> {
  const digits = (requester ?? '').replace(/\D/g, '');
  if (digits.length < 8) {
    return;
  }
  const { section } = current;
  const raw = { ...(obj(current.raw) ?? {}), ...(added ?? {}) };
  let path: string;
  let idsField: string;
  let id: number | undefined;
  switch (current.type) {
    case 'movie':
      [path, idsField, id] = ['/movie/editor', 'movieIds', current.libraryId ?? libraryId(raw)];
      break;
    case 'series':
      [path, idsField, id] = ['/series/editor', 'seriesIds', current.libraryId ?? libraryId(raw)];
      break;
    case 'artist':
      [path, idsField, id] = ['/artist/editor', 'artistIds', current.libraryId ?? libraryId(raw)];
      break;
    case 'album':
      [path, idsField, id] = [
        '/artist/editor',
        'artistIds',
        num(raw.artistId) || libraryId(obj(raw.artist) ?? {}),
      ];
      break;
    default:
      return;
  }
  if (!id) {
    return;
  }
  try {
    const label = `req-${digits}`;
    const tags = arr(await call(section, server, 'GET', '/tag')).map(obj);
    let tagId = num(tags.find(t => str(t?.label) === label)?.id);
    if (!tagId) {
      tagId = num(obj(await call(section, server, 'POST', '/tag', { label }))?.id);
    }
    if (tagId) {
      await call(section, server, 'PUT', path, {
        [idsField]: [id],
        tags: [tagId],
        applyTags: 'add',
      });
    }
  } catch {
    // Best effort, see above.
  }
}

/** Adds [current] with the default settings; with [searchNow] the server also starts looking for it. */
export async function add(
  server: MediaServer,
  current: MediaItem,
  searchNow: boolean,
  requester?: string
): Promise<MediaItem> {
  const { section } = current;
  const raw = obj(current.raw) ?? {};

  if (current.libraryId) {
    // Already there: only an album of a known artist can be "not requested"; ask for it.
    if (current.type === 'album' && current.state === 'none') {
      await call(section, server, 'PUT', '/album/monitor', {
        albumIds: [current.libraryId],
        monitored: true,
      });
    }
    await tagRequester(server, current, requester);
    if (searchNow) {
      await searchExisting(server, current);
    }
    return details(server, current);
  }

  const d = await defaults(section, server);
  let added: unknown;
  switch (current.type) {
    case 'movie':
      added = await call(section, server, 'POST', '/movie', {
        ...withoutId(raw),
        qualityProfileId: d.qualityProfileId,
        rootFolderPath: d.rootFolderPath,
        monitored: true,
        minimumAvailability: 'released',
        addOptions: { monitor: 'movieOnly', searchForMovie: searchNow },
      });
      break;
    case 'series':
      added = await call(section, server, 'POST', '/series', {
        ...withoutId(raw),
        qualityProfileId: d.qualityProfileId,
        languageProfileId: 1,
        rootFolderPath: d.rootFolderPath,
        seasonFolder: true,
        monitored: true,
        seriesType: 'standard',
        monitorNewItems: 'all',
        addOptions: {
          monitor: 'all',
          searchForMissingEpisodes: searchNow,
          searchForCutoffUnmetEpisodes: false,
        },
      });
      break;
    case 'artist':
      added = await call(section, server, 'POST', '/artist', {
        ...withoutId(raw),
        qualityProfileId: d.qualityProfileId,
        metadataProfileId: d.metadataProfileId,
        rootFolderPath: d.rootFolderPath,
        monitored: true,
        monitorNewItems: 'all',
        addOptions: { monitor: 'all', searchForMissingAlbums: searchNow },
      });
      break;
    case 'album': {
      // Like Lidarr's own "add album": the artist comes along, but only this album is asked for.
      const artist = obj(raw.artist) ?? {};
      added = await call(section, server, 'POST', '/album', {
        ...withoutId(raw),
        monitored: true,
        addOptions: { searchForNewAlbum: searchNow },
        artist: libraryId(artist)
          ? artist
          : {
              ...withoutId(artist),
              qualityProfileId: d.qualityProfileId,
              metadataProfileId: d.metadataProfileId,
              rootFolderPath: d.rootFolderPath,
              monitored: true,
              monitorNewItems: 'none',
              addOptions: { monitor: 'none', searchForMissingAlbums: false },
            },
      });
      break;
    }
    default:
      throw new MediaError('Unknown kind of item');
  }

  const id = libraryId(obj(added) ?? {});
  await tagRequester(server, { ...current, libraryId: id }, requester, obj(added));
  const next: MediaItem = { ...current, libraryId: id, state: 'wanted', stateText: STATE_TEXT.wanted };
  return details(server, next).catch(() => next);
}

async function searchExisting(server: MediaServer, current: MediaItem): Promise<void> {
  const id = current.libraryId;
  switch (current.type) {
    case 'movie':
      return command(current.section, server, { name: 'MoviesSearch', movieIds: [id] });
    case 'series':
      return command(current.section, server, { name: 'SeriesSearch', seriesId: id });
    case 'artist':
      return command(current.section, server, { name: 'ArtistSearch', artistId: id });
    case 'album':
      return command(current.section, server, { name: 'AlbumSearch', albumIds: [id] });
    default:
      throw new MediaError('Unknown kind of item');
  }
}

/** "Search now" for something already on the request list (adds it first if it isn't). */
export async function searchNow(
  server: MediaServer,
  current: MediaItem,
  requester?: string
): Promise<void> {
  if (!current.libraryId || (current.type === 'album' && current.state === 'none')) {
    await add(server, current, true, requester);
    return;
  }
  await tagRequester(server, current, requester);
  await searchExisting(server, current);
}

const imageCache = new Map<string, string>();

/** A poster as a data: URL (kept for the session; posters are small). */
export async function image(url: string): Promise<string | undefined> {
  if (!/^https:\/\//.test(url)) {
    return undefined;
  }
  const cached = imageCache.get(url);
  if (cached) {
    return cached;
  }
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(20_000),
    });
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !type.startsWith('image/')) {
      return undefined;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 3_000_000) {
      return undefined;
    }
    const dataUrl = `data:${type};base64,${bytes.toString('base64')}`;
    if (imageCache.size > 300) {
      imageCache.clear();
    }
    imageCache.set(url, dataUrl);
    return dataUrl;
  } catch {
    return undefined;
  }
}

// ---------- Requests: what this person asked for ----------

/** Movie and episode files are served read-only by the gated file host, at their path on the server. */
export const FILES_URL = 'https://files.jason.ky';

export function fileUrl(serverPath: string): string {
  return (
    FILES_URL +
    serverPath
      .split('/')
      .map(part => (part ? encodeURIComponent(part) : part))
      .join('/')
  );
}

function sizeText(bytes: number): string {
  if (bytes >= 2 ** 30) {
    return `${(bytes / 2 ** 30).toFixed(1)} GB`;
  }
  if (bytes >= 2 ** 20) {
    return `${Math.round(bytes / 2 ** 20)} MB`;
  }
  return `${Math.round(bytes / 1024)} kB`;
}

const REQUEST_PATHS: Readonly<
  Record<MediaSection, { ids: string; path: string; queueId: string; parse: (raw: Json) => MediaItem }>
> = {
  movies: { ids: 'movieIds', path: '/movie/', queueId: 'movieId', parse: movieItem },
  tv: { ids: 'seriesIds', path: '/series/', queueId: 'seriesId', parse: seriesItem },
  music: { ids: 'artistIds', path: '/artist/', queueId: 'artistId', parse: artistItem },
};

/** Download progress (percent) per library id, from the server's download queue. */
async function queueProgress(
  section: MediaSection,
  server: MediaServer
): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  try {
    const queue = obj(await call(section, server, 'GET', '/queue?pageSize=500'));
    const totals = new Map<number, { size: number; left: number }>();
    for (const r of arr(queue?.records).map(obj)) {
      const id = num(r?.[REQUEST_PATHS[section].queueId]);
      if (!id) {
        continue;
      }
      const t = totals.get(id) ?? { size: 0, left: 0 };
      t.size += num(r?.size) ?? 0;
      t.left += num(r?.sizeleft) ?? 0;
      totals.set(id, t);
    }
    for (const [id, t] of totals) {
      result.set(id, t.size > 0 ? Math.floor((100 * (t.size - t.left)) / t.size) : 0);
    }
  } catch {
    // Progress is a nice-to-have.
  }
  return result;
}

/** What [requester] asked for or tracks on this server (tagged "req-" or "track-<their phone digits>"). */
export async function myRequests(
  section: MediaSection,
  server: MediaServer,
  requester: string
): Promise<Array<RequestEntry>> {
  const digits = requester.replace(/\D/g, '');
  if (digits.length < 8) {
    return [];
  }
  const tags = arr(await call(section, server, 'GET', '/tag')).map(obj);
  const paths = REQUEST_PATHS[section];
  const tagged = async (label: string): Promise<Array<number>> => {
    const tagId = num(tags.find(t => str(t?.label) === label)?.id);
    if (!tagId) {
      return [];
    }
    const detail = obj(await call(section, server, 'GET', `/tag/detail/${tagId}`));
    return arr(detail?.[paths.ids]).map(num).filter((n): n is number => n !== undefined);
  };
  const tracked = new Set(await tagged(`track-${digits}`));
  const ids = [...new Set([...(await tagged(`req-${digits}`)), ...tracked])];
  if (!ids.length) {
    return [];
  }
  const progress = await queueProgress(section, server);
  const entries = await Promise.all(
    ids.map(async (id): Promise<RequestEntry | undefined> => {
      let raw: Json | undefined;
      try {
        raw = obj(await call(section, server, 'GET', `${paths.path}${id}`));
      } catch {
        raw = undefined;
      }
      if (!raw) {
        return undefined;
      }
      const item = paths.parse(raw);
      let state: RequestEntry['state'] = 'getting';
      if (item.state === 'have') {
        state = 'got';
      } else if (item.state === 'partial') {
        state = 'some';
      }
      const got = item.stateText.replace('We have', 'Got');
      const downloading = progress.get(id);
      let statusText: string;
      if (downloading !== undefined && state !== 'got') {
        statusText = `Downloading now (${downloading}%)${state === 'some' ? ` · ${got}` : ''}`;
      } else if (state === 'got') {
        statusText = section === 'movies' ? 'Got it' : got;
      } else if (state === 'some') {
        statusText = `${got}, still getting the rest`;
      } else {
        statusText = 'Still getting it (looking for a copy)';
      }
      if (tracked.has(id)) {
        statusText += ' · Tracking';
      }
      return {
        key: `${section}:${id}`,
        kind: section,
        libraryId: id,
        title: item.title,
        year: item.year,
        posterUrl: item.posterUrl,
        state,
        statusText,
        addedAt: str(raw.added),
        book: undefined,
      };
    })
  );
  return entries.filter((e): e is RequestEntry => e !== undefined);
}

/** The files of a request that are on the server, for downloading. */
export async function requestFiles(
  section: MediaSection,
  server: MediaServer,
  libraryId: number
): Promise<Array<RequestFile>> {
  let files: Array<Json>;
  if (section === 'movies') {
    const movieFile = obj(obj(await call(section, server, 'GET', `/movie/${libraryId}`))?.movieFile);
    files = movieFile ? [movieFile] : [];
  } else if (section === 'tv') {
    files = arr(await call(section, server, 'GET', `/episodefile?seriesId=${libraryId}`))
      .map(obj)
      .filter((f): f is Json => f !== undefined)
      .sort((a, b) => str(a.relativePath).localeCompare(str(b.relativePath)));
  } else {
    files = arr(await call(section, server, 'GET', `/trackfile?artistId=${libraryId}`))
      .map(obj)
      .filter((f): f is Json => f !== undefined)
      .sort((a, b) => str(a.path).localeCompare(str(b.path)));
  }
  return files
    .filter(f => str(f.path))
    .map(f => {
      const path = str(f.path);
      const size = num(f.size) ?? 0;
      return {
        name: str(f.relativePath) || path.slice(path.lastIndexOf('/') + 1),
        url: fileUrl(path),
        size: size > 0 ? sizeText(size) : '',
        fromBooks: false,
      };
    });
}
