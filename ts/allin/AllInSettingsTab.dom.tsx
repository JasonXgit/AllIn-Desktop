// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the "AllIn" nav tab: sign in and out of Google Voice and ESPN, and Google Voice notifications. The
// conversations and the Fantasy Football summary themselves show in the Chats tab.

import { useCallback, useEffect, useState } from 'react';
import type { JSX } from 'react';
import type {
  FantasyStatus,
  GoogleVoiceStatus,
  MediaSection,
  MediaStatus,
} from './types.std.ts';
import {
  refreshFantasy,
  refreshGoogleVoice,
  refreshMedia,
} from './store.dom.ts';

export function AllInSettingsTab(): JSX.Element {
  const [gv, setGv] = useState<GoogleVoiceStatus | undefined>();
  const [espn, setEspn] = useState<FantasyStatus | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setGv(await window.AllIn.api.gvStatus());
    setEspn(await window.AllIn.api.fantasyStatus());
  }, []);

  useEffect(() => {
    void load();
    // The live connection takes a few seconds to come up; keep its status current.
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      await load();
      void refreshGoogleVoice();
      void refreshFantasy();
      setBusy(false);
    }
  };

  return (
    <div className="AllInTab AllInTab--scroll">
      <div className="AllInSettings">
        <h2>Ohana Messenger</h2>
        <p className="AllInSettings__intro">
          Google Voice texts and your Fantasy Football score show in Chats.
          These work through the Google Voice and ESPN websites, so they may
          stop working if those sites change.
        </p>

        <h3>Google Voice</h3>
        {gv && (
          <label className="AllInTab__toggle">
            <input
              type="checkbox"
              checked={gv.enabled}
              disabled={busy}
              onChange={e =>
                run(() => window.AllIn.api.gvSetEnabled(e.target.checked))
              }
            />
            Show Google Voice texts in Chats
          </label>
        )}
        {gv?.signedIn ? (
          <>
            {gv.enabled ? (
              <>
                <label className="AllInTab__toggle">
                  <input
                    type="checkbox"
                    checked={gv.notifications}
                    onChange={e =>
                      run(() =>
                        window.AllIn.api.gvSetNotifications(e.target.checked)
                      )
                    }
                  />
                  Notifications for new texts
                </label>
                <div className="AllInTab__status">{gv.live}</div>
              </>
            ) : (
              <div className="AllInTab__status">
                Turned off. You&apos;re still signed in, so turning it back on
                needs no sign-in.
              </div>
            )}
            <button
              type="button"
              className="AllInSettings__link"
              disabled={busy}
              onClick={() => run(() => window.AllIn.api.gvSignOut())}
            >
              Sign out of Google Voice
            </button>
          </>
        ) : (
          <button
            type="button"
            className="AllInTab__button"
            disabled={busy || !gv}
            onClick={() => run(() => window.AllIn.api.gvSignIn())}
          >
            Sign in to Google Voice
          </button>
        )}

        <h3>Fantasy Football (ESPN)</h3>
        {espn && (
          <label className="AllInTab__toggle">
            <input
              type="checkbox"
              checked={espn.enabled}
              disabled={busy}
              onChange={e =>
                run(() => window.AllIn.api.fantasySetEnabled(e.target.checked))
              }
            />
            Show Fantasy Football in Chats
          </label>
        )}
        {espn?.signedIn ? (
          <button
            type="button"
            className="AllInSettings__link"
            disabled={busy}
            onClick={() => run(() => window.AllIn.api.fantasySignOut())}
          >
            Sign out of ESPN
          </button>
        ) : (
          <>
            <p className="AllInSettings__intro">
              Sign in on ESPN&apos;s page with its own Log In button.
            </p>
            <button
              type="button"
              className="AllInTab__button"
              disabled={busy || !espn}
              onClick={() => run(() => window.AllIn.api.fantasySignIn())}
            >
              Sign in to ESPN
            </button>
          </>
        )}

        <MediaSettings />
      </div>
    </div>
  );
}

const MEDIA_SITES: ReadonlyArray<{
  section: MediaSection;
  label: string;
  site: string;
}> = [
  { section: 'movies', label: 'Movies', site: 'movies.jason.ky' },
  { section: 'tv', label: 'TV Shows', site: 'tv.jason.ky' },
  { section: 'music', label: 'Music', site: 'music.jason.ky' },
];

