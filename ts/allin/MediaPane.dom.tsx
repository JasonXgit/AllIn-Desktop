// Copyright 2026 Jason (AllIn)
// SPDX-License-Identifier: AGPL-3.0-only

// AllIn: the Media screen, opened from the row pinned above the chat list. Movies, TV Shows and Music search
// Jason's servers (movies/tv/music.jason.ky, through app/allin/MediaApi.main.ts); a result shows its synopsis and
// either that we have it, or buttons to put it on the request list (with the server's default settings) or to
// add it and start looking for it right away. Books searches LibGen through Shelfmark (books2.jason.ky, English EPUBs
// unless changed) and the person picks the file. "Requests" lists what this person asked for, whether we got it yet,
// and downloads the files. Media only opens for the Google accounts the server allows.

import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import classNames from 'classnames';
import { itemStorage } from '../textsecure/Storage.dom.ts';
import type {
  BookRelease,
  BookStatus,
  MediaItem,
  MediaSection,
  MediaStatus,
  RequestEntry,
  RequestFile,
} from './types.std.ts';

const BOOK_FORMATS: ReadonlyArray<string> = ['epub', 'mobi', 'azw3', 'pdf'];
const BOOK_LANGUAGES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'any', label: 'Any language' },
];

const REQUEST_BADGE: Readonly<Record<RequestEntry['state'], string>> = {
  got: 'Got it',
  some: 'Some of it',
  getting: 'Still getting',
  failed: 'Problem',
};

const KIND_LABEL: Readonly<Record<RequestEntry['kind'], string>> = {
  movies: 'Movie',
  tv: 'TV show',
  music: 'Music',
  books: 'Book',
};

function bookLine(book: BookRelease): string {
  return [book.format.toUpperCase(), book.size, book.language.toUpperCase()]
    .filter(Boolean)
    .join(' · ');
}

type Tab = MediaSection | 'books';

