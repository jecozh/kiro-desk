import { useMemo } from 'react';
import { Link } from 'react-router';
import type { ChatSummary } from '@kiro-desk/shared';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { pathForChat } from '../../util/route.js';
import { lastActive } from '../../util/relTime.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { MenuIcon } from '../common/icons.js';
import { WidthToggleButton } from '../controls/AppearanceControls.js';

interface Props {
  sessions: ChatSummary[];
  navOpen: boolean;
  onToggleNav: () => void;
}

interface ActivityGroup {
  id: string;
  label: string;
  items: ChatSummary[];
}

function statusPillFor(s: ChatSummary): { label: string; tone: string } | null {
  if (s.waitingFor === 'permission') return { label: 'Permission', tone: 'is-waiting' };
  if (s.waitingFor === 'choice') return { label: 'Choice', tone: 'is-waiting' };
  if (s.running) return { label: 'Running', tone: 'is-running' };
  if (s.lastTurnStatus === 'failed') return { label: 'Failed', tone: 'is-failed' };
  if (s.lastTurnStatus === 'interrupted') return { label: 'Interrupted', tone: 'is-interrupted' };
  return null;
}

/** Full-pane overview of live, waiting, failed/interrupted, and recent sessions. */
export function ActivityPage({ sessions, navOpen, onToggleNav }: Props) {
  const projects = useStore((s) => s.projects);
  const { scrolled, onScroll } = useFadingScrollbar();

  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.projectId, p.name])),
    [projects],
  );

  const groups = useMemo<ActivityGroup[]>(() => {
    const sorted = [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const needsInput: ChatSummary[] = [];
    const running: ChatSummary[] = [];
    const failedOrInterrupted: ChatSummary[] = [];
    const recent: ChatSummary[] = [];

    for (const s of sorted) {
      if (s.waitingFor === 'permission' || s.waitingFor === 'choice') {
        needsInput.push(s);
      } else if (s.running) {
        running.push(s);
      } else if (s.lastTurnStatus === 'failed' || s.lastTurnStatus === 'interrupted') {
        failedOrInterrupted.push(s);
      } else if (recent.length < 10) {
        recent.push(s);
      }
    }

    const list: ActivityGroup[] = [];
    if (needsInput.length > 0) list.push({ id: 'needs-input', label: 'Needs input', items: needsInput });
    if (running.length > 0) list.push({ id: 'running', label: 'Running', items: running });
    if (failedOrInterrupted.length > 0) {
      list.push({ id: 'failed', label: 'Failed / Interrupted', items: failedOrInterrupted });
    }
    if (recent.length > 0) list.push({ id: 'recent', label: 'Recent active', items: recent });
    return list;
  }, [sessions]);

  return (
    <main className="chatpane chats-page activity-page">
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
            <h1 className="chats-heading">Activity</h1>
            <WidthToggleButton />
          </div>
        </header>

        <div className="chats-body activity-body">
          {groups.length === 0 ? (
            <p className="chats-empty">No sessions yet.</p>
          ) : (
            groups.map((g) => (
              <section key={g.id} className="activity-section" aria-label={g.label}>
                <header className="activity-section-head">
                  <h2 className="activity-section-title">{g.label}</h2>
                  <span className="activity-section-count">{g.items.length}</span>
                </header>
                <ul className="chats-list activity-list">
                  {g.items.map((s) => {
                    const pill = statusPillFor(s);
                    const project = s.projectId ? projectNames.get(s.projectId) : undefined;
                    return (
                      <li key={s.chatId}>
                        <Link
                          className="chats-row activity-row"
                          to={pathForChat(s.chatId)}
                          onClick={() => sessionController.markLoading(s.chatId)}
                        >
                          <span className="chats-title">{s.title}</span>
                          {project && (
                            <span className="chats-project" title={s.cwd}>
                              {project}
                            </span>
                          )}
                          {pill && (
                            <span className={`activity-pill ${pill.tone}`}>{pill.label}</span>
                          )}
                          <span className="chats-time">{lastActive(s.updatedAt)}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
    </main>
  );
}
