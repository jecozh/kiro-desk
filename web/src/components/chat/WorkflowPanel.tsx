import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TranscriptItem, WorkflowEntry } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { useStore } from '../../state/store.js';
import { formatElapsed } from '../../util/duration.js';
import { fuzzyScore } from '../../util/fuzzy.js';
import { classifyTool, parseTodo, toolBlocks } from '../../util/toolRender.js';
import { CheckCircleIcon, CircleIcon, RefreshIcon } from '../common/icons.js';
import { EmptyState } from '../common/EmptyState.js';
import { elapsedSeconds } from './SubagentToolCall.js';

export interface WorkflowTask {
  desc: string;
  done: boolean;
}

/** Extracts the latest non-empty task checklist from `todo_list` tool calls in the transcript. */
export function extractLatestTasks(items: TranscriptItem[]): WorkflowTask[] {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.type !== 'tool_call') continue;
    if (classifyTool(item.tool) !== 'todo') continue;
    const parsed = parseTodo(toolBlocks(item.tool));
    if (parsed) return parsed;
  }
  return [];
}

export function WorkflowPanel({ chatId }: { chatId: string }) {
  const items = useStore((s) => s.items);
  const subagents = useStore((s) => s.subagents);
  const setSubagents = useStore((s) => s.setSubagents);
  const openFilePreview = useStore((s) => s.openFilePreview);
  const insertIntoComposer = useStore((s) => s.insertIntoComposer);

  const [workflows, setWorkflows] = useState<WorkflowEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [, setTick] = useState(0);

  const hasWorkingSubagent = subagents.some((a) => a.status === 'working');
  useEffect(() => {
    if (!hasWorkingSubagent) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [hasWorkingSubagent]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void api
      .chatWorkflows(chatId)
      .then((res) => {
        if (cancelled) return;
        setWorkflows(res.workflows ?? []);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not load workflows');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, refreshKey]);

  useEffect(() => {
    if (refreshKey === 0 && useStore.getState().subagents.length > 0) return;
    let cancelled = false;
    void api
      .subagents(chatId)
      .then((res) => {
        if (!cancelled) setSubagents(res.subagents ?? []);
      })
      .catch(() => {
        /* Subagent list is best-effort inside the workflow panel. */
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, refreshKey, setSubagents]);

  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const tasks = useMemo(() => extractLatestTasks(items), [items]);
  const doneCount = useMemo(() => tasks.filter((t) => t.done).length, [tasks]);
  const progressPct = tasks.length > 0 ? Math.round((doneCount / tasks.length) * 100) : 0;

  const filteredWorkflows = useMemo(() => {
    const q = filter.trim();
    if (!q) return workflows;
    return workflows
      .map((w) => ({
        w,
        score: Math.max(fuzzyScore(q, w.name), fuzzyScore(q, w.description)),
      }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.w);
  }, [workflows, filter]);

  return (
    <div className="ftree-panel wf-panel">
      <div className="ftree-header">
        <span className="ftree-title">Workflow</span>
        <button
          type="button"
          className="ftree-refresh"
          onClick={refresh}
          disabled={loading}
          title="Refresh workflows"
          aria-label="Refresh workflows"
        >
          <RefreshIcon size={14} />
        </button>
      </div>
      <div className="wf-body">
        <section className="wf-section" aria-label="Tasks">
          <div className="wf-section-head">
            <span className="wf-section-title">Tasks</span>
            {tasks.length > 0 && (
              <span className="wf-section-count">
                {doneCount}/{tasks.length}
              </span>
            )}
          </div>
          {tasks.length === 0 ? (
            <EmptyState compact className="wf-empty" kind="workflow" title="No active task list" />
          ) : (
            <>
              <div
                className="wf-progress"
                role="progressbar"
                aria-valuenow={doneCount}
                aria-valuemin={0}
                aria-valuemax={tasks.length}
                aria-label="Task progress"
              >
                <div className="wf-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <ul className="wf-tasks">
                {tasks.map((task, idx) => (
                  <li key={`${idx}:${task.desc}`} className={`wf-task${task.done ? ' is-done' : ''}`}>
                    <span className="wf-task-icon" aria-hidden="true">
                      {task.done ? <CheckCircleIcon size={14} /> : <CircleIcon size={14} />}
                    </span>
                    <span className="wf-task-desc">{task.desc}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        {subagents.length > 0 && (
          <section className="wf-section" aria-label="Subagents">
            <div className="wf-section-head">
              <span className="wf-section-title">Subagents</span>
              <span className="wf-section-count">{subagents.length}</span>
            </div>
            <ul className="wf-agents">
              {subagents.map((a) => {
                const live = a.status === 'working';
                const activity =
                  a.status === 'completed'
                    ? 'Done'
                    : a.status === 'failed'
                      ? (a.activity ?? 'Failed')
                      : (a.activity ?? 'Working');
                const elapsed = a.status === 'pending' ? '' : formatElapsed(elapsedSeconds(a));
                return (
                  <li key={a.sessionId} className="wf-agent">
                    <span className={`agent-dot agent-dot-${a.status}`} />
                    <span className="wf-agent-name" title={a.stageName}>
                      {a.stageName}
                    </span>
                    <span className={`wf-agent-activity${live ? ' is-live' : ''}`} title={activity}>
                      {activity}
                    </span>
                    {elapsed && <span className="wf-agent-time">{elapsed}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="wf-section" aria-label="Workflows and skills">
          <div className="wf-section-head">
            <span className="wf-section-title">Workflows &amp; skills</span>
            {!loading && !error && (
              <span className="wf-section-count">{filteredWorkflows.length}</span>
            )}
          </div>
          <input
            type="text"
            className="wf-filter"
            aria-label="Filter workflows and skills"
            placeholder="Filter workflows & skills…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {loading ? (
            <div className="wf-empty">Loading…</div>
          ) : error ? (
            <div className="wf-empty wf-error">{error}</div>
          ) : filteredWorkflows.length === 0 ? (
            <EmptyState
              compact
              className="wf-empty"
              kind="workflow"
              title={filter.trim() ? 'No matching workflows or skills' : 'No workflows or skills found'}
            />
          ) : (
            <ul className="wf-list">
              {filteredWorkflows.map((w) => {
                const scope = w.source.startsWith('project-') ? 'project' : 'global';
                const content = (
                  <>
                    <span className="wf-item-top">
                      <span className="wf-item-name">/{w.name}</span>
                      <span className="wf-item-badges">
                        <span className={`wf-badge wf-badge-${w.kind}`}>{w.kind}</span>
                        <span className="wf-badge">{scope}</span>
                      </span>
                    </span>
                    {w.description && <span className="wf-item-desc">{w.description}</span>}
                  </>
                );
                return (
                  <li key={`${w.source}:${w.path}`} className="wf-item">
                    {w.relativePath ? (
                      <button
                        type="button"
                        className="wf-item-main is-clickable"
                        onClick={() => openFilePreview(w.relativePath!)}
                        title={`Preview ${w.relativePath}`}
                      >
                        {content}
                      </button>
                    ) : (
                      <div className="wf-item-main" title={w.path}>
                        {content}
                      </div>
                    )}
                    <button
                      type="button"
                      className="wf-use-btn"
                      onClick={() => insertIntoComposer(`/${w.name} `)}
                      aria-label={`Use /${w.name}`}
                      title={`Insert /${w.name} into composer`}
                    >
                      Use
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
