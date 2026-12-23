import { Link, useMatch, useNavigate } from 'react-router';
import {
  ACTIVITY_PAGE,
  ANALYTICS_PAGE,
  CHATS_PAGE,
  EXTERNAL_PAGE,
  SHARED_OFFICE_PAGE,
  pathForChat,
  pathForProjectHome,
} from '../../util/route.js';
import { usePreferences } from '../../state/preferences.js';
import { useStore } from '../../state/store.js';
import { sessionController } from '../../state/sessionController.js';
import { groupByDate } from '../../util/chatGroups.js';
import { EXTERNAL_BADGE, externalDeleteWording } from '../../util/continueSession.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatSummary, ProjectSummary } from '@kiro-desk/shared';
import {
  ActivityIcon,
  ChartIcon,
  ChatBubbleIcon,
  CheckIcon,
  ChevronIcon,
  FolderIcon,
  GearIcon,
  InboxIcon,
  MoreIcon,
  OfficeIcon,
  PlusIcon,
  SearchIcon,
  Spinner,
} from '../common/icons.js';
import { PopoverMenu } from '../common/PopoverMenu.js';
import { ThemeToggleButton } from '../controls/AppearanceControls.js';
import { SearchModal } from '../sessions/SearchModal.js';
import { ProjectSheet } from '../sessions/ProjectSheet.js';
import { SettingsModal } from '../sessions/SettingsModal.js';
import { ConfirmDialog } from '../common/ConfirmDialog.js';
import { ChatStatusGlyph } from '../common/ChatStatusGlyph.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { ActivityStrip } from './ActivityStrip.js';
import { ThreadIconPicker, renderThreadIcon } from '../chat/ThreadIconPicker.js';

interface Props {
  sessions: ChatSummary[];
  activeId: string | null;
  /** Session currently being fetched after a click, for a small inline spinner
   *  while a slow transcript hydrates. */
  loadingId: string | null;
  /** Fired on a plain left click, just before the router navigates. */
  onOpen: (id: string) => void;
  /** The pointer or focus reached a row, so its chat is likely to be opened next. */
  onPrefetch: (id: string) => void;
  onNew: () => void;
  /** Fired when the link to the chats page is followed. */
  onViewAll: () => void;
  /** Fired when the link to the external sessions page is followed. */
  onOpenExternal?: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onArchive?: (id: string, archived: boolean) => void;
  onSetIcon?: (id: string, icon: string | null) => void;
  onLock: () => void;
  /** Opens this chat in the second pane when desktop split view is available. */
  onSplit?: (id: string) => void;
  /** Folders remembered as projects, most recently used first. */
  projects?: ProjectSummary[];
  /** The plus on a project's header: open a draft in it. */
  onNewInProject?: (projectId: string) => void;
  /** A project was saved from the Add project sheet. */
  onProjectAdded?: (project: ProjectSummary) => void;
  /** Reject with the server's reason; the sidebar shows it. */
  onRenameProject?: (projectId: string, name: string) => Promise<void>;
  onDeleteProject?: (projectId: string) => Promise<void>;
  /** Controlled search modal open state (shared with global Cmd/Ctrl+K shortcut). */
  searchOpen?: boolean;
  onSearchOpenChange?: (open: boolean) => void;
}

/** Key of a project's fold state in `collapsed`. */
const projectKey = (id: string) => `project:${id}`;

/** Whether to group by date is a choice for this browser, so it lives in localStorage. */
const GROUPED_KEY = 'kiro-desk.groupChatsByDate';

/** Unpinned chats listed in the sidebar; the rest are on the chats page. */
export const SIDEBAR_CHATS = 30;

/** How long the pointer rests on a row before its chat is prefetched, so moving the
 *  pointer across the list does not fetch every chat it passes. */
const PREFETCH_HOVER_MS = 80;

