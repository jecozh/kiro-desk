import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../../api/rest.js';
import { BranchIcon, CloseIcon, EllipsisIcon, FolderIcon, SearchIcon } from '../common/icons.js';
import { PopoverMenu } from '../common/PopoverMenu.js';
import type { DirListing } from '@kiro-desk/shared';

const SEP = '/';
const TAIL = 2;

export interface DirMatch {
  score: number;
  indices: number[];
}

/**
 * Matches a folder name against a filter query. Case-insensitive substring ("like")
 * matches outrank fuzzy subsequence matches; both return sorted character indices
 * for inline highlighting.
 */
export function matchDirEntry(query: string, name: string): DirMatch | null {
  const q = query.trim();
  if (!q) return { score: 0, indices: [] };
  const qLower = q.toLowerCase();
  const nameLower = name.toLowerCase();

  const pos = nameLower.indexOf(qLower);
  if (pos !== -1) {
    let score = 2000;
    if (nameLower === qLower) score += 500;
    else if (pos === 0) score += 300;
    else if (/[\s\-_./]/.test(nameLower[pos - 1] ?? '')) score += 150;
    score -= pos * 2 + Math.min(name.length - q.length, 200);
    const indices: number[] = [];
    for (let i = 0; i < qLower.length; i++) indices.push(pos + i);
    return { score, indices };
  }

  let score = 0;
  let ni = 0;
  let prev = -2;
  const indices: number[] = [];
  for (let qi = 0; qi < qLower.length; qi++) {
    const ch = qLower[qi]!;
    const found = nameLower.indexOf(ch, ni);
    if (found === -1) return null;
    score += 1;
    if (found === prev + 1) score += 3;
    if (found === 0 || /[\s\-_./]/.test(nameLower[found - 1] ?? '')) score += 2;
    indices.push(found);
    prev = found;
    ni = found + 1;
  }
  return { score, indices };
}

function renderHighlighted(name: string, indices: number[]): ReactNode {
  if (indices.length === 0) return name;
  const parts: ReactNode[] = [];
  let cursor = 0;
  let idx = 0;
  while (idx < indices.length) {
    const start = indices[idx]!;
    let end = start;
    while (idx + 1 < indices.length && indices[idx + 1] === end + 1) {
      idx++;
      end = indices[idx]!;
    }
    if (start > cursor) parts.push(name.slice(cursor, start));
    parts.push(
      <mark key={start} className="dirpick-match">
        {name.slice(start, end + 1)}
      </mark>,
    );
    cursor = end + 1;
    idx++;
  }
  if (cursor < name.length) parts.push(name.slice(cursor));
  return parts;
}

interface Props {
  /** Where to start browsing. A seed: the picker owns its position afterwards. */
  initialPath: string;
  onChange: (path: string) => void;
  onSubmit: () => void;
}

interface CachedDir {
  entries: string[];
  entryBranches?: Record<string, string>;
}

function parentOf(dir: string): string {
  if (!dir || dir === SEP) return SEP;
  const cut = dir.replace(/\/+$/, '').lastIndexOf(SEP);
  return cut <= 0 ? SEP : dir.slice(0, cut);
}

function crumbsOf(dir: string): { name: string; path: string }[] {
  const out = [{ name: SEP, path: SEP }];
  let acc = '';
  for (const part of dir.split(SEP).filter(Boolean)) {
    acc = `${acc}${SEP}${part}`;
    out.push({ name: part, path: acc });
  }
  return out;
}

function nameUnder(dir: string, full: string): string {
  return full.slice(dir.length).replace(/^\/+/, '');
}

