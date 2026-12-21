import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { ChatSummary, PendingChoiceSummary, PendingPermission, PermissionOption } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { pathForChat } from '../../util/route.js';
import { lastActive } from '../../util/relTime.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { MenuIcon, WarningIcon } from '../common/icons.js';
import { WidthToggleButton, WindowMaximizeButton } from '../controls/AppearanceControls.js';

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

function pickAllowOption(options: PermissionOption[]): PermissionOption | undefined {
  return (
    options.find((o) => o.kind === 'allow_once') ??
    options.find((o) => o.kind.startsWith('allow')) ??
    options[0]
  );
}

function pickRejectOption(options: PermissionOption[]): PermissionOption | undefined {
  return (
    options.find((o) => o.kind === 'reject_once') ??
    options.find((o) => o.kind.startsWith('reject'))
  );
}

function InlinePermissionApproval({ chatId, permission }: { chatId: string; permission: PendingPermission }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allowOpt = pickAllowOption(permission.options);
  const rejectOpt = pickRejectOption(permission.options);

  const decide = async (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = allow
        ? allowOpt
          ? { requestId: permission.requestId, optionId: allowOpt.optionId }
          : { requestId: permission.requestId }
        : rejectOpt
          ? { requestId: permission.requestId, optionId: rejectOpt.optionId }
          : { requestId: permission.requestId, cancelled: true };
      await api.answerPermissionRest(chatId, body);
      sessionController.refreshSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit permission decision.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="act-approval" role="group" aria-label={`Permission for ${permission.title}`}>
      <div className="act-approval-main">
        <WarningIcon size={14} className="act-approval-icon" />
        <span className="act-approval-title" title={permission.title}>
          {permission.title}
        </span>
        {permission.kind && <span className="act-approval-kind">{permission.kind}</span>}
      </div>
      <div className="act-approval-actions">
        <button
          type="button"
          className="btn-sm btn-primary act-approval-btn"
          disabled={busy}
          onClick={() => void decide(true)}
        >
          Allow
        </button>
        <button
          type="button"
          className="btn-sm btn-secondary act-approval-btn"
          disabled={busy}
          onClick={() => void decide(false)}
        >
          Deny
        </button>
      </div>
      {error && (
        <p className="act-approval-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function InlineChoiceApproval({
  chatId,
  chatTitle,
  choice,
}: {
  chatId: string;
  chatTitle: string;
  choice: PendingChoiceSummary;
}) {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const sendAnswer = async (answer: string) => {
    const trimmed = answer.trim();
    if (busy || !trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await api.answerChoiceRest(chatId, choice.toolCallId, trimmed);
      setDraft('');
      sessionController.refreshSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit choice answer.');
    } finally {
      setBusy(false);
    }
  };

  const title = choice.title.trim() || 'Choice required';

  return (
    <div className="act-approval act-approval-choice" role="group" aria-label={`Choice for ${chatTitle}`}>
      <div className="act-approval-main">
        <span className="act-approval-title">{title}</span>
      </div>
      {choice.options.length > 0 && (
        <div className="act-approval-opts">
          {choice.options.map((opt) => (
            <button
              key={opt}
              type="button"
              className="btn-sm btn-secondary act-approval-opt"
              disabled={busy}
              onClick={() => void sendAnswer(opt)}
            >
              {opt}
            </button>
          ))}
        </div>
      )}
      <form
        className="act-approval-custom"
        onSubmit={(e) => {
          e.preventDefault();
          void sendAnswer(draft);
        }}
      >
        <input
          type="text"
          className="act-approval-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Reply…"
          aria-label={`Answer for ${chatTitle}`}
          disabled={busy}
        />
        <button
          type="submit"
          className="btn-sm btn-primary act-approval-btn"
          disabled={busy || !draft.trim()}
        >
          Send
        </button>
      </form>
      {error && (
        <p className="act-approval-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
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
            <WindowMaximizeButton />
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
                    const showPermission = g.id === 'needs-input' && Boolean(s.pendingPermission);
                    const showChoice = g.id === 'needs-input' && Boolean(s.pendingChoice);
                    return (
                      <li
                        key={s.chatId}
                        className={showPermission || showChoice ? 'activity-item has-approval' : 'activity-item'}
                      >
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
                        {showPermission && s.pendingPermission && (
                          <InlinePermissionApproval
                            chatId={s.chatId}
                            permission={s.pendingPermission}
                          />
                        )}
                        {showChoice && s.pendingChoice && (
                          <InlineChoiceApproval
                            chatId={s.chatId}
                            chatTitle={s.title}
                            choice={s.pendingChoice}
                          />
                        )}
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
