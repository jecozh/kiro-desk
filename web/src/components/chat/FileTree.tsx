import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FileEntry, GitFileStatus, GitStatusResponse } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { formatSize } from '../../util/formatSize.js';
import { useStore } from '../../state/store.js';
import { ChangeFolderSheet } from '../sessions/ChangeFolderSheet.js';
import { PopoverMenu } from '../common/PopoverMenu.js';
import { ConfirmDialog } from '../common/ConfirmDialog.js';
import { EmptyState } from '../common/EmptyState.js';
import { detectEditors, isDesktop, openInEditor } from '../../util/desktop.js';
import {
  WORKSPACE_PATH_MIME,
  encodeWorkspacePathPayload,
  parentPath,
  workspaceAbsolute,
} from '../../util/workspacePath.js';
import {
  ChevronIcon,
  CloseIcon,
  CompressIcon,
  ExpandIcon,
  EyeIcon,
  FileCodeIcon,
  FileConfigIcon,
  FileIcon,
  FileImageIcon,
  FileStyleIcon,
  FileTerminalIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  Spinner,
} from '../common/icons.js';

interface FileTreeProps {
  chatId: string;
  onClose?: () => void;
}

interface Editing {
  kind: 'create' | 'rename';
  entryKind: FileEntry['type'];
  parentPath: string;
  /** Set for rename: the path being renamed. */
  path?: string;
  value: string;
  error?: string;
}

interface DeleteState {
  entry: FileEntry;
  pending: boolean;
  error?: string;
}

interface ContextTarget {
  anchor: HTMLElement;
  entry: FileEntry;
}

const HIDDEN_KEY = 'kiro-desk.filetree.hidden';

function readHiddenPref(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

function writeHiddenPref(show: boolean): void {
  try {
    localStorage.setItem(HIDDEN_KEY, show ? '1' : '0');
  } catch {
    // storage is blocked; the toggle lasts until the page reloads
  }
}

function FileTypeIcon({ name }: { name: string }) {
  const ext = name.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'py':
    case 'rb':
    case 'go':
    case 'rs':
    case 'java':
    case 'c':
    case 'cpp':
    case 'h':
    case 'hpp':
    case 'vue':
    case 'svelte':
      return <FileCodeIcon size={15} className="ftree-icon-svg ftree-icon-code" />;
    case 'json':
    case 'yaml':
    case 'yml':
    case 'toml':
    case 'ini':
    case 'env':
    case 'lock':
      return <FileConfigIcon size={15} className="ftree-icon-svg ftree-icon-config" />;
    case 'md':
    case 'txt':
    case 'rst':
    case 'log':
    case 'csv':
      return <FileTextIcon size={15} className="ftree-icon-svg ftree-icon-text" />;
    case 'css':
    case 'scss':
    case 'less':
    case 'sass':
      return <FileStyleIcon size={15} className="ftree-icon-svg ftree-icon-style" />;
    case 'html':
    case 'svg':
    case 'xml':
      return <FileCodeIcon size={15} className="ftree-icon-svg ftree-icon-markup" />;
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'bmp':
    case 'ico':
    case 'avif':
      return <FileImageIcon size={15} className="ftree-icon-svg ftree-icon-image" />;
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'bat':
    case 'ps1':
      return <FileTerminalIcon size={15} className="ftree-icon-svg ftree-icon-terminal" />;
    default:
      return <FileIcon size={15} className="ftree-icon-svg" />;
  }
}

function visibleEntries(entries: FileEntry[], showHidden: boolean): FileEntry[] {
  return showHidden ? entries : entries.filter((e) => !e.name.startsWith('.'));
}

function gitBadgeOf(file: GitFileStatus): string {
  if (file.untracked || file.worktree === '?') return 'U';
  const status = `${file.index} ${file.worktree}`.toUpperCase();
  if (status.includes('R')) return 'R';
  if (status.includes('D')) return 'D';
  if (status.includes('A')) return 'A';
  if (status.includes('U')) return 'U';
  return 'M';
}

function gitBadgeClass(badge: string): string {
  return `ftree-git-${badge.toLowerCase()}`;
}

