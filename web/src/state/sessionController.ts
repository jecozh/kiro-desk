import type {
  AgentsResponse,
  CreateChatRequest,
  CreateProjectRequest,
  ModelsResponse,
  PermissionMode,
  ProjectListResponse,
  ProjectSummary,
  MessageAttachment,
  PromptContentBlock,
  ChatDetail,
  ChatListResponse,
} from '@kiro-desk/shared';
import { ATTACHMENTS_PREFIX, sanitizeTitle, stripAttachmentsLine } from '@kiro-desk/shared';
import { api } from '../api/rest.js';
import { SessionSocket, type SessionSocketHandlers } from '../api/SessionSocket.js';
import { DRAFT_PATH, pathForChat, pathForProjectDraft } from '../util/route.js';
import { useStore, type KiroDeskState } from './store.js';

export type CreateOpts = Omit<CreateChatRequest, 'freshWorkspace'>;

export interface SessionApi {
  listChats(): Promise<ChatListResponse>;
  getChat(id: string): Promise<ChatDetail>;
  createChat(req: CreateChatRequest): Promise<ChatDetail>;
  adoptExternalSession(sessionId: string): Promise<ChatDetail>;
  deleteChat(id: string): Promise<unknown>;
  renameChat(id: string, title: string): Promise<unknown>;
  pinChat(id: string, pinned: boolean): Promise<unknown>;
  archiveChat?(id: string, archived: boolean): Promise<unknown>;
  setChatIcon?(id: string, icon: string | null): Promise<unknown>;
  reloadChat(id: string): Promise<ChatDetail>;
  branchChat(id: string, messageId: string): Promise<ChatDetail>;
  rewindChat(id: string, messageId: string): Promise<ChatDetail>;
  revertCheckpoint?(id: string, messageId: string): Promise<ChatDetail>;
  setPermissionMode?(id: string, mode: PermissionMode): Promise<{ ok: boolean; mode: PermissionMode }>;
  models(): Promise<ModelsResponse>;
  agents(): Promise<AgentsResponse>;
  listProjects(): Promise<ProjectListResponse>;
  createProject(req: CreateProjectRequest): Promise<ProjectSummary>;
  renameProject(id: string, name: string): Promise<unknown>;
  deleteProject(id: string): Promise<unknown>;
}

export interface ControlledSocket {
  connect(): void;
  close(): void;
  reset(head: number): void;
  prompt(content: PromptContentBlock[], attachments?: MessageAttachment[], retry?: boolean): boolean;
  steer(text: string, clientId: string): boolean;
  choice(toolCallId: string, answer: string): boolean;
  permission?(requestId: string, optionId?: string, cancelled?: boolean): boolean;
  cancel(): void;
  setMode(modeId: string): void;
  setModel(modelId: string): void;
  setEffort(effortLevel: string): void;
  watchPaths(paths: string[]): void;
  execCommand(command: string): void;
}

export type CreateSocket = (
  chatId: string,
  handlers: SessionSocketHandlers,
  startCursor: number,
) => ControlledSocket;

export interface ControllerHost {
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  onLock: () => void;
}

export interface ControllerOptions {
  api?: SessionApi;
  createSocket?: CreateSocket;
  listCoalesceMs?: number;
  turnEndedRefreshMs?: number;
  compactTimeoutMs?: number;
}

// Human names for control actions, so a rejection reads as "Model change failed: ..."
// instead of the wire action name.
const ACTION_LABEL: Record<string, string> = {
  prompt: 'Message',
  cancel: 'Stop',
  set_mode: 'Agent change',
  set_model: 'Model change',
  set_effort: 'Effort change',
  steer: 'Message',
  permission: 'Permission decision',
  exec_command: 'Command',
};

/** kiro's refusal when another program holds the session: "This session is loaded in another
 *  program, <client> (pid N), ..." (error class SessionHeldElsewhereError). Matched by its words
 *  only: -32000 is kiro's code for any server error. */
const SESSION_HELD = /another program|held elsewhere|SessionHeld/i;
const SESSION_HELD_WORDS = 'This session is open in another program (kiro CLI or the IDE). Close it there, then retry.';

/** The reason shown under a message kiro refused. A refusal because the session is open elsewhere
 *  gets a plain sentence, with kiro's own text kept after it. */
