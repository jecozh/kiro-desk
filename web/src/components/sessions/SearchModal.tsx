import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatSummary, TranscriptSearchHit } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { fuzzyScore } from '../../util/fuzzy.js';
import { lastActive } from '../../util/relTime.js';
import { useDebouncedValue } from '../../util/useDebouncedValue.js';
import {
  frecencyScore,
  loadFrecency,
  recordFrecency,
  type FrecencyMap,
} from '../../util/frecency.js';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { usePreferences } from '../../state/preferences.js';
import {
  ACTIVITY_PAGE,
  ANALYTICS_PAGE,
  CHATS_PAGE,
  EXTERNAL_PAGE,
  SHARED_OFFICE_PAGE,
  pathForOffice,
  pathForProjectHome,
} from '../../util/route.js';
import { ReturnIcon, SearchIcon } from '../common/icons.js';
import { useModalFocus } from '../common/useModalFocus.js';

interface Props {
  sessions: ChatSummary[];
  onOpen: (id: string) => void;
  onClose: () => void;
}

type SearchMode = 'sessions' | 'messages' | 'commands';

interface PaletteCommand {
  id: string;
  title: string;
  category: string;
  subtitle?: string;
  keywords?: string;
  run: () => void | Promise<void>;
}

const MODES: { value: 'sessions' | 'messages'; label: string }[] = [
  { value: 'sessions', label: 'Sessions' },
  { value: 'messages', label: 'Messages' },
];

/** Renders `[[...]]` highlight markers from transcript search as `<mark>` elements. */
function renderSnippet(snippet: string): React.ReactNode {
  const parts = snippet.split(/(\[\[[\s\S]*?\]\])/g);
  return parts.map((part, i) => {
    if (part.startsWith('[[') && part.endsWith(']]') && part.length >= 4) {
      return (
        <mark key={i} className="search-mark">
          {part.slice(2, -2)}
        </mark>
      );
    }
    return part;
  });
}

/** Toggles or opens a workspace panel tab, closing it when it is already showing. */
function togglePanelTab(tab: 'files' | 'changes'): void {
  const state = useStore.getState();
  if (!state.activeId) return;
  if (state.workspacePanelOpen && state.workspacePanelTab === tab) {
    state.setWorkspacePanelOpen(false);
  } else {
    state.openWorkspaceTab(tab);
  }
}

