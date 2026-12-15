// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the Media screen, opened from the row pinned above the chat list. Movies, TV Shows and Music search
// Jason's servers (movies/tv/music.jason.ky, through app/allin/MediaApi.main.ts); a result shows its synopsis and
// either that we have it, or buttons to put it on the request list (with the server's default settings) or to
// add it and start looking for it right away. Books isn't connected yet.

import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import classNames from 'classnames';
import type {
  MediaItem,
  MediaSection,
  MediaStatus,
} from './types.std.ts';
import { openAllInPane } from './store.dom.ts';

type Tab = MediaSection | 'books';

const TABS: ReadonlyArray<{ tab: Tab; label: string }> = [
  { tab: 'movies', label: 'Movies' },
  { tab: 'tv', label: 'TV Shows' },
  { tab: 'music', label: 'Music' },
  { tab: 'books', label: 'Books' },
];

const SITES: Readonly<Record<MediaSection, string>> = {
  movies: 'movies.jason.ky',
  tv: 'tv.jason.ky',
  music: 'music.jason.ky',
};

const PLACEHOLDER: Readonly<Record<MediaSection, string>> = {
  movies: 'Search for a movie',
  tv: 'Search for a TV show',
  music: 'Search for an artist or album',
};

type SectionState = {
  term: string;
  results: ReadonlyArray<MediaItem> | undefined;
  searchedFor: string;
};

const EMPTY: SectionState = { term: '', results: undefined, searchedFor: '' };

function api() {
  return window.AllIn.api;
}

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  // Errors come through IPC as "Error invoking remote method 'allin:x': Error: <message>".
  return text.replace(/^.*?Error: /, '') || 'Something went wrong.';
}

