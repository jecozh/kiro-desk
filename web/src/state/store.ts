import { create } from 'zustand';
import {
  commitDraft,
  emptyObservabilitySnapshot,
  foldSessionUpdate,
  settleTools,
  stripAttachmentsLine,
  type AgentMode,
  type KiroDeskEvent,
  type MessageAttachment,
  type PromptContentBlock,
  type ModelInfo,
  type ObservabilitySnapshot,
  type PermissionMode,
  type ChatDetail,
  type ChatSummary,
  type OfficeAgent,
  type OfficeSessionView,
  type ProjectSummary,
  type SubagentSummary,
  type TranscriptItem,
  type TranscriptToolCall,
} from '@kiro-desk/shared';

import { bumpChatToTop, clearProject, upsertChat } from './chats.js';
import { removeProject, sortProjects, upsertProject } from './projects.js';
import {
  loadSplitView,
  pickSplitChat,
  resolveSplitSecondary,
  saveSplitView,
  type SplitPaneId,
} from './splitView.js';
import { classifyTurnFailure } from '../util/turnFailure.js';
import { uuid } from '../util/uuid.js';
import type { ConnStatus } from '../api/SessionSocket.js';
import type { UpdateCheckResult } from '../util/desktop.js';

export type ToolCallView = TranscriptToolCall;

export type WorkspaceTab = 'files' | 'changes' | 'artifacts' | 'workflow' | 'config';

export type PreviewMode = 'dock' | 'modal' | 'window';

interface PendingMessage {
  id: string;
  text: string;
  attachments?: MessageAttachment[];
  /** Exactly what was sent, so a retry re-sends it rather than rebuilding from the text. */
  content: PromptContentBlock[];
  status: 'sending' | 'failed';
  error?: string;
  /** Sent into the running turn rather than as a prompt of its own. */
  steer?: boolean;
}

export interface ChatNotice {
  title: string;
  fix?: string;
  detail: string;
}

export interface QueuedPrompt {
  id: string;
  text: string;
}

/** Live state of one chat, derived from the shared office feed. */
export interface ChatStatus {
  running: boolean;
  waitingFor?: 'choice' | 'permission';
  /** Its main agent failed or stopped. */
  stopped: boolean;
}

/** Replaces the status map from a full office snapshot, so chats that left the feed go idle. */
function deriveChatStatus(sessions: OfficeSessionView[]): Record<string, ChatStatus> {
  const statuses: Record<string, ChatStatus> = {};
  for (const session of sessions) {
    const main = session.agents.find((agent) => agent.role === 'main');
    statuses[session.chatId] = {
      running: session.running,
      ...(session.waitingFor ? { waitingFor: session.waitingFor } : {}),
      stopped: main?.status === 'failed' || main?.status === 'stopped',
    };
  }
  return statuses;
}

export interface KiroDeskState {
  chats: ChatSummary[];
  /** Most recently used first. */
  projects: ProjectSummary[];
  /** False until the first project list lands, so an unknown id in the URL is not judged early. */
  projectsLoaded: boolean;
  /** The project a draft will create its chat in; null is Scratch. Follows the URL. */
  draftProjectId: string | null;
  /** Whether the next draft chat should be created as a temporary (ephemeral) chat. */
  draftEphemeral: boolean;
  models: ModelInfo[];
  agents: AgentMode[];
  defaultAgentId: string;

