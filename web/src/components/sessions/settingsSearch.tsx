import { createContext, useContext, useId, useLayoutEffect, type ReactNode } from 'react';

interface SettingsSearchValue {
  /** The trimmed query. Empty means no search is active. */
  query: string;
  /** Cards that match report themselves so the dialog knows whether anything was found. */
  register: ((id: string) => () => void) | null;
}

const SettingsSearchContext = createContext<SettingsSearchValue>({ query: '', register: null });

export function SettingsSearchProvider({
  query,
  register,
  children,
}: {
  query: string;
  register: ((id: string) => () => void) | null;
  children: ReactNode;
}) {
  return (
    <SettingsSearchContext.Provider value={{ query, register }}>{children}</SettingsSearchContext.Provider>
  );
}

export function useSettingsQuery(): string {
  return useContext(SettingsSearchContext).query;
}

function searchTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

/** Plain case-insensitive substring match: every word in the query must appear in the text. */
export function matchesSettings(text: string, query: string): boolean {
  const terms = searchTerms(query);
  if (terms.length === 0) return true;
  const hay = text.toLowerCase();
  return terms.every((term) => hay.includes(term));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Draws the searched words in the text with the same mark the palette uses. */
export function Highlight({ text }: { text: string }) {
  const { query } = useContext(SettingsSearchContext);
  const terms = searchTerms(query);
  if (terms.length === 0) return <>{text}</>;
  const pattern = new RegExp(
    `(${terms
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|')})`,
    'gi',
  );
  const wanted = new Set(terms);
  const parts = text.split(pattern);
  return (
    <>
      {parts.map((part, i) =>
        wanted.has(part.toLowerCase()) ? (
          <mark key={i} className="search-mark">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** True when the card's searchable text matches the active search, and registers the match.
 *  `visible` lets a pane that is still loading stay out of the match count. */
export function useCardMatch(text: string, visible = true): boolean {
  const { query, register } = useContext(SettingsSearchContext);
  const id = useId();
  const matched = visible && matchesSettings(text, query);
  const active = visible && query !== '' && matched;
  useLayoutEffect(() => {
    if (!active || !register) return;
    return register(id);
  }, [active, id, register]);
  return matched;
}

/** Hides a settings card whose title and helper text do not match the active search. */
export function FilterCard({ text, children }: { text: string; children: ReactNode }) {
  const matched = useCardMatch(text);
  if (!matched) return null;
  return <>{children}</>;
}
