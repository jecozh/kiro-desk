import { useCallback, useEffect, useState } from 'react';
import type { GitFileStatus, GitStatusResponse } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { useStore } from '../../state/store.js';
import { parseUnifiedDiff } from '../../util/diff.js';
import { langFromPath } from '../../util/fileKind.js';
import { ChevronIcon, RefreshIcon } from '../common/icons.js';
import { ConfirmDialog } from '../common/ConfirmDialog.js';
import { EmptyState } from '../common/EmptyState.js';
import { DiffViewer } from './DiffViewer.js';

const badgeOf = (f: GitFileStatus, isStaged: boolean): string =>
  (isStaged ? f.index : f.untracked ? '?' : f.worktree).trim() || 'M';

function FileStat({ file }: { file: GitFileStatus }) {
  if (file.additions === undefined && file.deletions === undefined) return null;
  return (
    <span className="git-file-stat">
      {file.additions !== undefined && (
        <span className="git-stat-add">+{file.additions}</span>
      )}
      {file.deletions !== undefined && (
        <span className="git-stat-del">-{file.deletions}</span>
      )}
    </span>
  );
}

function FileRow({
  file,
  isStaged,
  chatId,
  busy,
  onStage,
  onUnstage,
  onDiscard,
}: {
  file: GitFileStatus;
  isStaged: boolean;
  chatId: string;
  busy: boolean;
  onStage: () => void;
  onUnstage: () => void;
  onDiscard: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A staged or unstaged change is a different diff, and a refresh may change either.
  useEffect(() => {
    if (!open) return;
    let stale = false;
    setError(null);
    api
      .gitDiff(chatId, file.path, isStaged)
      .then((r) => !stale && setDiff(r.diff))
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [open, chatId, file.path, isStaged, file.index, file.worktree, file.additions, file.deletions]);

  const badge = badgeOf(file, isStaged);
  const rows = diff && diff.trim() ? parseUnifiedDiff(diff) : [];
  return (
    <li className="git-file">
      <div className="git-file-row">
        <button
          type="button"
          className="git-file-main"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={file.path}
        >
          <span className={`git-chevron${open ? ' is-open' : ''}`} aria-hidden>
            <ChevronIcon size={12} />
          </span>
          <span className={`git-badge git-badge-${badge === '?' ? 'u' : badge.toLowerCase()}`}>{badge}</span>
          <span className="git-file-name">{file.path}</span>
          <FileStat file={file} />
        </button>
        {isStaged ? (
          <button type="button" className="git-act" disabled={busy} onClick={onUnstage}>
            Unstage
          </button>
        ) : (
          <>
            <button type="button" className="git-act" disabled={busy} onClick={onStage}>
              Stage
            </button>
            <button type="button" className="git-act git-act-danger" disabled={busy} onClick={onDiscard}>
              Discard
            </button>
          </>
        )}
      </div>
      {open && (
        <div className="git-diff-wrap">
          {error ? (
            <div className="ftree-error">{error}</div>
          ) : diff === null ? (
            <div className="ftree-loading">Loading…</div>
          ) : rows.length > 0 ? (
            <div className="git-diff">
              <DiffViewer rows={rows} lang={langFromPath(file.path)} />
            </div>
          ) : (
            <EmptyState compact className="ftree-empty" kind="changes" title="No textual changes" />
          )}
        </div>
      )}
    </li>
  );
}

export function GitChangesPanel({ chatId }: { chatId: string }) {
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [discarding, setDiscarding] = useState<GitFileStatus | null>(null);
  const gitRefreshKey = useStore((s) => s.gitRefreshKey);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await api.gitStatus(chatId);
      setStatus(next);
      useStore.getState().setGitBranch(next.isRepo && next.branch ? next.branch : null, true);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [chatId]);

  useEffect(() => {
    void refresh();
  }, [refresh, gitRefreshKey]);

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await action();
      setError(null);
      await refresh();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (await run(() => api.gitCommit(chatId, message.trim()))) setMessage('');
  };

  const files = status?.files ?? [];
  const staged = files.filter((f) => f.staged);
  const changes = files.filter((f) => !f.staged || f.untracked || f.worktree.trim() !== '');
  const totalAdditions =
    status?.totalAdditions ?? files.reduce((n, f) => n + (f.additions ?? 0), 0);
  const totalDeletions =
    status?.totalDeletions ?? files.reduce((n, f) => n + (f.deletions ?? 0), 0);
  const row = (f: GitFileStatus, isStaged: boolean) => (
    <FileRow
      key={`${isStaged ? 's' : 'w'}:${f.path}`}
      file={f}
      isStaged={isStaged}
      chatId={chatId}
      busy={busy}
      onStage={() => void run(() => api.gitStage(chatId, [f.path]))}
      onUnstage={() => void run(() => api.gitUnstage(chatId, [f.path]))}
      onDiscard={() => setDiscarding(f)}
    />
  );

  return (
    <div className="ftree-panel git-panel">
      <div className="ftree-header">
        <span className="ftree-title">{status?.branch ? `Branch ${status.branch}` : 'Changes'}</span>
        {status?.isRepo && (
          <span className="git-totals" aria-label="Total changes">
            <span className="git-stat-add">+{totalAdditions}</span>
            <span className="git-stat-del">-{totalDeletions}</span>
          </span>
        )}
        <button
          type="button"
          className="ftree-refresh"
          onClick={() => void refresh()}
          disabled={loading || busy}
          title="Refresh changes"
          aria-label="Refresh changes"
        >
          <RefreshIcon size={14} />
        </button>
      </div>
      <div className="git-body">
        {error && <div className="ftree-error">{error}</div>}
        {!error && loading && !status && <div className="ftree-loading">Loading…</div>}
        {status && !status.isRepo && (
          <EmptyState className="ftree-empty" kind="changes" title="Not a git repository" />
        )}
        {status?.isRepo && files.length === 0 && (
          <EmptyState className="ftree-empty" kind="changes" title="No changes" />
        )}
        {staged.length > 0 && (
          <section>
            <h3 className="git-section">Staged ({staged.length})</h3>
            <ul className="git-list">{staged.map((f) => row(f, true))}</ul>
          </section>
        )}
        {changes.length > 0 && (
          <section>
            <h3 className="git-section">Changes ({changes.length})</h3>
            <ul className="git-list">{changes.map((f) => row(f, false))}</ul>
          </section>
        )}
      </div>
      {status?.isRepo && (
        <div className="git-commit">
          <textarea
            className="git-commit-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Commit message"
            aria-label="Commit message"
            rows={2}
          />
          <button
            type="button"
            className="btn-primary git-commit-btn"
            disabled={busy || !message.trim() || staged.length === 0}
            onClick={() => void commit()}
          >
            Commit
          </button>
        </div>
      )}
      {discarding && (
        <ConfirmDialog
          title="Discard changes?"
          message={`${discarding.path} will be restored${discarding.untracked ? ' (deleted, as it is untracked)' : ' to the last commit'}. This cannot be undone.`}
          confirmLabel="Discard"
          danger
          onCancel={() => setDiscarding(null)}
          onConfirm={() => {
            const f = discarding;
            setDiscarding(null);
            void run(() => api.gitDiscard(chatId, [f.path]));
          }}
        />
      )}
    </div>
  );
}