  activeId: string | null;
  chatId: string | null;
  /** Session whose detail is being fetched; null once loadDetail lands. */
  loadingChatId: string | null;
  modes: AgentMode[];
  currentModeId?: string;
  currentModelId?: string;
  /** The chat's effort level. Unset in a draft until one is picked, so the model's
   *  default applies. */
  currentEffort?: string;
  items: TranscriptItem[];
  /** Highest event seq already folded into items, so a replayed event can't
   *  append a second copy of the same message or tool call. */
  appliedSeq: number;
  remainingOlder: number;
  observability: ObservabilitySnapshot;
  subagents: SubagentSummary[];
  /** The open chat's office projection, from its snapshot and `office_changed` events. */
  officeAgents: OfficeAgent[];
  officeLive: boolean;
  /** Every chat's live state from the shared office feed, keyed by chatId. */
  chatStatus: Record<string, ChatStatus>;
  /** Bumps whenever a chat detail lands (including a resync), so office pages refetch. */
  officeRefreshKey: number;
  fsVersion: Record<string, number>;
  watchedPaths: string[];
  streamingText: string;
  streamingThought: string;
  pending: PendingMessage[];
  chatNotice: ChatNotice | null;
  connStatus: ConnStatus;
  createError: string | null;
  reloadingId: string | null;
  previewPath: string | null;
  /** Optional 1-based line the preview should scroll to and highlight. */
  previewLine: number | null;
  /** Where the preview is hosted: the docked pane, a modal, or a popped-out window. */
  previewMode: PreviewMode;
  /** Set by "Reveal in file tree": FileTree expands ancestors and selects this path. */
  revealTarget: { path: string; nonce: number } | null;
  /** Text queued for the composer (e.g. from "Ask Kiro"); the composer clears it once inserted.
   *  `replace` swaps the whole value instead of appending, for prefill actions. */
  composerInsert: { id: number; text: string; replace?: boolean } | null;
  workspacePanelOpen: boolean;
  workspacePanelTab: WorkspaceTab;
  /** Whether the integrated terminal drawer is open (wired by the terminal task). */
  terminalOpen: boolean;
  /** Branch of the active chat's cwd (or the draft project), filled by the existing git fetches. */
  gitBranch: string | null;
  /** True once a branch lookup for the active chat or draft has resolved. */
  gitBranchLoaded: boolean;
  /** Bumps when a command asks the Changes tab to refetch git status. */
  gitRefreshKey: number;
  /** Latest background desktop update check, for the sidebar badge and Settings card. */
  desktopUpdate: UpdateCheckResult | null;
  /** Follow-up prompts queued while a turn runs, dispatched FIFO once turns finish. */
  promptQueue: QueuedPrompt[];
  /** Whether the second (read-only) pane renders beside the chat on desktop. */
  splitOpen: boolean;
  /** The chat shown in the second pane; remembered while the split is closed. */
  splitChatId: string | null;
  /** The pane that owns the workspace panel and status rail focus. */
  splitFocused: SplitPaneId;

