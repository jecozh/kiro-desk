/** REST DTOs: request/response shapes for the HTTP API. */

import type { AgentMode, PermissionOption, PromptContentBlock } from './acp.js';
import type { ObservabilitySnapshot } from './observability.js';

/** Mapped from `kiro-cli chat --list-models -f json`. */
export interface ModelInfo {
  modelId: string;
  modelName: string;
  description: string;
  contextWindowTokens: number;
  /** Credit rate multiplier, e.g. 2.2 for opus, 0.4 for haiku. */
  rateMultiplier: number;
  rateUnit: string;
  isDefault: boolean;
  /** Effort levels the model takes, lowest first. Absent for a model without them, and
   *  until a kiro session has reported them. */
  effortLevels?: string[];
  /** The level kiro recommends for the model. */
  recommendedEffort?: string;
  /** The level a new chat on this model gets: the user's own default from kiro's
   *  `chat.modelDefaults`, else the recommended one. */
  defaultEffort?: string;
}

export interface ModelsResponse {
  models: ModelInfo[];
}

export interface AgentsResponse {
  agents: AgentMode[];
  defaultAgentId: string;
}

export type SessionLiveness = 'live' | 'dormant';

export type PermissionMode = 'auto' | 'ask_shell' | 'ask_all';

export interface PendingPermission {
  requestId: string;
  toolCallId?: string;
  title: string;
  kind?: string;
  options: PermissionOption[];
}

export interface PendingChoiceSummary {
  toolCallId: string;
  title: string;
  options: string[];
}

export interface ChatSummary {
  chatId: string;
  /** The project the chat belongs to; absent for a Scratch chat. */
  projectId?: string;
  sessionId?: string;
  title: string;
  cwd: string;
  /** Current git branch name for `cwd`, when it is a git repository. */
  gitBranch?: string;
  createdAt: string;
  updatedAt: string;
  liveness: SessionLiveness;
  agentId?: string;
  modelId?: string;
  effortLevel?: string;
  running: boolean;
  pinned: boolean;
  /** Archived chats keep their transcript read-only and never spawn kiro-cli. */
  archived?: boolean;
  /** Custom thread icon: an emoji or a project-file icon id. */
  icon?: string | null;
  /** Set when the chat adopted a session another program made. */
  source?: 'external';
  contextUsagePercentage?: number;
  permissionMode?: PermissionMode;
  waitingFor?: 'choice' | 'permission';
  lastTurnStatus?: 'ok' | 'failed' | 'interrupted';
  /** The chat this one was branched from. */
  parentChatId?: string;
  branchedFromMessageId?: string;
  /** A throwaway chat, not kept in the chat list. */
  ephemeral?: boolean;
  pendingPermission?: PendingPermission;
  pendingChoice?: PendingChoiceSummary;
}

export interface ChatListResponse {
  chats: ChatSummary[];
}

/** A folder Kiro Desk remembers, with the chats that work in it. */
export interface ProjectSummary {
  projectId: string;
  name: string;
  cwd: string;
  createdAt: string;
  lastUsedAt: string;
}

export interface ProjectListResponse {
  projects: ProjectSummary[];
}

export interface CreateProjectRequest {
  cwd: string;
  name?: string;
}

export interface RenameProjectRequest {
  name: string;
}

export interface CreateChatRequest {
  cwd?: string;
  /** Takes the project's folder as the cwd, ignoring `cwd`. */
  projectId?: string;
  agentId?: string;
  modelId?: string;
  effortLevel?: string;
  freshWorkspace?: boolean;
  /** The server generates one if absent or malformed. */
  chatId?: string;
  ephemeral?: boolean;
}

/** One file attached to a prompt, recorded per message rather than parsed from the text. */
export interface MessageAttachment {
  path: string;
  name: string;
  size: number;
  kind: UploadKind;
}

