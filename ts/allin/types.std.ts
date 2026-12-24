// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: data shared between the main process (app/allin) and the AllIn tabs in the window (ts/allin).

export type GoogleVoiceStatus = Readonly<{
  signedIn: boolean;
  /** Switched on in settings (the sign-in is kept while off). */
  enabled: boolean;
  notifications: boolean;
  /** Short description of the live connection, e.g. "Live: new texts arrive right away". */
  live: string;
}>;

export type GoogleVoiceThreadSummary = Readonly<{
  threadId: string;
  /** Names from Google Contacts; the window swaps in Signal contact names where it knows the number. */
  googleNames: ReadonlyArray<string>;
  phoneNumbers: ReadonlyArray<string>;
  snippet: string;
  dateMs: number;
  unread: boolean;
  lastMessageOutgoing: boolean;
  /** AllIn: 'phone' for a phone text (SMS/MMS/RCS relayed from AllIn on the phone) rather than Google Voice. */
  source?: 'phone';
  rcs?: boolean;
}>;

export type GoogleVoiceMessage = Readonly<{
  id: string;
  text: string;
  timestamp: number;
  outgoing: boolean;
  attachmentIds: ReadonlyArray<string>;
}>;

export type GoogleVoiceThread = Readonly<{
  threadId: string;
  read: boolean;
  phoneNumbers: ReadonlyArray<string>;
  messages: ReadonlyArray<GoogleVoiceMessage>;
}>;

export type GoogleVoiceSendResult = Readonly<{
  messageId: string | undefined;
  signed: boolean;
}>;

export type EspnLeagueEntry = Readonly<{
  leagueId: number;
  leagueName: string;
  season: number;
  teamId: number;
}>;

export type EspnTeam = Readonly<{
  id: number;
  name: string;
  abbrev: string;
  wins: number;
  losses: number;
  ties: number;
  record: string;
  pointsFor: number;
  playoffSeed: number;
}>;

/** [away] is undefined during a bye week. */
export type EspnMatchup = Readonly<{
  home: EspnTeam;
  homePoints: number;
  away: EspnTeam | undefined;
  awayPoints: number;
}>;

export type EspnLeague = Readonly<{
  entry: EspnLeagueEntry;
  name: string;
  week: number;
  myMatchup: EspnMatchup | undefined;
  otherMatchups: ReadonlyArray<EspnMatchup>;
  standings: ReadonlyArray<EspnTeam>;
}>;

export type FantasyStatus = Readonly<{
  signedIn: boolean;
  /** Switched on in settings (the sign-in is kept while off). */
  enabled: boolean;
}>;

/** The Media tab's sections on Radarr / Sonarr / Lidarr; Books (Shelfmark) is separate. */
export type MediaSection = 'movies' | 'tv' | 'music';

/**
 * have = downloaded; partial = some of it (episodes, tracks); wanted = on the request list but nothing yet;
 * none = not on the request list.
 */
export type MediaState = 'have' | 'partial' | 'wanted' | 'none';

export type MediaItem = Readonly<{
  section: MediaSection;
  type: 'movie' | 'series' | 'artist' | 'album';
  /** Unique within a search, e.g. "movie:603". */
  key: string;
  title: string;
  year: number | undefined;
  /** Short line under the title, e.g. "Album · Radiohead" or "HBO · 5 seasons". */
  subtitle: string;
  overview: string;
  posterUrl: string | undefined;
  /** Set when it's on the server (have, partial or wanted). */
  libraryId: number | undefined;
  state: MediaState;
  /** e.g. "We have 40 of 62 episodes". */
  stateText: string;
  /** The server's own record of it, sent back when adding. */
  raw: unknown;
}>;

export type MediaStatus = Readonly<{
  enabled: boolean;
  /** Which sections have a working key. */
  signedIn: Readonly<Record<MediaSection, boolean>>;
  /** The server allows this Google account to use Media (only a few accounts are). */
  allowed: boolean;
  /** Set when the signed-in account isn't allowed: what to show instead of Media. */
  denied?: string;
}>;

/** One file a book search found (a LibGen record, through Shelfmark). */
export type BookRelease = Readonly<{
  sourceId: string;
  title: string;
  author: string;
  format: string;
  size: string;
  language: string;
  /** Shelfmark's own record, sent back when asking for it. */
  raw: unknown;
}>;

/** A book this computer asked for (kept in allin.json; Shelfmark has no per-person history). */
export type BookRequest = Readonly<{
  id: string;
  title: string;
  author: string;
  format: string;
  requestedAt: number;
}>;

export type BookStatus = Readonly<{
  state: string;
  progress: number | undefined;
  message: string;
}>;

/** One thing this person asked for. */
export type RequestEntry = Readonly<{
  key: string;
  kind: MediaSection | 'books';
  libraryId: number | undefined;
  title: string;
  year: number | undefined;
  posterUrl: string | undefined;
  state: 'got' | 'some' | 'getting' | 'failed';
  statusText: string;
  /** ISO time, for newest first. */
  addedAt: string;
  book: BookRequest | undefined;
}>;

