import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { ExternalSessionSummary, TranscriptItem } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { sessionController } from '../../state/sessionController.js';
import { adoptErrorMessage, continueBlocker, isSubagentRefusal } from '../../util/continueSession.js';
import { EXTERNAL_PAGE } from '../../util/route.js';
import { groupToolCalls } from '../../util/toolGroups.js';
import { ReadOnlyTranscriptProvider } from '../chat/readOnlyTranscript.js';
import { TranscriptEntries } from '../chat/TranscriptEntries.js';
import { WidthToggleButton } from '../controls/AppearanceControls.js';
import { ConfirmDialog } from '../common/ConfirmDialog.js';
import { EmptyVignette } from '../common/EmptyState.js';
import { ArrowLeftIcon, MenuIcon, Spinner } from '../common/icons.js';
import { OriginPill } from './externalParts.js';

/** Items fetched at a time: the newest on opening, then each earlier page. */
const PAGE = 80;
/** The list's page size, for finding a session's summary when the page was opened by URL. */
const LOOKUP_PAGE = 200;
const LOOKUP_PAGES = 10;
/** How long a freshly opened session keeps resting at its end while the page settles. */
const SETTLE_MS = 1500;

type Phase = 'loading' | 'ready' | 'missing' | 'error';

interface Props {
  sessionId: string;
  navOpen: boolean;
  onToggleNav: () => void;
}

const noop = () => {};

const CONTINUE_HINT = 'Kiro Desk will open this session and let the agent continue it.';

/**
 * The transcript of a session another program made, read from kiro's files. There is no chat
 * behind it: no composer, no pickers, and the transcript components run in their read-only mode.
 * A response for a session the user has already left is dropped.
 */