export interface TranscriptMessage {
  id: string;
  role: 'user' | 'assistant' | 'thinking';
  text: string;
  timestamp?: number;
  attachments?: MessageAttachment[];
  /** kiro's id for a prompt, which a branch is cut at. */
  messageId?: string;
  /** Sent while a turn ran, into that turn. A steer is no prompt of its own, so it cannot
   *  be edited or branched from. */
  steer?: boolean;
  /** The model that wrote an assistant message. */
  modelId?: string;
}

/** What one turn took, shown under its reply. */
export interface TurnStats {
  elapsedMs?: number;
  credits?: number;
}

/** A tool-call entry in a session transcript. */
export interface TranscriptToolCall {
  id: string;
  /** A tool name where one is known: `server/tool` for MCP, `invoke_sub_agent` for a
   *  subagent, and kiro 2.x's names on calls kiro copied in from a 2.x session. kiro names
   *  none of its own built-in tools, which are told apart by kind and input. */
  name?: string;
  title: string;
  kind?: string;
  status: string;
  input?: unknown;
  output?: unknown;
  content: unknown[];
}

/** A failed turn is its own type rather than an assistant message, so it isn't
 *  attributed to the model and renders as raw output, not through markdown. */
export type TranscriptItem =
  | { type: 'message'; message: TranscriptMessage }
  | { type: 'tool_call'; tool: TranscriptToolCall }
  | { type: 'compaction'; id: string; summary: string; timestamp?: number }
  | { type: 'turn_error'; id: string; message: string; timestamp?: number }
  | { type: 'turn_interrupted'; id: string; timestamp?: number }
  | ({ type: 'turn_stats'; id: string } & TurnStats);

/** A turn that failed or was stopped, stored because kiro drops what it had in flight. */
export interface TurnEnding {
  startedAt: number;
  endedAt: number;
  prompt: string;
  kind: 'failed' | 'interrupted';
  /** The error text of a failed turn. */
  message?: string;
  /** Everything the turn showed after the prompt. */
  items: TranscriptItem[];
}

export interface StoredTurnEnding extends TurnEnding {
  id: number;
}

export interface ChatDetail {
  summary: ChatSummary;
  modes: AgentMode[];
  currentModeId?: string;
  transcript: TranscriptItem[];
  transcriptTotal: number;
  observability: ObservabilitySnapshot;
  head: number;
}

export interface TranscriptPageResponse {
  items: TranscriptItem[];
}