export function DirectoryPicker({ initialPath, onChange, onSubmit }: Props) {
  const [browseDir, setBrowseDir] = useState(initialPath.trim());
  const [query, setQuery] = useState('');
  const [listing, setListing] = useState<DirListing | null>(null);
  const [listingQuery, setListingQuery] = useState('');
  const [active, setActive] = useState(-1);
  const [crumbMenu, setCrumbMenu] = useState<HTMLElement | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requested = useRef('');
  const seeded = useRef(false);
  const browseDirRef = useRef(browseDir);
  browseDirRef.current = browseDir;
  const dirCacheRef = useRef<Map<string, CachedDir>>(new Map());
  // A ref so a fresh closure from the parent each render doesn't re-run the fetch.
  const report = useRef(onChange);
  report.current = onChange;

  const baseId = useId();
  const listId = `${baseId}-listbox`;

  const pathQuery = useMemo(() => {
    if (query.startsWith(SEP)) return query;
    if (!browseDir) return query;
    const base = browseDir.endsWith(SEP) ? browseDir : browseDir + SEP;
    return query ? base + query : base;
  }, [browseDir, query]);

  useEffect(() => {
    requested.current = pathQuery;
    const isUnfiltered = pathQuery === '' || pathQuery.endsWith(SEP);
    const t = setTimeout(() => {
      api
        .listDirs(pathQuery)
        .then((r) => {
          if (requested.current !== pathQuery) return;
          if (isUnfiltered && r.dir) {
            dirCacheRef.current.set(r.dir, {
              entries: r.entries,
              entryBranches: r.entryBranches,
            });
          }
          setListing(r);
          setListingQuery(pathQuery);
          // Adopt the server's resolved dir only once an empty seed, or adopting it
          // again would change pathQuery and fire a second request.
          if (!seeded.current && r.dir) {
            seeded.current = true;
            if (!browseDirRef.current) setBrowseDir(r.dir);
          }
          report.current(r.target);
        })
        .catch(() => {
          if (requested.current !== pathQuery) return;
          setListing(null);
          setListingQuery(pathQuery);
        });
    }, 150);
    return () => clearTimeout(t);
  }, [pathQuery]);

  const trimmedQuery = query.trim();
  const isLocalFilter = Boolean(trimmedQuery) && !query.includes(SEP);
  const hereDir = isLocalFilter && listingQuery !== pathQuery ? browseDir : (listing?.dir ?? browseDir);
  const cachedDir = dirCacheRef.current.get(browseDir) ?? dirCacheRef.current.get(hereDir);

  const entryBranches = useMemo(() => {
    if (!cachedDir?.entryBranches && !listing?.entryBranches) return undefined;
    return { ...cachedDir?.entryBranches, ...listing?.entryBranches };
  }, [cachedDir, listing?.entryBranches]);

  const renderedOptions = useMemo(() => {
    if (isLocalFilter) {
      const serverSettled = listingQuery === pathQuery && listing !== null;
      if (serverSettled && listing.entries.length > 0) {
        return listing.entries.map((full) => {
          const name = nameUnder(listing.dir, full);
          const match = matchDirEntry(trimmedQuery, name);
          return { full, name, indices: match?.indices ?? [] };
        });
      }
      if (cachedDir) {
        return cachedDir.entries
          .map((full) => {
            const name = nameUnder(browseDir, full);
            const match = matchDirEntry(trimmedQuery, name);
            return match ? { full, name, score: match.score, indices: match.indices } : null;
          })
          .filter((x): x is { full: string; name: string; score: number; indices: number[] } => x !== null)
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
      }
      return [];
    }

    const entries = listing?.entries ?? [];
    const tailQuery = query.includes(SEP) ? query.slice(query.lastIndexOf(SEP) + 1).trim() : '';
    return entries.map((full) => {
      const name = nameUnder(hereDir, full);
      const match = tailQuery ? matchDirEntry(tailQuery, name) : null;
      return { full, name, indices: match?.indices ?? [] };
    });
  }, [isLocalFilter, listingQuery, pathQuery, listing, cachedDir, browseDir, trimmedQuery, query, hereDir]);

  const crumbs = crumbsOf(hereDir);
  const folded = crumbs.length > TAIL + 2;
  const hiddenCrumbs = folded ? crumbs.slice(1, -TAIL) : [];
  const tailCrumbs = folded ? crumbs.slice(-TAIL) : crumbs.slice(1);
  const root = crumbs[0]!;
  const here = crumbs[crumbs.length - 1];

  // Keeps the highlighted row visible: aria-activedescendant lets a screen reader
  // describe an option scrolled out of view otherwise.
  useEffect(() => {
    if (active < 0) return;
    const row = listRef.current?.children[active] as HTMLElement | undefined;
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const goTo = (dir: string) => {
    setBrowseDir(dir);
    setQuery('');
    setActive(-1);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && renderedOptions.length > 0) {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, renderedOptions.length - 1));
    } else if (e.key === 'ArrowUp' && renderedOptions.length > 0) {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, -1));
    } else if (e.key === 'ArrowLeft' && e.currentTarget.selectionStart === 0 && !query) {
      e.preventDefault();
      goTo(parentOf(hereDir));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = active >= 0 ? renderedOptions[active] : undefined;
      if (chosen) goTo(chosen.full);
      else onSubmit();
    } else if (e.key === 'Escape' && active >= 0) {
      e.stopPropagation();
      setActive(-1);
    }
  };

  const target = listing?.target;
  const willCreate = Boolean(target) && listing?.targetKind === 'missing';
  const isFile = Boolean(target) && listing?.targetKind === 'file';

  const crumbButton = (c: { name: string; path: string }, extra = '') => (
    <button
      type="button"
      className={`dirpick-crumb ${c === here ? 'is-here' : ''} ${extra}`}
      onClick={() => c !== here && goTo(c.path)}
      disabled={c === here}
      title={c.path}
    >
      {c.name}
    </button>
  );

  return (
    <div className="dirpick">
      {/* No horizontal scroller: an overshooting swipe fires the browser's back gesture. */}
      <div className="dirpick-crumbs">
        {crumbButton(root)}
        {hiddenCrumbs.length > 0 && (
          <button
            type="button"
            className="dirpick-crumb dirpick-more"
            aria-haspopup="menu"
            aria-expanded={crumbMenu !== null}
            aria-label={`Show ${hiddenCrumbs.length} folders above`}
            title={`${hiddenCrumbs.length} folders above`}
            onClick={(e) => setCrumbMenu(crumbMenu ? null : e.currentTarget)}
          >
            <EllipsisIcon size={15} />
          </button>
        )}
        {tailCrumbs.map((c, i) => (
          <span key={c.path} className="dirpick-crumb-wrap">
            {(i > 0 || hiddenCrumbs.length > 0) && <span className="dirpick-sep">/</span>}
            {crumbButton(c)}
          </span>
        ))}
      </div>

      {crumbMenu && (
        <PopoverMenu anchor={crumbMenu} onClose={() => setCrumbMenu(null)}>
          {hiddenCrumbs.map((c) => (
            <button
              key={c.path}
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setCrumbMenu(null);
                goTo(c.path);
              }}
            >
              {c.name}
            </button>
          ))}
        </PopoverMenu>
      )}

      <div className="dirpick-input-wrap">
        <SearchIcon size={14} className="dirpick-input-icon" />
        <input
          ref={inputRef}
          className="dirpick-input"
          role="combobox"
          aria-expanded={renderedOptions.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-label="Working directory"
          aria-activedescendant={active >= 0 ? `${baseId}-opt-${active}` : undefined}
          value={query}
          placeholder="Filter folders or enter a path…"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
        />
        {query && (
          <button
            type="button"
            className="dirpick-clear"
            aria-label="Clear filter"
            title="Clear filter"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery('');
              setActive(-1);
              inputRef.current?.focus();
            }}
          >
            <CloseIcon size={13} />
          </button>
        )}
      </div>

      <div ref={listRef} id={listId} role="listbox" aria-label="Folders" className="dirpick-list">
        {renderedOptions.map(({ full, name, indices }, i) => {
          const branch = entryBranches?.[full];
          return (
            <button
              key={full}
              id={`${baseId}-opt-${i}`}
              type="button"
              role="option"
              aria-selected={i === active}
              className={`dirpick-opt ${i === active ? 'is-active' : ''}`}
              title={full}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => goTo(full)}
            >
              <FolderIcon size={14} className="dirpick-opt-icon" />
              <span className="dirpick-tail">
                <span>{renderHighlighted(name, indices)}</span>
              </span>
              {branch && (
                <span className="dirpick-branch" title={`Git branch: ${branch}`}>
                  <BranchIcon size={11} />
                  <span>{branch}</span>
                </span>
              )}
            </button>
          );
        })}
        {renderedOptions.length === 0 && (
          <div className="dirpick-empty">
            {query ? 'Nothing here matches.' : 'No subfolders.'}
          </div>
        )}
      </div>

      <div className="dirpick-status" aria-live="polite">
        {willCreate && <span className="dirpick-note is-new">This folder will be created</span>}
        {isFile && <span className="dirpick-note is-bad">That path is a file, not a folder</span>}
      </div>
    </div>
  );
}