function usePicture(url: string | undefined): string | undefined {
  const [picture, setPicture] = useState<string | undefined>();
  useEffect(() => {
    let current = true;
    setPicture(undefined);
    if (url) {
      api()
        .mediaImage(url)
        .then(dataUrl => {
          if (current) {
            setPicture(dataUrl);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      current = false;
    };
  }, [url]);
  return picture;
}

function Picture({
  item,
  className,
}: {
  item: MediaItem;
  className: string;
}): JSX.Element {
  const picture = usePicture(item.posterUrl);
  return picture ? (
    <img className={className} src={picture} alt="" />
  ) : (
    <div className={className} />
  );
}

function badge(item: MediaItem): JSX.Element | undefined {
  const label = {
    have: 'We have it',
    partial: 'Some of it',
    wanted: 'Requested',
    none: undefined,
  }[item.state];
  return label ? (
    <span className={`AllInMedia__badge AllInMedia__badge--${item.state}`}>
      {label}
    </span>
  ) : undefined;
}

export function MediaPane(): JSX.Element {
  const [status, setStatus] = useState<MediaStatus | undefined>();
  const [tab, setTab] = useState<Tab>('movies');
  const [sections, setSections] = useState<Record<MediaSection, SectionState>>({
    movies: EMPTY,
    tv: EMPTY,
    music: EMPTY,
  });
  const [selected, setSelected] = useState<MediaItem | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api()
      .mediaStatus()
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    input.current?.focus();
  }, [tab, selected]);

  const section = tab === 'books' ? undefined : tab;
  const current = section ? sections[section] : undefined;

  const update = (s: MediaSection, changes: Partial<SectionState>) =>
    setSections(prev => ({ ...prev, [s]: { ...prev[s], ...changes } }));

  const search = async () => {
    if (!section || !current?.term.trim() || busy) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const results = await api().mediaSearch(section, current.term);
      update(section, { results, searchedFor: current.term.trim() });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  /** Replaces [item] in the open detail and in the results it came from. */
  const replace = (item: MediaItem) => {
    setSelected(item);
    update(item.section, {
      results: sections[item.section].results?.map(r =>
        r.key === item.key ? item : r
      ),
    });
  };

  const open = async (item: MediaItem) => {
    setSelected(item);
    setError(undefined);
    if (item.libraryId) {
      try {
        replace(await api().mediaDetails(item));
      } catch {
        // The search result is good enough.
      }
    }
  };

  const act = async (
    action: () => Promise<MediaItem | void>,
    done: string
  ) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await action();
      if (result) {
        replace(result);
      }
      setError(done);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const signedIn = section ? status?.signedIn[section] : false;

  return (
    <div className="AllInTab">
      <div className="AllInMedia">
        <div className="AllInMedia__top">
          <h2>Media</h2>
          <div className="AllInMedia__sections">
            {TABS.map(t => (
              <button
                key={t.tab}
                type="button"
                className={classNames('AllInMedia__section', {
                  'AllInMedia__section--selected': tab === t.tab,
                })}
                onClick={() => {
                  setTab(t.tab);
                  setSelected(undefined);
                  setError(undefined);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          {section && signedIn && !selected && (
            <form
              className="AllInMedia__search"
              onSubmit={e => {
                e.preventDefault();
                void search();
              }}
            >
              <input
                ref={input}
                type="search"
                value={current?.term ?? ''}
                placeholder={PLACEHOLDER[section]}
                onChange={e => update(section, { term: e.target.value })}
              />
              <button
                type="submit"
                className="AllInTab__button"
                disabled={busy || !current?.term.trim()}
              >
                {busy ? 'Searching…' : 'Search'}
              </button>
            </form>
          )}
        </div>

        <div className="AllInMedia__body">
          {tab === 'books' && (
            <div className="AllInMedia__note">Books are coming soon.</div>
          )}

          {section && status && !signedIn && (
            <div className="AllInMedia__note">
              <p>
                Sign in with the Google account you use for {SITES[section]}.
              </p>
              <button
                type="button"
                className="AllInTab__button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(undefined);
                  try {
                    setError(await api().mediaGoogleSignIn());
                    setStatus(await api().mediaStatus());
                  } catch (e) {
                    setError(message(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Sign in with Google
              </button>
              <button
                type="button"
                className="AllInSettings__link"
                style={{ margin: '12px auto 0' }}
                onClick={() => openAllInPane({ kind: 'settings' })}
              >
                More sign-in options
              </button>
            </div>
          )}

          {error && <div className="AllInTab__status">{error}</div>}

          {section && signedIn && selected && (
            <Detail
              item={selected}
              busy={busy}
              onBack={() => {
                setSelected(undefined);
                setError(undefined);
              }}
              onAdd={searchNow =>
                act(
                  () => api().mediaAdd(selected, searchNow),
                  searchNow
                    ? 'Added to the request list. Searching for it now.'
                    : 'Added to the request list.'
                )
              }
              onSearchNow={() =>
                act(async () => {
                  await api().mediaSearchNow(selected);
                  return api().mediaDetails(selected);
                }, 'Searching for it now. It can take a while to download.')
              }
            />
          )}

          {section && signedIn && !selected && current && (
            <>
              {current.results?.length === 0 && (
                <div className="AllInMedia__note">
                  Nothing found for “{current.searchedFor}”.
                </div>
              )}
              {current.results?.map(item => (
                <button
                  key={item.key}
                  type="button"
                  className="AllInMedia__result"
                  onClick={() => void open(item)}
                >
                  <Picture
                    item={item}
                    className={classNames('AllInMedia__thumb', {
                      'AllInMedia__thumb--square': item.section === 'music',
                    })}
                  />
                  <div className="AllInMedia__resultText">
                    <div className="AllInMedia__title">
                      {item.title}
                      {item.year ? ` (${item.year})` : ''}
                    </div>
                    <div className="AllInMedia__subtitle">{item.subtitle}</div>
                  </div>
                  {badge(item)}
                </button>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Detail({
  item,
  busy,
  onBack,
  onAdd,
  onSearchNow,
}: {
  item: MediaItem;
  busy: boolean;
  onBack: () => void;
  onAdd: (searchNow: boolean) => void;
  onSearchNow: () => void;
}): JSX.Element {
  return (
    <>
      <button type="button" className="AllInMedia__back" onClick={onBack}>
        ‹ Back to results
      </button>
      <div className="AllInMedia__detail">
        <Picture item={item} className="AllInMedia__poster" />
        <div className="AllInMedia__detailText">
          <h2>
            {item.title}
            {item.year ? ` (${item.year})` : ''}
          </h2>
          <div className="AllInMedia__subtitle">{item.subtitle}</div>

          <div
            className={classNames('AllInMedia__state', {
              'AllInMedia__state--have': item.state === 'have',
            })}
          >
            {item.state === 'have' ? '✓ ' : ''}
            {item.stateText}
          </div>

          <div className="AllInMedia__actions">
            {item.state === 'none' && (
              <button
                type="button"
                className="AllInMedia__secondary"
                disabled={busy}
                onClick={() => onAdd(false)}
              >
                Add to request list
              </button>
            )}
            {item.state === 'none' && (
              <button
                type="button"
                className="AllInTab__button"
                disabled={busy}
                onClick={() => onAdd(true)}
              >
                Search now
              </button>
            )}
            {(item.state === 'wanted' || item.state === 'partial') && (
              <button
                type="button"
                className="AllInTab__button"
                disabled={busy}
                onClick={onSearchNow}
              >
                Search now
              </button>
            )}
          </div>

          <p>{item.overview || 'No synopsis available.'}</p>
        </div>
      </div>
    </>
  );
}