  bumpFsPath: (path: string) => void;
  setWatchedPaths: (paths: string[]) => void;
  setChats: (s: ChatSummary[]) => void;
  setProjects: (p: ProjectSummary[]) => void;
  upsertProject: (p: ProjectSummary) => void;
  /** Drops the project and moves its chats to Scratch, as the server does. */
  removeProject: (id: string) => void;
  setDraftProject: (id: string | null) => void;
  setDraftEphemeral: (ephemeral: boolean) => void;
  setModels: (m: ModelInfo[]) => void;
  setAgents: (a: AgentMode[], defaultAgentId: string) => void;
  setLoadingChat: (id: string | null) => void;
  loadDetail: (d: ChatDetail, opts?: { keepPending?: boolean }) => void;
  prependItems: (older: TranscriptItem[]) => void;
  clearActive: () => void;
  newChatId: () => string;
  applyEvent: (e: KiroDeskEvent) => void;
  addPending: (pending: Omit<PendingMessage, 'status'>) => void;
  markPendingFailed: (id: string, error?: string) => void;
  dropPending: (id: string) => void;
  dismissChatNotice: () => void;
  setChatNotice: (notice: ChatNotice) => void;
  setConnStatus: (status: ConnStatus) => void;
  setCreateError: (message: string | null) => void;
  setReloadingId: (id: string | null) => void;
  openFilePreview: (path: string, line?: number | null, mode?: PreviewMode) => void;
  insertIntoComposer: (text: string) => void;
  prefillComposer: (text: string) => void;
  clearComposerInsert: () => void;
  setWorkspacePanelOpen: (open: boolean) => void;
  setWorkspacePanelTab: (tab: WorkspaceTab) => void;
  setGitBranch: (branch: string | null, loaded?: boolean) => void;
  setTerminalOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  refreshGit: () => void;
  setDesktopUpdate: (update: UpdateCheckResult | null) => void;
  openWorkspaceTab: (tab: WorkspaceTab) => void;
  toggleWorkspacePanel: () => void;
  revealInFileTree: (path: string) => void;
  enqueuePrompt: (text: string) => void;
  updateQueuedPrompt: (id: string, text: string) => void;
  removeQueuedPrompt: (id: string) => void;
  shiftQueuedPrompt: () => QueuedPrompt | null;
  clearPromptQueue: () => void;
  closeFilePreview: () => void;
  setSubagents: (subagents: SubagentSummary[]) => void;
  setOfficeSnapshot: (snapshot: { live: boolean; agents: OfficeAgent[] }) => void;
  setOfficeSessions: (sessions: OfficeSessionView[]) => void;
  markCancelling: () => void;
  setCurrentModel: (modelId: string) => void;
  setCurrentEffort: (effortLevel: string | undefined) => void;
  setCurrentAgent: (modeId: string) => void;
  setCompacting: (compacting: boolean) => void;
  markPendingSending: (id: string) => void;
  renameChatRow: (id: string, title: string) => void;
  pinChatRow: (id: string, pinned: boolean) => void;
  setChatArchived: (id: string, archived: boolean) => void;
  setChatIconRow: (id: string, icon: string | null) => void;
  setChatPermissionMode: (chatId: string, mode: PermissionMode) => void;
  openSplit: (chatId: string) => void;
  toggleSplit: (fallbackChatId?: string | null) => void;
  closeSplit: () => void;
  setSplitChat: (chatId: string) => void;
  focusSplitPane: (pane: SplitPaneId) => void;
}

const initialSplit = loadSplitView();