async function stageAllChanges(): Promise<void> {
  const id = useStore.getState().activeId;
  if (!id) return;
  const state = useStore.getState();
  try {
    const status = await api.gitStatus(id);
    const paths = status.files
      .filter((f) => !f.staged || f.untracked || f.worktree.trim() !== '')
      .map((f) => f.path);
    if (paths.length > 0) await api.gitStage(id, paths);
    state.refreshGit();
    state.bumpFsPath('');
  } catch (err) {
    state.setChatNotice({
      title: "Couldn't stage changes",
      fix: err instanceof Error ? err.message : String(err),
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Centered fuzzy-search Command Palette with a shadow backdrop. Type to filter sessions,
 * search message transcripts, or run commands (navigation, projects, git, panels, modes,
 * models); ↑/↓ to move, Enter to choose, Esc to close. Commands rank by frecency.
 */
export function SearchModal({ sessions, onOpen, onClose }: Props) {
  const [mode, setMode] = useState<SearchMode>('sessions');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [messageHits, setMessageHits] = useState<TranscriptSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [frecency, setFrecency] = useState<FrecencyMap>(() => loadFrecency());
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const modeRefs = useRef<(HTMLButtonElement | null)[]>([]);
  useModalFocus(panelRef);
  const projects = useStore((s) => s.projects);
  const activeId = useStore((s) => s.activeId);
  const storeModes = useStore((s) => s.modes);
  const storeAgents = useStore((s) => s.agents);
  const models = useStore((s) => s.models);
  const workspacePanelOpen = useStore((s) => s.workspacePanelOpen);
  const workspacePanelTab = useStore((s) => s.workspacePanelTab);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const resolvedTheme = usePreferences((s) => s.resolved);
  const chatWidth = usePreferences((s) => s.width);
  const projectName = useMemo(() => {
    const names = new Map(projects.map((p) => [p.projectId, p.name]));
    return (s: ChatSummary) => (s.projectId ? names.get(s.projectId) : undefined);
  }, [projects]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [
      {
        id: 'nav:new-chat',
        title: 'New chat',
        category: 'Navigation',
        keywords: 'draft create start',
        run: () => sessionController.startDraft(),
      },
      {
        id: 'nav:chats',
        title: 'Go to Chats',
        category: 'Navigation',
        keywords: 'all sessions list',
        run: () => sessionController.navigateTo(CHATS_PAGE),
      },
      {
        id: 'nav:activity',
        title: 'Go to Activity',
        category: 'Navigation',
        keywords: 'running waiting overview',
        run: () => sessionController.navigateTo(ACTIVITY_PAGE),
      },
      {
        id: 'nav:analytics',
        title: 'Go to Analytics',
        category: 'Navigation',
        keywords: 'usage credits dashboard',
        run: () => sessionController.navigateTo(ANALYTICS_PAGE),
      },
      {
        id: 'nav:external',
        title: 'Go to External sessions',
        category: 'Navigation',
        keywords: 'kiro ide terminal sessions',
        run: () => sessionController.navigateTo(EXTERNAL_PAGE),
      },
      {
        id: 'nav:office',
        title: 'Go to Shared office',
        category: 'Navigation',
        keywords: 'agents office',
        run: () => sessionController.navigateTo(SHARED_OFFICE_PAGE),
      },
    ];
    if (activeId) {
      list.push({
        id: 'nav:session-office',
        title: 'Open agent office',
        category: 'Navigation',
        keywords: 'session office agents',
        run: () => sessionController.navigateTo(pathForOffice(activeId)),
      });
    }
    for (const project of projects) {
      list.push(
        {
          id: `project:open:${project.projectId}`,
          title: `Open project ${project.name}`,
          category: 'Project',
          subtitle: project.cwd,
          keywords: project.cwd,
          run: () => sessionController.navigateTo(pathForProjectHome(project.projectId)),
        },
        {
          id: `project:new:${project.projectId}`,
          title: `New chat in ${project.name}`,
          category: 'Project',
          subtitle: project.cwd,
          keywords: `${project.name} draft ${project.cwd}`,
          run: () => sessionController.startDraft(project.projectId),
        },
      );
    }
    if (activeId) {
      list.push(
        {
          id: 'git:open-changes',
          title: 'Git: Open changes',
          category: 'Git',
          keywords: 'git diff status workspace',
          run: () => useStore.getState().openWorkspaceTab('changes'),
        },
        {
          id: 'git:refresh-changes',
          title: 'Git: Refresh changes',
          category: 'Git',
          keywords: 'git status reload',
          run: () => {
            const state = useStore.getState();
            state.refreshGit();
            state.bumpFsPath('');
          },
        },
        {
          id: 'git:stage-all',
          title: 'Git: Stage all changes',
          category: 'Git',
          keywords: 'git add index',
          run: () => stageAllChanges(),
        },
      );
    }
    list.push(
      {
        id: 'panel:sidebar',
        title: 'Toggle sidebar',
        category: 'Panels',
        keywords: 'navigation sidebar show hide',
        run: () => {
          window.dispatchEvent(new window.CustomEvent('kiro-desk:toggle-sidebar'));
        },
      },
      {
        id: 'panel:files',
        title:
          workspacePanelOpen && workspacePanelTab === 'files'
            ? 'Close files panel'
            : 'Open files panel',
        category: 'Panels',
        keywords: 'file tree workspace',
        run: () => togglePanelTab('files'),
      },
      {
        id: 'panel:changes',
        title:
          workspacePanelOpen && workspacePanelTab === 'changes'
            ? 'Close changes panel'
            : 'Open changes panel',
        category: 'Panels',
        keywords: 'git changes workspace',
        run: () => togglePanelTab('changes'),
      },
      {
        id: 'panel:config',
        title: 'Open Kiro config',
        category: 'Panels',
        keywords: 'agents skills steering mcp config',
        run: () => {
          const state = useStore.getState();
          if (state.activeId) state.openWorkspaceTab('config');
        },
      },
      {
        id: 'panel:terminal',
        title: terminalOpen ? 'Close terminal' : 'Open terminal',
        category: 'Panels',
        keywords: 'shell pty terminal drawer',
        run: () => {
          useStore.getState().toggleTerminal();
          window.dispatchEvent(new window.CustomEvent('kiro-desk:toggle-terminal'));
        },
      },
      {
        id: 'panel:theme',
        title: resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        category: 'Appearance',
        keywords: 'theme dark light appearance',
        run: () => {
          const prefs = usePreferences.getState();
          prefs.setTheme(prefs.resolved === 'dark' ? 'light' : 'dark');
        },
      },
      {
        id: 'panel:width',
        title: chatWidth === 'wide' ? 'Use standard chat width' : 'Use wide chat width',
        category: 'Appearance',
        keywords: 'width layout column',
        run: () => {
          const prefs = usePreferences.getState();
          prefs.setWidth(prefs.width === 'wide' ? 'standard' : 'wide');
        },
      },
    );
    const modePool = storeModes.length > 0 ? storeModes : storeAgents;
    for (const agent of modePool) {
      list.push({
        id: `agent:${agent.id}`,
        title: `Switch agent: ${agent.name}`,
        category: 'Mode',
        subtitle: agent.description,
        keywords: `mode agent ${agent.id}`,
        run: () => sessionController.changeAgent(agent.id),
      });
    }
    for (const model of models) {
      list.push({
        id: `model:${model.modelId}`,
        title: `Switch model: ${model.modelName}`,
        category: 'Model',
        subtitle: model.description,
        keywords: `model ${model.modelId}`,
        run: () => sessionController.changeModel(model.modelId),
      });
    }
    return list;
  }, [
    activeId,
    projects,
    storeModes,
    storeAgents,
    models,
    workspacePanelOpen,
    workspacePanelTab,
    terminalOpen,
    resolvedTheme,
    chatWidth,
  ]);

  const results = useMemo(() => {
    if (!query.trim()) return sessions.slice(0, 50);
    return sessions
      // A chat is found by its title or by the name of its project.
      .map((s) => {
        const project = projectName(s);
        return { s, score: Math.max(fuzzyScore(query, s.title), project ? fuzzyScore(query, project) : -1) };
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.s);
  }, [sessions, query, projectName]);

  const commandResults = useMemo(() => {
    const q = query.trim();
    const scored = commands
      .map((cmd, index) => {
        const haystack = `${cmd.title} ${cmd.category} ${cmd.subtitle ?? ''} ${cmd.keywords ?? ''}`;
        const match = q ? fuzzyScore(q, haystack) : 0;
        if (match < 0) return null;
        return { cmd, index, match, freq: frecencyScore(frecency[cmd.id]) };
      })
      .filter((entry): entry is { cmd: PaletteCommand; index: number; match: number; freq: number } => entry !== null);
    if (!q) {
      return scored
        .sort((a, b) => b.freq - a.freq || a.index - b.index)
        .map((entry) => entry.cmd)
        .slice(0, 80);
    }
    return scored
      .sort((a, b) => {
        const aRank = a.match + a.freq * 100;
        const bRank = b.match + b.freq * 100;
        if (bRank !== aRank) return bRank - aRank;
        if (b.freq !== a.freq) return b.freq - a.freq;
        return b.match - a.match || a.index - b.index;
      })
      .map((entry) => entry.cmd)
      .slice(0, 80);
  }, [commands, query, frecency]);

  const debouncedQuery = useDebouncedValue(query, 200);

  useEffect(() => {
    if (mode !== 'messages') {
      setSearching(false);
      setSearchError(null);
      return;
    }
    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setMessageHits([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    setSearchError(null);
    api
      .searchTranscripts(trimmed)
      .then((res) => {
        if (cancelled) return;
        setMessageHits(res.hits);
        setSearching(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMessageHits([]);
        setSearching(false);
        setSearchError(err instanceof Error ? err.message : 'Search failed.');
      });
    return () => {
      cancelled = true;
    };
  }, [mode, debouncedQuery]);

  // Reset the keyboard selection to the top result whenever the query or mode changes.
  useEffect(() => {
    setActive(0);
  }, [query, mode]);

  // A result is a button, not a link, so onOpen alone navigates nowhere.
  const choose = (id: string) => {
    onOpen(id);
    sessionController.goToChat(id);
    onClose();
  };

  const runCommand = (cmd: PaletteCommand) => {
    setFrecency(recordFrecency(cmd.id));
    onClose();
    void cmd.run();
  };

  const count =
    mode === 'sessions'
      ? results.length
      : mode === 'messages'
        ? messageHits.length
        : commandResults.length;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, Math.max(0, count - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (mode === 'sessions') {
        const hit = results[active];
        if (hit) choose(hit.chatId);
      } else if (mode === 'messages') {
        const hit = messageHits[active];
        if (hit) choose(hit.chatId);
      } else {
        const cmd = commandResults[active];
        if (cmd) runCommand(cmd);
      }
    }
  };

  const onModeKeyDown = (e: React.KeyboardEvent, i: number) => {
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % MODES.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + MODES.length) % MODES.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = MODES.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setMode(MODES[next]!.value);
    modeRefs.current[next]?.focus();
  };

  const activeDescendant =
    mode === 'sessions'
      ? results[active]
        ? `search-hit-${results[active].chatId}`
        : undefined
      : mode === 'messages'
        ? messageHits[active]
          ? `search-msg-hit-${active}`
          : undefined
        : commandResults[active]
          ? `search-cmd-hit-${active}`
          : undefined;

  const trimmedQuery = query.trim();
  const placeholder =
    mode === 'sessions'
      ? 'Search sessions…'
      : mode === 'messages'
        ? 'Search messages…'
        : 'Run a command…';

  // Rendered at the top of the document: the sidebar is transformed while it slides, and a
  // transformed ancestor makes fixed positioning relative to it rather than the viewport.
  return createPortal(
    <div className="search-backdrop" onClick={onClose}>
      <div
        ref={panelRef}
        className="search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Search sessions and commands"
        // On the panel, not the input: Tab can move focus to a result, and Escape must still close.
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="search-field">
          <SearchIcon size={20} className="search-field-icon" />
          <input
            ref={inputRef}
            className="search-modal-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="search-results"
            aria-activedescendant={activeDescendant}
            aria-label="Search query"
            value={query}
            placeholder={placeholder}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="search-esc">esc</kbd>
        </div>

        <div className="search-mode-bar">
          <div className="segmented segmented-control" role="radiogroup" aria-label="Search scope">
            {MODES.map((m, i) => {
              const checked = mode === m.value;
              return (
                <button
                  key={m.value}
                  ref={(el) => {
                    modeRefs.current[i] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  className={`segmented-opt${checked ? ' is-checked' : ''}`}
                  onClick={() => setMode(m.value)}
                  onKeyDown={(e) => onModeKeyDown(e, i)}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className={`search-mode-btn${mode === 'commands' ? ' is-active' : ''}`}
            aria-pressed={mode === 'commands'}
            onClick={() => setMode('commands')}
          >
            Commands
          </button>
        </div>

        <div
          className="search-results"
          id="search-results"
          role="listbox"
          aria-label={mode === 'sessions' ? 'Sessions' : mode === 'messages' ? 'Messages' : 'Commands'}
        >
          {mode === 'sessions' ? (
            results.length === 0 ? (
              <p className="search-empty">
                {trimmedQuery ? `No sessions match "${query}".` : 'No sessions yet.'}
              </p>
            ) : (
              results.map((s, i) => (
                <button
                  key={s.chatId}
                  id={`search-hit-${s.chatId}`}
                  role="option"
                  aria-selected={i === active}
                  className={`search-result ${i === active ? 'is-active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(s.chatId)}
                >
                  <span className="search-result-title">{s.title}</span>
                  {projectName(s) && <span className="search-result-project">{projectName(s)}</span>}
                  <span className="search-result-time">{lastActive(s.updatedAt)}</span>
                  <ReturnIcon size={14} className="search-result-enter" />
                </button>
              ))
            )
          ) : mode === 'messages' ? (
            !trimmedQuery ? (
              <p className="search-empty">Type to search across all chat messages.</p>
            ) : searching && messageHits.length === 0 ? (
              <p className="search-empty">Searching…</p>
            ) : searchError ? (
              <p className="search-empty" role="alert">
                {searchError}
              </p>
            ) : messageHits.length === 0 ? (
              <p className="search-empty">No messages match &ldquo;{trimmedQuery}&rdquo;.</p>
            ) : (
              messageHits.map((hit, i) => (
                <button
                  key={`${hit.chatId}-${i}`}
                  id={`search-msg-hit-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`search-result search-result-msg ${i === active ? 'is-active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(hit.chatId)}
                >
                  <span className="search-result-head">
                    <span className="search-result-title">{hit.title}</span>
                    <span className="search-result-role">
                      {hit.role === 'user' ? 'User' : 'Assistant'}
                    </span>
                    <span className="search-result-time">{lastActive(hit.updatedAt)}</span>
                    <ReturnIcon size={14} className="search-result-enter" />
                  </span>
                  <span className="search-result-snippet">{renderSnippet(hit.snippet)}</span>
                </button>
              ))
            )
          ) : commandResults.length === 0 ? (
            <p className="search-empty">
              {trimmedQuery ? `No commands match "${query}".` : 'No commands available.'}
            </p>
          ) : (
            commandResults.map((cmd, i) => (
              <button
                key={cmd.id}
                id={`search-cmd-hit-${i}`}
                role="option"
                aria-selected={i === active}
                className={`search-result search-result-cmd ${i === active ? 'is-active' : ''}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => runCommand(cmd)}
              >
                <span className="search-result-title">{cmd.title}</span>
                {cmd.subtitle && <span className="search-result-project">{cmd.subtitle}</span>}
                <span className="search-result-category">{cmd.category}</span>
                <ReturnIcon size={14} className="search-result-enter" />
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
