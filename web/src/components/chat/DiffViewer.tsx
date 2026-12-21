import { useEffect, useMemo, useState } from 'react';
import { diffStats, sideBySideRows, type DiffRow } from '../../util/diff.js';
import { highlightLinesToHtml } from '../../util/highlighter.js';
import { usePreferences } from '../../state/preferences.js';

export type DiffViewMode = 'inline' | 'side-by-side';

interface DiffViewerProps {
  rows: DiffRow[];
  lang?: string;
  /** Defaults to inline. */
  defaultMode?: DiffViewMode;
  className?: string;
}

interface HighlightState {
  oldKey: string;
  newKey: string;
  theme: string;
  oldLines: string[] | null;
  newLines: string[] | null;
}

function rowHtml(
  row: DiffRow,
  index: number,
  layout: {
    oldCode: string;
    newCode: string;
    oldIdx: (number | undefined)[];
    newIdx: (number | undefined)[];
  },
  state: HighlightState | null,
  side: 'old' | 'new',
  shared: boolean,
): string | null {
  if (!state) return null;
  const key = side === 'old' ? layout.oldCode : layout.newCode;
  const expected = side === 'old' ? state.oldKey : state.newKey;
  if (key !== expected) return null;
  if (row.type === 'ctx') {
    const oldLines = state.oldLines;
    const newLines = state.newLines;
    const idx = side === 'old' ? layout.oldIdx[index] : layout.newIdx[index];
    if (idx === undefined) return null;
    if (shared && oldLines) return oldLines[idx] ?? null;
    const lines = side === 'old' ? oldLines : newLines;
    return lines ? lines[idx] ?? null : null;
  }
  const idx = side === 'old' ? layout.oldIdx[index] : layout.newIdx[index];
  if (idx === undefined) return null;
  const lines = side === 'old' ? state.oldLines : state.newLines;
  return lines ? lines[idx] ?? null : null;
}

function DiffCode({ html, text }: { html: string | null; text: string }) {
  if (html != null) {
    return <span className="diff-code" dangerouslySetInnerHTML={{ __html: html || '\u00a0' }} />;
  }
  return <span className="diff-code">{text || '\u00a0'}</span>;
}

function signOf(type: DiffRow['type']): string {
  if (type === 'add') return '+';
  if (type === 'del') return '-';
  return ' ';
}

function rowClass(row: DiffRow, extra = ''): string {
  const base =
    row.type === 'hunk'
      ? 'diff-line diff-hunk git-diff-hunk'
      : `diff-line diff-${row.type}`;
  return extra ? `${base} ${extra}` : base;
}

function InlineDiff({
  rows,
  layout,
  state,
  shared,
}: {
  rows: DiffRow[];
  layout: {
    oldCode: string;
    newCode: string;
    oldIdx: (number | undefined)[];
    newIdx: (number | undefined)[];
  };
  state: HighlightState | null;
  shared: boolean;
}) {
  return (
    <>
      {rows.map((row, i) => {
        if (row.type === 'hunk') {
          return (
            <div key={i} className={rowClass(row)} data-type="hunk">
              <span className="diff-hunk-text">{row.text}</span>
            </div>
          );
        }
        const side = row.type === 'add' ? 'new' : 'old';
        const html = rowHtml(row, i, layout, state, side, shared);
        return (
          <div key={i} className={rowClass(row)} data-type={row.type}>
            <span className="diff-no diff-no-old">{row.oldNo ?? ''}</span>
            <span className="diff-no diff-no-new">{row.newNo ?? ''}</span>
            <span className="diff-sign" aria-hidden>
              {signOf(row.type)}
            </span>
            <DiffCode html={html} text={row.text} />
          </div>
        );
      })}
    </>
  );
}

function SideBySideDiff({
  rows,
  layout,
  state,
  shared,
}: {
  rows: DiffRow[];
  layout: {
    oldCode: string;
    newCode: string;
    oldIdx: (number | undefined)[];
    newIdx: (number | undefined)[];
  };
  state: HighlightState | null;
  shared: boolean;
}) {
  const pairs = useMemo(() => sideBySideRows(rows), [rows]);

  // Side-by-side pairs are built from the same row order; find each row's original
  // index once so the pre-highlighted line arrays still line up.
  const indices = useMemo(() => {
    const map = new Map<DiffRow, number>();
    rows.forEach((row, i) => {
      if (!map.has(row)) map.set(row, i);
    });
    return map;
  }, [rows]);

  return (
    <>
      {pairs.map((pair, i) => {
        if (pair.hunk) {
          const row = pair.hunk;
          return (
            <div key={i} className={rowClass(row)} data-type="hunk">
              <span className="diff-hunk-text">{row.text}</span>
            </div>
          );
        }
        const cell = (row: DiffRow | null, side: 'old' | 'new') => {
          if (!row) {
            return <div className="diff-sbs-cell diff-sbs-filler" aria-hidden />;
          }
          const idx = indices.get(row) ?? 0;
          const html = rowHtml(row, idx, layout, state, side, shared);
          return (
            <div className={`diff-sbs-cell ${rowClass(row, 'diff-sbs-line')}`} data-type={row.type}>
              <span className="diff-no">
                {side === 'old' ? (row.oldNo ?? '') : (row.newNo ?? '')}
              </span>
              <span className="diff-sign" aria-hidden>
                {signOf(row.type)}
              </span>
              <DiffCode html={html} text={row.text} />
            </div>
          );
        };
        return (
          <div key={i} className="diff-sbs-row">
            {cell(pair.left, 'old')}
            {cell(pair.right, 'new')}
          </div>
        );
      })}
    </>
  );
}

