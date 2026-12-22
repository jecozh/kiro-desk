import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { ChatSummary } from '@kiro-desk/shared';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { pathForChat } from '../../util/route.js';
import { EXTERNAL_BADGE, externalDeleteWording } from '../../util/continueSession.js';
import { lastActive } from '../../util/relTime.js';
import { ConfirmDialog } from '../common/ConfirmDialog.js';
import { ChatStatusGlyph } from '../common/ChatStatusGlyph.js';
import { EmptyState } from '../common/EmptyState.js';
import { PopoverMenu } from '../common/PopoverMenu.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { CheckIcon, CloseIcon, FilterIcon, FolderIcon, InboxIcon, MenuIcon, SearchIcon } from '../common/icons.js';

const DAY = 86_400_000;

/** The age filter: how long a chat must have been idle to be listed. */
const AGES = [
  { value: '0', label: 'Any time' },
  { value: '7', label: 'Idle a week or more' },
  { value: '30', label: 'Idle a month or more' },
  { value: '90', label: 'Idle 3 months or more' },
];

/** Project filter values besides a project's own id. */
const ALL_PROJECTS = 'all';
const SCRATCH = 'scratch';

interface Props {
  chats: ChatSummary[];
  navOpen: boolean;
  onToggleNav: () => void;
  onNew: () => void;
}

