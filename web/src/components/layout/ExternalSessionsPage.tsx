import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ExternalOrigin, ExternalSessionListResponse } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { pathForExternal } from '../../util/route.js';
import { lastActive } from '../../util/relTime.js';
import { useDebouncedValue } from '../../util/useDebouncedValue.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { CheckIcon, MenuIcon, SearchIcon } from '../common/icons.js';
import { WindowMaximizeButton } from '../controls/AppearanceControls.js';
import { cwdTail, LeaseNote, ORIGIN_LABEL, ORIGIN_ORDER, OriginPill, OutsideNote } from './externalParts.js';

/** Sessions asked for at a time, and how long typing must pause before a search is sent. */
const PAGE = 50;
const SEARCH_DEBOUNCE_MS = 250;
const SKELETON_ROWS = 6;
/** Kiro's own other sessions (Kiro Crew, files from 2.x) are rarely wanted, so they start hidden. */
const DEFAULT_ORIGINS: readonly ExternalOrigin[] = ['ide', 'terminal', 'desk'];

type Phase = 'loading' | 'ready' | 'error';
type Listing = Pick<ExternalSessionListResponse, 'sessions' | 'total' | 'counts'>;

interface Props {
  navOpen: boolean;
  onToggleNav: () => void;
}

const countText = (n: number | undefined) => (n === undefined ? '' : n > 999 ? '999+' : String(n));

/**
 * Sessions in kiro's store that no chat is bound to: the ones made in a terminal or the Kiro IDE.
 * Local state only. A response that arrives after the filters changed is dropped.
 */