/**
 * Shiki-highlighted inline or side-by-side diff with old/new line numbers and
 * `+N -M` stat pills. Both modes share one fixed toolbar so switching never
 * moves the controls; colouring runs through the highlight worker and falls back
 * to plain text while it is loading or above the worker's size limit.
 */
export function DiffViewer({
  rows,
  lang = 'text',
  defaultMode = 'inline',
  className,
}: DiffViewerProps) {
  const [mode, setMode] = useState<DiffViewMode>(defaultMode);
  const resolved = usePreferences((s) => s.resolved);
  const stats = useMemo(() => diffStats(rows), [rows]);

  const layout = useMemo(() => {
    const oldTexts: string[] = [];
    const newTexts: string[] = [];
    const oldIdx: (number | undefined)[] = [];
    const newIdx: (number | undefined)[] = [];
    rows.forEach((row, i) => {
      if (row.type === 'ctx') {
        oldIdx[i] = oldTexts.length;
        oldTexts.push(row.text);
        newIdx[i] = newTexts.length;
        newTexts.push(row.text);
      } else if (row.type === 'del') {
        oldIdx[i] = oldTexts.length;
        oldTexts.push(row.text);
      } else if (row.type === 'add') {
        newIdx[i] = newTexts.length;
        newTexts.push(row.text);
      }
    });
    return {
      oldTexts,
      newTexts,
      oldIdx,
      newIdx,
      oldCode: oldTexts.join('\n'),
      newCode: newTexts.join('\n'),
    };
  }, [rows]);

  const { oldCode, newCode } = layout;
  const shared = oldCode === newCode;

  const [state, setState] = useState<HighlightState | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!oldCode && !newCode) {
      setState(null);
      return;
    }
    const theme = resolved;
    if (shared) {
      setState((prev) =>
        prev && prev.oldKey === oldCode && prev.newKey === newCode && prev.theme === theme
          ? prev
          : null,
      );
      void highlightLinesToHtml(oldCode, lang, theme)
        .then((lines) => {
          if (cancelled) return;
          setState({ oldKey: oldCode, newKey: newCode, theme, oldLines: lines, newLines: lines });
        })
        .catch(() => {
          if (!cancelled) {
            setState({ oldKey: oldCode, newKey: newCode, theme, oldLines: null, newLines: null });
          }
        });
      return () => {
        cancelled = true;
      };
    }
    setState((prev) =>
      prev && prev.oldKey === oldCode && prev.newKey === newCode && prev.theme === theme
        ? prev
        : null,
    );
    void Promise.all([
      oldCode ? highlightLinesToHtml(oldCode, lang, theme) : Promise.resolve(null),
      newCode ? highlightLinesToHtml(newCode, lang, theme) : Promise.resolve(null),
    ])
      .then(([oldLines, newLines]) => {
        if (cancelled) return;
        setState({ oldKey: oldCode, newKey: newCode, theme, oldLines, newLines });
      })
      .catch(() => {
        if (!cancelled) {
          setState({ oldKey: oldCode, newKey: newCode, theme, oldLines: null, newLines: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [oldCode, newCode, lang, resolved, shared]);

  const view = (
    <div className={`diff-viewer diff-viewer-${mode}${className ? ` ${className}` : ''}`}>
      <div className="diff-toolbar">
        <div className="diff-mode-toggle" role="group" aria-label="Diff view mode">
          <button
            type="button"
            className={`diff-mode-btn${mode === 'inline' ? ' is-active' : ''}`}
            aria-pressed={mode === 'inline'}
            onClick={() => setMode('inline')}
            title="Inline diff"
          >
            Inline
          </button>
          <button
            type="button"
            className={`diff-mode-btn${mode === 'side-by-side' ? ' is-active' : ''}`}
            aria-pressed={mode === 'side-by-side'}
            onClick={() => setMode('side-by-side')}
            title="Side-by-side diff"
          >
            Side by side
          </button>
        </div>
        <span className="diff-stats" aria-label="Diff stats">
          <span className="diff-stat diff-stat-add">+{stats.additions}</span>
          <span className="diff-stat diff-stat-del">-{stats.deletions}</span>
        </span>
      </div>
      <div className="diff-scroll">
        {mode === 'inline' ? (
          <InlineDiff rows={rows} layout={layout} state={state} shared={shared} />
        ) : (
          <SideBySideDiff rows={rows} layout={layout} state={state} shared={shared} />
        )}
      </div>
    </div>
  );
  return view;
}