/** A downloadable file; [fromBooks] = served by Shelfmark rather than the file host. */
export type RequestFile = Readonly<{
  name: string;
  url: string;
  size: string;
  fromBooks: boolean;
}>;

/** Every call the window can make to the main process; each is an ipcMain.handle channel named `allin:<name>`. */
export type AllInApi = {
  gvStatus(): Promise<GoogleVoiceStatus>;
  gvSignIn(): Promise<boolean>;
  gvSignOut(): Promise<void>;
  gvSetEnabled(enabled: boolean): Promise<void>;
  gvSetNotifications(enabled: boolean): Promise<void>;
  gvListThreads(): Promise<Array<GoogleVoiceThreadSummary>>;
  gvGetThread(threadId: string): Promise<GoogleVoiceThread | undefined>;
  gvMarkRead(threadId: string): Promise<void>;
  gvSend(
    threadId: string,
    recipients: ReadonlyArray<string>,
    text: string,
    jpeg: Uint8Array | undefined,
    /** The same for every try of one text, so Google can tell a retry from a new text. */
    transactionId: number
  ): Promise<GoogleVoiceSendResult>;
  /** Starts a new conversation with [recipients] (E.164 numbers); returns its thread ID when Google gives one. */
  gvSendNew(
    recipients: ReadonlyArray<string>,
    text: string,
    jpeg: Uint8Array | undefined
  ): Promise<{ threadId: string | undefined }>;
  /** A data: URL for a picture in a message. */
  gvAttachment(attachmentId: string): Promise<string | undefined>;
  gvSetOpenThread(threadId: string | undefined): Promise<void>;
  fantasyStatus(): Promise<FantasyStatus>;
  fantasySignIn(): Promise<boolean>;
  fantasySignOut(): Promise<void>;
  fantasySetEnabled(enabled: boolean): Promise<void>;
  fantasyLeagues(): Promise<Array<EspnLeagueEntry>>;
  fantasyLeague(entry: EspnLeagueEntry): Promise<EspnLeague>;
  mediaStatus(): Promise<MediaStatus>;
  mediaSetEnabled(enabled: boolean): Promise<void>;
  /** Checks the key with the server and saves it if it works; returns an error message otherwise. */
  mediaSignIn(section: MediaSection, apiKey: string): Promise<string | undefined>;
  /**
   * Signs in to all the media sites with Google (one window; the sites share the sign-in) and saves their keys.
   * Returns an error message, or undefined when every site worked.
   */
  mediaGoogleSignIn(): Promise<string | undefined>;
  mediaSignOut(section: MediaSection): Promise<void>;
  mediaSignOutAll(): Promise<void>;
  mediaSearch(section: MediaSection, term: string): Promise<Array<MediaItem>>;
  /** The item with its library state looked up again (episode/track counts). */
  mediaDetails(item: MediaItem): Promise<MediaItem>;
  /** Adds it to the request list with the server's default settings; [search] also starts looking for it now. */
  /** [requester]: this account's phone number, so Jarvis can tell them on Signal when it's in the library. */
  mediaAdd(item: MediaItem, search: boolean, requester?: string): Promise<MediaItem>;
  /** Whether [requester] tracks this item (music: its artist). */
  mediaTracked(item: MediaItem, requester?: string): Promise<boolean>;
  /** Starts or stops tracking: Jarvis sends [requester] a Signal message each time it's updated in the library. */
  mediaTrack(item: MediaItem, on: boolean, requester?: string): Promise<boolean>;
  /** Starts looking for something already on the request list. */
  mediaSearchNow(item: MediaItem, requester?: string): Promise<void>;
  /** A data: URL for a poster (the window can't load pictures from other sites itself). */
  mediaImage(url: string): Promise<string | undefined>;
  /** Books: searches LibGen through Shelfmark ([language] 'any' = every language). */
  booksSearch(term: string, format: string, language: string): Promise<Array<BookRelease>>;
  /** Books: asks Shelfmark for [release] and remembers it on this computer. */
  /** [requester] gets a Signal message when it's there. Resolves with what to tell them. */
  booksRequest(release: BookRelease, requester?: string): Promise<string>;
  /** Shelfmark's state of this file: undefined when nobody asked for it lately. */
  booksState(release: BookRelease): Promise<BookStatus | undefined>;
  /** Everything [requester] (this account's phone number) asked for, plus this computer's books; newest first. */
  mediaRequests(requester?: string): Promise<Array<RequestEntry>>;
  /** The files of a request that are ready to download. */
  mediaFiles(entry: RequestEntry): Promise<Array<RequestFile>>;
  /** Downloads [file] into the Downloads folder; resolves with where it went, or an error message. */
  mediaDownload(file: RequestFile): Promise<string>;
};

/** Events the main process sends to the window: `allin:event` with one of these. */
export type AllInEvent =
  | { type: 'gvChanged' }
  | { type: 'gvOpenThread'; threadId: string };