/** This account's phone number: the request is tagged with it so Jarvis can say when it's in the library. */
function requester(): string | undefined {
  try {
    return itemStorage.user.getOptionalNumber();
  } catch {
    return undefined;
  }
}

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

  const [bookTerm, setBookTerm] = useState('');
  const [bookFormat, setBookFormat] = useState('epub');
  const [bookLanguage, setBookLanguage] = useState('en');
  const [bookResults, setBookResults] = useState<ReadonlyArray<BookRelease> | undefined>();
  const [bookSearchedFor, setBookSearchedFor] = useState('');
  const [selectedBook, setSelectedBook] = useState<BookRelease | undefined>();
  const [bookState, setBookState] = useState<BookStatus | undefined>();
  /** The book asked for or tracked just now; the message comes once, so there is nothing to stop. */
  const [askedBookId, setAskedBookId] = useState<string | undefined>();
  const bookAsked = selectedBook !== undefined && askedBookId === selectedBook.sourceId;
  /** Whether this person tracks the open item; undefined while unknown. */
  const [tracked, setTracked] = useState<boolean | undefined>();

  const [showRequests, setShowRequests] = useState(false);
  const [requests, setRequests] = useState<ReadonlyArray<RequestEntry> | undefined>();
  const [openRequest, setOpenRequest] = useState<RequestEntry | undefined>();
  const [files, setFiles] = useState<ReadonlyArray<RequestFile> | undefined>();
  const openRequestKey = useRef<string | undefined>(undefined);

  useEffect(() => {
    api()
      .mediaStatus()
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    input.current?.focus();
  }, [tab, selected]);

  // Looked up again when another item opens, or when the open one lands on the list.
  const selectedKey = selected?.key;
  const selectedId = selected?.libraryId;
  useEffect(() => {
    let live = true;
    setTracked(undefined);
    if (selected && selectedId) {
      api()
        .mediaTracked(selected, requester())
        .then(on => {
          if (live) {
            setTracked(on);
          }
        })
        .catch(() => {
          // Tracking something twice does no harm, so the button stays usable.
          if (live) {
            setTracked(false);
            setError('Couldn’t check whether you already track this.');
          }
        });
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey, selectedId]);

  useEffect(() => {
    let live = true;
    setBookState(undefined);
    if (selectedBook) {
      api()
        .booksState(selectedBook)
        .then(state => {
          if (live) {
            setBookState(state);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [selectedBook]);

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
    // The answer can come after going back or opening another one.
    setSelected(prev => (prev?.key === item.key ? item : prev));
    setSections(prev => ({
      ...prev,
      [item.section]: {
        ...prev[item.section],
        results: prev[item.section].results?.map(r =>
          r.key === item.key ? item : r
        ),
      },
    }));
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

  const signedIn = section
    ? Boolean(status?.allowed && status.signedIn[section])
    : false;
  const booksSignedIn = Boolean(
    status?.allowed && Object.values(status.signedIn).some(Boolean)
  );

  const searchBooks = async () => {
    if (!bookTerm.trim() || busy) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      setBookResults(await api().booksSearch(bookTerm, bookFormat, bookLanguage));
      setBookSearchedFor(bookTerm.trim());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const requestBook = async (book: BookRelease) => {
    setBusy(true);
    setError(undefined);
    try {
      setError(await api().booksRequest(book, requester()));
      setAskedBookId(book.sourceId);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const loadRequests = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setRequests(await api().mediaRequests(requester()));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const openRequestEntry = async (entry: RequestEntry) => {
    openRequestKey.current = entry.key;
    setOpenRequest(entry);
    setFiles(undefined);
    setError(undefined);
    let found: ReadonlyArray<RequestFile> = [];
    let problem: string | undefined;
    try {
      found = await api().mediaFiles(entry);
    } catch (e) {
      problem = message(e);
    }
    // Another one may have been opened meanwhile.
    if (openRequestKey.current === entry.key) {
      setFiles(found);
      if (problem) {
        setError(problem);
      }
    }
  };

  const download = async (file: RequestFile) => {
    setError(undefined);
    try {
      const target = await api().mediaDownload(file);
      setError(`Downloading to ${target}. The folder opens when it's done.`);
    } catch (e) {
      setError(message(e));
    }
  };

  if (status?.denied) {
    return (
      <div className="AllInTab">
        <div className="AllInMedia">
          <div className="AllInMedia__top">
            <h2>Media</h2>
          </div>
          <div className="AllInMedia__body">
            <div className="AllInMedia__note">{status.denied}</div>
          </div>
        </div>
      </div>
    );
  }

  if (showRequests) {
    return (
      <div className="AllInTab">
        <div className="AllInMedia">
          <div className="AllInMedia__top">
            <div className="AllInMedia__heading">
              <h2>{openRequest ? openRequest.title : 'My requests'}</h2>
              <button
                type="button"
                className="AllInMedia__secondary"
                disabled={busy}
                onClick={() => {
                  setError(undefined);
                  if (openRequest) {
                    openRequestKey.current = undefined;
                    setOpenRequest(undefined);
                    setFiles(undefined);
                  } else {
                    setShowRequests(false);
                  }
                }}
              >
                {openRequest ? '‹ All requests' : '‹ Back to Media'}
              </button>
            </div>
          </div>
          <div className="AllInMedia__body">
            {error && <div className="AllInTab__status">{error}</div>}
            {!openRequest && (
              <>
                <div className="AllInMedia__requestsIntro">
                  Movies, shows and music you asked for or track in Ohana
                  Messenger, and books asked for on this computer.
                  <button
                    type="button"
                    className="AllInSettings__link"
                    disabled={busy}
                    onClick={() => void loadRequests()}
                  >
                    {busy ? 'Loading…' : 'Refresh'}
                  </button>
                </div>
                {requests?.length === 0 && (
                  <div className="AllInMedia__note">
                    Nothing requested or tracked yet. Search in Movies, TV Shows, Music or
                    Books and ask for something.
                  </div>
                )}
                {requests?.map(entry => (
                  <button
                    key={entry.key}
                    type="button"
                    className="AllInMedia__result"
                    onClick={() => void openRequestEntry(entry)}
                  >
                    <div className="AllInMedia__resultText">
                      <div className="AllInMedia__title">
                        {entry.title}
                        {entry.year ? ` (${entry.year})` : ''}
                      </div>
                      <div className="AllInMedia__subtitle">
                        {KIND_LABEL[entry.kind]} · {entry.statusText}
                      </div>
                    </div>
                    <span
                      className={`AllInMedia__badge AllInMedia__badge--req-${entry.state}`}
                    >
                      {REQUEST_BADGE[entry.state]}
                    </span>
                  </button>
                ))}
              </>
            )}
            {openRequest && (
              <>
                <div className="AllInMedia__subtitle">
                  {KIND_LABEL[openRequest.kind]} · {openRequest.statusText}
                </div>
                {files === undefined && (
                  <div className="AllInMedia__note">Loading…</div>
                )}
                {files?.length === 0 && (
                  <div className="AllInMedia__note">
                    {openRequest.state === 'got'
                      ? 'No files to download.'
                      : 'Nothing to download yet. Check back once it’s in.'}
                  </div>
                )}
                {files?.map(file => (
                  <div key={file.url} className="AllInMedia__file">
                    <div className="AllInMedia__resultText">
                      <div className="AllInMedia__title">
                        {file.name.slice(file.name.lastIndexOf('/') + 1)}
                      </div>
                      {file.size && (
                        <div className="AllInMedia__subtitle">{file.size}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="AllInTab__button"
                      onClick={() => void download(file)}
                    >
                      Download
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="AllInTab">
      <div className="AllInMedia">
        <div className="AllInMedia__top">
          <div className="AllInMedia__heading">
            <h2>Media</h2>
            {(booksSignedIn || signedIn) && (
              <button
                type="button"
                className="AllInMedia__secondary"
                onClick={() => {
                  setShowRequests(true);
                  setOpenRequest(undefined);
                  setError(undefined);
                  void loadRequests();
                }}
              >
                Requests
              </button>
            )}
          </div>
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
                  setSelectedBook(undefined);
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
          {tab === 'books' && booksSignedIn && !selectedBook && (
            <form
              className="AllInMedia__search"
              onSubmit={e => {
                e.preventDefault();
                void searchBooks();
              }}
            >
              <input
                ref={input}
                type="search"
                value={bookTerm}
                placeholder="Search for a book or author"
                onChange={e => setBookTerm(e.target.value)}
              />
              <select
                className="AllInMedia__select"
                value={bookFormat}
                aria-label="Format"
                onChange={e => setBookFormat(e.target.value)}
              >
                {BOOK_FORMATS.map(f => (
                  <option key={f} value={f}>
                    {f.toUpperCase()}
                  </option>
                ))}
              </select>
              <select
                className="AllInMedia__select"
                value={bookLanguage}
                aria-label="Language"
                onChange={e => setBookLanguage(e.target.value)}
              >
                {BOOK_LANGUAGES.map(l => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="AllInTab__button"
                disabled={busy || !bookTerm.trim()}
              >
                {busy ? 'Searching…' : 'Search'}
              </button>
            </form>
          )}
        </div>

        <div className="AllInMedia__body">
          {tab === 'books' && booksSignedIn && !selectedBook && (
            <>
              <div className="AllInMedia__requestsIntro">
                Searching LibGen through books2.jason.ky
              </div>
              {bookResults?.length === 0 && (
                <div className="AllInMedia__note">
                  Nothing found for “{bookSearchedFor}”. Try another format or
                  language.
                </div>
              )}
              {bookResults?.map(book => (
                <button
                  key={book.sourceId}
                  type="button"
                  className="AllInMedia__result"
                  onClick={() => {
                    setSelectedBook(book);
                    setError(undefined);
                  }}
                >
                  <div className="AllInMedia__resultText">
                    <div className="AllInMedia__title">{book.title}</div>
                    <div className="AllInMedia__subtitle">
                      {book.author ? `${book.author} · ` : ''}
                      {bookLine(book)}
                    </div>
                  </div>
                </button>
              ))}
            </>
          )}

          {tab === 'books' && booksSignedIn && selectedBook && (
            <>
              <button
                type="button"
                className="AllInMedia__back"
                onClick={() => {
                  setSelectedBook(undefined);
                  setError(undefined);
                }}
              >
                ‹ Back to results
              </button>
              <div className="AllInMedia__detailText">
                <h2>{selectedBook.title}</h2>
                {selectedBook.author && (
                  <div className="AllInMedia__subtitle">{selectedBook.author}</div>
                )}
                <div className="AllInMedia__subtitle">{bookLine(selectedBook)}</div>
                {bookLabel(bookState) && (
                  <div
                    className={classNames('AllInMedia__state', {
                      'AllInMedia__state--have': bookState?.state === 'complete',
                    })}
                  >
                    {bookLabel(bookState)}
                  </div>
                )}
                <div className="AllInMedia__actions">
                  <button
                    type="button"
                    className="AllInTab__button"
                    disabled={busy || bookAsked}
                    onClick={() => void requestBook(selectedBook)}
                  >
                    {bookAsked ? '✓ Done' : bookButton(bookState)}
                  </button>
                </div>
                <p>
                  It goes into the family book library, and shows up under
                  Requests, where you can download it. Jarvis sends you a
                  Signal message when it’s there.
                </p>
              </div>
            </>
          )}

          {((section && status && !signedIn) ||
            (tab === 'books' && status && !booksSignedIn)) && (
            <div className="AllInMedia__note">
              <p>
                Sign in with the Google account you use for{' '}
                {section ? SITES[section] : 'books2.jason.ky'}.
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
            </div>
          )}

          {error && <div className="AllInTab__status">{error}</div>}

          {section && signedIn && selected && (
            <Detail
              item={selected}
              busy={busy}
              tracked={tracked}
              onTrack={on =>
                act(
                  async () => {
                    setTracked(await api().mediaTrack(selected, on, requester()));
                  },
                  on
                    ? 'Tracking it. Jarvis sends you a Signal message when it’s updated.'
                    : 'You no longer track it.'
                )
              }
              onBack={() => {
                setSelected(undefined);
                setError(undefined);
              }}
              onAdd={searchNow =>
                act(
                  () => api().mediaAdd(selected, searchNow, requester()),
                  searchNow
                    ? 'Added to the request list. Searching for it now.'
                    : 'Added to the request list.'
                )
              }
              onSearchNow={() =>
                act(async () => {
                  await api().mediaSearchNow(selected, requester());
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

/** What Shelfmark says about a book somebody already asked for. */
function bookLabel(status: BookStatus | undefined): string | undefined {
  switch (status?.state) {
    case undefined:
    case 'error':
    case 'cancelled':
      return undefined;
    case 'complete':
      return '✓ We have it';
    default:
      return 'Already asked for, on its way';
  }
}

function bookButton(status: BookStatus | undefined): string {
  if (status?.state === 'complete') {
    return 'Add to my requests';
  }
  return bookLabel(status) ? 'Track' : 'Get this one';
}

/** What tracking brings for this kind of item. */
const TRACK_NOTE: Readonly<Record<MediaItem['type'], string>> = {
  movie: 'Track: a Signal message when it arrives or a better copy replaces it.',
  series: 'Track: a Signal message each time new episodes arrive.',
  artist: 'Track: a Signal message each time new music by this artist arrives.',
  album: 'Track: a Signal message each time new music by this artist arrives.',
};

function Detail({
  item,
  busy,
  tracked,
  onTrack,
  onBack,
  onAdd,
  onSearchNow,
}: {
  item: MediaItem;
  busy: boolean;
  tracked: boolean | undefined;
  onTrack: (on: boolean) => void;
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
            {item.libraryId && item.state !== 'none' && (
              <button
                type="button"
                className="AllInMedia__secondary"
                disabled={busy || tracked === undefined}
                onClick={() => onTrack(!tracked)}
              >
                {tracked ? '✓ Tracking (stop)' : 'Track'}
              </button>
            )}
          </div>
          {item.libraryId && item.state !== 'none' && (
            <div className="AllInMedia__subtitle">{TRACK_NOTE[item.type]}</div>
          )}

          <p>{item.overview || 'No synopsis available.'}</p>
        </div>
      </div>
    </>
  );
}