function loadGrouped(): boolean {
  try {
    return localStorage.getItem(GROUPED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveGrouped(on: boolean): void {
  try {
    localStorage.setItem(GROUPED_KEY, on ? '1' : '0');
  } catch {
    // storage is blocked; the choice lasts until the page reloads
  }
}

/** Session list: left of the chat on desktop, the home screen on mobile. */
export function Sidebar({
  sessions,
  activeId,
  loadingId,
  onOpen,
  onPrefetch,
  onNew,
  onViewAll,
  onOpenExternal,
  onDelete,
  onRename,
  onPin,
  onArchive,
  onSetIcon,
  onLock,
  onSplit,
  projects = [],
  onNewInProject,
  onProjectAdded,
  onRenameProject,
  onDeleteProject,
  searchOpen: controlledSearchOpen,
  onSearchOpenChange,
}: Props) {
  const navigate = useNavigate();
  // The page and every session under it.
  const onChats = useMatch(CHATS_PAGE) !== null;
  const onExternal = useMatch({ path: EXTERNAL_PAGE, end: false }) !== null;
  const onActivity = useMatch(ACTIVITY_PAGE) !== null;
  const onOffice = useMatch(SHARED_OFFICE_PAGE) !== null;
  const onAnalytics = useMatch(ANALYTICS_PAGE) !== null;
  const sharedOffice = usePreferences((s) => s.features.sharedOffice);
  const chatStatus = useStore((s) => s.chatStatus);
  const desktopUpdate = useStore((s) => s.desktopUpdate);
  const updateAvailable = Boolean(desktopUpdate?.available);
  const [internalSearchOpen, setInternalSearchOpen] = useState(false);
  const searchOpen = controlledSearchOpen ?? internalSearchOpen;
  const setSearchOpen = onSearchOpenChange ?? setInternalSearchOpen;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  /** The row's ⋮ button, which the portaled menu measures itself against. */
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [iconPickerChat, setIconPickerChat] = useState<{ chatId: string; title: string } | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [grouped, setGrouped] = useState(loadGrouped);
  const [addingProject, setAddingProject] = useState(false);
  const [listMenuAnchor, setListMenuAnchor] = useState<HTMLElement | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [projectDraft, setProjectDraft] = useState('');
  const [confirmingProjectId, setConfirmingProjectId] = useState<string | null>(null);
  /** Why the last rename or delete of a project failed. */
  const [projectError, setProjectError] = useState<string | null>(null);
  const { scrolled, onScroll: onListScroll } = useFadingScrollbar();
  /** Labels of the sections the user folded away, for this page load. */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  // PopoverMenu owns its own dismissal, so there is no blanket document listener
  // here: one would race the menu items, closing the menu before a click landed.
  const closeRowMenu = useCallback(() => {
    setMenuId(null);
    setMenuAnchor(null);
  }, []);
  const closeProjectMenu = useCallback(() => setProjectMenu(null), []);
  const closeListMenu = useCallback(() => setListMenuAnchor(null), []);

  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );
  const cancelHoverPrefetch = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  const hoverPrefetch = (id: string) => {
    cancelHoverPrefetch();
    hoverTimer.current = setTimeout(() => onPrefetch(id), PREFETCH_HOVER_MS);
  };

  const commitRename = (id: string) => {
    const t = draft.trim();
    if (t) onRename(id, t);
    setRenamingId(null);
  };

  // Temporary chats stay out of persistent sidebar history; archived ones get their own list.
  const nonEphemeral = sessions.filter((s) => !s.ephemeral);
  const persistent = nonEphemeral.filter((s) => !s.archived);
  const archived = nonEphemeral.filter((s) => s.archived);
  // A chat whose project is gone (or not loaded yet) is listed with Scratch, like the server does.
  const known = new Set(projects.map((p) => p.projectId));
  const inProject = (s: ChatSummary) => !!s.projectId && known.has(s.projectId);
  // Pinned chats stay in the one Pinned list at the top, whichever project they belong to.
  const pinned = persistent.filter((s) => s.pinned);
  // The open chat stays listed even when it is older than the ones shown.
  const recentOf = (list: ChatSummary[]) =>
    list.filter((s) => !s.pinned).filter((s, i) => i < SIDEBAR_CHATS || s.chatId === activeId);
  const unpinned = recentOf(persistent.filter((s) => !inProject(s)));
  const hasProjects = projects.length > 0;
  const activeChat = persistent.find((s) => s.chatId === activeId);
  const activeKey = activeChat && inProject(activeChat) ? projectKey(activeChat.projectId!) : null;

  // Opening a chat from elsewhere (search, a link) unfolds the project it is in.
  useEffect(() => {
    if (!activeKey) return;
    setCollapsed((c) => {
      if (!c.has(activeKey)) return c;
      const next = new Set(c);
      next.delete(activeKey);
      return next;
    });
  }, [activeId, activeKey]);
  const toggleGrouped = () => {
    saveGrouped(!grouped);
    setGrouped(!grouped);
  };

  const toggleCollapsed = (key: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const sectionHead = (label: string, open?: boolean, key = label) => (
    <div className="sidebar-section-head">
      {open === undefined ? (
        <span className="sidebar-section-title">{label}</span>
      ) : (
        <button className="sidebar-section-toggle" aria-expanded={open} onClick={() => toggleCollapsed(key)}>
          <span className="sidebar-section-title">{label}</span>
          <ChevronIcon size={12} className={`sidebar-section-chevron${open ? '' : ' is-closed'}`} />
        </button>
      )}
    </div>
  );

  /** `scope` keeps the fold state of a date group apart from the same label elsewhere. */
  const section = (label: string, chats: ChatSummary[], scope = '') => {
    const key = scope + label;
    const open = !collapsed.has(key);
    return (
      <section key={key} className="sidebar-section" aria-label={label}>
        {sectionHead(label, open, key)}
        {open && <div className="sidebar-list">{chats.map(renderRow)}</div>}
      </section>
    );
  };

  const commitProjectRename = async (id: string) => {
    const name = projectDraft.trim();
    setRenamingProjectId(null);
    if (!name || name === projects.find((p) => p.projectId === id)?.name) return;
    try {
      setProjectError(null);
      await onRenameProject?.(id, name);
    } catch (err) {
      setProjectError((err as Error).message);
    }
  };

  const removeProject = async (id: string) => {
    setConfirmingProjectId(null);
    try {
      setProjectError(null);
      await onDeleteProject?.(id);
    } catch (err) {
      setProjectError((err as Error).message);
    }
  };

  const projectSection = (p: ProjectSummary) => {
    const key = projectKey(p.projectId);
    const open = !collapsed.has(key);
    const all = persistent.filter((s) => s.projectId === p.projectId);
    const rest = all.filter((s) => !s.pinned);
    const shown = recentOf(all);
    const renaming = renamingProjectId === p.projectId;
    const menuOpen = projectMenu?.id === p.projectId;
    return (
      <section key={key} className="sidebar-section sproj" aria-label={p.name}>
        <div className={`sproj-head${menuOpen ? ' is-menu-open' : ''}`}>
          {renaming ? (
            <input
              className="sproj-rename"
              autoFocus
              aria-label="Project name"
              onFocus={(e) => e.currentTarget.select()}
              value={projectDraft}
              onChange={(e) => setProjectDraft(e.target.value)}
              onBlur={() => void commitProjectRename(p.projectId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commitProjectRename(p.projectId);
                if (e.key === 'Escape') setRenamingProjectId(null);
              }}
            />
          ) : (
            <button
              className="sproj-toggle"
              aria-expanded={open}
              title={p.cwd}
              onClick={() => toggleCollapsed(key)}
            >
              <FolderIcon size={15} className="sproj-icon" />
              <span className="sproj-name">{p.name}</span>
              <span className="sproj-count">{rest.length}</span>
              <ChevronIcon size={12} className={`sidebar-section-chevron${open ? '' : ' is-closed'}`} />
            </button>
          )}
          <div className="sproj-actions">
            <button
              className="iconbtn sproj-btn"
              aria-label="Project actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={(e) => {
                const anchor = e.currentTarget;
                setProjectMenu(menuOpen ? null : { id: p.projectId, anchor });
              }}
            >
              <MoreIcon size={16} />
            </button>
          </div>
          {projectMenu && menuOpen && (
            <PopoverMenu anchor={projectMenu.anchor} onClose={closeProjectMenu}>
              <button
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  closeProjectMenu();
                  onNewInProject?.(p.projectId);
                }}
              >
                New chat in this project
              </button>
              <button
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  closeProjectMenu();
                  onViewAll();
                  navigate(pathForProjectHome(p.projectId));
                }}
              >
                Project overview
              </button>
              <button
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  closeProjectMenu();
                  setProjectDraft(p.name);
                  setRenamingProjectId(p.projectId);
                }}
              >
                Rename
              </button>
              <button
                role="menuitem"
                className="menu-item menu-item-danger"
                onClick={() => {
                  closeProjectMenu();
                  setConfirmingProjectId(p.projectId);
                }}
              >
                Delete project
              </button>
            </PopoverMenu>
          )}
        </div>
        {open &&
          (shown.length === 0 ? (
            <p className="sproj-empty">{all.length === 0 ? 'No chats yet' : 'Chats are pinned above'}</p>
          ) : grouped ? (
            groupByDate(shown).map((g) => section(g.label, g.chats, `${key}:`))
          ) : (
            <div className="sidebar-list">{shown.map(renderRow)}</div>
          ))}
      </section>
    );
  };

  const emptyChats = (
    <div className="sidebar-list">
      <p className="sidebar-empty">No sessions yet. Start one and it keeps running while you're away.</p>
    </div>
  );

  /** Chats outside any project. With no projects it is the plain list the sidebar always had. */
  const scratchSection = () => {
    if (persistent.length === 0) {
      return (
        <>
          {sectionHead(hasProjects ? 'Scratch' : 'Chats')}
          {emptyChats}
        </>
      );
    }
    if (unpinned.length === 0) return null;
    if (!grouped) return section(hasProjects ? 'Scratch' : 'Chats', unpinned);
    return (
      <>
        {hasProjects && sectionHead('Scratch')}
        {groupByDate(unpinned).map((g) => section(g.label, g.chats, 'scratch:'))}
      </>
    );
  };

  const renderRow = (s: ChatSummary) => (
    <div
      key={s.chatId}
      className={`srow ${s.chatId === activeId ? 'is-active' : ''} ${
        menuId === s.chatId ? 'is-menu-open' : ''
      }`}
    >
      {renamingId === s.chatId ? (
        <input
          className="srow-rename"
          autoFocus
          // Start with the name selected, so typing replaces it.
          onFocus={(e) => e.currentTarget.select()}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commitRename(s.chatId)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename(s.chatId);
            if (e.key === 'Escape') setRenamingId(null);
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <Link
          className="srow-open"
          to={pathForChat(s.chatId)}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') hoverPrefetch(s.chatId);
          }}
          onPointerLeave={cancelHoverPrefetch}
          onPointerDown={() => onPrefetch(s.chatId)}
          onFocus={() => onPrefetch(s.chatId)}
          onClick={(e) => {
            // A modified click opens a new tab; don't mark this one loading.
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            onOpen(s.chatId);
          }}
        >
          {loadingId === s.chatId ? (
            <span className="sb-icon">
              <Spinner size={12} className="srow-spinner" />
            </span>
          ) : s.icon ? (
            <span className="sb-icon srow-custom-icon">{renderThreadIcon(s.icon, { size: 15 })}</span>
          ) : s.source === 'external' ? (
            <span className="sb-icon srow-ext" role="img" aria-label={EXTERNAL_BADGE} title={EXTERNAL_BADGE}>
              <InboxIcon size={14} />
            </span>
          ) : (
            <span className="sb-icon">
              <span className="srow-dot" />
            </span>
          )}
          <span className="srow-title" title={s.title}>
            {s.title}
          </span>
          {chatStatus[s.chatId] && <ChatStatusGlyph status={chatStatus[s.chatId]!} />}
        </Link>
      )}

      <div className="srow-menu">
        <button
          className="iconbtn srow-menu-btn"
          aria-label="Session actions"
          aria-haspopup="menu"
          aria-expanded={menuId === s.chatId}
          onClick={(e) => {
            e.stopPropagation();
            const open = menuId === s.chatId;
            setMenuAnchor(open ? null : e.currentTarget);
            setMenuId(open ? null : s.chatId);
          }}
        >
          <MoreIcon size={16} />
        </button>
        {menuId === s.chatId && (
          <PopoverMenu anchor={menuAnchor} onClose={closeRowMenu}>
            <button
              role="menuitem"
              className="menu-item"
              onClick={() => {
                closeRowMenu();
                onPin(s.chatId, !s.pinned);
              }}
            >
              {s.pinned ? 'Unpin' : 'Pin'}
            </button>
            {onSplit && s.chatId !== activeId && (
              <button
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  closeRowMenu();
                  onSplit(s.chatId);
                }}
              >
                Split right
              </button>
            )}
            <button
              role="menuitem"
              className="menu-item"
              onClick={() => {
                closeRowMenu();
                setIconPickerChat({ chatId: s.chatId, title: s.title });
              }}
            >
              Icon…
            </button>
            <button
              role="menuitem"
              className="menu-item"
              onClick={() => {
                closeRowMenu();
                if (onArchive) onArchive(s.chatId, !s.archived);
                else void sessionController.archiveChat(s.chatId, !s.archived);
              }}
            >
              {s.archived ? 'Unarchive' : 'Archive'}
            </button>
            <button
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setDraft(s.title);
                setRenamingId(s.chatId);
                closeRowMenu();
              }}
            >
              Rename
            </button>
            <button
              role="menuitem"
              className="menu-item menu-item-danger"
              onClick={() => {
                closeRowMenu();
                setConfirmingId(s.chatId);
              }}
            >
              Delete
            </button>
          </PopoverMenu>
        )}
      </div>
    </div>
  );

  const confirmingProject = projects.find((p) => p.projectId === confirmingProjectId);
  const confirmingChat = sessions.find((c) => c.chatId === confirmingId);
  const confirmingWording = confirmingChat ? externalDeleteWording([confirmingChat]) : null;
  const confirmingProjectChats = persistent.filter((s) => s.projectId === confirmingProjectId).length;

  return (
    <aside className="sidebar">
      <div className="sidebar-rail">
        <nav className="sidebar-nav" aria-label="Kiro Desk">
          <Link
            className={`snav-item rail-item${onChats ? ' is-active' : ''}`}
            to={CHATS_PAGE}
            aria-label="Chats"
            title="Chats"
            aria-current={onChats ? 'page' : undefined}
            onClick={onViewAll}
          >
            <span className="sb-icon">
              <ChatBubbleIcon size={16} />
            </span>
          </Link>
          <button
            className="snav-item rail-item"
            aria-label="Search"
            title="Search"
            onClick={() => setSearchOpen(true)}
          >
            <span className="sb-icon">
              <SearchIcon size={16} />
            </span>
          </button>
          <Link
            className={`snav-item rail-item${onActivity ? ' is-active' : ''}`}
            to={ACTIVITY_PAGE}
            aria-label="Activity"
            title="Activity"
            aria-current={onActivity ? 'page' : undefined}
            onClick={onViewAll}
          >
            <span className="sb-icon">
              <ActivityIcon size={16} />
            </span>
          </Link>
          <Link
            className={`snav-item rail-item${onAnalytics ? ' is-active' : ''}`}
            to={ANALYTICS_PAGE}
            aria-label="Analytics"
            title="Analytics"
            aria-current={onAnalytics ? 'page' : undefined}
            onClick={onViewAll}
          >
            <span className="sb-icon">
              <ChartIcon size={16} />
            </span>
          </Link>
          {sharedOffice && (
            <Link
              className={`snav-item rail-item${onOffice ? ' is-active' : ''}`}
              to={SHARED_OFFICE_PAGE}
              aria-label="Office"
              title="Office"
              aria-current={onOffice ? 'page' : undefined}
              onClick={onViewAll}
            >
              <span className="sb-icon">
                <OfficeIcon size={16} />
              </span>
            </Link>
          )}
          <Link
            className={`snav-item rail-item${onExternal ? ' is-active' : ''}`}
            to={EXTERNAL_PAGE}
            aria-label="External sessions"
            title="External sessions"
            aria-current={onExternal ? 'page' : undefined}
            onClick={onOpenExternal}
          >
            <span className="sb-icon">
              <InboxIcon size={16} />
            </span>
          </Link>
        </nav>

        <div className="sidebar-foot">
          <button
            className="snav-item rail-item"
            aria-label="Settings"
            title="Settings"
            onClick={() => setSettingsOpen(true)}
          >
            <span className="sb-icon">
              <GearIcon size={16} />
              {updateAvailable && (
                <span
                  className="settings-update-dot"
                  role="img"
                  aria-label="Update available"
                  title={
                    desktopUpdate?.latestVersion
                      ? `Version ${desktopUpdate.latestVersion} is available`
                      : 'Update available'
                  }
                />
              )}
            </span>
          </button>
          <ThemeToggleButton iconOnly />
        </div>
      </div>

      <div className="sidebar-col">
        <header className={`sidebar-head${scrolled ? ' is-scrolled' : ''}`}>
          <span className="brand">
            <img className="brand-logo" src="/logo.svg" alt="" />
            <span className="wordmark">Kiro Desk</span>
          </span>
        </header>

        <div className="sidebar-scroll fade-scroll" onScroll={onListScroll}>
          <button className="sidebar-new" onClick={onNew}>
            <span className="sb-icon">
              <PlusIcon size={16} />
            </span>
            New chat
          </button>

          <ActivityStrip sessions={sessions} onOpen={onViewAll} />

          {pinned.length > 0 && section('Pinned', pinned)}

          <div className="sidebar-projects" role="group" aria-label="Projects">
            <div className="sidebar-section-head">
              <span className="sidebar-section-title">Projects</span>
              <button
                className="iconbtn sidebar-section-btn"
                aria-label="Projects options"
                title="Projects options"
                aria-haspopup="menu"
                aria-expanded={listMenuAnchor !== null}
                onClick={(e) => setListMenuAnchor(listMenuAnchor ? null : e.currentTarget)}
              >
                <MoreIcon size={16} />
              </button>
            </div>
            {listMenuAnchor && (
              <PopoverMenu anchor={listMenuAnchor} onClose={closeListMenu}>
                <button
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeListMenu();
                    setAddingProject(true);
                  }}
                >
                  Add project
                </button>
                <button
                  role="menuitemcheckbox"
                  aria-checked={grouped}
                  className="menu-item rail-menu-item"
                  onClick={() => {
                    toggleGrouped();
                    closeListMenu();
                  }}
                >
                  <span className="rail-menu-check" aria-hidden>
                    {grouped && <CheckIcon size={14} />}
                  </span>
                  <span>Group chats by date</span>
                </button>
              </PopoverMenu>
            )}
            {projectError && (
              <p className="sidebar-error" role="alert">
                {projectError}
              </p>
            )}
            {!hasProjects && <p className="sidebar-hint">Add a folder to keep its chats together.</p>}
          </div>
          {projects.map(projectSection)}

          {scratchSection()}
          {archived.length > 0 && section('Archived', archived)}
        </div>
      </div>

      {iconPickerChat && (
        <ThreadIconPicker
          icon={sessions.find((c) => c.chatId === iconPickerChat.chatId)?.icon ?? null}
          title={iconPickerChat.title}
          onSelect={(icon) => {
            if (onSetIcon) onSetIcon(iconPickerChat.chatId, icon);
            else void sessionController.setChatIcon(iconPickerChat.chatId, icon);
          }}
          onClose={() => setIconPickerChat(null)}
        />
      )}

      {searchOpen && (
        <SearchModal
          sessions={persistent}
          onOpen={onOpen}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          onClose={() => setSettingsOpen(false)}
          onLock={() => {
            setSettingsOpen(false);
            onLock();
          }}
        />
      )}

      {addingProject && (
        <ProjectSheet
          onAdded={(p) => onProjectAdded?.(p)}
          onClose={() => setAddingProject(false)}
        />
      )}

      {confirmingProject && (
        <ConfirmDialog
          title={`Delete project "${confirmingProject.name}"?`}
          message={`This only forgets the project. Its folder and files are not touched.${
            confirmingProjectChats === 0
              ? ''
              : ` Its ${
                  confirmingProjectChats === 1 ? 'chat is' : `${confirmingProjectChats} chats are`
                } kept and move${confirmingProjectChats === 1 ? 's' : ''} to Scratch.`
          }`}
          confirmLabel="Delete project"
          danger
          onConfirm={() => void removeProject(confirmingProject.projectId)}
          onCancel={() => setConfirmingProjectId(null)}
        />
      )}

      {confirmingId && (
        <ConfirmDialog
          title={confirmingWording?.title ?? 'Delete session?'}
          message={
            confirmingWording?.message ?? "This session and its history will be permanently deleted. This can't be undone."
          }
          confirmLabel={confirmingWording?.confirmLabel ?? 'Delete'}
          danger={confirmingWording?.danger ?? true}
          onConfirm={() => {
            const id = confirmingId;
            setConfirmingId(null);
            onDelete(id);
          }}
          onCancel={() => setConfirmingId(null)}
        />
      )}
    </aside>
  );
}