/** One subagent (child session) spawned by a chat's `subagent` tool call. */
export interface SubagentSummary {
  sessionId: string;
  stageName: string;
  /** Absent for one found only on disk after a restart lost the live link. */
  toolCallId?: string;
  status: 'pending' | 'working' | 'completed' | 'failed';
  /** One short phrase of what it's doing now, e.g. "Reading sprite-dom.ts" or "Done". */
  activity?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SubagentListResponse {
  subagents: SubagentSummary[];
}

export interface SubagentDetailResponse {
  subagent: SubagentSummary;
  transcript: TranscriptItem[];
}

/** One visible phase of an agent's work, as shown in the agent office views. */
export type ActivityKind =
  | 'thinking'
  | 'replying'
  | 'reading'
  | 'searching'
  | 'editing'
  | 'running'
  | 'fetching'
  | 'browsing'
  | 'planning'
  | 'delegating'
  | 'waitingPermission'
  | 'waitingChoice'
  | 'compacting'
  | 'idle'
  | 'done'
  | 'failed'
  | 'stopped';

/** The visible activity of one agent at a point in time. */
export interface AgentActivity {
  kind: ActivityKind;
  label: string;
  target?: string;
  toolCallId?: string;
  startedAt: string;
  updatedAt: string;
}

export type OfficeRole = 'main' | 'subagent';

export type OfficeAgentStatus =
  | 'idle'
  | 'pending'
  | 'running'
  | 'working'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'stopped';

/** One agent in a chat's office: the main agent or one of its subagents. */
export interface OfficeAgent {
  id: string;
  role: OfficeRole;
  name: string;
  stageName?: string;
  toolCallId?: string;
  status: OfficeAgentStatus;
  activity?: AgentActivity;
  purpose?: string;
  createdAt: string;
  updatedAt: string;
}

/** The office view of a chat: live tracker state, or a static dormant snapshot. */
export interface OfficeSnapshotResponse {
  live: boolean;
  agents: OfficeAgent[];
}

/** One live session in the shared office (`GET /api/office`, `/ws/office`). */
export interface OfficeSessionView {
  chatId: string;
  title?: string;
  projectId?: string;
  running: boolean;
  waitingFor?: 'choice' | 'permission';
  agents: OfficeAgent[];
}

/** Every live session in the shared office, ordered by `chatId`. */
export interface OfficeSessionsResponse {
  sessions: OfficeSessionView[];
}

export interface SetModelRequest {
  modelId: string;
}

/** The user's kiro plan, and how much of it is used this billing cycle. */
export interface AccountUsage {
  planName: string;
  used: number;
  limit?: number;
  /** The day the count starts again, as YYYY-MM-DD. */
  resetsOn?: string;
  overageCharges?: number;
  currency?: string;
}

/** What a chat has cost, and the plan it counts against. */
export interface ChatUsageResponse {
  credits?: number;
  account?: AccountUsage;
}

export interface SetEffortRequest {
  effortLevel: string;
}

/** A user message's `messageId`. Branching keeps that message's turn; rewinding drops
 *  the message and everything after it. */
export interface CutChatRequest {
  messageId: string;
}

export interface RenameChatRequest {
  title: string;
}

export interface PinChatRequest {
  pinned: boolean;
}

export interface SetCwdRequest {
  /** Absolute path, or relative to the server's defaultCwd. Created if absent. */
  cwd: string;
}

export interface SetModeRequest {
  modeId: string;
}

export interface PromptRequest {
  prompt: PromptContentBlock[];
  attachments?: MessageAttachment[];
}

export interface DirListing {
  dir: string;
  entries: string[];
  /** Maps full entry path to its checked-out Git branch when the entry is itself a git repository. */
  entryBranches?: Record<string, string>;
  /** Resolved the same way session creation resolves it, against defaultCwd;
   *  may not exist yet. */
  target: string;
  /** 'missing' means creating a session there will create the folder; 'file'
   *  means create will reject it. */
  targetKind: 'directory' | 'file' | 'missing';
}

export interface DeviceInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  userAgent?: string;
  current: boolean;
}

export interface DevicesResponse {
  devices: DeviceInfo[];
}

/** Kiro Desk's settings page: the defaults a new chat gets, and how the server runs. */
export interface SettingsResponse {
  /** The agent a new chat starts on. The default model and effort are on `ModelInfo`. */
  defaultAgentId: string;
  server: ServerInfo;
}

/** An MCP server in kiro's global `mcp.json`. Its environment values are never sent. */
export interface McpServerInfo {
  name: string;
  command?: string;
  url?: string;
  args: string[];
  envKeys: string[];
  disabled: boolean;
}

/** A new server: a command to run, or the URL of one already running. */
export interface McpServerInput {
  name: string;
  command?: string;
  url?: string;
  args?: string[];
  env?: Record<string, string>;
}

/** A skill in `~/.kiro/skills`. */
export interface SkillInfo {
  name: string;
  description: string;
  /** Its SKILL.md. */
  path: string;
}

export interface ToolsResponse {
  mcpServers: McpServerInfo[];
  skills: SkillInfo[];
}

/** How the server is set up, from its config file and environment. Shown, not edited. */
export interface ServerInfo {
  version: string;
  kiroVersion?: string;
  kiroBin: string;
  host: string;
  port: number;
  authEnabled: boolean;
  fileRoot: string;
  defaultCwd: string;
  dataDir: string;
  configFile: string;
  maxLiveSessions: number;
  liveSessions: number;
  uptimeMs: number;
}

