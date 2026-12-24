// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: what the chat list needs from AllIn's extras: recent Google Voice threads (mixed in with Signal chats),
// the Fantasy Football summary (pinned above them), and which AllIn item is open in the conversation pane.
// Kept in memory only and refreshed while the app runs.

import { useSyncExternalStore } from 'react';
import type {
  EspnLeague,
  GoogleVoiceThreadSummary,
} from './types.std.ts';
import { NavTab } from '../types/Nav.std.ts';
import {
  setPhoneTextsOpenHandler,
  startPhoneTexts,
} from './phoneTexts.dom.ts';

export type AllInPane =
  | { kind: 'googleVoice'; threadId: string }
  | { kind: 'newGoogleVoice' }
  | { kind: 'phoneText'; conversationId: string }
  | { kind: 'newPhoneText' }
  | { kind: 'fantasy' }
  | { kind: 'media' }
  | { kind: 'settings' };

/** A Google Voice text being sent (kept here, not in the pane, so it survives switching conversations). */
export type OutboxItem = Readonly<{
  localId: string;
  transactionId: number;
  threadId: string;
  recipients: ReadonlyArray<string>;
  text: string;
  photoUrl: string | undefined;
  jpeg: Uint8Array<ArrayBuffer> | undefined;
  timestamp: number;
  status: 'sending' | 'sent' | 'failed';
  serverId: string | undefined;
}>;

export type AllInState = Readonly<{
  gvSignedIn: boolean;
  gvThreads: ReadonlyArray<GoogleVoiceThreadSummary>;
  /** Signal contact names by phone number, for Google Voice threads. */
  gvNames: Readonly<Record<string, string>>;
  fantasySignedIn: boolean;
  fantasyLeague: EspnLeague | undefined;
  /** The Media row is switched on, the account is allowed, and at least one media server has a key. */
  mediaShown: boolean;
  openPane: AllInPane | undefined;
  gvOutbox: ReadonlyArray<OutboxItem>;
}>;

const GV_REFRESH_MS = 15_000;
/**
 * The main process watches Google Voice itself (app/allin/GoogleVoice.main.ts) and sends 'gvChanged' when a text
 * arrives or is read, so the timer only downloads the list again after this long, or after a failed attempt.
 */
const GV_LIST_MAX_AGE_MS = 5 * 60_000;
const FANTASY_REFRESH_MS = 60_000;
export const FANTASY_LEAGUE_KEY = 'allin.fantasy.league';

let state: AllInState = {
  gvSignedIn: false,
  gvThreads: [],
  gvNames: {},
  fantasySignedIn: false,
  fantasyLeague: undefined,
  mediaShown: false,
  openPane: undefined,
  gvOutbox: [],
};
const listeners = new Set<() => void>();
let started = false;
let gvListAt: number | undefined;
let gvRefreshStarted = 0;
let gvRefreshApplied = 0;

function setState(changes: Partial<AllInState>): void {
  state = { ...state, ...changes };
  listeners.forEach(listener => listener());
}

export function getAllInState(): AllInState {
  return state;
}

export function subscribeAllIn(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAllInState(): AllInState {
  return useSyncExternalStore(subscribeAllIn, getAllInState);
}

/** Opens an AllIn item in the conversation pane, closing any open Signal conversation. */
export function openAllInPane(pane: AllInPane | undefined): void {
  if (pane) {
    window.reduxActions.conversations.showConversation({
      conversationId: undefined,
    });
  }
  setState({ openPane: pane });
  void window.AllIn.api.gvSetOpenThread(
    pane?.kind === 'googleVoice' ? pane.threadId : undefined
  );
}

/** Signal knows names for the phone numbers of the user's Signal contacts (synced from their phone). */
export function signalNames(
  numbers: ReadonlyArray<string>
): Record<string, string> {
  const wanted = new Set(numbers);
  const names: Record<string, string> = {};
  for (const conversation of window.ConversationController.getAll()) {
    const e164 = conversation.get('e164');
    if (!e164 || !wanted.has(e164)) {
      continue;
    }
    if (
      conversation.get('name') ||
      conversation.get('systemGivenName') ||
      conversation.get('profileName')
    ) {
      names[e164] = conversation.getTitle();
    }
  }
  return names;
}

export function formatNumber(number: string): string {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(number);
  return match ? `(${match[1]}) ${match[2]}-${match[3]}` : number;
}

export function threadName(
  summary: Pick<GoogleVoiceThreadSummary, 'googleNames' | 'phoneNumbers'> & {
    source?: 'phone';
  },
  names: Readonly<Record<string, string>> = state.gvNames
): string {
  if (summary.source === 'phone') {
    return summary.googleNames[0] || 'Text message';
  }
  return (
    summary.phoneNumbers
      .map(
        (number, i) =>
          names[number] || summary.googleNames[i] || formatNumber(number)
      )
      .filter(Boolean)
      .join(', ') || 'Google Voice'
  );
}

function sameNames(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>
): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(key => a[key] === b[key])
  );
}