/** Every chat in one list, which can be searched, filtered by age, and deleted in bulk. */
export function ChatsPage({ chats, navOpen, onToggleNav, onNew }: Props) {
  const [query, setQuery] = useState('');
  const [minAge, setMinAge] = useState('0');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [projectFilter, setProjectFilter] = useState(ALL_PROJECTS);
  const [projectAnchor, setProjectAnchor] = useState<HTMLElement | null>(null);
  const [scope, setScope] = useState<'active' | 'archived'>('active');
  const projects = useStore((s) => s.projects);
  const chatStatus = useStore((s) => s.chatStatus);
  const { scrolled, onScroll } = useFadingScrollbar();

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.projectId, p.name])), [projects]);
  // A filter on a project that was deleted since falls back to showing everything.
  const projectChoice = projectFilter === SCRATCH || projectNames.has(projectFilter) ? projectFilter : ALL_PROJECTS;
  const projectLabel =
    projectChoice === ALL_PROJECTS ? 'All projects' : projectChoice === SCRATCH ? 'Scratch' : projectNames.get(projectChoice);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const before = Date.now() - Number(minAge) * DAY;
    return [...chats]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .filter((c) => (scope === 'archived' ? Boolean(c.archived) : !c.archived))
      .filter((c) => Date.parse(c.updatedAt) <= before)
      .filter((c) => {
        const project = c.projectId ? projectNames.get(c.projectId) : undefined;
        if (projectChoice === SCRATCH) return !project;
        if (projectChoice !== ALL_PROJECTS) return c.projectId === projectChoice;
        return true;
      })
      .filter((c) => {
        const text = `${c.title} ${c.cwd} ${(c.projectId && projectNames.get(c.projectId)) ?? ''}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
  }, [chats, query, minAge, projectNames, projectChoice, scope]);

  // Only chats still listed count, so a filter change cannot delete something unseen.
  const picked = shown.filter((c) => selected.has(c.chatId));
  const wording = externalDeleteWording(picked);
  // With any external chat listed, every row keeps the badge's slot, so the columns line up.
  const anyExternal = shown.some((c) => c.source === 'external');
  const allPicked = shown.length > 0 && picked.length === shown.length;

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const closeSearch = () => {
    setQuery('');
    setSearching(false);
  };

  const remove = async () => {
    setConfirming(false);
    setDeleting(true);
    setError(null);
    const failed = await sessionController.deleteChats(picked.map((c) => c.chatId));
    setDeleting(false);
    setSelected(new Set(failed));
    if (failed.length) setError(`Couldn't delete ${failed.length} of ${picked.length} chats. They are still selected.`);
    else setSelecting(false);
  };

  return (
    <main className="chatpane chats-page">
      <div className="chats-scroll fade-scroll" onScroll={onScroll}>
        <header className={`chats-head${scrolled ? ' is-scrolled' : ''}`}>
          <div className="chats-head-row">
            <button
              className="navbtn"
              onClick={onToggleNav}
              aria-label={navOpen ? 'Hide sessions' : 'Show sessions'}
              aria-expanded={navOpen}
            >
              <MenuIcon size={20} />
            </button>
            <h1 className="chats-heading">Chats</h1>
            {selecting ? (
              <>
                <span className="chats-count">{picked.length} selected</span>
                <button
                  className="btn-secondary chats-btn chats-btn-fill"
                  onClick={() => setSelected(allPicked ? new Set() : new Set(shown.map((c) => c.chatId)))}
                  disabled={shown.length === 0}
                >
                  {allPicked ? 'Clear selection' : 'Select all'}
                </button>
                {/* A fixed-width slot, so Delete appearing does not move the buttons beside it. */}
                <span className="chats-delete-slot">
                  {picked.length > 0 && (
                    <button className="btn-danger chats-btn" onClick={() => setConfirming(true)} disabled={deleting}>
                      {deleting ? 'Deleting…' : 'Delete'}
                    </button>
                  )}
                </span>
                <button className="iconbtn chats-icon chats-close" onClick={stopSelecting} aria-label="Stop selecting" title="Done">
                  <CloseIcon size={20} />
                </button>
              </>
            ) : (
              <>
                {searching ? (
                  <label className="chats-search">
                    <SearchIcon size={15} />
                    <input
                      autoFocus
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Escape' && closeSearch()}
                      onBlur={() => !query && setSearching(false)}
                      placeholder="Search chats"
                      aria-label="Search chats"
                    />
                    <button className="iconbtn chats-search-x" onClick={closeSearch} aria-label="Close search">
                      <CloseIcon size={14} />
                    </button>
                  </label>
                ) : (
                  <button className="iconbtn chats-icon" onClick={() => setSearching(true)} aria-label="Search chats" title="Search">
                    <SearchIcon size={20} />
                  </button>
                )}
                <button
                  className={`iconbtn chats-icon${projectChoice !== ALL_PROJECTS ? ' is-on' : ''}`}
                  onClick={(e) => setProjectAnchor(projectAnchor ? null : e.currentTarget)}
                  aria-label="Filter by project"
                  aria-haspopup="menu"
                  aria-expanded={!!projectAnchor}
                  title={projectLabel}
                  disabled={projects.length === 0}
                >
                  <FolderIcon size={19} />
                </button>
                <button
                  className={`iconbtn chats-icon${minAge !== '0' ? ' is-on' : ''}`}
                  onClick={(e) => setFilterAnchor(filterAnchor ? null : e.currentTarget)}
                  aria-label="Filter by age"
                  aria-haspopup="menu"
                  aria-expanded={!!filterAnchor}
                  title={AGES.find((a) => a.value === minAge)?.label}
                >
                  <FilterIcon size={19} />
                </button>
                <button className="btn-secondary chats-btn chats-btn-fill" onClick={() => setSelecting(true)} disabled={chats.length === 0}>
                  Select
                </button>
                <button className="btn-primary chats-btn" onClick={onNew}>
                  New
                </button>
              </>
            )}
          </div>
          <div className="chats-tabs" role="tablist" aria-label="Chat status">
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'active'}
              className={`chats-tab${scope === 'active' ? ' is-active' : ''}`}
              onClick={() => setScope('active')}
            >
              Active
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'archived'}
              className={`chats-tab${scope === 'archived' ? ' is-active' : ''}`}
              onClick={() => setScope('archived')}
            >
              Archived
            </button>
          </div>
          {error && (
            <p className="chats-error" role="alert">
              {error}
            </p>
          )}
        </header>

        <div className="chats-body">
        <ul className="chats-list">
          {shown.map((c) => {
            const on = selected.has(c.chatId);
            const body = (
              <>
                {selecting && (
                  <span className={`chats-box${on ? ' is-on' : ''}`} aria-hidden>
                    {on && <CheckIcon size={12} />}
                  </span>
                )}
                <span className="chats-title">{c.title}</span>
                {c.source === 'external' ? (
                  <span className="chats-ext" role="img" aria-label={EXTERNAL_BADGE} title={EXTERNAL_BADGE}>
                    <InboxIcon size={14} />
                  </span>
                ) : (
                  anyExternal && <span className="chats-ext" aria-hidden />
                )}
                {c.projectId && projectNames.has(c.projectId) && (
                  <span className="chats-project" title={c.cwd}>
                    {projectNames.get(c.projectId)}
                  </span>
                )}
                {chatStatus[c.chatId] && <ChatStatusGlyph status={chatStatus[c.chatId]!} />}
                {c.running && <span className="chats-running">Running</span>}
                <span className="chats-time">{lastActive(c.updatedAt)}</span>
              </>
            );
            return (
              <li key={c.chatId}>
                {selecting ? (
                  <button className="chats-row" onClick={() => toggle(c.chatId)} aria-pressed={on}>
                    {body}
                  </button>
                ) : (
                  <Link className="chats-row" to={pathForChat(c.chatId)} onClick={() => sessionController.markLoading(c.chatId)}>
                    {body}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
        {shown.length === 0 && (
          <EmptyState
            className="chats-empty"
            kind="chats"
            title={
              scope === 'archived'
                ? 'No archived chats.'
                : chats.length === 0
                  ? 'No chats yet.'
                  : 'No chats match.'
            }
          />
        )}
        </div>
      </div>

      {filterAnchor && (
        <PopoverMenu anchor={filterAnchor} onClose={() => setFilterAnchor(null)}>
          {AGES.map((a) => (
            <button
              key={a.value}
              className="menu-item chats-age"
              role="menuitemradio"
              aria-checked={a.value === minAge}
              onClick={() => {
                setMinAge(a.value);
                setFilterAnchor(null);
              }}
            >
              <span>{a.label}</span>
              {a.value === minAge && <CheckIcon size={14} />}
            </button>
          ))}
        </PopoverMenu>
      )}

      {projectAnchor && (
        <PopoverMenu anchor={projectAnchor} onClose={() => setProjectAnchor(null)}>
          {[
            { value: ALL_PROJECTS, label: 'All projects' },
            ...projects.map((p) => ({ value: p.projectId, label: p.name })),
            { value: SCRATCH, label: 'Scratch' },
          ].map((o) => (
            <button
              key={o.value}
              className="menu-item chats-age"
              role="menuitemradio"
              aria-checked={o.value === projectChoice}
              onClick={() => {
                setProjectFilter(o.value);
                setProjectAnchor(null);
              }}
            >
              <span>{o.label}</span>
              {o.value === projectChoice && <CheckIcon size={14} />}
            </button>
          ))}
        </PopoverMenu>
      )}

      {confirming && (
        <ConfirmDialog
          title={wording?.title ?? `Delete ${picked.length} ${picked.length === 1 ? 'chat' : 'chats'}?`}
          message={wording?.message ?? "They and their history will be permanently deleted. This can't be undone."}
          confirmLabel={wording?.confirmLabel ?? 'Delete'}
          danger={wording?.danger ?? true}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </main>
  );
}