export function friendlyPromptError(reason: string): string {
  return SESSION_HELD.test(reason) ? `${SESSION_HELD_WORDS} (kiro said: ${reason})` : reason;
}

/** How long a prefetched chat detail is used for. Past this it is fetched again. */
const PREFETCH_TTL_MS = 10_000;

// Chats deleted at once by a bulk delete.
const DELETE_BATCH = 4;

export class SessionController {
  private readonly api: SessionApi;
  private readonly createSocket: CreateSocket;
  private readonly listCoalesceMs: number;
  private readonly turnEndedRefreshMs: number;
  private readonly compactTimeoutMs: number;

  private host: ControllerHost | null = null;
  private socket: ControlledSocket | null = null;
  private openTarget: string | null = null;
  private handledRoute: string | null | undefined = undefined;
  private isDraft = false;
  private lastSent: string | null = null;
  private lastSteer: string | null = null;
  private msgSeq = 0;
  private firstPrompt: {
    id: string;
    content: PromptContentBlock[];
    attachments?: MessageAttachment[];
  } | null = null;
  private lastCreateOpts: CreateOpts | null = null;
  private listSeq = 0;
  private listTimer: ReturnType<typeof setTimeout> | null = null;
  /** A chat's detail fetched when the pointer reached its row, before the click. */
  private prefetched: { id: string; at: number; detail: Promise<ChatDetail> } | null = null;

  constructor(opts: ControllerOptions = {}) {
    this.api = opts.api ?? api;
    this.createSocket =
      opts.createSocket ?? ((id, handlers, cursor) => new SessionSocket(id, handlers, cursor));
    this.listCoalesceMs = opts.listCoalesceMs ?? 150;
    this.turnEndedRefreshMs = opts.turnEndedRefreshMs ?? 1200;
    this.compactTimeoutMs = opts.compactTimeoutMs ?? 120_000;
  }

  attach(host: ControllerHost): void {
    this.host = host;
  }

  private get state() {
    return useStore.getState();
  }

