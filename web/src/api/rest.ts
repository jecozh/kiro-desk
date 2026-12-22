import type {
  AgentsResponse,
  ChatUsageResponse,
  CreateChatRequest,
  CreateProjectRequest,
  McpServerInput,
  SettingsResponse,
  ToolsResponse,
  UpdateDefaultsRequest,
  DevicesResponse,
  DirListing,
  ExternalOrigin,
  ExternalSessionListResponse,
  GitDiffResponse,
  GitStatusResponse,
  ProjectDocInfo,
  ProjectDocsResponse,
  ProjectGitResponse,
  ExternalTranscriptResponse,
  FsCreateRequest,
  FsDeleteRequest,
  FsMutationResponse,
  FsRenameRequest,
  KiroConfigResponse,
  ModelsResponse,
  OfficeSessionsResponse,
  OfficeSnapshotResponse,
  PermissionMode,
  ProjectListResponse,
  ProjectSummary,
  PushConfigResponse,
  PushSubscriptionInput,
  RenameProjectRequest,
  ChatDetail,
  ChatListResponse,
  SubagentDetailResponse,
  SubagentListResponse,
  TranscriptPageResponse,
  TranscriptSearchResponse,
  TreeResponse,
  UploadResponse,
  UsageAnalyticsResponse,
  WorkflowListResponse,
  WorkspaceFileListResponse,
} from '@kiro-desk/shared';

// Auth is a server-set httpOnly session cookie, established via POST /api/login
// with the shared secret. The browser attaches it automatically on same-origin
// requests (including the WS upgrade), so nothing sensitive lives in JS.

/** What an error answer can carry besides its sentence: the chat that already has a session,
 *  or the program holding it open. */
export interface ApiErrorBody {
  error?: string;
  chatId?: string;
  lease?: { clientName: string; pid: number };
}

