import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PermissionMode, PromptContentBlock, SkillInfo, UploadedFile, WorkflowEntry } from '@kiro-desk/shared';
import { ATTACHMENTS_PREFIX } from '@kiro-desk/shared';
import { useStore } from '../../state/store.js';
import { sessionController } from '../../state/sessionController.js';
import { api } from '../../api/rest.js';
import type { ConnStatus } from '../../api/SessionSocket.js';
import { fuzzyScore } from '../../util/fuzzy.js';
import { onFileDrop } from '../../util/desktop.js';
import {
  WORKSPACE_PATH_MIME,
  parseWorkspacePathPayload,
  workspaceRelative,
  type WorkspacePathDragPayload,
} from '../../util/workspacePath.js';
import {
  PlusIcon,
  ArrowUpIcon,
  StopIcon,
  Spinner,
  FileIcon,
  FolderIcon,
  CloseIcon,
  PencilIcon,
  CheckIcon,
  BranchIcon,
} from '../common/icons.js';
import { Dropdown } from '../common/Dropdown.js';
import { AgentPicker, ModelPicker } from '../controls/Pickers.js';
import { ChoicePanel } from './ChoicePanel.js';
import {
  BUILT_IN_COMMANDS,
  ComposerPopover,
  detectComposerTrigger,
  type ComposerPopoverItem,
} from './ComposerPopover.js';
import { PermissionPanel } from './PermissionPanel.js';
import { PlanHandoffBanner } from './PlanHandoffBanner.js';

/** Image MIME types that can be inlined as ACP image content blocks. */
const IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

interface Attachment {
  id: string;
  file: File;
  isImage: boolean;
  previewUrl?: string;
}

interface ContextPill {
  id: string;
  path: string;
  name: string;
  kind: 'file' | 'directory';
}

function pillMention(pill: Pick<ContextPill, 'path' | 'kind'>): string {
  const path = pill.path.replace(/[\\/]+$/, '');
  return pill.kind === 'directory' ? `@${path}/` : `@${path}`;
}

function basenameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

interface Props {
  chatId: string | null;
  connStatus: ConnStatus;
  draft?: boolean;
}

