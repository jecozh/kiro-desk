import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { OfficeSessionView } from '@kiro-desk/shared';
import { OfficeSocket } from '../../api/OfficeSocket.js';
import type { ConnStatus } from '../../api/SessionSocket.js';
import { api } from '../../api/rest.js';
import { usePreferences } from '../../state/preferences.js';
import { sessionController } from '../../state/sessionController.js';
import { selectSharedSessions } from '../../util/officeScene.js';
import { pathForChat, pathForOffice } from '../../util/route.js';
import { ConnDot } from '../common/ConnBanner.js';
import { MenuIcon } from '../common/icons.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { WidthToggleButton, WindowMaximizeButton } from '../controls/AppearanceControls.js';
import { OfficeSessionList } from './OfficeAgentList.js';
import { OfficeCanvas } from './OfficeCanvas.js';

interface Props {
  navOpen: boolean;
  onToggleNav: () => void;
}

const byChatId = (a: OfficeSessionView, b: OfficeSessionView): number =>
  a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0;

/** The shared office: every live session as a zone, live over /ws/office. */
export function SharedOfficePage({ navOpen, onToggleNav }: Props) {
  const sessionOffice = usePreferences((s) => s.features.sessionOffice);
  const navigate = useNavigate();
  const { scrolled, onScroll } = useFadingScrollbar();
  const [sessions, setSessions] = useState<OfficeSessionView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<ConnStatus>('connecting');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .officeSessions()
      .then((res) => {
        if (cancelled) return;
        setSessions(res.sessions);
        setLoading(false);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load the office.');
        setLoading(false);
      });

    const socket = new OfficeSocket({
      onSnapshot: (next) => {
        if (cancelled) return;
        setSessions(next);
        setLoading(false);
        setError(null);
      },
      onStatus: (next) => {
        if (cancelled) return;
        setStatus(next);
      },
      onUnauthorized: () => {
        if (cancelled) return;
        setStatus('closed');
        setError('Your session has ended. Reload the page to sign in again.');
      },
    });
    socket.connect();

    return () => {
      cancelled = true;
      socket.close();
    };
  }, []);

  const orderedSessions = useMemo(() => [...sessions].sort(byChatId), [sessions]);
  const summary = useMemo(() => {
    let running = 0;
    let waiting = 0;
    for (const s of sessions) {
      if (s.waitingFor) waiting += 1;
      else if (s.running) running += 1;
    }
    return { running, waiting };
  }, [sessions]);
  const visibleCount = useMemo(() => selectSharedSessions(sessions).visible.length, [sessions]);

  const hrefForSession = useCallback(
    (chatId: string) => (sessionOffice ? pathForOffice(chatId) : pathForChat(chatId)),
    [sessionOffice],
  );

  const handleFollowSession = useCallback((chatId: string) => {
    sessionController.markLoading(chatId);
  }, []);

  const openSession = useCallback(
    (chatId: string) => {
      sessionController.markLoading(chatId);
      navigate(hrefForSession(chatId));
    },
    [navigate, hrefForSession],
  );

  const canvasLabel = `Shared office with ${sessions.length} live ${
    sessions.length === 1 ? 'session' : 'sessions'
  }`;

  return (
    <main className="chatpane chats-page office-page" data-office="shared" aria-label="Agent office">
      <div className="chats-scroll fade-scroll" onScroll={onScroll}>
        <header className={`chats-head${scrolled ? ' is-scrolled' : ''}`}>
          <div className="chats-head-row office-head-row">
            <button
              className="navbtn"
              onClick={onToggleNav}
              aria-label={navOpen ? 'Hide sessions' : 'Show sessions'}
              aria-expanded={navOpen}
            >
              <MenuIcon size={20} />
            </button>
            <h1 className="chats-heading">Office</h1>
            <span className="office-summary">
              {summary.running} running · {summary.waiting} waiting
            </span>
            <ConnDot status={status} />
            <WidthToggleButton />
            <WindowMaximizeButton />
          </div>
        </header>

        <div className="chats-body office-body">
          <div className="office-stage-wrap">
            <OfficeCanvas
              mode="shared"
              sessions={sessions}
              onOpenSession={openSession}
              label={canvasLabel}
            />
            {loading && sessions.length === 0 && (
              <div className="office-stage-note">Loading office…</div>
            )}
          </div>

          {visibleCount < sessions.length && (
            <p className="office-caption">
              Showing {visibleCount} of {sessions.length} live sessions
            </p>
          )}

          {error &&
            (sessions.length === 0 ? (
              <p className="chats-empty office-error" role="alert">
                {error}
              </p>
            ) : (
              <p className="office-offline-note office-error" role="alert">
                {error}
              </p>
            ))}

          {sessions.length > 0 ? (
            <OfficeSessionList
              sessions={orderedSessions}
              hrefForSession={hrefForSession}
              onFollowSession={handleFollowSession}
            />
          ) : (
            !loading &&
            !error && (
              <div className="office-empty">
                <p className="chats-empty">No live sessions right now.</p>
                <p className="office-empty-hint">
                  Send a message in any chat and its agents will appear here.{' '}
                  <Link to="/chats">Browse chats</Link>
                </p>
              </div>
            )
          )}
        </div>
      </div>
    </main>
  );
}