/** A change to the defaults a new chat gets. The model and effort are written to kiro's
 *  own settings, so the kiro CLI uses them too. */
export interface UpdateDefaultsRequest {
  modelId?: string;
  effort?: { modelId: string; level: string };
  agentId?: string;
}

export interface HealthResponse {
  status: 'ok';
  kiroVersion?: string;
  liveSessions: number;
  uptimeMs: number;
}

export interface FileEntry {
  name: string;
  /** Path relative to the session's cwd. */
  path: string;
  type: 'file' | 'directory';
  size?: number;
  modifiedAt?: string;
}

export interface TreeResponse {
  cwd: string;
  /** The subdirectory listed, relative to cwd; empty string means root. */
  relativeTo: string;
  entries: FileEntry[];
}

/** How an uploaded file should be surfaced to the agent. */
export type UploadKind = 'image' | 'text' | 'binary';

export interface UploadedFile {
  name: string;
  path: string;
  size: number;
  mimeType: string;
  kind: UploadKind;
  /** Best-effort triage for binaries: `file` output, sha256, sample strings. */
  triage?: {
    fileType?: string;
    sha256?: string;
    strings?: string[];
  };
}

export interface UploadResponse {
  files: UploadedFile[];
}

/** Which program made a session kiro stores. A guess: kiro does not record it. */
export type ExternalOrigin = 'ide' | 'terminal' | 'desk' | 'other';

/** A session in kiro's store that no Kiro Desk chat is bound to. */
export interface ExternalSessionSummary {
  sessionId: string;
  title: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  origin: ExternalOrigin;
  agentId?: string;
  modelId?: string;
  hasMessages: boolean;
  /** The cwd is outside Kiro Desk's file root. */
  outsideRoot: boolean;
  /** A running program holds the session open. */
  lease?: { clientName: string; pid: number };
}

export interface ExternalSessionListResponse {
  sessions: ExternalSessionSummary[];
  /** Sessions matching the filters, before paging. */
  total: number;
  /** Sessions per origin that match every filter except the origin one. */
  counts: Record<ExternalOrigin, number>;
}

export interface ExternalTranscriptResponse {
  items: TranscriptItem[];
  total: number;
  /** A program holds the session open, so this snapshot may lag behind it. */
  live: boolean;
}

export interface SetPermissionModeRequest {
  mode: PermissionMode;
}

export interface RevertCheckpointRequest {
  messageId: string;
}

export interface WorkspaceFileListResponse {
  files: string[];
  directories: string[];
  truncated: boolean;
}