/** A failed request, with the status the server answered so a caller can tell a 404 from the rest,
 *  and the parsed body when it was JSON. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: ApiErrorBody = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ExternalListParams {
  q?: string;
  /** Origins to include. Empty is not a valid request; the caller does not send it. */
  origin?: ExternalOrigin[];
  includeEmpty?: boolean;
  /** Also list the sessions a subagent made. The list page never asks for them. */
  includeSubagents?: boolean;
  /** Only sessions that worked in exactly this folder. */
  cwd?: string;
  limit?: number;
  offset?: number;
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  // Only declare a JSON content-type when we actually send a body - Fastify
  // rejects a bodyless request (e.g. DELETE) that claims application/json.
  if (body !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) throw new Error('Unauthorized');
  if (!res.ok) {
    const text = await res.text();
    // The server explains every rejection in { error }. Prefer that sentence: the
    // raw body puts JSON and a status code in front of the user.
    let reason = '';
    let parsed: ApiErrorBody = {};
    try {
      const json: unknown = JSON.parse(text);
      if (json && typeof json === 'object' && !Array.isArray(json)) parsed = json as ApiErrorBody;
      reason = typeof parsed.error === 'string' ? parsed.error : '';
    } catch {
      /* not JSON */
    }
    throw new ApiError(reason || `${method} ${path} failed (${res.status}): ${text}`, res.status, parsed);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export function login(token: string): Promise<{ ok: boolean }> {
  return req<{ ok: boolean }>('POST', '/api/login', { token });
}

export function logout(): Promise<{ ok: boolean }> {
  return req<{ ok: boolean }>('POST', '/api/logout');
}

export const api = {
  devices: () => req<DevicesResponse>('GET', '/api/devices'),
  revokeDevice: (id: string) => req<{ ok: boolean }>('DELETE', `/api/devices/${id}`),
  logoutAll: () => req<{ ok: boolean }>('POST', '/api/logout-all'),
  models: () => req<ModelsResponse>('GET', '/api/models'),
  agents: () => req<AgentsResponse>('GET', '/api/agents'),
  listDirs: (path: string) =>
    req<DirListing>('GET', `/api/fs/dirs?path=${encodeURIComponent(path)}`),
  listChats: () => req<ChatListResponse>('GET', '/api/chats'),
  createChat: (body: CreateChatRequest) =>
    req<ChatDetail>('POST', '/api/chats', body),
  listProjects: () => req<ProjectListResponse>('GET', '/api/projects'),
  createProject: (body: CreateProjectRequest) => req<ProjectSummary>('POST', '/api/projects', body),
  renameProject: (id: string, name: string) =>
    req<{ ok: boolean }>('PATCH', `/api/projects/${encodeURIComponent(id)}`, {
      name,
    } satisfies RenameProjectRequest),
  deleteProject: (id: string) =>
    req<{ ok: boolean }>('DELETE', `/api/projects/${encodeURIComponent(id)}`),
  getChat: (id: string) => req<ChatDetail>('GET', `/api/chats/${id}`),
  transcriptPage: (id: string, offset: number, limit: number) =>
    req<TranscriptPageResponse>(
      'GET',
      `/api/chats/${id}/transcript?offset=${offset}&limit=${limit}`,
    ),
  listExternalSessions: (p: ExternalListParams = {}) => {
    const qs = new URLSearchParams();
    if (p.q) qs.set('q', p.q);
    if (p.origin) qs.set('origin', p.origin.join(','));
    if (p.includeEmpty) qs.set('includeEmpty', 'true');
    if (p.includeSubagents) qs.set('includeSubagents', 'true');
    if (p.cwd) qs.set('cwd', p.cwd);
    if (p.limit !== undefined) qs.set('limit', String(p.limit));
    if (p.offset !== undefined) qs.set('offset', String(p.offset));
    const query = qs.toString();
    return req<ExternalSessionListResponse>('GET', `/api/external-sessions${query ? `?${query}` : ''}`);
  },
  adoptExternalSession: (sessionId: string) =>
    req<ChatDetail>('POST', `/api/external-sessions/${encodeURIComponent(sessionId)}/adopt`),
  externalTranscript: (sessionId: string, offset: number, limit: number) =>
    req<ExternalTranscriptResponse>(
      'GET',
      `/api/external-sessions/${encodeURIComponent(sessionId)}/transcript?offset=${offset}&limit=${limit}`,
    ),
  subagents: (id: string) => req<SubagentListResponse>('GET', `/api/chats/${id}/subagents`),
  subagentDetail: (id: string, subagentId: string) =>
    req<SubagentDetailResponse>('GET', `/api/chats/${id}/subagents/${subagentId}`),
  deleteChat: (id: string) => req<{ ok: boolean }>('DELETE', `/api/chats/${id}`),
  renameChat: (id: string, title: string) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/rename`, { title }),
  pinChat: (id: string, pinned: boolean) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/pin`, { pinned }),
  archiveChat: (id: string, archived: boolean) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/archive`, { archived }),
  setChatIcon: (id: string, icon: string | null) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/icon`, { icon }),
  kiroConfig: (id: string) =>
    req<KiroConfigResponse>('GET', `/api/chats/${id}/kiro-config`),
  fsCreate: (id: string, body: FsCreateRequest) =>
    req<FsMutationResponse>('POST', `/api/chats/${id}/fs/create`, body),
  fsRename: (id: string, body: FsRenameRequest) =>
    req<FsMutationResponse>('POST', `/api/chats/${id}/fs/rename`, body),
  fsDelete: (id: string, body: FsDeleteRequest) =>
    req<FsMutationResponse>('POST', `/api/chats/${id}/fs/delete`, body),
  setChatCwd: (id: string, cwd: string) =>
    req<{ ok: boolean; cwd: string }>('POST', `/api/chats/${id}/cwd`, { cwd }),
  reloadChat: (id: string) =>
    req<ChatDetail>('POST', `/api/chats/${id}/reload`),
  chatUsage: (id: string) => req<ChatUsageResponse>('GET', `/api/chats/${id}/usage`),
  office: (chatId: string) => req<OfficeSnapshotResponse>('GET', `/api/chats/${chatId}/office`),
  officeSessions: () => req<OfficeSessionsResponse>('GET', '/api/office'),
  settings: () => req<SettingsResponse>('GET', '/api/settings'),
  updateDefaults: (body: UpdateDefaultsRequest) => req<{ ok: boolean }>('PUT', '/api/settings/defaults', body),
  tools: () => req<ToolsResponse>('GET', '/api/tools'),
  addMcpServer: (body: McpServerInput) => req<{ ok: boolean }>('POST', '/api/tools/mcp', body),
  setMcpServerDisabled: (name: string, disabled: boolean) =>
    req<{ ok: boolean }>('PUT', `/api/tools/mcp/${encodeURIComponent(name)}`, { disabled }),
  removeMcpServer: (name: string) => req<{ ok: boolean }>('DELETE', `/api/tools/mcp/${encodeURIComponent(name)}`),
  branchChat: (id: string, messageId: string) =>
    req<ChatDetail>('POST', `/api/chats/${id}/branch`, { messageId }),
  rewindChat: (id: string, messageId: string) =>
    req<ChatDetail>('POST', `/api/chats/${id}/rewind`, { messageId }),
  revertCheckpoint: (id: string, messageId: string) =>
    req<ChatDetail>('POST', `/api/chats/${id}/revert`, { messageId }),
  setPermissionMode: (id: string, mode: PermissionMode) =>
    req<{ ok: boolean; mode: PermissionMode }>('POST', `/api/chats/${id}/permission-mode`, { mode }),
  workspaceFiles: (id: string, q = '', limit = 100) =>
    req<WorkspaceFileListResponse>(
      'GET',
      `/api/chats/${id}/files?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),
  gitStatus: (id: string) => req<GitStatusResponse>('GET', `/api/chats/${id}/git/status`),
  gitDiff: (id: string, path: string, staged: boolean) =>
    req<GitDiffResponse>(
      'GET',
      `/api/chats/${id}/git/diff?path=${encodeURIComponent(path)}&staged=${staged ? '1' : '0'}`,
    ),
  gitStage: (id: string, paths: string[]) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/git/stage`, { paths }),
  gitUnstage: (id: string, paths: string[]) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/git/unstage`, { paths }),
  gitDiscard: (id: string, paths: string[]) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/git/discard`, { paths }),
  gitCommit: (id: string, message: string) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/git/commit`, { message }),
  answerPermissionRest: (id: string, body: { requestId: string; optionId?: string; cancelled?: boolean }) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/permission`, body),
  answerChoiceRest: (id: string, toolCallId: string, answer: string) =>
    req<{ ok: boolean }>('POST', `/api/chats/${id}/choice`, { toolCallId, answer }),
  projectDocs: (projectId: string) =>
    req<ProjectDocsResponse>('GET', `/api/projects/${encodeURIComponent(projectId)}/docs`),
  saveProjectDoc: (projectId: string, path: string, content: string) =>
    req<ProjectDocInfo>('PUT', `/api/projects/${encodeURIComponent(projectId)}/docs`, { path, content }),
  projectGit: (projectId: string) =>
    req<ProjectGitResponse>('GET', `/api/projects/${encodeURIComponent(projectId)}/git`),
  chatWorkflows: (chatId: string) =>
    req<WorkflowListResponse>('GET', `/api/chats/${encodeURIComponent(chatId)}/workflows`),
  searchTranscripts: (q: string, opts?: { projectId?: string; limit?: number }) => {
    const qs = new URLSearchParams({ q });
    if (opts?.projectId) qs.set('projectId', opts.projectId);
    if (opts?.limit !== undefined) qs.set('limit', String(opts.limit));
    return req<TranscriptSearchResponse>('GET', `/api/chats/search?${qs.toString()}`);
  },
  usageAnalytics: (days = 30) =>
    req<UsageAnalyticsResponse>('GET', `/api/analytics/usage?days=${days}`),
  pushConfig: (endpoint?: string) =>
    req<PushConfigResponse>(
      'GET',
      endpoint ? `/api/push/config?endpoint=${encodeURIComponent(endpoint)}` : '/api/push/config',
    ),
  pushSubscribe: (sub: PushSubscriptionInput) =>
    req<{ ok: boolean }>('POST', '/api/push/subscribe', sub),
  pushUnsubscribe: (endpoint: string) =>
    req<{ ok: boolean }>('DELETE', `/api/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`),
  pushTest: () =>
    req<{ ok: boolean; sent: number; failed: number; pruned: number }>('POST', '/api/push/test'),
  tree: (id: string, relativePath = '') =>
    req<TreeResponse>(
      'GET',
      `/api/chats/${id}/tree?path=${encodeURIComponent(relativePath)}`,
    ),
  downloadUrl: (id: string, filePath: string) =>
    filePath.startsWith('/')
      ? `/api/fs/file?download=1&path=${encodeURIComponent(filePath)}`
      : `/api/chats/${id}/download?path=${encodeURIComponent(filePath)}`,
  /** An absolute path goes to the filesystem route: uploads live under the data
   *  directory, outside any session's cwd, so the workspace route cannot reach them. */
  previewUrl: (id: string, filePath: string) =>
    filePath.startsWith('/')
      ? `/api/fs/file?path=${encodeURIComponent(filePath)}`
      : `/api/chats/${id}/preview?path=${encodeURIComponent(filePath)}`,
  /** Keyed by chat, not session id: a draft uploads before it has a session. */
  uploadFiles: async (chatId: string, files: File[]): Promise<UploadResponse> => {
    const form = new FormData();
    for (const f of files) form.append('files', f, f.name);
    const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/uploads`, {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
    });
    if (res.status === 401) throw new Error('Unauthorized');
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Upload failed (${res.status}): ${text}`);
    }
    return (await res.json()) as UploadResponse;
  },
};