/**
 * Loads the Google Voice list. With [onlyIfOld] a recent list is kept, and only the sign-in state and the contact
 * names, which cost no download, are brought up to date.
 */
export async function refreshGoogleVoice({
  onlyIfOld = false,
}: { onlyIfOld?: boolean } = {}): Promise<void> {
  gvRefreshStarted += 1;
  const refresh = gvRefreshStarted;
  try {
    const status = await window.AllIn.api.gvStatus();
    if (!status.signedIn || !status.enabled) {
      gvRefreshApplied = Math.max(gvRefreshApplied, refresh);
      gvListAt = undefined;
      if (state.gvSignedIn || state.gvThreads.length > 0) {
        setState({ gvSignedIn: false, gvThreads: [] });
      }
      if (state.openPane?.kind === 'googleVoice') {
        openAllInPane(undefined);
      }
      return;
    }
    if (
      onlyIfOld &&
      gvListAt != null &&
      Date.now() - gvListAt < GV_LIST_MAX_AGE_MS
    ) {
      const current = signalNames(state.gvThreads.flatMap(t => t.phoneNumbers));
      if (!sameNames(current, state.gvNames)) {
        void window.AllIn.api.gvSetNames(current);
        setState({ gvNames: current });
      }
      return;
    }
    const threads = await window.AllIn.api.gvListThreads();
    if (refresh < gvRefreshApplied) {
      // A refresh that started later has already shown a newer list.
      return;
    }
    gvRefreshApplied = refresh;
    gvListAt = Date.now();
    const names = signalNames(threads.flatMap(t => t.phoneNumbers));
    void window.AllIn.api.gvSetNames(names);
    setState({ gvSignedIn: true, gvThreads: threads, gvNames: names });
  } catch {
    // Keep showing the last list; the next refresh tries again.
    gvListAt = undefined;
  }
}

export async function refreshFantasy(): Promise<void> {
  try {
    const status = await window.AllIn.api.fantasyStatus();
    if (!status.signedIn || !status.enabled) {
      setState({ fantasySignedIn: false, fantasyLeague: undefined });
      if (state.openPane?.kind === 'fantasy') {
        openAllInPane(undefined);
      }
      return;
    }
    const leagues = await window.AllIn.api.fantasyLeagues();
    let savedId: number | undefined;
    try {
      const saved = localStorage.getItem(FANTASY_LEAGUE_KEY);
      savedId = saved ? Number(saved) : undefined;
    } catch {
      savedId = undefined;
    }
    const entry = leagues.find(l => l.leagueId === savedId) ?? leagues[0];
    setState({
      fantasySignedIn: true,
      fantasyLeague: entry
        ? await window.AllIn.api.fantasyLeague(entry)
        : undefined,
    });
  } catch {
    // Keep showing the last score.
  }
}

export async function refreshMedia(): Promise<void> {
  try {
    const status = await window.AllIn.api.mediaStatus();
    const shown =
      status.enabled &&
      status.allowed &&
      Object.values(status.signedIn).some(Boolean);
    setState({ mediaShown: shown });
    if (!shown && state.openPane?.kind === 'media') {
      openAllInPane(undefined);
    }
  } catch {
    // Keep the row as it was.
  }
}

const SEND_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [5_000, 15_000];

function updateOutboxItem(localId: string, changes: Partial<OutboxItem>): void {
  setState({
    gvOutbox: state.gvOutbox.map(item =>
      item.localId === localId ? { ...item, ...changes } : item
    ),
  });
}