export interface PushConfigResponse {
  supported: boolean;
  publicKey: string;
  subscribed: boolean;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface TranscriptSearchHit {
  chatId: string;
  title: string;
  projectId?: string;
  role: 'user' | 'assistant';
  snippet: string;
  updatedAt: string;
}

export interface TranscriptSearchResponse {
  hits: TranscriptSearchHit[];
}

export interface UsageAnalyticsDaily {
  date: string;
  credits: number;
  turns: number;
  elapsedMs: number;
}

export interface UsageAnalyticsModel {
  modelId: string;
  credits: number;
  turns: number;
}

export interface UsageAnalyticsProject {
  projectId?: string;
  name: string;
  credits: number;
  turns: number;
}

export interface UsageAnalyticsResponse {
  days: number;
  totals: {
    credits: number;
    turns: number;
    elapsedMs: number;
    activeChats: number;
  };
  daily: UsageAnalyticsDaily[];
  byModel: UsageAnalyticsModel[];
  byProject: UsageAnalyticsProject[];
}

export interface GitFileStatus {
  path: string;
  /** Index (staged) status letter, ' ' if none. */
  index: string;
  /** Worktree status letter, ' ' if none. */
  worktree: string;
  staged: boolean;
  untracked: boolean;
  /** Lines added in the file's pending changes (staged + unstaged, or untracked). */
  additions?: number;
  /** Lines deleted in the file's pending changes. */
  deletions?: number;
}

export interface GitStatusResponse {
  isRepo: boolean;
  branch?: string;
  files: GitFileStatus[];
  /** Summed line additions across `files`. */
  totalAdditions?: number;
  /** Summed line deletions across `files`. */
  totalDeletions?: number;
}

/** What to create under a chat workspace folder. */
export type FsCreateKind = 'file' | 'directory';

export interface FsCreateRequest {
  /** Directory relative to the chat cwd; empty means the workspace root. */
  parentPath: string;
  /** A single path segment. */
  name: string;
  kind: FsCreateKind;
}

export interface FsRenameRequest {
  /** Path relative to the chat cwd. */
  path: string;
  /** A single path segment. */
  newName: string;
}

export interface FsDeleteRequest {
  /** Path relative to the chat cwd. */
  path: string;
}

/** Any confined filesystem mutation request body. */
export type FsMutationRequest =
  | FsCreateRequest
  | FsRenameRequest
  | FsDeleteRequest;

export interface FsMutationResponse {
  ok: boolean;
  /** Resulting path relative to the chat cwd, when one applies. */
  path?: string;
}

export type KiroConfigScope = 'project' | 'global';

export interface KiroConfigAgent {
  name: string;
  description?: string;
  /** Absolute path on disk. */
  path: string;
  /** Workspace-relative path for project agents; absent for global ones. */
  relativePath?: string;
  scope: KiroConfigScope;
  /** Display group: stack name when known, else the scope. */
  group: string;
  stack?: string;
  /** Agent JSON with secret values redacted. */
  config?: unknown;
}

export interface KiroConfigSkill {
  name: string;
  description: string;
  path: string;
  relativePath?: string;
  scope: KiroConfigScope;
}

export interface KiroConfigSteering {
  name: string;
  description?: string;
  path: string;
  relativePath?: string;
  scope: KiroConfigScope;
  inclusion?: string;
}

export interface KiroConfigMcpServer {
  name: string;
  command?: string;
  url?: string;
  args: string[];
  /** Environment variable names only; values are never sent. */
  envKeys: string[];
  disabled: boolean;
  path: string;
  scope: KiroConfigScope;
}

export interface KiroConfigResponse {
  agents: KiroConfigAgent[];
  skills: KiroConfigSkill[];
  steering: KiroConfigSteering[];
  mcpServers: KiroConfigMcpServer[];
}

/** A desktop editor or terminal the shell can open a workspace in. */
export interface EditorInfo {
  id: string;
  name: string;
  installed: boolean;
  path?: string;
}

export interface GitDiffResponse {
  path: string;
  staged: boolean;
  diff: string;
}

export interface GitPathsRequest {
  paths: string[];
}

export interface GitCommitRequest {
  message: string;
}

export interface ProjectDocInfo {
  /** File name relative to the project folder, e.g. AGENTS.md. */
  name: string;
  exists: boolean;
  size?: number;
  /** The file's text, when it exists. */
  content?: string;
}

export interface ProjectDocsResponse {
  docs: ProjectDocInfo[];
}

export interface SaveProjectDocRequest {
  /** Same as `path`; either names the file. */
  name?: string;
  path?: string;
  content: string;
}

export interface ProjectGitResponse {
  isRepo: boolean;
  branch?: string;
}

export type WorkflowSource =
  | 'project-prompt'
  | 'project-workflow'
  | 'project-skill'
  | 'global-prompt'
  | 'global-workflow'
  | 'global-skill';

export interface WorkflowEntry {
  name: string;
  description: string;
  path: string;
  /** Workspace-relative path for previewing project files, absent for global entries. */
  relativePath?: string;
  source: WorkflowSource;
  kind: 'workflow' | 'skill';
}

export interface WorkflowListResponse {
  workflows: WorkflowEntry[];
}
