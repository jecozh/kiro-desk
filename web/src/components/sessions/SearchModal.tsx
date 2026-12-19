import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatSummary, TranscriptSearchHit } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { fuzzyScore } from '../../util/fuzzy.js';
import { lastActive } from '../../util/relTime.js';
import { useDebouncedValue } from '../../util/useDebouncedValue.js';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { ReturnIcon, SearchIcon } from '../common/icons.js';
import { useModalFocus } from '../common/useModalFocus.js';

interface Props {
  sessions: ChatSummary[];
  onOpen: (id: string) => void;
  onClose: () => void;
}

type SearchMode = 'sessions' | 'messages';

const MODES: { value: SearchMode; label: string }[] = [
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

/**
 * Centered fuzzy-search palette with a shadow backdrop, like the Claude web
 * app. Type to filter sessions or search message transcripts; ↑/↓ to move,
 * Enter to open, Esc to close.
 */
export function SearchModal({ sessions, onOpen, onClose }: Props) {
  const [mode, setMode] = useState<SearchMode>('sessions');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [messageHits, setMessageHits] = useState<TranscriptSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const modeRefs = useRef<(HTMLButtonElement | null)[]>([]);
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

  const count = mode === 'sessions' ? results.length : messageHits.length;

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
      } else {
        const hit = messageHits[active];
        if (hit) choose(hit.chatId);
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
      : messageHits[active]
        ? `search-msg-hit-${active}`
        : undefined;

  const trimmedQuery = query.trim();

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
            aria-activedescendant={activeDescendant}
            aria-label="Search query"
            value={query}
            placeholder={mode === 'sessions' ? 'Search sessions…' : 'Search messages…'}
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
        </div>

        <div
          className="search-results"
          id="search-results"
          role="listbox"
          aria-label={mode === 'sessions' ? 'Sessions' : 'Messages'}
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
          ) : !trimmedQuery ? (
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
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