  /* Within listCoalesceMs, calls collapse into one request; only the newest reply
     is applied, so a late answer from before a session was named can't undo its title. */
  refreshSessions(): void {
    if (this.listTimer !== null) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = null;
      const seq = ++this.listSeq;
      this.api
        .listChats()
        .then((r) => {
          if (seq === this.listSeq) this.state.setChats(r.chats);
        })
        .catch(() => {});
    }, this.listCoalesceMs);
  }

  loadPickers(): void {
    void this.api
      .models()
      .then((r) => this.state.setModels(r.models))
      .catch(() => {});
    void this.api
      .agents()
      .then((r) => this.state.setAgents(r.agents, r.defaultAgentId))
      .catch(() => {});
    this.refreshProjects();
  }

  /** Reloads the project list. Quiet on failure: the sidebar keeps what it has. */
  private refreshProjects(): void {
    void this.api
      .listProjects()
      .then((r) => this.state.setProjects(r.projects))
      .catch(() => {});
  }


  syncRoute(routeSessionId: string | null, isDraft: boolean): void {
    this.isDraft = isDraft;
    if (isDraft && !this.state.chatId) this.state.newChatId();
    if (this.handledRoute === routeSessionId) return;
    this.handledRoute = routeSessionId;
    if (routeSessionId) {
      void this.openChat(routeSessionId);
    } else {
      this.openTarget = null;
      this.closeSocket();
      const continuingDraft = this.state.activeId === null && this.state.chatId !== null;
      this.state.clearActive();
      if (!continuingDraft) this.state.newChatId();
      this.refreshSessions();
    }
  }

  closeSocket(): void {
    this.socket?.close();
    this.socket = null;
  }

  async openChat(id: string, adopted?: ChatDetail): Promise<void> {
    if (this.state.activeId === id) return;
    this.openTarget = id;
    this.closeSocket();
    this.state.setConnStatus('connecting');
    if (!adopted) this.state.setLoadingChat(id);

    let detail: ChatDetail;
    if (adopted) {
      detail = adopted;
    } else {
      try {
        const early = this.takePrefetch(id);
        // A failed prefetch is tried again rather than shown as a failed open.
        detail = early
          ? await early.catch(() => this.api.getChat(id))
          : await this.api.getChat(id);
      } catch (err) {
        if (this.openTarget !== id) return;
        this.state.setConnStatus('closed');
        this.state.setLoadingChat(null);
        console.error('open session failed:', err);
        this.host?.navigate('/', { replace: true });
        return;
      }
    }
    if (this.openTarget !== id) return;
    this.state.loadDetail(detail, { keepPending: Boolean(adopted) });

    // Archived chats are read-only: never open a socket or spawn a kiro process.
    if (detail.summary.archived) {
      this.socket = null;
      this.state.setConnStatus('closed');
      return;
    }
    this.connectSocket(id, detail.head);
  }

  private connectSocket(id: string, head: number): void {
    this.socket = this.createSocket(id, this.socketHandlers(id), head);
    this.socket.connect();
  }

  /** Starts fetching a chat's detail so a click on it opens sooner. A detail a few
   *  seconds old is still correct: the socket replays every event after its head. */
  prefetchChat(id: string): void {
    if (id === this.state.activeId || id === this.openTarget) return;
    const p = this.prefetched;
    if (p && p.id === id && Date.now() - p.at < PREFETCH_TTL_MS) return;
    const detail = this.api.getChat(id);
    detail.catch(() => {});
    this.prefetched = { id, at: Date.now(), detail };
  }

  private takePrefetch(id: string): Promise<ChatDetail> | null {
    const p = this.prefetched;
    this.prefetched = null;
    return p && p.id === id && Date.now() - p.at < PREFETCH_TTL_MS ? p.detail : null;
  }

  /** Forgets a prefetched detail that a change to the chat has made out of date. */
  private dropPrefetch(id: string): void {
    if (this.prefetched?.id === id) this.prefetched = null;
  }

  private socketHandlers(id: string): SessionSocketHandlers {
    return {
      onEvent: (e) => {
        const fresh = e.seq > this.state.appliedSeq;
        this.state.applyEvent(e);
        if (!fresh) return;
        if (e.payload.kind === 'turn_started' || e.payload.kind === 'title_changed') this.refreshSessions();
        // The chat moved to another kiro session, so its transcript is refetched.
        if (e.payload.kind === 'history_replaced') void this.refetch(id);
        // kiro persists the session shortly after a turn ends; this delay waits for that.
        if (e.payload.kind === 'turn_ended') {
          setTimeout(() => this.refreshSessions(), this.turnEndedRefreshMs);
          this.dispatchNextQueuedPrompt(id, e.payload.stopReason);
        }
      },
      onStatus: (status) => {
        this.state.setConnStatus(status);
        if (status === 'connected' && this.firstPrompt) {
          const held = this.firstPrompt;
          this.firstPrompt = null;
          this.deliver(held.id, held.content, held.attachments);
        }
      },
      // refetch loads the detail again, which resets the office projection and bumps
      // officeRefreshKey so the office page fetches a fresh snapshot too.
      onResync: () => this.refetch(id),
      onAck: (action, ok, error) => {
        if (ok) return;
        const reason = error ?? 'The server rejected the request.';
        if (action === 'prompt') {
          if (this.lastSent) this.state.markPendingFailed(this.lastSent, friendlyPromptError(reason));
          return;
        }
        if (action === 'steer') {
          if (this.lastSteer) this.state.markPendingFailed(this.lastSteer, reason);
          return;
        }
        console.error(`${ACTION_LABEL[action] ?? action} rejected:`, reason);
      },
      onFsChanged: (path) => this.state.bumpFsPath(path),
      onUnauthorized: () => {
        this.closeSocket();
        this.state.clearActive();
        this.host?.onLock();
      },
      onServerError: (message) => {
        console.error('server error:', message);
      },
    };
  }

  private dispatchNextQueuedPrompt(chatId: string, stopReason: string): void {
    if (stopReason === 'cancelled') return;
    const s = this.state;
    if (s.activeId !== chatId) return;
    if (
      s.observability.turnStatus !== 'idle' ||
      s.observability.compacting ||
      s.observability.waitingChoice ||
      s.observability.waitingPermission ||
      s.pending.length > 0 ||
      s.promptQueue.length === 0
    ) {
      return;
    }
    const next = s.shiftQueuedPrompt();
    if (!next) return;
    this.send([{ type: 'text', text: next.text }]);
  }

  private async refetch(id: string): Promise<void> {
    const fresh = await this.api.getChat(id);
    if (this.openTarget !== id) return;
    this.state.loadDetail(fresh);
    this.socket?.reset(fresh.head);
  }

  async createChat(opts: CreateOpts): Promise<boolean> {
    return (await this.createChatDetail(opts)) !== null;
  }

  private async createChatDetail(opts: CreateOpts): Promise<ChatDetail | null> {
    this.closeSocket();
    this.state.setConnStatus('connecting');
    this.state.setCreateError(null);
    this.lastCreateOpts = opts;
    try {
      const detail = await this.api.createChat({
        chatId: this.state.chatId ?? undefined,
        // A project supplies the folder, and the server ignores a cwd sent with it.
        projectId: opts.projectId || undefined,
        cwd: opts.projectId ? undefined : opts.cwd || undefined,
        agentId: opts.agentId,
        modelId: opts.modelId,
        effortLevel: opts.effortLevel,
        freshWorkspace: !opts.cwd && !opts.projectId,
        ...(opts.ephemeral ? { ephemeral: true } : {}),
      });
      this.state.setDraftEphemeral(false);
      this.refreshSessions();
      // Creating a chat in a project moves its lastUsedAt.
      if (opts.projectId) this.refreshProjects();
      const id = detail.summary.chatId;
      this.handledRoute = id;
      this.isDraft = false;
      this.host?.navigate(pathForChat(id));
      void this.openChat(id, detail);
      return detail;
    } catch (err) {
      this.state.setConnStatus('closed');
      this.state.setCreateError(
        err instanceof Error ? err.message : 'Failed to create session',
      );
      return null;
    }
  }

  /** Creates the draft's session so files can be uploaded before the prompt is sent. */
  async ensureDraftChat(): Promise<string | null> {
    if (!this.isDraft) return this.state.chatId;
    const { currentModeId, currentModelId, currentEffort, draftEphemeral } = this.state;
    const detail = await this.createChatDetail({
      agentId: currentModeId,
      modelId: currentModelId,
      effortLevel: currentEffort,
      projectId: this.state.draftProjectId ?? undefined,
      ...(draftEphemeral ? { ephemeral: true } : {}),
    });
    return detail ? detail.summary.chatId : null;
  }

  /** Makes a chat of a session another program made and opens it. A session some chat already
   *  has opens that chat instead. Any other refusal is thrown for the caller to show. */
  async adoptExternal(sessionId: string): Promise<void> {
    let detail: ChatDetail;
    try {
      detail = await this.api.adoptExternalSession(sessionId);
    } catch (err) {
      const failure = err as { status?: number; body?: { chatId?: string } } | null;
      const bound = failure?.status === 409 ? failure.body?.chatId : undefined;
      if (!bound) throw err;
      this.host?.navigate(pathForChat(bound));
      return;
    }
    this.refreshSessions();
    const id = detail.summary.chatId;
    this.handledRoute = id;
    this.isDraft = false;
    this.host?.navigate(pathForChat(id));
    await this.openChat(id, detail);
  }

  retryCreate(): void {
    if (this.lastCreateOpts) void this.createChat(this.lastCreateOpts);
  }

  dismissCreateError(): void {
    this.state.setCreateError(null);
    this.host?.navigate('/');
  }

  /** Opens a fresh draft: in the project when one is given, otherwise in Scratch. */
  startDraft(projectId?: string): void {
    this.openTarget = null;
    this.closeSocket();
    this.state.clearActive();
    this.state.newChatId();
    this.state.setCreateError(null);
    this.state.setDraftProject(projectId ?? null);
    this.host?.navigate(projectId ? pathForProjectDraft(projectId) : DRAFT_PATH);
  }

  /** Points the open draft at another project (null: Scratch) through the URL, keeping its
   *  chat id and anything typed or attached, unlike `startDraft`. */
  chooseDraftProject(projectId: string | null): void {
    this.state.setDraftProject(projectId);
    this.host?.navigate(projectId ? pathForProjectDraft(projectId) : DRAFT_PATH);
  }

  /** Follows the URL's project while a draft is open. The draft's chat id is kept: files
   *  already uploaded for it belong to the draft, not to a project. */
  setDraftProject(projectId: string | null): void {
    this.state.setDraftProject(projectId);
  }

  /** Remembers a folder as a project. Throws the server's reason when it refuses. */
  async addProject(cwd: string, name?: string): Promise<ProjectSummary> {
    const project = await this.api.createProject({ cwd, name: name || undefined });
    this.state.upsertProject(project);
    return project;
  }

  async renameProject(id: string, name: string): Promise<void> {
    await this.api.renameProject(id, name);
    const row = this.state.projects.find((p) => p.projectId === id);
    if (row) this.state.upsertProject({ ...row, name: sanitizeTitle(name) });
  }

  /** Forgets the project. Its chats stay and move to Scratch. */
  async deleteProject(id: string): Promise<void> {
    await this.api.deleteProject(id);
    this.state.removeProject(id);
    this.refreshSessions();
  }

  send(
    content: PromptContentBlock[],
    attachments?: MessageAttachment[],
    opts: { retry?: boolean; queue?: boolean } = {},
  ): void {
    const id = `pending-${this.msgSeq++}`;
    const text = stripAttachmentsLine(
      content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n'),
    );
    this.state.addPending({ id, text, attachments, content });

    if (this.isDraft) {
      const { currentModeId, currentModelId, currentEffort, draftEphemeral } = this.state;
      void this.createChat({
        agentId: currentModeId,
        modelId: currentModelId,
        effortLevel: currentEffort,
        projectId: this.state.draftProjectId ?? undefined,
        ...(draftEphemeral ? { ephemeral: true } : {}),
      }).then((created) => {
        if (created) this.firstPrompt = { id, content, attachments };
        else this.state.markPendingFailed(id, 'Could not start the session.');
      });
      return;
    }
    if (opts.queue && (!this.socket || this.state.connStatus !== 'connected')) {
      this.firstPrompt = { id, content, attachments };
      return;
    }
    this.deliver(id, content, attachments, opts.retry);
  }

  /** Sends a message into the turn that is running. It waits below the turn until the
   *  model reads it, and comes back as failed if the turn ends first. */
  steer(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    const id = `pending-${this.msgSeq++}`;
    this.state.addPending({ id, text: clean, content: [{ type: 'text', text: clean }], steer: true });
    this.deliverSteer(id, clean);
  }

  /** Answers the show_choice call the turn is waiting on. False when it could not be sent. */
  answerChoice(toolCallId: string, answer: string): boolean {
    const clean = answer.trim();
    return !!clean && (this.socket?.choice(toolCallId, clean) ?? false);
  }

  /** Skips the show_choice call the turn is waiting on, so the turn carries on without an answer. */
  skipChoice(toolCallId: string): boolean {
    return this.socket?.choice(toolCallId, '') ?? false;
  }

  /** Answers a pending permission request. False when it could not be sent. */
  answerPermission(requestId: string, optionId?: string, cancelled?: boolean): boolean {
    return this.socket?.permission?.(requestId, optionId, cancelled) ?? false;
  }

  /** Updates the active chat's tool permission mode. */
  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const id = this.state.activeId;
    if (!id) return;
    this.dropPrefetch(id);
    this.state.setChatPermissionMode(id, mode);
    try {
      await this.api.setPermissionMode?.(id, mode);
    } catch {
      console.error('permission mode update failed');
      this.refreshSessions();
    }
  }

  /** Reverts the active chat to before a user message without sending a replacement prompt. */
  async revertCheckpoint(messageId: string): Promise<boolean> {
    const id = this.state.activeId;
    if (!id || !this.api.revertCheckpoint) return false;
    let detail: ChatDetail;
    try {
      detail = await this.api.revertCheckpoint(id, messageId);
    } catch (err) {
      this.cutFailed(id, "Couldn't revert to that checkpoint", err);
      return false;
    }
    if (this.state.activeId !== id) return false;
    this.state.loadDetail(detail);
    this.socket?.reset(detail.head);
    this.refreshSessions();
    return true;
  }

  private deliverSteer(id: string, text: string): void {
    this.lastSteer = id;
    if (this.socket?.steer(text, id)) return;
    this.state.markPendingFailed(id, 'Not connected to the server - reconnecting. Retry once the connection status in the header is gone.');
  }

  private deliver(
    id: string,
    content: PromptContentBlock[],
    attachments?: MessageAttachment[],
    retry = false,
  ): void {
    this.lastSent = id;
    if (this.socket?.prompt(content, attachments, retry)) return;
    this.state.markPendingFailed(
      id,
      this.socket
        ? 'Not connected to the server - reconnecting. Retry once the connection status in the header is gone.'
        : 'No active session socket.',
    );
  }

  retrySend(id: string): void {
    const pending = this.state.pending.find((p) => p.id === id);
    if (!pending) return;
    // A steer the turn did not read goes into the turn still running, or else as a prompt.
    if (pending.steer && this.state.observability.turnStatus === 'running') {
      this.state.markPendingSending(id);
      this.deliverSteer(id, pending.text);
      return;
    }
    if (pending.steer) {
      this.state.dropPending(id);
      this.send(pending.content);
      return;
    }
    this.state.markPendingSending(id);
    this.deliver(id, pending.content, pending.attachments);
  }

  retryTurn(text: string): void {
    this.send([{ type: 'text', text }], undefined, { retry: true });
  }

  cancel(): void {
    this.socket?.cancel();
    this.state.markCancelling();
  }

  changeModel(modelId: string): void {
    this.socket?.setModel(modelId);
    this.state.setCurrentModel(modelId);
    // A draft takes the new model's default effort. A chat's comes back from kiro.
    if (!this.socket) this.state.setCurrentEffort(undefined);
  }

  changeEffort(effortLevel: string): void {
    this.socket?.setEffort(effortLevel);
    this.state.setCurrentEffort(effortLevel);
  }

  /** Opens a new chat holding this one's conversation up to the turn of a prompt. */
  async branchFrom(messageId: string): Promise<void> {
    const id = this.state.activeId;
    if (!id) return;
    try {
      const detail = await this.api.branchChat(id, messageId);
      this.refreshSessions();
      const branchId = detail.summary.chatId;
      this.handledRoute = branchId;
      this.host?.navigate(pathForChat(branchId));
      await this.openChat(branchId, detail);
    } catch (err) {
      this.cutFailed(id, "Couldn't branch the chat", err);
    }
  }

  /** Cuts the chat back to before a prompt, then sends `text` in its place with the
   *  prompt's attachments. Resolves false if the rewind was refused. */
  async editPrompt(messageId: string, text: string, attachments?: MessageAttachment[]): Promise<boolean> {
    const id = this.state.activeId;
    if (!id) return false;
    let detail: ChatDetail;
    try {
      detail = await this.api.rewindChat(id, messageId);
    } catch (err) {
      this.cutFailed(id, "Couldn't edit the message", err);
      return false;
    }
    if (this.state.activeId !== id) return false;
    this.state.loadDetail(detail);
    this.socket?.reset(detail.head);
    this.refreshSessions();
    const content: PromptContentBlock[] = [];
    if (attachments?.length) {
      content.push({ type: 'text', text: ATTACHMENTS_PREFIX + attachments.map((a) => a.path).join(', ') + '\n' });
    }
    if (text.trim()) content.push({ type: 'text', text: text.trim() });
    if (content.length > 0) this.send(content, attachments);
    return true;
  }

  private cutFailed(id: string, title: string, err: unknown): void {
    if (this.state.activeId !== id) return;
    const detail = err instanceof Error ? err.message : 'The server rejected the request.';
    this.state.setChatNotice({ title, fix: detail, detail });
  }

  changeAgent(modeId: string): void {
    this.socket?.setMode(modeId);
    this.state.setCurrentAgent(modeId);
  }

  compact(): void {
    this.socket?.execCommand('compact');
    this.state.setCompacting(true);
    setTimeout(() => this.state.setCompacting(false), this.compactTimeoutMs);
  }

  /** Compacts the conversation, switches to the implement mode and seeds the composer with
   *  the handoff prompt so the plan text is not lost to kiro's internal compaction. */
  handoffPlan(prompt: string, modeId = 'vibe'): void {
    this.compact();
    this.changeAgent(modeId);
    this.state.insertIntoComposer(prompt);
  }

  navigateTo(path: string): void {
    this.host?.navigate(path);
  }

  async reloadChat(): Promise<void> {
    const id = this.state.activeId;
    if (!id || this.state.reloadingId === id) return;
    this.state.setReloadingId(id);
    try {
      const detail = await this.api.reloadChat(id);
      if (this.state.activeId !== id) return;
      this.state.loadDetail(detail);
      this.socket?.reset(detail.head);
      this.loadPickers();
    } catch (err) {
      if (this.state.activeId !== id) return;
      const detail = err instanceof Error ? err.message : 'The server rejected the reload.';
      this.state.setChatNotice({
        title: "Couldn't reload the session",
        fix: detail,
        detail,
      });
    } finally {
      if (this.state.reloadingId === id) this.state.setReloadingId(null);
    }
  }

  watchPaths(paths: string[]): void {
    this.socket?.watchPaths(paths);
  }

  async deleteChat(id: string): Promise<void> {
    this.dropPrefetch(id);
    try {
      await this.api.deleteChat(id);
    } catch {
      console.error('delete session failed');
      this.refreshSessions();
      return;
    }
    if (this.state.activeId === id) this.host?.navigate('/');
    else this.refreshSessions();
  }

  /** Deletes the chats `ids`, a few at a time since each waits for its kiro process to
   *  exit. Resolves with the ids that could not be deleted. */
  async deleteChats(ids: string[]): Promise<string[]> {
    const failed: string[] = [];
    for (let i = 0; i < ids.length; i += DELETE_BATCH) {
      const batch = ids.slice(i, i + DELETE_BATCH);
      const results = await Promise.allSettled(batch.map((id) => (this.dropPrefetch(id), this.api.deleteChat(id))));
      results.forEach((r, j) => r.status === 'rejected' && failed.push(batch[j]!));
    }
    const active = this.state.activeId;
    if (active && ids.includes(active) && !failed.includes(active)) this.host?.navigate('/');
    this.refreshSessions();
    return failed;
  }

  async renameChat(id: string, title: string): Promise<void> {
    this.dropPrefetch(id);
    this.state.renameChatRow(id, title);
    await this.api.renameChat(id, title).catch(() => {
      console.error('rename session failed');
    });
    this.refreshSessions();
  }

  async pinChat(id: string, pinned: boolean): Promise<void> {
    this.dropPrefetch(id);
    this.state.pinChatRow(id, pinned);
    await this.api.pinChat(id, pinned).catch(() => {
      console.error('pin session failed');
    });
    this.refreshSessions();
  }

  async archiveChat(id: string, archived: boolean): Promise<void> {
    this.dropPrefetch(id);
    this.state.setChatArchived(id, archived);
    try {
      await this.api.archiveChat?.(id, archived);
    } catch (err) {
      this.state.setChatArchived(id, !archived);
      console.error('archive session failed:', err);
      this.refreshSessions();
      return;
    }
    if (this.state.activeId === id) {
      if (archived) {
        this.closeSocket();
        this.state.setConnStatus('closed');
      } else {
        // Unarchiving restores prompting, so reopen the session socket.
        this.closeSocket();
        try {
          const detail = await this.api.getChat(id);
          if (this.state.activeId === id) {
            this.state.loadDetail(detail, { keepPending: true });
            if (!detail.summary.archived) this.connectSocket(id, detail.head);
          }
        } catch {
          /* The list refresh below still clears the archived row. */
        }
      }
    }
    this.refreshSessions();
  }

  async setChatIcon(id: string, icon: string | null): Promise<void> {
    this.dropPrefetch(id);
    const previous = this.state.chats.find((c) => c.chatId === id)?.icon ?? null;
    this.state.setChatIconRow(id, icon);
    try {
      await this.api.setChatIcon?.(id, icon);
    } catch (err) {
      this.state.setChatIconRow(id, previous);
      console.error('set session icon failed:', err);
      return;
    }
    this.refreshSessions();
  }

  goToChat(id: string): void {
    this.host?.navigate(pathForChat(id));
  }

  markLoading(id: string): void {
    if (id === this.state.activeId) return;
    this.state.setLoadingChat(id);
  }

  lock(): void {
    this.closeSocket();
    this.state.clearActive();
    this.host?.navigate('/', { replace: true });
    this.host?.onLock();
  }

  get canSend(): boolean {
    return this.isDraft || useStore.getState().activeId !== null;
  }
}

export const sessionController = new SessionController();

/** Whether a prompt can be sent now: the same conditions under which the composer sends. */
export function promptsAccepted(s: Pick<KiroDeskState, 'observability'>): boolean {
  return s.observability.turnStatus === 'idle' && !s.observability.compacting;
}

export function sendWidgetPrompt(text: string): boolean {
  const clean = text.trim().slice(0, 4000);
  if (!clean || !sessionController.canSend || !promptsAccepted(useStore.getState())) return false;
  sessionController.send([{ type: 'text', text: clean }]);
  return true;
}
