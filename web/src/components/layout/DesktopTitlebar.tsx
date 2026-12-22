import { useCallback, useEffect, useRef } from 'react';
import { useStore } from '../../state/store.js';
import {
  isDesktop,
  isMacDesktop,
  startWindowDrag,
  toggleMaximize,
} from '../../util/desktop.js';
import { WindowMaximizeButton } from '../controls/AppearanceControls.js';
import {
  ChevronRightIcon,
  FilesIcon,
  FolderIcon,
  MenuIcon,
  SearchIcon,
  TerminalIcon,
} from '../common/icons.js';

interface Props {
  navOpen?: boolean;
  onToggleNav?: () => void;
  onSearch?: () => void;
}

const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="menu"], [role="tab"], [data-no-drag]';

const DRAG_THRESHOLD_PX = 3;

function isInteractive(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el && typeof el.closest === 'function' && el.closest(INTERACTIVE_SELECTOR),
  );
}

/** Fixed-height desktop titlebar above the app layout: drag region, breadcrumb, and toggles. */
export function DesktopTitlebar({ navOpen, onToggleNav, onSearch }: Props) {
  const desktop = isDesktop();
  const mac = isMacDesktop();
  const chats = useStore((s) => s.chats);
  const activeId = useStore((s) => s.activeId);
  const projects = useStore((s) => s.projects);
  const draftProjectId = useStore((s) => s.draftProjectId);
  const workspaceOpen = useStore((s) => s.workspacePanelOpen);
  const toggleWorkspace = useStore((s) => s.toggleWorkspacePanel);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const toggleTerminal = useStore((s) => s.toggleTerminal);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    [],
  );

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0 || isInteractive(e.target)) return;
    e.stopPropagation();
    e.preventDefault();
    cleanupRef.current?.();
    const start = { x: e.screenX, y: e.screenY, started: false };
    const onMove = (ev: MouseEvent) => {
      if (start.started) return;
      if (Math.hypot(ev.screenX - start.x, ev.screenY - start.y) < DRAG_THRESHOLD_PX) {
        return;
      }
      start.started = true;
      void startWindowDrag().catch(() => {});
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      cleanupRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    cleanupRef.current = onUp;
  }, []);

  const handleMouseUp = useCallback((e: React.MouseEvent) => {
    if (!isInteractive(e.target)) e.stopPropagation();
  }, []);

  const handleDoubleClick = useCallback((e: React.MouseEvent) => {
    if (isInteractive(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    void toggleMaximize()
      .then((next) => {
        if (typeof next === 'boolean' && typeof window !== 'undefined') {
          window.dispatchEvent(
            new window.CustomEvent('kiro-desktop:maximize-changed', { detail: next }),
          );
        }
      })
      .catch((error) => {
        console.warn('Failed to toggle window maximize', error);
      });
  }, []);

  if (!desktop) return null;

  const activeChat = chats.find((c) => c.chatId === activeId);
  const projectId = activeChat?.projectId ?? draftProjectId;
  const project = projects.find((p) => p.projectId === projectId);
  const contextTitle =
    activeChat?.title ?? (project ? `New chat in ${project.name}` : 'New chat');

  return (
    <header
      className="desktop-titlebar"
      data-tauri-drag-region=""
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onDoubleClick={handleDoubleClick}
    >
      <button
        type="button"
        className="iconbtn desktop-titlebar-btn"
        aria-label={navOpen ? 'Hide sidebar' : 'Show sidebar'}
        aria-pressed={Boolean(navOpen)}
        title={navOpen ? 'Hide sidebar' : 'Show sidebar'}
        onClick={() => onToggleNav?.()}
      >
        <MenuIcon size={16} />
      </button>
      <span className="desktop-titlebar-crumb" title={contextTitle}>
        {project && (
          <>
            <FolderIcon size={13} className="desktop-titlebar-crumb-icon" />
            <span className="desktop-titlebar-project">{project.name}</span>
            <ChevronRightIcon size={12} className="desktop-titlebar-sep" />
          </>
        )}
        <span className="desktop-titlebar-context">{contextTitle}</span>
      </span>
      <button
        type="button"
        className="desktop-titlebar-search"
        aria-label="Search"
        title={mac ? 'Search (⌘K)' : 'Search (Ctrl+K)'}
        onClick={() => onSearch?.()}
      >
        <SearchIcon size={14} />
        <span>Search</span>
        <kbd className="desktop-titlebar-kbd">{mac ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      <button
        type="button"
        className="iconbtn desktop-titlebar-btn"
        aria-label="Toggle workspace panel"
        aria-pressed={workspaceOpen}
        title={workspaceOpen ? 'Hide workspace panel' : 'Show workspace panel'}
        disabled={!activeId}
        onClick={() => toggleWorkspace()}
      >
        <FilesIcon size={16} />
      </button>
      <button
        type="button"
        className="iconbtn desktop-titlebar-btn"
        aria-label="Toggle terminal"
        aria-pressed={terminalOpen}
        title={terminalOpen ? 'Hide terminal' : 'Show terminal'}
        disabled={!activeId}
        onClick={() => toggleTerminal()}
      >
        <TerminalIcon size={16} />
      </button>
      <WindowMaximizeButton />
    </header>
  );
}