export const useStore = create<KiroDeskState>((set, get) => ({
  chats: [],
  projects: [],
  projectsLoaded: false,
  draftProjectId: null,
  draftEphemeral: false,
  models: [],
  agents: [],
  defaultAgentId: 'vibe',
  activeId: null,
  chatId: null,
  loadingChatId: null,
  modes: [],
  items: [],
  appliedSeq: 0,
  remainingOlder: 0,
  observability: emptyObservabilitySnapshot(),
  subagents: [],
  officeAgents: [],
  officeLive: false,
  chatStatus: {},
  officeRefreshKey: 0,
  fsVersion: {},
  watchedPaths: [],
  streamingText: '',
  streamingThought: '',
  pending: [],
  chatNotice: null,
  connStatus: 'closed',
  createError: null,
  reloadingId: null,
  previewPath: null,
  previewLine: null,
  previewMode: 'dock',
  revealTarget: null,
  composerInsert: null,
  workspacePanelOpen: false,
  workspacePanelTab: 'files',
  terminalOpen: false,
  gitBranch: null,
  gitBranchLoaded: false,
  gitRefreshKey: 0,
  desktopUpdate: null,
  promptQueue: [],
  splitOpen: initialSplit.open,
  splitChatId: initialSplit.chatId,
  splitFocused: 'primary',

  setConnStatus: (connStatus) => set({ connStatus }),
  setCreateError: (createError) => set({ createError }),
  setReloadingId: (reloadingId) => set({ reloadingId }),

  openFilePreview: (previewPath, previewLine = null, previewMode = 'dock') =>
    set({
      previewPath,
      previewLine: previewPath ? previewLine : null,
      previewMode: previewPath ? previewMode : 'dock',
    }),
  closeFilePreview: () => set({ previewPath: null, previewLine: null, previewMode: 'dock' }),
  insertIntoComposer: (text) => set((s) => ({ composerInsert: { id: (s.composerInsert?.id ?? 0) + 1, text } })),
  prefillComposer: (text) =>
    set((s) => ({ composerInsert: { id: (s.composerInsert?.id ?? 0) + 1, text, replace: true } })),
  clearComposerInsert: () => set({ composerInsert: null }),
  setWorkspacePanelOpen: (workspacePanelOpen) => set({ workspacePanelOpen }),
  setWorkspacePanelTab: (workspacePanelTab) => set({ workspacePanelTab }),
  setGitBranch: (gitBranch, loaded = true) => set({ gitBranch, gitBranchLoaded: loaded }),
  setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
  toggleTerminal: () => set((s) => ({ terminalOpen: !s.terminalOpen })),
  refreshGit: () => set((s) => ({ gitRefreshKey: s.gitRefreshKey + 1 })),
  setDesktopUpdate: (desktopUpdate) => set({ desktopUpdate }),
  openWorkspaceTab: (workspacePanelTab) => set({ workspacePanelOpen: true, workspacePanelTab }),
  toggleWorkspacePanel: () => set((s) => ({ workspacePanelOpen: !s.workspacePanelOpen })),
  revealInFileTree: (path) =>
    set((s) => ({
      workspacePanelOpen: true,
      workspacePanelTab: 'files',
      revealTarget: { path, nonce: (s.revealTarget?.nonce ?? 0) + 1 },
    })),
  enqueuePrompt: (text) => {
    const clean = text.trim();
    if (!clean) return;
    set((s) => ({ promptQueue: [...s.promptQueue, { id: uuid(), text: clean }] }));
  },
  updateQueuedPrompt: (id, text) => {
    const clean = text.trim();
    set((s) => ({
      promptQueue: clean
        ? s.promptQueue.map((item) => (item.id === id ? { ...item, text: clean } : item))
        : s.promptQueue.filter((item) => item.id !== id),
    }));
  },
  removeQueuedPrompt: (id) =>
    set((s) => ({ promptQueue: s.promptQueue.filter((item) => item.id !== id) })),
  shiftQueuedPrompt: () => {
    const queue = get().promptQueue;
    if (queue.length === 0) return null;
    const [first, ...rest] = queue;
    set({ promptQueue: rest });
    return first ?? null;
  },
  clearPromptQueue: () => set({ promptQueue: [] }),
  setSubagents: (subagents) => set({ subagents }),
  setOfficeSnapshot: ({ live, agents }) => set({ officeAgents: agents, officeLive: live }),
  setOfficeSessions: (sessions) => set({ chatStatus: deriveChatStatus(sessions) }),

  markCancelling: () =>
    set((s) =>
      s.observability.turnStatus === 'running'
        ? { observability: { ...s.observability, turnStatus: 'cancelling' } }
        : {},
    ),

  setCurrentModel: (currentModelId) => set({ currentModelId }),
  setCurrentEffort: (currentEffort) => set({ currentEffort }),

  setCurrentAgent: (modeId) =>
    set((s) => ({
      currentModeId: modeId,
      chats: s.activeId
        ? s.chats.map((sess) =>
            sess.chatId === s.activeId ? { ...sess, agentId: modeId } : sess,
          )
        : s.chats,
    })),

  setCompacting: (compacting) =>
    set((s) =>
      s.observability.compacting === compacting
        ? {}
        : { observability: { ...s.observability, compacting } },
    ),

  markPendingSending: (id) =>
    set((s) => ({
      pending: s.pending.map((p) =>
        p.id === id ? { ...p, status: 'sending' as const, error: undefined } : p,
      ),
    })),

  renameChatRow: (id, title) =>
    set((s) => ({
      chats: s.chats.map((sess) =>
        sess.chatId === id ? { ...sess, title } : sess,
      ),
    })),

  pinChatRow: (id, pinned) =>
    set((s) => ({
      chats: s.chats.map((sess) => (sess.chatId === id ? { ...sess, pinned } : sess)),
    })),

  setChatArchived: (id, archived) =>
    set((s) => ({
      chats: s.chats.map((sess) =>
        sess.chatId === id ? { ...sess, archived } : sess,
      ),
    })),

  setChatIconRow: (id, icon) =>
    set((s) => ({
      chats: s.chats.map((sess) =>
        sess.chatId === id ? { ...sess, icon } : sess,
      ),
    })),

  setChatPermissionMode: (chatId, mode) =>
    set((s) => ({
      chats: s.chats.map((sess) =>
        sess.chatId === chatId ? { ...sess, permissionMode: mode } : sess,
      ),
    })),

  openSplit: (chatId) => {
    const s = get();
    if (resolveSplitSecondary(s.chats, s.activeId, { open: true, chatId }) === null) return;
    set({ splitOpen: true, splitChatId: chatId });
    saveSplitView({ open: true, chatId });
  },

  toggleSplit: (fallbackChatId = null) => {
    const s = get();
    const current = resolveSplitSecondary(s.chats, s.activeId, {
      open: s.splitOpen,
      chatId: s.splitChatId,
    });
    if (current !== null) {
      set({ splitOpen: false, splitFocused: 'primary' });
      saveSplitView({ open: false, chatId: s.splitChatId });
      return;
    }
    const candidates: Array<string | null> = [
      fallbackChatId,
      s.splitChatId,
      pickSplitChat(s.chats, s.activeId),
    ];
    const chatId =
      candidates.find(
        (id) => resolveSplitSecondary(s.chats, s.activeId, { open: true, chatId: id }) !== null,
      ) ?? null;
    if (!chatId) return;
    set({ splitOpen: true, splitChatId: chatId, splitFocused: 'primary' });
    saveSplitView({ open: true, chatId });
  },

  closeSplit: () => {
    const s = get();
    set({ splitOpen: false, splitFocused: 'primary' });
    saveSplitView({ open: false, chatId: s.splitChatId });
  },

  setSplitChat: (chatId) => {
    if (!chatId) return;
    const s = get();
    set({ splitChatId: chatId });
    saveSplitView({ open: s.splitOpen, chatId });
  },

  focusSplitPane: (splitFocused) =>
    set((s) => (s.splitFocused === splitFocused ? {} : { splitFocused })),

  bumpFsPath: (path) =>
    set((s) => ({ fsVersion: { ...s.fsVersion, [path]: (s.fsVersion[path] ?? 0) + 1 } })),
  setWatchedPaths: (watchedPaths) => set({ watchedPaths }),

  setChats: (chats) => set({ chats }),
  setProjects: (projects) => set({ projects: sortProjects(projects), projectsLoaded: true }),
  upsertProject: (project) => set((s) => ({ projects: upsertProject(s.projects, project) })),
  removeProject: (id) =>
    set((s) => ({
      projects: removeProject(s.projects, id),
      chats: clearProject(s.chats, id),
      draftProjectId: s.draftProjectId === id ? null : s.draftProjectId,
    })),
  setDraftProject: (draftProjectId) => set({ draftProjectId }),
  setDraftEphemeral: (draftEphemeral) => set({ draftEphemeral }),
  setModels: (models) => set({ models }),
  setAgents: (agents, defaultAgentId) => set({ agents, defaultAgentId }),
  setLoadingChat: (loadingChatId) => set({ loadingChatId }),

  loadDetail: (d, opts) =>
    set((s) => ({
      activeId: d.summary.chatId,
      chatId: d.summary.chatId,
      loadingChatId: null,
      chats: upsertChat(s.chats, d.summary),
      modes: d.modes,
      currentModeId: d.currentModeId,
      currentModelId: d.summary.modelId,
      currentEffort: d.summary.effortLevel,
      observability: d.observability,
      items: d.transcript,
      appliedSeq: d.head,
      remainingOlder: Math.max(0, d.transcriptTotal - d.transcript.length),
      streamingText: '',
      streamingThought: '',
      pending: opts?.keepPending ? s.pending : [],
      promptQueue: s.activeId !== d.summary.chatId ? [] : s.promptQueue,
      workspacePanelTab: s.activeId !== d.summary.chatId ? 'files' : s.workspacePanelTab,
      chatNotice: null,
      subagents: [],
      officeAgents: [],
      officeLive: false,
      officeRefreshKey: s.officeRefreshKey + 1,
      gitBranch: d.summary.gitBranch ?? null,
      gitBranchLoaded: d.summary.gitBranch !== undefined,
    })),

  prependItems: (older) =>
    set((s) => ({
      items: [...older, ...s.items],
      remainingOlder: Math.max(0, s.remainingOlder - older.length),
    })),

  newChatId: () => {
    const chatId = uuid();
    set({ chatId });
    return chatId;
  },

  clearActive: () =>
    set({
      activeId: null,
      loadingChatId: null,
      modes: [],
      items: [],
      appliedSeq: 0,
      remainingOlder: 0,
      observability: emptyObservabilitySnapshot(),
      streamingText: '',
      streamingThought: '',
      pending: [],
      promptQueue: [],
      draftEphemeral: false,
      chatNotice: null,
      currentModeId: undefined,
      currentModelId: undefined,
      currentEffort: undefined,
      previewPath: null,
      previewLine: null,
      previewMode: 'dock',
      revealTarget: null,
      workspacePanelTab: 'files',
      gitBranch: null,
      gitBranchLoaded: false,
      subagents: [],
      officeAgents: [],
      officeLive: false,
    }),

  dismissChatNotice: () => set({ chatNotice: null }),
  setChatNotice: (chatNotice) => set({ chatNotice }),

  addPending: (pending) =>
    set((s) => ({ pending: [...s.pending, { ...pending, status: 'sending' }] })),
  dropPending: (id) => set((s) => ({ pending: s.pending.filter((p) => p.id !== id) })),
  markPendingFailed: (id, error) =>
    set((s) => ({
      pending: s.pending.map((p) =>
        p.id === id ? { ...p, status: 'failed' as const, error } : p,
      ),
    })),

  applyEvent: (e) => {
    const state = get();
    const p = e.payload;

    // Events are strictly ordered per session; a dropped connection can
    // re-deliver, so drop anything at or below the high-water mark.
    if (e.seq <= state.appliedSeq) return;
    set({ appliedSeq: e.seq });

    switch (p.kind) {
      case 'turn_started': {
        const rawText = p.prompt
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map((b) => b.text)
          .join('');
        const text = stripAttachmentsLine(rawText);
        // Turns are serialized server-side, so this echoes the oldest pending send.
        const sendingIdx = state.pending.findIndex((pm) => pm.status === 'sending' && !pm.steer);
        const bumpedAt = new Date(e.ts).toISOString();
        const chats = bumpChatToTop(state.chats, e.chatId, bumpedAt);
        set({
          items: [
            ...state.items,
            {
              type: 'message',
              message: {
                id: `u-${e.seq}`,
                role: 'user',
                text,
                timestamp: e.ts,
                attachments: p.attachments,
              },
            },
          ],
          pending:
            sendingIdx === -1
              ? state.pending
              : state.pending.filter((_, i) => i !== sendingIdx),
          chats,
          streamingText: '',
          observability: { ...state.observability, turnStatus: 'running' },
        });
        break;
      }

      case 'session_update': {
        const next = foldSessionUpdate(state, p.update, e.seq, e.ts, state.currentModelId);
        if (next !== state) {
          set({
            items: next.items,
            streamingText: next.streamingText,
            streamingThought: next.streamingThought,
          });
        }
        break;
      }

      case 'turn_ended': {
        const committed = commitDraft(state, `s-${e.seq}`, e.ts, state.currentModelId);
        const ended: TranscriptItem[] =
          p.stopReason === 'cancelled'
            ? [...settleTools(committed), { type: 'turn_interrupted', id: `int-${e.seq}`, timestamp: e.ts }]
            : committed;
        set({
          items: p.stats ? [...ended, { type: 'turn_stats', id: `ts-${e.seq}`, ...p.stats }] : ended,
          chatNotice: null,
          streamingText: '',
          streamingThought: '',
          observability: { ...state.observability, turnStatus: 'idle', waitingChoice: undefined, waitingPermission: undefined },
        });
        break;
      }

      case 'turn_error': {
        const failure = classifyTurnFailure(p.message);
        set({
          items: [
            ...settleTools(commitDraft(state, `s-${e.seq}`, e.ts, state.currentModelId)),
            { type: 'turn_error', id: `err-${e.seq}`, message: p.message, timestamp: e.ts },
          ],
          chatNotice: failure.sessionWide
            ? { title: failure.title, fix: failure.fix, detail: p.message }
            : state.chatNotice,
          streamingText: '',
          streamingThought: '',
          observability: { ...state.observability, turnStatus: 'idle', waitingChoice: undefined, waitingPermission: undefined },
        });
        break;
      }

      case 'subagents_changed':
        set({ subagents: p.subagents });
        break;

      case 'office_changed':
        set({ officeAgents: p.agents, officeLive: true });
        break;

      case 'metadata':
        set({
          observability: {
            ...state.observability,
            contextUsagePercentage:
              p.params.contextUsagePercentage ?? state.observability.contextUsagePercentage,
            contextBreakdown: p.params.contextBreakdown ?? state.observability.contextBreakdown,
            sessionCredits: p.params.sessionCredits ?? state.observability.sessionCredits,
          },
        });
        break;

      case 'settings_changed':
        set({
          currentModelId: p.modelId ?? state.currentModelId,
          currentEffort: p.effortLevel ?? undefined,
          chats: state.chats.map((c) =>
            c.chatId === e.chatId
              ? { ...c, modelId: p.modelId ?? c.modelId, effortLevel: p.effortLevel ?? undefined }
              : c,
          ),
        });
        break;

      case 'steer_injected':
        // Shown where the model read it, after what the turn had said so far.
        set({
          items: [
            ...commitDraft(state, `s-${e.seq}`, e.ts, state.currentModelId),
            { type: 'message', message: { id: `s-${e.seq}`, role: 'user', text: p.text, timestamp: e.ts, steer: true } },
          ],
          streamingText: '',
          streamingThought: '',
          pending: state.pending.filter((pm) => pm.id !== p.clientId),
        });
        break;

      case 'steer_dropped':
        if (p.clientId) state.markPendingFailed(p.clientId, 'The turn ended before Kiro Desk read this. Retry to send it.');
        break;

      case 'choice_waiting':
        set({ observability: { ...state.observability, waitingChoice: p.toolCallId } });
        break;

      case 'choice_settled':
        // A message typed while the choice waited answered it, so its copy goes.
        set({
          observability:
            state.observability.waitingChoice === p.toolCallId
              ? { ...state.observability, waitingChoice: undefined }
              : state.observability,
          pending: p.clientId ? state.pending.filter((pm) => pm.id !== p.clientId) : state.pending,
        });
        break;

      case 'permission_waiting':
        set({ observability: { ...state.observability, waitingPermission: p.permission } });
        break;

      case 'permission_settled':
        if (state.observability.waitingPermission?.requestId === p.requestId) {
          set({ observability: { ...state.observability, waitingPermission: undefined } });
        }
        break;

      case 'prompt_id': {
        // Names the prompt of the running turn, which is the last user message.
        const items = [...state.items];
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i]!;
          if (it.type === 'message' && it.message.role === 'user' && !it.message.steer) {
            if (!it.message.messageId) {
              items[i] = { ...it, message: { ...it.message, messageId: p.messageId } };
              set({ items });
            }
            break;
          }
        }
        break;
      }

      case 'compaction': {
        const done = p.params.status.type !== 'started';
        const summary = p.params.summary ?? '';
        set({
          observability: { ...state.observability, compacting: !done },
          items:
            done && summary.trim()
              ? [
                  ...state.items,
                  { type: 'compaction', id: `c-${e.seq}`, summary, timestamp: e.ts },
                ]
              : state.items,
        });
        break;
      }

      case 'process_exited':
        // Also clears compacting: a dead process never sends the completion that
        // normally would, and while set it disables the composer.
        set({
          observability: {
            ...state.observability,
            turnStatus: 'idle',
            compacting: false,
            waitingChoice: undefined,
            waitingPermission: undefined,
          },
        });
        break;
    }
  },
}));