async function deliver(item: OutboxItem): Promise<void> {
  for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await window.AllIn.api.gvSend(
        item.threadId,
        item.recipients,
        item.text,
        item.jpeg,
        item.transactionId
      );
      updateOutboxItem(item.localId, {
        status: 'sent',
        serverId: result.messageId,
      });
      void refreshGoogleVoice();
      return;
    } catch {
      if (attempt < SEND_ATTEMPTS) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise(resolve => {
          setTimeout(resolve, RETRY_DELAYS_MS[attempt - 1]);
        });
      }
    }
  }
  updateOutboxItem(item.localId, { status: 'failed' });
}

/** Sends a Google Voice text into [threadId]; it shows at once and retries by itself before showing "Not sent". */
export function sendGoogleVoice(
  threadId: string,
  recipients: ReadonlyArray<string>,
  text: string,
  photo: { jpeg: Uint8Array<ArrayBuffer>; url: string } | undefined
): void {
  const item: OutboxItem = {
    localId: `local-${Date.now()}-${Math.random()}`,
    // Like the web app's: random, and small enough for a JavaScript number.
    transactionId: 1 + Math.floor(Math.random() * (2 ** 47 - 1)),
    threadId,
    recipients,
    text,
    photoUrl: photo?.url,
    jpeg: photo?.jpeg,
    timestamp: Date.now(),
    status: 'sending',
    serverId: undefined,
  };
  setState({ gvOutbox: [...state.gvOutbox, item] });
  void deliver(item);
}

export function retryGoogleVoice(localId: string): void {
  const item = state.gvOutbox.find(i => i.localId === localId);
  if (!item || item.status !== 'failed') {
    return;
  }
  updateOutboxItem(localId, { status: 'sending' });
  void deliver(item);
}

/** Drops sent texts that Google now lists itself. */
export function acknowledgeGoogleVoice(
  threadId: string,
  isOnServer: (item: OutboxItem) => boolean
): void {
  const kept = state.gvOutbox.filter(
    item =>
      !(item.threadId === threadId && item.status === 'sent' && isOnServer(item))
  );
  if (kept.length !== state.gvOutbox.length) {
    setState({ gvOutbox: kept });
  }
}

/** Starts the refresh loops; safe to call more than once. */
export function startAllIn(): void {
  if (started) {
    return;
  }
  started = true;

  void refreshGoogleVoice();
  void refreshFantasy();
  void refreshMedia();
  startPhoneTexts();
  setPhoneTextsOpenHandler(conversationId => {
    window.reduxActions.nav.changeLocation({
      tab: NavTab.Chats,
      details: { conversationId: undefined },
    });
    openAllInPane({ kind: 'phoneText', conversationId });
  });
  setInterval(() => {
    void refreshGoogleVoice({ onlyIfOld: true });
  }, GV_REFRESH_MS);
  // Nobody sees the score while the window is closed to the tray or minimized; it's fetched when it opens again.
  let fantasyAt = Date.now();
  const refreshShownFantasy = () => {
    if (document.hidden || Date.now() - fantasyAt < FANTASY_REFRESH_MS - 1000) {
      return;
    }
    fantasyAt = Date.now();
    void refreshFantasy();
  };
  setInterval(refreshShownFantasy, FANTASY_REFRESH_MS);
  document.addEventListener('visibilitychange', refreshShownFantasy);

  window.AllIn.onEvent(event => {
    if (event.type === 'gvChanged') {
      void refreshGoogleVoice();
    } else if (event.type === 'gvOpenThread') {
      window.reduxActions.nav.changeLocation({
        tab: NavTab.Chats,
        details: { conversationId: undefined },
      });
      openAllInPane({ kind: 'googleVoice', threadId: event.threadId });
    }
  });
}

/** One line for the pinned Fantasy row, e.g. "Week 8 · Tacos 101.4 – 88.2 Bears". */
export function fantasySummary(league: EspnLeague | undefined): string {
  if (!league) {
    return 'Loading…';
  }
  const m = league.myMatchup;
  if (!m) {
    return `${league.name} · Week ${league.week}`;
  }
  const home = m.home.abbrev || m.home.name;
  if (!m.away) {
    return `Week ${league.week} · ${home} ${m.homePoints.toFixed(1)} · Bye`;
  }
  const away = m.away.abbrev || m.away.name;
  return `Week ${league.week} · ${home} ${m.homePoints.toFixed(1)} – ${m.awayPoints.toFixed(1)} ${away}`;
}
