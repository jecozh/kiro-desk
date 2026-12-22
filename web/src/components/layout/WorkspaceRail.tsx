import { useState } from 'react';
import type { ChatDetail } from '@kiro-desk/shared';
import { useStore } from '../../state/store.js';
import {
  loadRailPrefs,
  saveRailPrefs,
  type RailPrefs,
  type RailSegment,
} from '../../state/railPrefs.js';
import { ContextRing } from '../observability/ContextRing.js';
import { PopoverMenu } from '../common/PopoverMenu.js';
import {
  BranchIcon,
  CheckIcon,
  CodeIcon,
  EllipsisIcon,
  FolderIcon,
  SparkIcon,
} from '../common/icons.js';

const SEGMENTS: { key: RailSegment; label: string }[] = [
  { key: 'cwd', label: 'Working directory' },
  { key: 'branch', label: 'Git branch' },
  { key: 'agent', label: 'Agent' },
  { key: 'model', label: 'Model' },
  { key: 'context', label: 'Context usage' },
];

function basenameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (!trimmed) return path;
  return trimmed.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** The chat header's status rail: cwd, branch, agent, model and context usage.
 *  A second (read-only) pane passes its own chatId and snapshot detail so its rail
 *  reads that pane's chat instead of the store's active session. */
export function WorkspaceRail({
  isDraft,
  chatId: chatIdOverride,
  detail,
}: {
  isDraft: boolean;
  chatId?: string;
  detail?: ChatDetail | null;
}) {
  const storeActiveId = useStore((s) => s.activeId);
  const override = chatIdOverride !== undefined && chatIdOverride !== storeActiveId;
  const activeId = chatIdOverride ?? storeActiveId;
  const activeSummary = useStore((s) => s.chats.find((c) => c.chatId === activeId));
  const draftProject = useStore((s) => s.projects.find((p) => p.projectId === s.draftProjectId));
  const currentModeId = useStore((s) => s.currentModeId);
  const currentModelId = useStore((s) => s.currentModelId);
  const modes = useStore((s) => s.modes);
  const agents = useStore((s) => s.agents);
  const defaultAgentId = useStore((s) => s.defaultAgentId);
  const models = useStore((s) => s.models);
  const gitBranch = useStore((s) => s.gitBranch);
  const gitBranchLoaded = useStore((s) => s.gitBranchLoaded);
  const openWorkspaceTab = useStore((s) => s.openWorkspaceTab);

  const [prefs, setPrefs] = useState<RailPrefs>(loadRailPrefs);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  const draft = !override && isDraft;
  const detailSummary = override ? detail?.summary : undefined;
  const cwd = draft ? draftProject?.cwd : (activeSummary?.cwd ?? detailSummary?.cwd);
  const branch = override
    ? (detail?.summary.gitBranch ?? activeSummary?.gitBranch ?? detailSummary?.gitBranch ?? null)
    : (gitBranch ?? activeSummary?.gitBranch ?? null);
  const branchLoaded = override
    ? Boolean(detail || activeSummary?.gitBranch !== undefined)
    : gitBranchLoaded || activeSummary?.gitBranch !== undefined;

  const agentList = override && detail?.modes.length ? detail.modes : modes.length > 0 ? modes : agents;
  const shownAgentId = override
    ? (detail?.currentModeId ?? activeSummary?.agentId ?? detailSummary?.agentId ?? defaultAgentId)
    : (currentModeId ?? activeSummary?.agentId ?? defaultAgentId);
  const agentName = agentList.find((a) => a.id === shownAgentId)?.name;
  const agentText = agentList.length > 0 ? (agentName ?? shownAgentId) : null;

  const shownModelId = override
    ? (detail?.summary.modelId ?? activeSummary?.modelId ?? detailSummary?.modelId ?? models.find((m) => m.isDefault)?.modelId)
    : (currentModelId ?? activeSummary?.modelId ?? models.find((m) => m.isDefault)?.modelId);
  const modelName = models.find((m) => m.modelId === shownModelId)?.modelName;
  const modelText = models.length > 0 && shownModelId ? (modelName ?? shownModelId) : null;

  const canOpen = Boolean(activeId);
  const open = (tab: Parameters<typeof openWorkspaceTab>[0]) => {
    if (!canOpen) return;
    const s = useStore.getState();
    if (s.splitOpen) s.focusSplitPane(override ? 'secondary' : 'primary');
    openWorkspaceTab(tab);
  };

  const cwdText = cwd ? basenameOf(cwd) : null;
  const cwdLabel = cwd ? `Workspace ${cwd} — open Files` : 'No workspace — open Files';

  const toggle = (key: RailSegment) => {
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    saveRailPrefs(next);
  };

  return (
    <div className="chat-rail" role="group" aria-label="Workspace status">
      {prefs.cwd && (
        <button
          type="button"
          className={`chat-rail-seg chat-rail-seg-cwd${cwdText ? '' : ' is-placeholder'}`}
          onClick={() => open('files')}
          disabled={!canOpen}
          aria-label={cwdLabel}
          title={cwd ?? 'No workspace'}
        >
          <FolderIcon size={13} className="rail-icon" />
          <span className="chat-rail-value">{cwdText ?? 'No workspace'}</span>
        </button>
      )}

      {prefs.branch && (
        <button
          type="button"
          className={`chat-rail-seg chat-rail-seg-branch${branch ? '' : ' is-placeholder'}`}
          onClick={() => open('changes')}
          disabled={!canOpen}
          aria-label={branch ? `Git branch ${branch} — open Changes` : 'No git branch — open Changes'}
          title={branch ? `Git branch: ${branch} — open Changes` : 'No git branch — open Changes'}
        >
          <BranchIcon size={13} className="rail-icon" />
          <span className="chat-rail-value">{branch ?? (branchLoaded ? 'no git' : '…')}</span>
        </button>
      )}

      {prefs.agent && (
        <button
          type="button"
          className={`chat-rail-seg chat-rail-seg-agent${agentText ? '' : ' is-placeholder'}`}
          onClick={() => open('config')}
          disabled={!canOpen}
          aria-label={agentText ? `Agent ${agentText} — open Config` : 'Agent loading — open Config'}
          title={agentText ? `Agent: ${agentText} — open Config` : 'Agent loading — open Config'}
        >
          <SparkIcon size={13} className="rail-icon" />
          <span className="chat-rail-value">{agentText ?? '…'}</span>
        </button>
      )}

      {prefs.model && (
        <button
          type="button"
          className={`chat-rail-seg chat-rail-seg-model${modelText ? '' : ' is-placeholder'}`}
          onClick={() => open('config')}
          disabled={!canOpen}
          aria-label={modelText ? `Model ${modelText} — open Config` : 'Model loading — open Config'}
          title={modelText ? `Model: ${modelText} — open Config` : 'Model loading — open Config'}
        >
          <CodeIcon size={13} className="rail-icon" />
          <span className="chat-rail-value">{modelText ?? '…'}</span>
        </button>
      )}

      {prefs.context && !override && (
        <div className="chat-rail-ctx">
          <ContextRing />
        </div>
      )}

      <button
        type="button"
        className="chat-rail-menu-btn"
        onClick={(e) => setMenuAnchor((prev) => (prev ? null : e.currentTarget))}
        aria-label="Choose status rail segments"
        title="Choose status rail segments"
        aria-haspopup="menu"
        aria-expanded={menuAnchor !== null}
      >
        <EllipsisIcon size={15} />
      </button>

      {menuAnchor && (
        <PopoverMenu anchor={menuAnchor} onClose={() => setMenuAnchor(null)}>
          <div className="rail-menu-heading">Status rail</div>
          {SEGMENTS.map((seg) => {
            const shown = prefs[seg.key];
            return (
              <button
                key={seg.key}
                type="button"
                role="menuitemcheckbox"
                aria-checked={shown}
                className="menu-item rail-menu-item"
                onClick={() => toggle(seg.key)}
              >
                <span className="rail-menu-check" aria-hidden>
                  {shown && <CheckIcon size={14} />}
                </span>
                <span>{seg.label}</span>
              </button>
            );
          })}
        </PopoverMenu>
      )}
    </div>
  );
}
