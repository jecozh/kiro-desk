import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatSummary } from '@kiro-desk/shared';
import { fuzzyScore } from '../../util/fuzzy.js';
import { lastActive } from '../../util/relTime.js';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { ReturnIcon, SearchIcon } from '../common/icons.js';
import { useModalFocus } from '../common/useModalFocus.js';

interface Props {
  sessions: ChatSummary[];
  onOpen: (id: string) => void;
  onClose: () => void;
}

/**
 * Centered fuzzy-search palette with a shadow backdrop, like the Claude web
 * app. Type to filter sessions; ↑/↓ to move, Enter to open, Esc to close.
 */
export function SearchModal({ sessions, onOpen, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef);
  const projects = useStore((s) => s.projects);
  const projectName = useMemo(() => {
    const names = new Map(projects.map((p) => [p.projectId, p.name]));
    return (s: ChatSummary) => (s.projectId ? names.get(s.projectId) : undefined);
  }, [projects]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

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

  // Reset the keyboard selection to the top result whenever the query changes.
  useEffect(() => {
    setActive(0);
  }, [query]);

  // A result is a button, not a link, so onOpen alone navigates nowhere.
  const choose = (id: string) => {
    onOpen(id);
    sessionController.goToChat(id);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = results[active];
      if (hit) choose(hit.chatId);
    }
  };

  // Rendered at the top of the document: the sidebar is transformed while it slides, and a
  // transformed ancestor makes fixed positioning relative to it rather than the viewport.
  return createPortal(
    <div className="search-backdrop" onClick={onClose}>
      <div
        ref={panelRef}
        className="search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Search sessions"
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
            aria-activedescendant={results[active] ? `search-hit-${results[active].chatId}` : undefined}
            aria-label="Search query"
            value={query}
            placeholder="Search sessions…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="search-esc">esc</kbd>
        </div>

        <div className="search-results" id="search-results" role="listbox" aria-label="Sessions">
          {results.length === 0 ? (
            <p className="search-empty">
              {query.trim() ? `No sessions match "${query}".` : 'No sessions yet.'}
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
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