export function ExternalSessionsPage({ navOpen, onToggleNav }: Props) {
  const [query, setQuery] = useState('');
  const q = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const [origins, setOrigins] = useState<ReadonlySet<ExternalOrigin>>(() => new Set(DEFAULT_ORIGINS));
  const [includeEmpty, setIncludeEmpty] = useState(false);
  const [listing, setListing] = useState<Listing | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { scrolled, onScroll } = useFadingScrollbar();

  // Bumped by every request, so only the newest one may write its answer.
  const latest = useRef(0);
  const originList = ORIGIN_ORDER.filter((o) => origins.has(o));
  const originKey = originList.join(',');

  useEffect(() => {
    const mine = ++latest.current;
    setMoreBusy(false);
    setMoreError('');
    if (!originKey) {
      // No source chosen: nothing to ask the server, which would refuse an empty list.
      setListing((l) => ({ sessions: [], total: 0, counts: l?.counts ?? { ide: 0, terminal: 0, desk: 0, other: 0 } }));
      setPhase('ready');
      return;
    }
    setPhase('loading');
    api
      .listExternalSessions({ q, origin: originKey.split(',') as ExternalOrigin[], includeEmpty, limit: PAGE, offset: 0 })
      .then((r) => {
        if (mine !== latest.current) return;
        setListing({ sessions: r.sessions, total: r.total, counts: r.counts });
        setPhase('ready');
      })
      .catch((err: unknown) => {
        if (mine !== latest.current) return;
        setError(err instanceof Error ? err.message : 'Something went wrong.');
        setPhase('error');
      });
  }, [q, originKey, includeEmpty, attempt]);

  const loadMore = useCallback(() => {
    if (!listing || moreBusy) return;
    const mine = ++latest.current;
    setMoreBusy(true);
    setMoreError('');
    api
      .listExternalSessions({ q, origin: originKey.split(',') as ExternalOrigin[], includeEmpty, limit: PAGE, offset: listing.sessions.length })
      .then((r) => {
        if (mine !== latest.current) return;
        setListing((l) => {
          if (!l) return l;
          // The store can change between pages, so a session listed twice is kept once.
          const seen = new Set(l.sessions.map((s) => s.sessionId));
          return { sessions: [...l.sessions, ...r.sessions.filter((s) => !seen.has(s.sessionId))], total: r.total, counts: r.counts };
        });
        setMoreBusy(false);
      })
      .catch((err: unknown) => {
        if (mine !== latest.current) return;
        setMoreError(err instanceof Error ? err.message : 'Something went wrong.');
        setMoreBusy(false);
      });
  }, [listing, moreBusy, q, originKey, includeEmpty]);

  const toggleOrigin = (o: ExternalOrigin) =>
    setOrigins((cur) => {
      const next = new Set(cur);
      if (next.has(o)) next.delete(o);
      else next.add(o);
      return next;
    });

  const sessions = listing?.sessions ?? [];
  const total = listing?.total ?? 0;
  const remaining = Math.max(0, total - sessions.length);
  // Rows already on screen stay while a new answer is awaited; only an empty page shows placeholders.
  const firstLoad = phase === 'loading' && sessions.length === 0;
  const empty = phase === 'ready' && sessions.length === 0;

  const totalText =
    phase !== 'ready' || !listing
      ? ''
      : remaining > 0
        ? `Showing ${sessions.length} of ${total} sessions`
        : `${total} ${total === 1 ? 'session' : 'sessions'}`;

  return (
    <main className="chatpane chats-page ext-page">
      <div className="chats-scroll fade-scroll" onScroll={onScroll}>
        <header className={`chats-head${scrolled ? ' is-scrolled' : ''}`}>
          <div className="chats-head-row">
            <button
              className="navbtn"
              onClick={onToggleNav}
              aria-label={navOpen ? 'Hide sessions' : 'Show sessions'}
              aria-expanded={navOpen}
            >
              <MenuIcon size={20} />
            </button>
            <h1 className="chats-heading">External sessions</h1>
            <WindowMaximizeButton />
          </div>
        </header>

        <div className="chats-body ext-body">
          <p className="ext-sub">Sessions started in the terminal or the Kiro IDE</p>

          <div className="ext-filters">
            <label className="chats-search ext-search">
              <SearchIcon size={15} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                placeholder="Search by title or folder"
                aria-label="Search external sessions"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <div className="ext-chips" role="group" aria-label="Show sessions from">
              {ORIGIN_ORDER.map((o) => {
                const on = origins.has(o);
                return (
                  <button key={o} type="button" className="ext-chip" aria-pressed={on} onClick={() => toggleOrigin(o)}>
                    <span className="ext-chip-check" aria-hidden>
                      <CheckIcon size={12} />
                    </span>
                    <span className="ext-chip-label">{ORIGIN_LABEL[o]}</span>
                    <span className="ext-chip-count">{countText(listing?.counts[o])}</span>
                  </button>
                );
              })}
            </div>
            <label className="ext-switch">
              <span className="switch">
                <input type="checkbox" role="switch" checked={includeEmpty} onChange={(e) => setIncludeEmpty(e.target.checked)} />
                <span className="switch-track" aria-hidden />
              </span>
              Include empty sessions
            </label>
          </div>

          <p className="ext-total" aria-live="polite">
            {totalText}
          </p>

          {firstLoad && (
            <>
              <p className="sr-only" role="status">
                Loading sessions…
              </p>
              <ul className="ext-list" aria-hidden>
                {Array.from({ length: SKELETON_ROWS }, (_, i) => (
                  <li key={i}>
                    <div className="ext-row ext-skel">
                      <span className="ext-skel-bar" />
                      <span className="ext-skel-bar is-short" />
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}

          {phase === 'error' && (
            <div className="ext-state" role="alert">
              <p className="ext-state-title">Couldn't load sessions</p>
              <p className="ext-state-sub">{error}</p>
              <button className="btn-secondary" onClick={() => setAttempt((n) => n + 1)}>
                Retry
              </button>
            </div>
          )}

          {empty && (
            <div className="ext-state">
              <p className="ext-state-title">{originKey ? 'No sessions found' : 'No source selected'}</p>
              <p className="ext-state-sub">
                {!originKey
                  ? 'Turn on IDE, Terminal, Kiro Desk or Other to list sessions.'
                  : q || includeEmpty || (listing && Object.values(listing.counts).some((n) => n > 0))
                    ? 'No session matches these filters.'
                    : 'Sessions you start in the terminal or the Kiro IDE appear here.'}
              </p>
            </div>
          )}

          {sessions.length > 0 && phase !== 'error' && (
            <ul className={`ext-list${phase === 'loading' ? ' is-stale' : ''}`} aria-busy={phase === 'loading'}>
              {sessions.map((s) => (
                <li key={s.sessionId}>
                  <Link className="ext-row" to={pathForExternal(s.sessionId)} state={{ summary: s }}>
                    <span className="ext-row-main">
                      <span className={`ext-title${s.title ? '' : ' is-untitled'}`}>{s.title || 'Untitled'}</span>
                      <span className={`ext-meta${s.lease && s.outsideRoot ? ' has-both' : ''}`}>
                        <OriginPill origin={s.origin} />
                        <span className="ext-cwd" title={s.cwd}>
                          {cwdTail(s.cwd)}
                        </span>
                        {s.lease && <LeaseNote lease={s.lease} />}
                        {s.outsideRoot && <OutsideNote />}
                      </span>
                    </span>
                    <span className="ext-time">{lastActive(s.updatedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {phase === 'ready' && remaining > 0 && (
            <div className="ext-more-slot">
              <button className="btn-secondary ext-more" onClick={loadMore} disabled={moreBusy}>
                {moreBusy ? 'Loading…' : moreError ? 'Retry' : `Load more (${remaining} left)`}
              </button>
              {moreError && (
                <p className="ext-more-error" role="alert">
                  {moreError}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