export function Composer({
  chatId,
  connStatus,
  draft,
}: Props) {
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [contextPills, setContextPills] = useState<ContextPill[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [filesVersion, setFilesVersion] = useState(0);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [loadingSkills, setLoadingSkills] = useState(false);
  const [workflowsVersion, setWorkflowsVersion] = useState(0);
  const [loadingWorkflows, setLoadingWorkflows] = useState(false);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState('');
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const historyDraftRef = useRef('');
  const items = useStore((s) => s.items);
  const turnStatus = useStore((s) => s.observability.turnStatus);
  const compacting = useStore((s) => s.observability.compacting);
  const currentModeId = useStore((s) => s.currentModeId);
  const currentModelId = useStore((s) => s.currentModelId);
  const currentEffort = useStore((s) => s.currentEffort);
  const activeSummary = useStore((s) => s.chats.find((c) => c.chatId === s.activeId));
  const draftProjectId = useStore((s) => s.draftProjectId);
  const permissionMode = activeSummary?.permissionMode ?? 'auto';
  const summaryGitBranch = activeSummary?.gitBranch ?? null;
  const summaryCwd = activeSummary?.cwd;
  const [gitBranch, setGitBranch] = useState<string | null>(() =>
    !draft && chatId ? summaryGitBranch : null,
  );
  const [gitRefreshTick, setGitRefreshTick] = useState(0);
  const prevTurnStatusRef = useRef(turnStatus);
  const choiceWaiting = useStore((s) => !!s.observability.waitingChoice);
  const running = turnStatus === 'running';
  const cancelling = turnStatus === 'cancelling';
  const live = draft || connStatus === 'connected';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerInsert = useStore((s) => s.composerInsert);
  const clearComposerInsert = useStore((s) => s.clearComposerInsert);
  const promptQueue = useStore((s) => s.promptQueue);
  const enqueuePrompt = useStore((s) => s.enqueuePrompt);
  const updateQueuedPrompt = useStore((s) => s.updateQueuedPrompt);
  const removeQueuedPrompt = useStore((s) => s.removeQueuedPrompt);
  const mountedRef = useRef(true);
  const filesCacheRef = useRef<Map<string, string[]>>(new Map());
  const dirsCacheRef = useRef<Map<string, string[]>>(new Map());
  const filesFetchingRef = useRef<Set<string>>(new Set());
  const skillsLoadedRef = useRef(false);
  const skillsFetchingRef = useRef(false);
  const workflowsCacheRef = useRef<Map<string, WorkflowEntry[]>>(new Map());
  const workflowsFetchingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const prev = prevTurnStatusRef.current;
    prevTurnStatusRef.current = turnStatus;
    if (prev === 'running' && turnStatus === 'idle' && !draft && chatId) {
      setGitRefreshTick((n) => n + 1);
    }
  }, [turnStatus, draft, chatId]);

  useEffect(() => {
    let cancelled = false;

    if (draft) {
      if (!draftProjectId) {
        setGitBranch(null);
        useStore.getState().setGitBranch(null, true);
        return;
      }
      setGitBranch(null);
      useStore.getState().setGitBranch(null, false);
      void api
        .projectGit(draftProjectId)
        .then((res) => {
          if (cancelled) return;
          const branch = res.isRepo && res.branch ? res.branch : null;
          setGitBranch(branch);
          useStore.getState().setGitBranch(branch, true);
        })
        .catch(() => {
          if (cancelled) return;
          setGitBranch(null);
          useStore.getState().setGitBranch(null, true);
        });
      return () => {
        cancelled = true;
      };
    }

    if (!chatId) {
      setGitBranch(null);
      useStore.getState().setGitBranch(null, true);
      return;
    }

    setGitBranch(summaryGitBranch);
    useStore.getState().setGitBranch(summaryGitBranch, summaryGitBranch !== null);
    void api
      .gitStatus(chatId)
      .then((res) => {
        if (cancelled) return;
        const branch = res.isRepo && res.branch ? res.branch : null;
        setGitBranch(branch);
        useStore.getState().setGitBranch(branch, true);
      })
      .catch(() => {
        /* Keep summary branch quietly on transient or unstubbed git errors. */
        if (!cancelled && summaryGitBranch) useStore.getState().setGitBranch(summaryGitBranch, true);
      });

    return () => {
      cancelled = true;
    };
  }, [draft, draftProjectId, chatId, summaryCwd, summaryGitBranch, gitRefreshTick]);

  const rawTrigger = detectComposerTrigger(text, cursor);
  const trigger =
    rawTrigger && (rawTrigger.kind === 'slash' || Boolean(chatId)) ? rawTrigger : null;
  const triggerKey = trigger ? `${trigger.kind}:${trigger.start}:${trigger.end}:${text}` : null;
  const popoverOpen = Boolean(trigger && triggerKey !== dismissedKey);

  useEffect(() => {
    if (!popoverOpen || trigger?.kind !== 'file' || draft || !chatId) return;
    if (filesCacheRef.current.has(chatId) || filesFetchingRef.current.has(chatId)) return;
    filesFetchingRef.current.add(chatId);
    setLoadingFiles(true);
    void api
      .workspaceFiles(chatId, '', 500)
      .then((res) => {
        filesCacheRef.current.set(chatId, res.files ?? []);
        dirsCacheRef.current.set(chatId, res.directories ?? []);
        if (mountedRef.current) setFilesVersion((v) => v + 1);
      })
      .catch(() => {
        filesCacheRef.current.set(chatId, []);
        dirsCacheRef.current.set(chatId, []);
        if (mountedRef.current) setFilesVersion((v) => v + 1);
      })
      .finally(() => {
        filesFetchingRef.current.delete(chatId);
        if (mountedRef.current) setLoadingFiles(false);
      });
  }, [popoverOpen, trigger?.kind, draft, chatId]);

  useEffect(() => {
    if (!popoverOpen || trigger?.kind !== 'slash') return;
    if (!draft && chatId) {
      if (!workflowsCacheRef.current.has(chatId) && !workflowsFetchingRef.current.has(chatId)) {
        workflowsFetchingRef.current.add(chatId);
        setLoadingWorkflows(true);
        void api
          .chatWorkflows(chatId)
          .then((res) => {
            workflowsCacheRef.current.set(chatId, res.workflows ?? []);
            if (mountedRef.current) setWorkflowsVersion((v) => v + 1);
          })
          .catch(() => {
            if (skillsLoadedRef.current || skillsFetchingRef.current) return;
            skillsFetchingRef.current = true;
            setLoadingSkills(true);
            void api
              .tools()
              .then((res) => {
                skillsLoadedRef.current = true;
                if (mountedRef.current) setSkills(res.skills ?? []);
              })
              .catch(() => {
                skillsLoadedRef.current = true;
                if (mountedRef.current) setSkills([]);
              })
              .finally(() => {
                skillsFetchingRef.current = false;
                if (mountedRef.current) setLoadingSkills(false);
              });
          })
          .finally(() => {
            workflowsFetchingRef.current.delete(chatId);
            if (mountedRef.current) setLoadingWorkflows(false);
          });
      }
      return;
    }
    if (skillsLoadedRef.current || skillsFetchingRef.current) return;
    skillsFetchingRef.current = true;
    setLoadingSkills(true);
    void api
      .tools()
      .then((res) => {
        skillsLoadedRef.current = true;
        if (mountedRef.current) setSkills(res.skills ?? []);
      })
      .catch(() => {
        skillsLoadedRef.current = true;
        if (mountedRef.current) setSkills([]);
      })
      .finally(() => {
        skillsFetchingRef.current = false;
        if (mountedRef.current) setLoadingSkills(false);
      });
  }, [popoverOpen, trigger?.kind, draft, chatId]);

  const popoverItems = useMemo<ComposerPopoverItem[]>(() => {
    if (!popoverOpen || !trigger) return [];
    if (trigger.kind === 'file') {
      const files = (chatId ? filesCacheRef.current.get(chatId) : undefined) ?? [];
      const directories = (chatId ? dirsCacheRef.current.get(chatId) : undefined) ?? [];
      const entries = [
        ...files.map((path) => ({ path, kind: 'file' as const })),
        ...directories.map((path) => ({ path, kind: 'directory' as const })),
      ];
      return entries
        .map((entry) => ({ ...entry, score: fuzzyScore(trigger.query, entry.path) }))
        .filter((entry) => entry.score >= 0)
        .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
        .slice(0, 12)
        .map(({ path, kind }) => {
          const slashIdx = path.lastIndexOf('/');
          return {
            id: `${kind}:${path}`,
            kind,
            label: slashIdx >= 0 ? path.slice(slashIdx + 1) : path,
            description: slashIdx >= 0 ? path.slice(0, slashIdx) : undefined,
            value: path,
          };
        });
    }

    const hasChat = !draft && Boolean(chatId);
    const commandItems: ComposerPopoverItem[] = BUILT_IN_COMMANDS.filter(
      (cmd) => !cmd.requiresChat || hasChat,
    ).map((cmd) => ({
      id: `cmd:${cmd.name}`,
      kind: 'command',
      label: cmd.label,
      description: cmd.description,
      value: cmd.label,
      run: cmd.run,
    }));

    const seenLabels = new Set(commandItems.map((c) => c.label));
    const extraItems: ComposerPopoverItem[] = [];
    const chatWorkflows = hasChat && chatId ? workflowsCacheRef.current.get(chatId) : undefined;

    if (chatWorkflows) {
      for (const wf of chatWorkflows) {
        const label = `/${wf.name}`;
        if (seenLabels.has(label)) continue;
        seenLabels.add(label);
        extraItems.push({
          id: `${wf.kind}:${wf.source}:${wf.name}`,
          kind: wf.kind,
          label,
          description: wf.description || undefined,
          value: label,
        });
      }
    } else {
      for (const skill of skills) {
        const label = `/${skill.name}`;
        if (seenLabels.has(label)) continue;
        seenLabels.add(label);
        extraItems.push({
          id: `skill:${skill.name}`,
          kind: 'skill',
          label,
          description: skill.description || undefined,
          value: label,
        });
      }
    }

    const combined = [...commandItems, ...extraItems];
    if (!trigger.query) return combined.slice(0, 12);

    return combined
      .map((item) => ({
        item,
        score: fuzzyScore(trigger.query, item.label.slice(1)),
      }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((entry) => entry.item);
  }, [popoverOpen, trigger, chatId, draft, skills, filesVersion, workflowsVersion]);

  const fileEmptyMessage = useMemo(() => {
    if (draft) {
      return draftProjectId
        ? 'Send the first message to mention files.'
        : 'No folder — choose a folder to mention files.';
    }
    if (!chatId || !filesCacheRef.current.has(chatId)) return undefined;
    const files = filesCacheRef.current.get(chatId) ?? [];
    const directories = dirsCacheRef.current.get(chatId) ?? [];
    return files.length === 0 && directories.length === 0
      ? 'Folder is empty — open the Files tab to add files.'
      : undefined;
  }, [draft, draftProjectId, chatId, filesVersion]);

  const fileLoading =
    trigger?.kind === 'file' && !draft && chatId
      ? loadingFiles || !filesCacheRef.current.has(chatId)
      : false;

  const promptHistory = useMemo(() => {
    const out: string[] = [];
    for (const item of items) {
      if (item.type !== 'message' || item.message.role !== 'user') continue;
      const t = item.message.text.trim();
      if (!t) continue;
      if (out[out.length - 1] !== t) out.push(t);
    }
    return out;
  }, [items]);

  useEffect(() => {
    setHistoryIndex(null);
    historyDraftRef.current = '';
  }, [chatId]);

  useEffect(() => {
    if (historyIndex !== null && historyIndex >= promptHistory.length) {
      setHistoryIndex(null);
    }
  }, [historyIndex, promptHistory.length]);

  useEffect(() => {
    if (!composerInsert) return;
    const add = composerInsert.text;
    const replace = composerInsert.replace === true;
    clearComposerInsert();
    setHistoryIndex(null);
    setText((prev) => {
      const next = replace ? add : prev && !prev.endsWith('\n') ? `${prev}\n\n${add}` : `${prev}${add}`;
      setCursor(next.length);
      return next;
    });
    setDismissedKey(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, [composerInsert, clearComposerInsert]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trigger?.kind, trigger?.query, popoverItems.length]);

  const clampedActiveIndex =
    popoverItems.length > 0 ? Math.min(activeIndex, popoverItems.length - 1) : 0;

  const addContextPills = useCallback(
    (incoming: WorkspacePathDragPayload[]) => {
      if (incoming.length === 0) return;
      setContextPills((prev) => {
        const next = [...prev];
        for (const item of incoming) {
          const path = item.path.replace(/[\\/]+$/, '') || item.path;
          if (next.some((p) => p.path === path && p.kind === item.kind)) continue;
          next.push({
            id: `ctx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            path,
            name: item.name || basenameOf(path),
            kind: item.kind,
          });
        }
        return next;
      });
    },
    [],
  );

  const selectPopoverItem = useCallback(
    (item: ComposerPopoverItem) => {
      if (item.kind === 'command' && item.run) {
        setText('');
        setCursor(0);
        setDismissedKey(null);
        void item.run();
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.style.height = 'auto';
            el.focus();
          }
        });
        return;
      }

      if (!trigger) return;

      if (item.kind === 'directory') {
        const nextText = text.slice(0, trigger.start) + text.slice(trigger.end);
        setText(nextText);
        setCursor(trigger.start);
        addContextPills([
          { path: item.value, name: basenameOf(item.value), kind: 'directory' },
        ]);
        setDismissedKey(null);
        setHistoryIndex(null);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(trigger.start, trigger.start);
          }
        });
        return;
      }

      const inserted = item.kind === 'file' ? `@${item.value} ` : `${item.value} `;
      const nextText = text.slice(0, trigger.start) + inserted + text.slice(trigger.end);
      const nextCursor = trigger.start + inserted.length;
      setText(nextText);
      setCursor(nextCursor);
      setDismissedKey(null);
      setHistoryIndex(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [text, trigger, addContextPills],
  );

  const readFileAsBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '');
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, []);

  useEffect(() => {
    autoResize();
  }, [text, autoResize]);

  const addFiles = useCallback((files: File[]) => {
    const next: Attachment[] = files.map((file) => {
      const isImage = IMAGE_TYPES.has(file.type);
      return {
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : undefined,
      };
    });
    setAttachments((prev) => [...prev, ...next]);
  }, []);

  const addNativeDropPaths = useCallback(
    (rawPaths: string[]) => {
      if (rawPaths.length === 0) return;
      const state = useStore.getState();
      const cwd = state.chats.find((c) => c.chatId === state.activeId)?.cwd ?? '';
      const pills: WorkspacePathDragPayload[] = [];
      for (const raw of rawPaths) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const isDir = /[\\/]$/.test(raw);
        const clean = raw.replace(/[\\/]+$/, '');
        const relative = cwd ? workspaceRelative(cwd, clean) : null;
        const path = relative ?? clean;
        pills.push({
          path,
          name: basenameOf(path),
          kind: isDir ? 'directory' : 'file',
        });
      }
      addContextPills(pills);
    },
    [addContextPills],
  );

  useEffect(() => onFileDrop((paths) => addNativeDropPaths(paths)), [addNativeDropPaths]);

  const buildContent = async (
    uploaded: UploadedFile[],
    atts: Attachment[],
    typed: string,
    pills: ContextPill[],
  ): Promise<PromptContentBlock[]> => {
    const content: PromptContentBlock[] = [];

    if (uploaded.length > 0) {
      // Trailing newline keeps this its own line even when text blocks are
      // concatenated with no separator.
      content.push({
        type: 'text',
        text: ATTACHMENTS_PREFIX + uploaded.map((u) => u.path).join(', ') + '\n',
      });
    }

    for (let i = 0; i < uploaded.length; i++) {
      const u = uploaded[i];
      const att = atts[i];
      if (!u) continue;
      if (u.kind === 'image' && att) {
        try {
          const data = await readFileAsBase64(att.file);
          // u.mimeType, not att.file.type: File.type is empty for plenty of drops.
          content.push({ type: 'image', data, mimeType: u.mimeType });
        } catch {
          /* skip unreadable image */
        }
      }
    }

    const mentions = pills.map(pillMention).join(' ');
    const promptText = [mentions, typed].filter(Boolean).join('\n');
    if (promptText) content.push({ type: 'text', text: promptText });
    return content;
  };

  // While a turn runs, a typed message goes into that turn. Files wait for the next prompt.
  const canSteer =
    running &&
    live &&
    !compacting &&
    !!text.trim() &&
    attachments.length === 0 &&
    contextPills.length === 0;
  const canQueue = running && live && !compacting && Boolean(text.trim());

  const enqueueCurrent = () => {
    const trimmed = text.trim();
    if (!canQueue || !trimmed) return;
    enqueuePrompt(trimmed);
    setText('');
    setCursor(0);
    setDismissedKey(null);
    setHistoryIndex(null);
    requestAnimationFrame(() => {
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    });
  };

  const submit = async () => {
    const trimmed = text.trim();
    const pills = contextPills;
    if (canSteer) {
      sessionController.steer(trimmed);
      setText('');
      setHistoryIndex(null);
      requestAnimationFrame(() => {
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
      });
      return;
    }
    if (
      (!trimmed && attachments.length === 0 && pills.length === 0) ||
      running ||
      cancelling ||
      compacting ||
      !live ||
      uploading
    )
      return;

    let uploaded: UploadedFile[] = [];
    const atts = attachments;
    const wasDraft = Boolean(draft);
    let targetChatId = chatId;

    if (atts.length > 0) {
      // A draft has no server chat yet: create it so uploads have a real owner.
      if (wasDraft) {
        const createdId = await sessionController.ensureDraftChat();
        if (!createdId) {
          setError('Could not start the session.');
          return;
        }
        targetChatId = createdId;
      }
      if (!targetChatId) {
        setError('No chat to upload to.');
        return;
      }
      setUploading(true);
      setError(null);
      try {
        const res = await api.uploadFiles(targetChatId, atts.map((a) => a.file));
        uploaded = res.files;
      } catch (err) {
        setError((err as Error).message);
        setUploading(false);
        return;
      }
      setUploading(false);
    }

    const content = await buildContent(uploaded, atts, trimmed, pills);
    if (content.length === 0) return;

    sessionController.send(
      content,
      uploaded.map((u) => ({ path: u.path, name: u.name, size: u.size, kind: u.kind })),
      wasDraft ? { queue: true } : {},
    );
    setText('');
    setHistoryIndex(null);
    atts.forEach((a) => a.previewUrl && URL.revokeObjectURL(a.previewUrl));
    setAttachments([]);
    setContextPills([]);
    requestAnimationFrame(() => {
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (popoverOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedKey(triggerKey);
        return;
      }
      if (popoverItems.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setActiveIndex((i) => (i + 1) % popoverItems.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setActiveIndex((i) => (i - 1 + popoverItems.length) % popoverItems.length);
          return;
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault();
          const chosen = popoverItems[clampedActiveIndex];
          if (chosen) selectPopoverItem(chosen);
          return;
        }
      }
    }
    if (
      !popoverOpen &&
      promptHistory.length > 0 &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey
    ) {
      if (e.key === 'ArrowUp' && (historyIndex !== null || text === '')) {
        e.preventDefault();
        if (historyIndex === null) {
          historyDraftRef.current = text;
        }
        const nextIdx =
          historyIndex === null ? promptHistory.length - 1 : Math.max(0, historyIndex - 1);
        const nextText = promptHistory[nextIdx]!;
        setHistoryIndex(nextIdx);
        setText(nextText);
        setCursor(nextText.length);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el) el.setSelectionRange(nextText.length, nextText.length);
        });
        return;
      }
      if (e.key === 'ArrowDown' && historyIndex !== null) {
        e.preventDefault();
        if (historyIndex < promptHistory.length - 1) {
          const nextIdx = historyIndex + 1;
          const nextText = promptHistory[nextIdx]!;
          setHistoryIndex(nextIdx);
          setText(nextText);
          setCursor(nextText.length);
          requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (el) el.setSelectionRange(nextText.length, nextText.length);
          });
        } else {
          const restored = historyDraftRef.current;
          setHistoryIndex(null);
          setText(restored);
          setCursor(restored.length);
          requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (el) el.setSelectionRange(restored.length, restored.length);
          });
        }
        return;
      }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canQueue) {
      e.preventDefault();
      enqueueCurrent();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && IMAGE_TYPES.has(item.type)) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        addFiles(imageFiles);
      }
    },
    [addFiles],
  );

  const onFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFiles(Array.from(e.target.files));
    e.target.value = '';
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const att = prev.find((a) => a.id === id);
      if (att?.previewUrl) URL.revokeObjectURL(att.previewUrl);
      return prev.filter((a) => a.id !== id);
    });
  };

  const removeContextPill = (id: string) => {
    setContextPills((prev) => prev.filter((p) => p.id !== id));
  };

  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!live) return;
    const types = Array.from(e.dataTransfer?.types ?? []);
    if (!types.includes(WORKSPACE_PATH_MIME) && !types.includes('Files')) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (!dragOver) setDragOver(true);
  };

  const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    setDragOver(false);
  };

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!live) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const raw = e.dataTransfer?.getData?.(WORKSPACE_PATH_MIME) ?? '';
    if (raw) {
      const payload = parseWorkspacePathPayload(raw);
      if (payload) {
        addContextPills([payload]);
        return;
      }
    }
    const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (dropped.length > 0) addFiles(dropped);
  };

  useEffect(() => {
    return () => {
      setAttachments((prev) => {
        prev.forEach((a) => a.previewUrl && URL.revokeObjectURL(a.previewUrl));
        return prev;
      });
    };
  }, []);

  const canSend =
    (text.trim() || attachments.length > 0 || contextPills.length > 0) &&
    !running &&
    !cancelling &&
    !compacting &&
    !uploading &&
    live;

  return (
    <div
      className={`composer${dragOver ? ' is-drop-target' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <PermissionPanel />
      <ChoicePanel />
      {!draft && chatId && <PlanHandoffBanner chatId={chatId} />}
      {error && (
        <div className="composer-error is-shaking" role="alert" key={error}>
          {error}
        </div>
      )}
      {promptQueue.length > 0 && (
        <div className="composer-queue" aria-label="Queued prompts">
          <div className="composer-queue-head">
            <span className="composer-queue-count">Queued ({promptQueue.length})</span>
          </div>
          <ul className="composer-queue-list">
            {promptQueue.map((item, idx) => {
              const editing = editingQueueId === item.id;
              return (
                <li key={item.id} className="composer-queue-item">
                  <span className="composer-queue-idx">{idx + 1}.</span>
                  {editing ? (
                    <>
                      <input
                        type="text"
                        className="composer-queue-edit"
                        aria-label="Edit queued prompt"
                        value={editingQueueText}
                        autoFocus
                        onChange={(e) => setEditingQueueText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            updateQueuedPrompt(item.id, editingQueueText);
                            setEditingQueueId(null);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingQueueId(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="composer-queue-act"
                        aria-label="Save queued prompt"
                        title="Save"
                        onClick={() => {
                          updateQueuedPrompt(item.id, editingQueueText);
                          setEditingQueueId(null);
                        }}
                      >
                        <CheckIcon size={13} />
                      </button>
                      <button
                        type="button"
                        className="composer-queue-act"
                        aria-label="Cancel edit"
                        title="Cancel"
                        onClick={() => setEditingQueueId(null)}
                      >
                        <CloseIcon size={13} />
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="composer-queue-text" title={item.text}>
                        {item.text}
                      </span>
                      <button
                        type="button"
                        className="composer-queue-act"
                        aria-label="Edit queued prompt"
                        title="Edit queued prompt"
                        onClick={() => {
                          setEditingQueueId(item.id);
                          setEditingQueueText(item.text);
                        }}
                      >
                        <PencilIcon size={13} />
                      </button>
                      <button
                        type="button"
                        className="composer-queue-act"
                        aria-label="Remove queued prompt"
                        title="Remove queued prompt"
                        onClick={() => removeQueuedPrompt(item.id)}
                      >
                        <CloseIcon size={13} />
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="composer-box">
        {popoverOpen && trigger && (
          <ComposerPopover
            kind={trigger.kind}
            items={popoverItems}
            activeIndex={clampedActiveIndex}
            loading={trigger.kind === 'file' ? fileLoading : loadingWorkflows || loadingSkills}
            emptyMessage={trigger.kind === 'file' ? fileEmptyMessage : undefined}
            onHover={setActiveIndex}
            onSelect={selectPopoverItem}
          />
        )}
        {contextPills.length > 0 && (
          <div className="composer-context" aria-label="Context pills">
            {contextPills.map((pill) => {
              const mention = pillMention(pill);
              return (
                <div
                  key={pill.id}
                  className={`composer-pill${pill.kind === 'directory' ? ' is-dir' : ''}`}
                  title={mention}
                >
                  <span className="composer-pill-icon" aria-hidden>
                    {pill.kind === 'directory' ? <FolderIcon size={13} /> : <FileIcon size={13} />}
                  </span>
                  <span className="composer-pill-text">{mention}</span>
                  <button
                    type="button"
                    className="composer-pill-x"
                    aria-label={`Remove ${mention}`}
                    onClick={() => removeContextPill(pill.id)}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((att) => (
              <div key={att.id} className="composer-att">
                {att.isImage && att.previewUrl ? (
                  <img src={att.previewUrl} alt={att.file.name} className="composer-att-img" />
                ) : (
                  <div className="composer-att-file" title={att.file.name}>
                    <FileIcon size={16} className="composer-att-file-icon" />
                    <span className="composer-att-file-name">{att.file.name}</span>
                  </div>
                )}
                <button
                  className="composer-att-remove"
                  onClick={() => removeAttachment(att.id)}
                  aria-label={`Remove ${att.file.name}`}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          className="composer-input"
          value={text}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            setCursor(e.target.selectionStart ?? next.length);
            setDismissedKey(null);
            setHistoryIndex(null);
          }}
          onClick={(e) => {
            setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
          }}
          onKeyUp={(e) => {
            setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          placeholder={
            choiceWaiting ? 'Or reply directly…' : 'Write a message… type @ for files and folders'
          }
          rows={1}
        />
        <div className="composer-actions">
          <div className="composer-actions-left">
            <button
              className="composer-plus"
              onClick={() => fileInputRef.current?.click()}
              disabled={!live || uploading}
              title="Add photos & files"
              aria-label="Add photos and files"
            >
              <PlusIcon size={18} />
            </button>
            {gitBranch && (
              !draft && chatId ? (
                <button
                  type="button"
                  className="composer-branch"
                  title={`Git branch: ${gitBranch} — view changes`}
                  aria-label={`Git branch ${gitBranch}, open changes`}
                  onClick={() => useStore.getState().openWorkspaceTab('changes')}
                >
                  <BranchIcon size={13} className="composer-branch-icon" />
                  <span className="composer-branch-name">{gitBranch}</span>
                </button>
              ) : (
                <span className="composer-branch is-static" title={`Git branch: ${gitBranch}`}>
                  <BranchIcon size={13} className="composer-branch-icon" />
                  <span className="composer-branch-name">{gitBranch}</span>
                </span>
              )
            )}
          </div>
          <div className="composer-actions-right">
            {!draft && chatId && (
              <Dropdown
                ariaLabel="Tool permissions"
                value={permissionMode}
                onChange={(mode) => void sessionController.setPermissionMode(mode as PermissionMode)}
                options={[
                  { value: 'auto', label: 'Auto', hint: 'Allow tools' },
                  { value: 'ask_shell', label: 'Ask shell', hint: 'Confirm commands' },
                  { value: 'ask_all', label: 'Ask all', hint: 'Confirm every tool' },
                ]}
              />
            )}
            <AgentPicker value={currentModeId} onChange={(id) => sessionController.changeAgent(id)} />
            <ModelPicker
              value={currentModelId}
              effort={currentEffort}
              draft={draft}
              onChange={(id) => sessionController.changeModel(id)}
              onEffortChange={(level) => sessionController.changeEffort(level)}
            />
            {canQueue && (
              <button
                type="button"
                className="composer-queue-btn"
                onClick={enqueueCurrent}
                aria-label="Queue prompt"
                title="Queue to send after this turn (Cmd/Ctrl+Enter)"
              >
                Queue
              </button>
            )}
            {/* While a turn runs, the one button stops it, or sends typed text into it. */}
            {canSteer ? (
              <button
                className="composer-btn composer-send"
                onClick={submit}
                title="Send to the running turn"
                aria-label="Send to the running turn"
              >
                <ArrowUpIcon size={17} />
              </button>
            ) : running ? (
              <button
                className="composer-btn composer-stop"
                onClick={() => sessionController.cancel()}
                title="Stop"
                aria-label="Stop"
              >
                <StopIcon size={15} />
              </button>
            ) : cancelling ? (
              <button
                className="composer-btn composer-stop"
                disabled
                title="Stopping…"
                aria-label="Stopping"
              >
                <StopIcon size={15} />
              </button>
            ) : (
              <button
                className="composer-btn composer-send"
                onClick={submit}
                disabled={!canSend}
                title={uploading ? 'Uploading…' : 'Send'}
                aria-label={uploading ? 'Uploading' : 'Send'}
              >
                {uploading ? <Spinner size={15} /> : <ArrowUpIcon size={17} />}
              </button>
            )}
          </div>
        </div>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={onFileSelect}
        className="composer-file-input"
      />
    </div>
  );
}