function handleWorkspaceDrag(
  e: React.DragEvent<HTMLElement>,
  entry: FileEntry,
): void {
  const payload = {
    path: entry.path,
    name: entry.name,
    kind: entry.type === 'directory' ? ('directory' as const) : ('file' as const),
  };
  const dt = e.dataTransfer;
  if (!dt) return;
  dt.setData(WORKSPACE_PATH_MIME, encodeWorkspacePathPayload(payload));
  dt.effectAllowed = 'copyMove';
}

function InlineEditor({
  value,
  error,
  placeholder,
  ariaLabel,
  onChange,
  onSubmit,
  onCancel,
}: {
  value: string;
  error?: string;
  placeholder: string;
  ariaLabel: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <span className="ftree-edit-wrap">
      <input
        className="ftree-input ftree-inline-input"
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onDragStart={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            onSubmit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        autoFocus
      />
      {error && (
        <span className="ftree-inline-error" role="alert" title={error}>
          {error}
        </span>
      )}
    </span>
  );
}

interface TreeContext {
  expanded: Set<string>;
  children: Record<string, FileEntry[]>;
  loading: Set<string>;
  gitByPath: Map<string, GitFileStatus>;
  gitStatus: GitStatusResponse | null;
  editing: Editing | null;
  selectedPath: string | null;
  showHidden: boolean;
  onToggle: (path: string) => void;
  onPreview: (path: string) => void;
  onContextMenu: (e: React.MouseEvent<HTMLElement>, entry: FileEntry) => void;
  onEditChange: (value: string) => void;
  onEditSubmit: () => void;
  onEditCancel: () => void;
}

function folderDirty(ctx: TreeContext, path: string): boolean {
  if (!ctx.gitStatus?.isRepo) return false;
  const prefix = `${path}/`;
  return ctx.gitStatus.files.some((f) => f.path === path || f.path.startsWith(prefix));
}

function CreateRow({
  depth,
  editing,
  ctx,
}: {
  depth: number;
  editing: Editing;
  ctx: TreeContext;
}) {
  const isDir = editing.entryKind === 'directory';
  return (
    <div
      className={`ftree-row ftree-${isDir ? 'dir' : 'file'} is-editing`}
      style={{ paddingLeft: `${depth * 16 + 8}px` }}
    >
      <span className="ftree-chevron ftree-chevron-spacer" aria-hidden />
      <span className="ftree-icon">
        {isDir ? (
          <FolderIcon size={15} className="ftree-icon-svg ftree-icon-folder" />
        ) : (
          <FileTypeIcon name={editing.value || 'file'} />
        )}
      </span>
      <InlineEditor
        value={editing.value}
        error={editing.error}
        placeholder={isDir ? 'Folder name' : 'File name'}
        ariaLabel={isDir ? 'New folder name' : 'New file name'}
        onChange={ctx.onEditChange}
        onSubmit={ctx.onEditSubmit}
        onCancel={ctx.onEditCancel}
      />
    </div>
  );
}

function TreeEntry({
  entry,
  depth,
  ctx,
}: {
  entry: FileEntry;
  depth: number;
  ctx: TreeContext;
}) {
  const indent = depth * 16;
  const isDir = entry.type === 'directory';
  const isOpen = isDir && ctx.expanded.has(entry.path);
  const isRenaming = ctx.editing?.kind === 'rename' && ctx.editing.path === entry.path;
  const isSelected = ctx.selectedPath === entry.path;
  const children = ctx.children[entry.path];
  const loading = ctx.loading.has(entry.path);
  const gitFile = ctx.gitByPath.get(entry.path);
  const badge = gitFile ? gitBadgeOf(gitFile) : null;
  const dirty = isDir && folderDirty(ctx, entry.path);
  const visibleChildren = children ? visibleEntries(children, ctx.showHidden) : null;
  const creatingHere =
    isDir && ctx.editing?.kind === 'create' && ctx.editing.parentPath === entry.path;

  const rowInner = (
    <>
      <span className={`ftree-chevron${isOpen ? ' is-open' : ''}`}>
        {loading ? (
          <Spinner size={12} />
        ) : isDir ? (
          <ChevronIcon size={12} className="ftree-chevron-icon" />
        ) : (
          <span className="ftree-chevron-spacer" aria-hidden />
        )}
      </span>
      <span className="ftree-icon">
        {isDir ? (
          isOpen ? (
            <FolderOpenIcon size={15} className="ftree-icon-svg ftree-icon-folder" />
          ) : (
            <FolderIcon size={15} className="ftree-icon-svg ftree-icon-folder" />
          )
        ) : (
          <FileTypeIcon name={entry.name} />
        )}
      </span>
      {isRenaming ? (
        <InlineEditor
          value={ctx.editing!.value}
          error={ctx.editing!.error}
          placeholder={entry.name}
          ariaLabel="Rename"
          onChange={ctx.onEditChange}
          onSubmit={ctx.onEditSubmit}
          onCancel={ctx.onEditCancel}
        />
      ) : (
        <span className="ftree-name">{entry.name}</span>
      )}
      {!isRenaming && dirty && <span className="ftree-dirty-dot" title="Contains changes" />}
      {!isRenaming && badge && (
        <span className={`ftree-git-badge ${gitBadgeClass(badge)}`} title={`Git status: ${badge}`}>
          {badge}
        </span>
      )}
      {!isRenaming && !isDir && entry.size != null && (
        <span className="ftree-size">{formatSize(entry.size)}</span>
      )}
    </>
  );

  const rowStyle = { paddingLeft: `${indent + 8}px` };
  const rowClass = `ftree-row ftree-${isDir ? 'dir' : 'file'}${isOpen ? ' is-open' : ''}${
    isRenaming ? ' is-editing' : ''
  }${isSelected ? ' is-selected' : ''}`;

  return (
    <>
      {isRenaming ? (
        <div className={rowClass} style={rowStyle} data-path={entry.path}>
          {rowInner}
        </div>
      ) : (
        <button
          type="button"
          className={rowClass}
          style={rowStyle}
          data-path={entry.path}
          aria-expanded={isDir ? isOpen : undefined}
          draggable
          onDragStart={(e) => handleWorkspaceDrag(e, entry)}
          onClick={() => (isDir ? ctx.onToggle(entry.path) : ctx.onPreview(entry.path))}
          onContextMenu={(e) => {
            e.preventDefault();
            ctx.onContextMenu(e, entry);
          }}
        >
          {rowInner}
        </button>
      )}
      {isDir && isOpen && (
        <div className="ftree-children">
          {creatingHere && ctx.editing && <CreateRow depth={depth + 1} editing={ctx.editing} ctx={ctx} />}
          {visibleChildren &&
            visibleChildren.map((child) => (
              <TreeEntry key={child.path} entry={child} depth={depth + 1} ctx={ctx} />
            ))}
          {visibleChildren && visibleChildren.length === 0 && !creatingHere && (
            <div className="ftree-empty" style={{ paddingLeft: `${indent + 24}px` }}>
              Folder is empty
            </div>
          )}
        </div>
      )}
    </>
  );
}

export function FileTree({ chatId, onClose }: FileTreeProps) {
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [rootLoading, setRootLoading] = useState(true);
  const [cwd, setCwd] = useState('');
  const [rootError, setRootError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(readHiddenPref);
  const [gitStatus, setGitStatus] = useState<GitStatusResponse | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<ContextTarget | null>(null);
  const [deleting, setDeleting] = useState<DeleteState | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [changingFolder, setChangingFolder] = useState(false);

  const sessions = useStore((s) => s.chats);
  const setWatchedPaths = useStore((s) => s.setWatchedPaths);
  const setChats = useStore((s) => s.setChats);
  const openFilePreview = useStore((s) => s.openFilePreview);
  const insertIntoComposer = useStore((s) => s.insertIntoComposer);
  const bumpFsPath = useStore((s) => s.bumpFsPath);
  const revealTarget = useStore((s) => s.revealTarget);
  const fsVersion = useStore((s) => s.fsVersion);
  const turnStatus = useStore((s) => s.observability.turnStatus);
  const busy = useStore(
    (s) => s.observability.turnStatus !== 'idle' || s.observability.compacting,
  );
  const summaryCwd = sessions.find((s) => s.chatId === chatId)?.cwd;

  const listRef = useRef<HTMLDivElement>(null);
  const prevFsRef = useRef<Record<string, number>>({});
  const failedDirsRef = useRef<Set<string>>(new Set());
  const chatRef = useRef(chatId);
  chatRef.current = chatId;

  // Watches the root plus every expanded directory, so the server holds a handful
  // of watches instead of the whole workspace.
  useEffect(() => {
    setWatchedPaths(['', ...expanded]);
  }, [expanded, setWatchedPaths]);

  useEffect(() => () => setWatchedPaths([]), [setWatchedPaths]);

  const loadDir = useCallback(
    async (path: string): Promise<FileEntry[] | null> => {
      const askedFor = chatId;
      setLoadingDirs((prev) => {
        if (prev.has(path)) return prev;
        const next = new Set(prev);
        next.add(path);
        return next;
      });
      try {
        const res = await api.tree(askedFor, path);
        if (chatRef.current !== askedFor) return null;
        failedDirsRef.current.delete(path);
        setChildren((prev) => ({ ...prev, [path]: res.entries }));
        if (path === '') {
          setCwd(res.cwd);
          setRootError(null);
        }
        return res.entries;
      } catch (err) {
        if (chatRef.current !== askedFor) return null;
        failedDirsRef.current.add(path);
        if (path === '') setRootError((err as Error).message);
        return null;
      } finally {
        if (chatRef.current === askedFor) {
          setLoadingDirs((prev) => {
            if (!prev.has(path)) return prev;
            const next = new Set(prev);
            next.delete(path);
            return next;
          });
        }
      }
    },
    [chatId],
  );

  useEffect(() => {
    let cancelled = false;
    chatRef.current = chatId;
    setChildren({});
    setExpanded(new Set());
    setLoadingDirs(new Set());
    setEditing(null);
    setMenu(null);
    setDeleting(null);
    setSelectedPath(null);
    setCwd('');
    setRootError(null);
    setGitStatus(null);
    setRootLoading(true);
    failedDirsRef.current.clear();
    prevFsRef.current = useStore.getState().fsVersion;
    api
      .tree(chatId)
      .then((res) => {
        if (cancelled) return;
        setChildren({ '': res.entries });
        setCwd(res.cwd);
        setRootError(null);
      })
      .catch((err: Error) => {
        if (!cancelled) setRootError(err.message);
      })
      .finally(() => {
        if (!cancelled) setRootLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [chatId]);

  // Re-lists only directories the server reports changed, so the rest of the tree
  // keeps its expansion.
  useEffect(() => {
    const prev = prevFsRef.current;
    prevFsRef.current = fsVersion;
    const dirs = new Set<string>();
    if ((fsVersion[''] ?? 0) !== (prev[''] ?? 0)) dirs.add('');
    for (const dir of expanded) {
      if ((fsVersion[dir] ?? 0) !== (prev[dir] ?? 0)) dirs.add(dir);
    }
    for (const dir of dirs) {
      failedDirsRef.current.delete(dir);
      void loadDir(dir);
    }
  }, [fsVersion, expanded, loadDir]);

  // An expanded directory whose children are not cached yet (Expand All, reveal)
  // gets loaded once, without retrying a failed path in a loop.
  useEffect(() => {
    for (const dir of expanded) {
      if (
        dir &&
        children[dir] === undefined &&
        !loadingDirs.has(dir) &&
        !failedDirsRef.current.has(dir)
      ) {
        void loadDir(dir);
      }
    }
  }, [expanded, children, loadingDirs, loadDir]);

  // Refresh git status with the tree watcher and whenever a turn goes idle.
  useEffect(() => {
    let live = true;
    api
      .gitStatus(chatId)
      .then((res) => {
        if (live) setGitStatus(res);
      })
      .catch(() => {
        if (live) setGitStatus(null);
      });
    return () => {
      live = false;
    };
  }, [chatId, fsVersion, turnStatus]);

  const gitByPath = useMemo(
    () => new Map((gitStatus?.files ?? []).map((f) => [f.path, f])),
    [gitStatus],
  );

  // Reveal in file tree: expand the ancestors, load them, then select the row.
  useEffect(() => {
    const target = revealTarget?.path;
    if (!target) return;
    let cancelled = false;
    void (async () => {
      const segments = target.split('/').filter(Boolean);
      const ancestors = segments.slice(0, -1).map((_, i) => segments.slice(0, i + 1).join('/'));
      const loadList = ['', ...ancestors];
      for (const dir of loadList) {
        if (cancelled) return;
        failedDirsRef.current.delete(dir);
        const entries = await loadDir(dir);
        if (dir && entries === null) return;
      }
      if (cancelled) return;
      setExpanded((prev) => {
        if (ancestors.every((a) => prev.has(a))) return prev;
        const next = new Set(prev);
        for (const a of ancestors) next.add(a);
        return next;
      });
      setSelectedPath(target);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealTarget?.nonce, revealTarget?.path, loadDir]);

  useEffect(() => {
    if (!selectedPath) return;
    const rows = listRef.current?.querySelectorAll('[data-path]');
    if (!rows) return;
    for (const row of rows) {
      if (row.getAttribute('data-path') === selectedPath) {
        const el = row as HTMLElement;
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest' });
        }
        break;
      }
    }
  }, [selectedPath, children, expanded]);

  const toggleDir = useCallback(
    (path: string) => {
      const open = expanded.has(path);
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
      if (!open && children[path] === undefined) {
        failedDirsRef.current.delete(path);
        void loadDir(path);
      }
    },
    [children, expanded, loadDir],
  );

  const openCreate = useCallback(
    (entryKind: FileEntry['type'], parent: string) => {
      if (parent) {
        setExpanded((prev) => {
          if (prev.has(parent)) return prev;
          const next = new Set(prev);
          next.add(parent);
          return next;
        });
        if (children[parent] === undefined) {
          failedDirsRef.current.delete(parent);
          void loadDir(parent);
        }
      }
      setEditing({ kind: 'create', entryKind, parentPath: parent, value: '' });
    },
    [children, loadDir],
  );

  const cancelEdit = useCallback(() => setEditing(null), []);

  const changeEdit = useCallback(
    (value: string) => setEditing((e) => (e ? { ...e, value, error: undefined } : e)),
    [],
  );

  const validateName = (name: string): string | null => {
    if (
      !name ||
      name === '.' ||
      name === '..' ||
      name.includes('..') ||
      name.includes('/') ||
      name.includes('\\') ||
      name.includes('\0')
    ) {
      return 'Invalid file name';
    }
    return null;
  };

  const dropCache = useCallback((prefix: string) => {
    setChildren((prev) => {
      const next: Record<string, FileEntry[]> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (k === prefix || k.startsWith(`${prefix}/`)) continue;
        next[k] = v;
      }
      return next;
    });
    setExpanded((prev) => {
      const next = new Set<string>();
      for (const d of prev) {
        if (d === prefix || d.startsWith(`${prefix}/`)) continue;
        next.add(d);
      }
      return next;
    });
  }, []);

  const submitEdit = useCallback(async () => {
    if (!editing) return;
    const value = editing.value.trim();
    const invalid = validateName(value);
    if (invalid) {
      setEditing({ ...editing, error: invalid });
      return;
    }
    setEditing({ ...editing, error: undefined });
    try {
      if (editing.kind === 'create') {
        const parent = editing.parentPath;
        const kind = editing.entryKind === 'directory' ? 'directory' : 'file';
        await api.fsCreate(chatId, { parentPath: parent, name: value, kind });
        setEditing(null);
        setExpanded((prev) => {
          if (!parent || prev.has(parent)) return prev;
          const next = new Set(prev);
          next.add(parent);
          return next;
        });
        await loadDir(parent);
        bumpFsPath(parent);
      } else if (editing.path) {
        const oldPath = editing.path;
        const parent = parentPath(oldPath);
        const res = await api.fsRename(chatId, { path: oldPath, newName: value });
        setEditing(null);
        dropCache(oldPath);
        await loadDir(parent);
        if (res.path) setSelectedPath(res.path);
        bumpFsPath(parent);
      }
    } catch (err) {
      setEditing((e) => (e ? { ...e, error: (err as Error).message } : e));
    }
  }, [bumpFsPath, chatId, dropCache, editing, loadDir]);

  const confirmDelete = useCallback(async () => {
    if (!deleting) return;
    const entry = deleting.entry;
    setDeleting((d) => (d ? { ...d, pending: true, error: undefined } : d));
    try {
      await api.fsDelete(chatId, { path: entry.path });
      const parent = parentPath(entry.path);
      setDeleting(null);
      dropCache(entry.path);
      setSelectedPath((p) => (p === entry.path || p?.startsWith(`${entry.path}/`) ? null : p));
      await loadDir(parent);
      bumpFsPath(parent);
    } catch (err) {
      setDeleting((d) =>
        d ? { ...d, pending: false, error: (err as Error).message } : d,
      );
    }
  }, [bumpFsPath, chatId, deleting, dropCache, loadDir]);

  const copyPath = useCallback(
    async (entry: FileEntry) => {
      const absolute = workspaceAbsolute(cwd, entry.path) ?? entry.path;
      try {
        await navigator.clipboard?.writeText(absolute);
      } catch {
        // Clipboard can be denied; the menu still closes.
      }
    },
    [cwd],
  );

  const openEditor = useCallback(
    (entry: FileEntry) => {
      const absolute = workspaceAbsolute(cwd, entry.path);
      if (!absolute) return;
      void (async () => {
        const editors = await detectEditors();
        const editor = editors.find((e) => e.installed) ?? editors[0];
        await openInEditor(absolute, editor?.id ?? 'vscode');
      })();
    },
    [cwd],
  );

  const toggleHidden = useCallback(() => {
    setShowHidden((prev) => {
      const next = !prev;
      writeHiddenPref(next);
      return next;
    });
  }, []);

  const collapseAll = useCallback(() => {
    setExpanded(new Set());
    setEditing((e) => (e?.kind === 'create' && e.parentPath ? null : e));
  }, []);

  const expandAll = useCallback(async () => {
    const next = new Set<string>();
    const walk = async (dir: string, depth: number) => {
      if (depth >= 2) return;
      const entries = children[dir] ?? (await loadDir(dir)) ?? [];
      for (const entry of entries) {
        if (entry.type !== 'directory') continue;
        if (!showHidden && entry.name.startsWith('.')) continue;
        next.add(entry.path);
        await walk(entry.path, depth + 1);
      }
    };
    await walk('', 0);
    setExpanded(next);
  }, [children, loadDir, showHidden]);

  const onContextMenu = useCallback(
    (e: React.MouseEvent<HTMLElement>, entry: FileEntry) => {
      setMenu({ anchor: e.currentTarget, entry });
    },
    [],
  );

  const treeCtx: TreeContext = {
    expanded,
    children,
    loading: loadingDirs,
    gitByPath,
    gitStatus,
    editing,
    selectedPath,
    showHidden,
    onToggle: toggleDir,
    onPreview: (path) => openFilePreview(path),
    onContextMenu,
    onEditChange: changeEdit,
    onEditSubmit: () => void submitEdit(),
    onEditCancel: cancelEdit,
  };

  const rootEntries = visibleEntries(children[''] ?? [], showHidden);
  const creatingAtRoot = editing?.kind === 'create' && editing.parentPath === '';
  const desktop = isDesktop();
  const menuEntry = menu?.entry;
  const menuCreateParent = menuEntry
    ? menuEntry.type === 'directory'
      ? menuEntry.path
      : parentPath(menuEntry.path)
    : '';

  return (
    <div className="ftree-panel">
      <div className="ftree-header">
        <span className="ftree-title" title={cwd}>
          Files
        </span>
        <div className="ftree-actions">
          <button
            type="button"
            className={`ftree-iconbtn${showHidden ? ' is-active' : ''}`}
            data-action="toggle-hidden"
            onClick={toggleHidden}
            title={showHidden ? 'Hide hidden files' : 'Show hidden files'}
            aria-label="Toggle hidden files"
            aria-pressed={showHidden}
          >
            <EyeIcon size={15} />
          </button>
          <button
            type="button"
            className="ftree-iconbtn"
            data-action="new-file"
            onClick={() => openCreate('file', '')}
            title="New file"
            aria-label="New file"
          >
            <FileIcon size={15} />
          </button>
          <button
            type="button"
            className="ftree-iconbtn"
            data-action="new-folder"
            onClick={() => openCreate('directory', '')}
            title="New folder"
            aria-label="New folder"
          >
            <FolderIcon size={15} />
          </button>
          <button
            type="button"
            className="ftree-iconbtn"
            data-action="collapse-all"
            onClick={collapseAll}
            title="Collapse all"
            aria-label="Collapse all"
          >
            <CompressIcon size={15} />
          </button>
          <button
            type="button"
            className="ftree-iconbtn"
            data-action="expand-all"
            onClick={() => void expandAll()}
            title="Expand all"
            aria-label="Expand all"
          >
            <ExpandIcon size={15} />
          </button>
        </div>
        <button
          className="ftree-refresh"
          onClick={() => setChangingFolder(true)}
          disabled={busy}
          title={busy ? 'Change the folder after the turn' : 'Change working directory'}
          aria-label="Change working directory"
        >
          <FolderIcon size={14} />
        </button>
        {onClose && (
          <button
            className="ftree-close"
            onClick={onClose}
            title="Close file tree"
            aria-label="Close file tree"
          >
            <CloseIcon size={15} />
          </button>
        )}
      </div>
      {cwd && <div className="ftree-cwd" title={cwd}>{cwd}</div>}
      <div className="ftree-list" ref={listRef}>
        {rootLoading && !children[''] && (
          <div className="ftree-loading">Loading…</div>
        )}
        {rootError && (
          <div className="ftree-error">
            {rootError}
            <button
              className="ftree-repoint"
              onClick={() => setChangingFolder(true)}
              disabled={busy}
              title={busy ? 'Change the folder after the turn' : undefined}
            >
              Change folder…
            </button>
          </div>
        )}
        {!rootLoading && !rootError && rootEntries.length === 0 && !creatingAtRoot && (
          <EmptyState className="ftree-empty" kind="files" title="Folder is empty" />
        )}
        {!rootError &&
          creatingAtRoot &&
          editing && <CreateRow depth={0} editing={editing} ctx={treeCtx} />}
        {!rootError &&
          rootEntries.map((entry) => (
            <TreeEntry key={entry.path} entry={entry} depth={0} ctx={treeCtx} />
          ))}
      </div>

      {menu && menuEntry && (
        <PopoverMenu anchor={menu.anchor} onClose={() => setMenu(null)}>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setMenu(null);
              openCreate('file', menuCreateParent);
            }}
          >
            New File
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setMenu(null);
              openCreate('directory', menuCreateParent);
            }}
          >
            New Folder
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setMenu(null);
              setEditing({
                kind: 'rename',
                entryKind: menuEntry.type,
                parentPath: parentPath(menuEntry.path),
                path: menuEntry.path,
                value: menuEntry.name,
              });
            }}
          >
            Rename
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              const entry = menuEntry;
              setMenu(null);
              void copyPath(entry);
            }}
          >
            Copy Path
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              const entry = menuEntry;
              setMenu(null);
              insertIntoComposer(`@${entry.path}${entry.type === 'directory' ? '/' : ''} `);
            }}
          >
            Attach to Chat
          </button>
          {desktop && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                const entry = menuEntry;
                setMenu(null);
                openEditor(entry);
              }}
            >
              Open in Editor
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-item-danger"
            onClick={() => {
              const entry = menuEntry;
              setMenu(null);
              setDeleting({ entry, pending: false });
            }}
          >
            Delete
          </button>
        </PopoverMenu>
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.entry.type === 'directory' ? 'folder' : 'file'}?`}
          message={`${deleting.entry.path}${
            deleting.entry.type === 'directory' ? ' and everything inside it' : ''
          } will be permanently deleted. This cannot be undone.`}
          confirmLabel="Delete"
          pendingLabel="Deleting…"
          danger
          pending={deleting.pending}
          error={deleting.error}
          onCancel={() => {
            if (!deleting.pending) setDeleting(null);
          }}
          onConfirm={() => void confirmDelete()}
        />
      )}

      {changingFolder && (
        <ChangeFolderSheet
          chatId={chatId}
          currentCwd={cwd || summaryCwd}
          onChanged={(next) => {
            setChats(
              sessions.map((s) =>
                s.chatId === chatId ? { ...s, cwd: next } : s,
              ),
            );
            void loadDir('');
          }}
          onClose={() => setChangingFolder(false)}
        />
      )}
    </div>
  );
}