export function ExternalSessionView({ sessionId, navOpen, onToggleNav }: Props) {
  const location = useLocation();
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [items, setItems] = useState<TranscriptItem[]>([]);
  /** Index in the whole transcript of the first item held, so the number still earlier is `start`. */
  const [start, setStart] = useState(0);
  const [live, setLive] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierError, setEarlierError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<ExternalSessionSummary | null>(null);
  /** The session whose header lookup has finished, with or without a row. */
  const [settled, setSettled] = useState<string | null>(null);
  /** The session a lookup showed to be a subagent's, which the list leaves out. */
  const [childId, setChildId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [adoptError, setAdoptError] = useState('');
  const inFlight = useRef(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  /** Distance from the bottom to keep across a prepend, set when the older page lands. */
  const anchor = useRef<number | null>(null);
  /** The newest items just arrived and the view should rest at the end. */
  const pinned = useRef(false);
  /** The reader scrolled or pressed a key, so the view stops resting at the end. */
  const released = useRef(false);
  const latest = useRef(0);

  // The list hands its row over with the navigation; a page opened by URL has to look it up.
  const passed = (location.state as { summary?: ExternalSessionSummary } | null)?.summary;
  const handedOver = passed?.sessionId === sessionId;
  const summary = handedOver && passed ? passed : found?.sessionId === sessionId ? found : null;

  // The list leaves out what a subagent made, so a page opened by URL asks for those too. A
  // session the same folder's plain list does not hold is one, which the button cannot continue.
  useEffect(() => {
    if (handedOver) return;
    let alive = true;
    const find = async (extra: { includeSubagents?: boolean; cwd?: string }) => {
      for (let page = 0; page < LOOKUP_PAGES; page++) {
        const r = await api.listExternalSessions({
          origin: ['ide', 'terminal', 'desk', 'other'],
          includeEmpty: true,
          ...extra,
          limit: LOOKUP_PAGE,
          offset: page * LOOKUP_PAGE,
        });
        if (!alive) return null;
        const hit = r.sessions.find((s) => s.sessionId === sessionId);
        if (hit) return hit;
        if ((page + 1) * LOOKUP_PAGE >= r.total) return null;
      }
      return null;
    };
    void (async () => {
      try {
        const hit = await find({ includeSubagents: true });
        if (!alive || !hit) return;
        setFound(hit);
        const listed = await find({ cwd: hit.cwd });
        if (alive && !listed) setChildId(sessionId);
      } catch {
        // The header stays generic; the transcript does not depend on it.
      } finally {
        if (alive) setSettled(sessionId);
      }
    })();
    return () => {
      alive = false;
    };
  }, [handedOver, sessionId]);

  useEffect(() => {
    const mine = ++latest.current;
    setPhase('loading');
    setItems([]);
    setStart(0);
    setLive(false);
    setLoadingEarlier(false);
    setEarlierError('');
    anchor.current = null;
    released.current = false;
    void (async () => {
      try {
        // One item first, only to learn how long the conversation is.
        const head = await api.externalTranscript(sessionId, 0, 1);
        if (mine !== latest.current) return;
        const from = Math.max(0, head.total - PAGE);
        const page = head.total === 0 ? head : await api.externalTranscript(sessionId, from, head.total - from);
        if (mine !== latest.current) return;
        pinned.current = true;
        setItems(page.items);
        setStart(from);
        setLive(page.live);
        setPhase('ready');
      } catch (err) {
        if (mine !== latest.current) return;
        if ((err as { status?: number }).status === 404) setPhase('missing');
        else {
          setError(err instanceof Error ? err.message : 'Something went wrong.');
          setPhase('error');
        }
      }
    })();
  }, [sessionId, attempt]);

  const loadEarlier = useCallback(() => {
    if (start === 0 || loadingEarlier) return;
    const mine = ++latest.current;
    const from = Math.max(0, start - PAGE);
    setLoadingEarlier(true);
    setEarlierError('');
    api
      .externalTranscript(sessionId, from, start - from)
      .then((r) => {
        if (mine !== latest.current) return;
        // Measured now rather than when the click came: the reader keeps scrolling while it loads.
        const el = scrollRef.current;
        if (el) anchor.current = el.scrollHeight - el.scrollTop;
        setItems((cur) => [...r.items, ...cur]);
        setStart(from);
        setLoadingEarlier(false);
      })
      .catch((err: unknown) => {
        if (mine !== latest.current) return;
        setEarlierError(err instanceof Error ? err.message : 'Something went wrong.');
        setLoadingEarlier(false);
      });
  }, [sessionId, start, loadingEarlier]);

  // Before paint, or a prepend shows as a jump. This is a plain version of the chat's
  // TranscriptViewport, which is tied to the active chat's store: it keeps the distance
  // from the bottom, which an insertion above leaves unchanged for the reader.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (anchor.current !== null) {
      el.scrollTop = el.scrollHeight - anchor.current;
      anchor.current = null;
    } else if (pinned.current) {
      pinned.current = false;
      el.scrollTop = el.scrollHeight;
    }
  }, [items, phase]);

  // Widgets, images and code settle after the first paint and add height, so for a moment the
  // view keeps resting at the end, until the reader scrolls.
  useEffect(() => {
    if (phase !== 'ready') return;
    const until = Date.now() + SETTLE_MS;
    const timer = setInterval(() => {
      const el = scrollRef.current;
      if (!el || released.current || Date.now() > until) return clearInterval(timer);
      el.scrollTop = el.scrollHeight;
    }, 100);
    return () => clearInterval(timer);
    // Only on opening: a later prepend must not pull the view down.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, sessionId, attempt]);

  const release = useCallback(() => {
    released.current = true;
  }, []);

  const entries = useMemo(() => groupToolCalls(items), [items]);

  const title = summary ? summary.title || 'Untitled' : 'External session';
  const note =
    phase === 'missing' || phase === 'error'
      ? ''
      : live && summary?.lease
      ? `Snapshot; this session is open in ${summary.lease.clientName || 'another program'} (pid ${summary.lease.pid}), the end may be missing.`
      : live
        ? 'Snapshot; this session is open in another program, the end may be missing.'
        : 'Read-only view of a session made outside Kiro Desk.';

  const lookedUp = handedOver || settled === sessionId;
  const blocker = continueBlocker(summary, { subagent: childId === sessionId, live });
  // Until the header is known the button waits; once the lookup is over with no row, the
  // server decides, since it checks the folder, the lease and the session again.
  const checking = phase === 'loading' || !lookedUp;
  const why = checking ? 'Checking this session…' : (blocker ?? CONTINUE_HINT);
  const off = checking || blocker !== null;
  const showAct = phase === 'ready' || phase === 'loading';

  const closeConfirm = () => {
    if (pending) return;
    setConfirming(false);
    setAdoptError('');
  };
  const adopt = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setAdoptError('');
    try {
      await sessionController.adoptExternal(sessionId);
      setConfirming(false);
    } catch (err) {
      if (isSubagentRefusal(err)) setChildId(sessionId);
      setAdoptError(adoptErrorMessage(err));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <main className="chatpane ext-view">
      <header className="chat-head">
        <button
          className="navbtn"
          onClick={onToggleNav}
          aria-label={navOpen ? 'Hide sessions' : 'Show sessions'}
          aria-expanded={navOpen}
        >
          <MenuIcon size={20} />
        </button>
        <Link className="chat-head-btn ext-back" to={EXTERNAL_PAGE} aria-label="Back to external sessions" title="Back to external sessions">
          <ArrowLeftIcon size={18} />
        </Link>
        <h1 className="chat-title ext-view-title" title={title}>
          {title}
        </h1>
        {summary && <OriginPill origin={summary.origin} />}
        <WidthToggleButton />
      </header>

      <div className="ext-view-sub">
        <p className="ext-view-cwd" title={summary?.cwd || undefined}>
          {summary?.cwd && <bdi dir="ltr">{summary.cwd}</bdi>}
        </p>
        <p className={`ext-view-note${live ? ' is-live' : ''}`} title={note}>
          {note}
        </p>
        <div className="ext-view-act">
          {showAct && (
            <>
              <button
                type="button"
                className="btn-primary ext-continue"
                aria-disabled={off || undefined}
                aria-describedby="ext-continue-why"
                onClick={() => {
                  if (!off) setConfirming(true);
                }}
              >
                Continue here
              </button>
              <p className={`ext-view-why${blocker && !checking ? ' is-blocked' : ''}`} id="ext-continue-why" title={why}>
                {why}
              </p>
            </>
          )}
        </div>
      </div>

      {confirming && (
        <ConfirmDialog
          title="Continue this session in Kiro Desk?"
          message={`Kiro Desk will open this session in ${summary?.cwd || 'the folder it worked in'} and let the agent continue it. Kiro Desk allows every tool call the agent asks for, the same as any Kiro Desk chat, so it can run commands in that folder. The session stays in kiro: deleting the chat in Kiro Desk only removes it from Kiro Desk.`}
          confirmLabel="Continue"
          pendingLabel="Continuing…"
          pending={pending}
          error={adoptError}
          onConfirm={() => void adopt()}
          onCancel={closeConfirm}
        />
      )}

      {phase === 'loading' && (
        <div className="chat-blank" role="status">
          <Spinner size={48} className="chat-spinner" />
          <span className="sr-only">Loading session…</span>
        </div>
      )}

      {phase === 'missing' && (
        <div className="chat-blank" role="alert">
          <p className="chat-blank-title">This session no longer exists</p>
          <p className="chat-blank-sub">Kiro has no files for it any more. It may have been deleted from the terminal or the IDE.</p>
          <Link className="btn-secondary" to={EXTERNAL_PAGE}>
            Back to external sessions
          </Link>
        </div>
      )}

      {phase === 'error' && (
        <div className="chat-blank" role="alert">
          <p className="chat-blank-title">Couldn't load this session</p>
          <p className="chat-blank-sub">{error}</p>
          <button className="btn-primary" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}

      {phase === 'ready' && (
        <div className="chat-body">
          <div className="transcript-wrap">
            <div
              className="transcript ext-transcript"
              ref={scrollRef}
              onWheel={release}
              onTouchStart={release}
              onPointerDown={release}
              onKeyDown={release}
            >
              {start > 0 && (
                <div className="ext-earlier-slot">
                  <button className="btn-secondary ext-earlier" onClick={loadEarlier} disabled={loadingEarlier}>
                    {loadingEarlier ? 'Loading…' : earlierError ? 'Retry' : `Load earlier (${start} before)`}
                  </button>
                  {earlierError && (
                    <p className="ext-more-error" role="alert">
                      {earlierError}
                    </p>
                  )}
                </div>
              )}
              {items.length === 0 && (
                <div className="transcript-empty">
                  <EmptyVignette kind="transcript" />
                  <p className="empty-title">Nothing here yet</p>
                  <p className="empty-sub">This session has no messages.</p>
                </div>
              )}
              <ReadOnlyTranscriptProvider value>
                <TranscriptEntries entries={entries} lastActive={false} chatId={null} onOpenFile={noop} readOnly />
              </ReadOnlyTranscriptProvider>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