/** Media: the on/off switch for the row in Chats, and a key "sign-in" for each media server. */
function MediaSettings(): JSX.Element {
  const [status, setStatus] = useState<MediaStatus | undefined>();
  const [keys, setKeys] = useState<Partial<Record<MediaSection, string>>>({});
  const [messages, setMessages] = useState<
    Partial<Record<MediaSection, string>>
  >({});
  const [busy, setBusy] = useState(false);
  const [googleMessage, setGoogleMessage] = useState<string | undefined>();
  const [showKeys, setShowKeys] = useState(false);

  const load = useCallback(async () => {
    setStatus(await window.AllIn.api.mediaStatus());
    void refreshMedia();
  }, []);

  const googleSignIn = async () => {
    setBusy(true);
    setGoogleMessage('Signing in…');
    try {
      setGoogleMessage(await window.AllIn.api.mediaGoogleSignIn());
    } catch {
      setGoogleMessage('Couldn’t sign in. Try again in a minute.');
    } finally {
      await load();
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const signIn = async (section: MediaSection) => {
    setBusy(true);
    setMessages(m => ({ ...m, [section]: 'Checking…' }));
    try {
      const error = await window.AllIn.api.mediaSignIn(
        section,
        keys[section] ?? ''
      );
      setMessages(m => ({ ...m, [section]: error }));
      if (!error) {
        setKeys(k => ({ ...k, [section]: '' }));
      }
    } finally {
      await load();
      setBusy(false);
    }
  };

  const signOut = async (section: MediaSection) => {
    setBusy(true);
    try {
      await window.AllIn.api.mediaSignOut(section);
    } finally {
      await load();
      setBusy(false);
    }
  };

  return (
    <>
      <h3>Media (movies, TV shows, music)</h3>
      {status && (
        <label className="AllInTab__toggle">
          <input
            type="checkbox"
            checked={status.enabled}
            disabled={busy}
            onChange={async e => {
              setBusy(true);
              try {
                await window.AllIn.api.mediaSetEnabled(e.target.checked);
              } finally {
                await load();
                setBusy(false);
              }
            }}
          />
          Show Media in Chats
        </label>
      )}
      {status?.enabled && (
        <>
          {MEDIA_SITES.every(({ section }) => status.signedIn[section]) ? (
            <>
              <div className="AllInTab__status">
                Signed in to Movies, TV Shows and Music.
              </div>
              <button
                type="button"
                className="AllInSettings__link"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await window.AllIn.api.mediaSignOutAll();
                  } finally {
                    setGoogleMessage(undefined);
                    await load();
                    setBusy(false);
                  }
                }}
              >
                Sign out of Media
              </button>
            </>
          ) : (
            <>
              <p className="AllInSettings__intro">
                Sign in with the Google account you use for the family&apos;s
                movie, TV and music sites.
              </p>
              <button
                type="button"
                className="AllInTab__button"
                disabled={busy}
                onClick={() => void googleSignIn()}
              >
                Sign in with Google
              </button>
            </>
          )}
          {googleMessage && (
            <div className="AllInTab__status">{googleMessage}</div>
          )}
          <button
            type="button"
            className="AllInSettings__link"
            onClick={() => setShowKeys(!showKeys)}
          >
            {showKeys ? 'Hide each site' : 'Show each site'}
          </button>
        </>
      )}
      {status?.enabled && showKeys && (
        <>
          <p className="AllInSettings__intro">
            Or sign in to one site with its API key (on the site: Settings ›
            General › API Key). Keys are kept encrypted on this computer.
          </p>
          {MEDIA_SITES.map(({ section, label, site }) => (
            <div key={section}>
              <div className="AllInTab__toggle">
                <strong>{label}</strong>&nbsp;· {site}
              </div>
              {status.signedIn[section] ? (
                <>
                  <div className="AllInTab__status">Signed in</div>
                  <button
                    type="button"
                    className="AllInSettings__link"
                    style={{ marginTop: 4 }}
                    disabled={busy}
                    onClick={() => void signOut(section)}
                  >
                    Sign out of {site}
                  </button>
                </>
              ) : (
                <form
                  className="AllInMedia__keyRow"
                  onSubmit={e => {
                    e.preventDefault();
                    void signIn(section);
                  }}
                >
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder="API key"
                    value={keys[section] ?? ''}
                    onChange={e =>
                      setKeys(k => ({ ...k, [section]: e.target.value }))
                    }
                  />
                  <button
                    type="submit"
                    className="AllInTab__button"
                    disabled={busy || !keys[section]?.trim()}
                  >
                    Sign in
                  </button>
                </form>
              )}
              {messages[section] && !status.signedIn[section] && (
                <div className="AllInTab__status">{messages[section]}</div>
              )}
            </div>
          ))}
        </>
      )}
    </>
  );
}
