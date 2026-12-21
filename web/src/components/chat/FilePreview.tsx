import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api/rest.js';
import { useStore } from '../../state/store.js';
import { usePreferences } from '../../state/preferences.js';
import { highlightLinesToHtml } from '../../util/highlighter.js';
import { langFromFilename, previewKind, type PreviewKind } from '../../util/fileKind.js';
import { detectEditors, isDesktop, openInEditor } from '../../util/desktop.js';
import { workspaceAbsolute } from '../../util/workspacePath.js';
import {
  CloseIcon,
  CodeIcon,
  DownloadIcon,
  ExpandIcon,
  EyeIcon,
  FilesIcon,
  ShrinkIcon,
  Spinner,
  SparkIcon,
} from '../common/icons.js';
import { useModalFocus } from '../common/useModalFocus.js';
import { MarkdownRenderer } from './MarkdownRenderer.js';

/**
 * The file preview, for the file tree or a read/write tool call in the transcript.
 * Portalled to the body like the app's other modals - a `transform` on an ancestor
 * becomes the containing block for `position: fixed`, and the mobile panel is
 * transformed.
 */

interface PreviewState {
  path: string;
  name: string;
  content: string | null;
  highlightedLines: string[] | null;
  kind: PreviewKind;
  loading: boolean;
  error: string | null;
}

const basename = (p: string): string => p.split('/').pop() || p;

function splitCodeLines(code: string): string[] {
  const lines = code.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

/** "@path#Lstart-Lend" plus the snippet in a fence that no backtick run inside it can close. */
export function askKiroText(path: string, content: string | null, selected: string, lang: string): string {
  const snippet = selected.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
  const norm = content ? content.replace(/\r\n/g, '\n') : null;
  let ref = `@${path}`;
  const at = norm && snippet ? norm.indexOf(snippet) : -1;
  if (norm && at >= 0) {
    const start = norm.slice(0, at).split('\n').length;
    const end = start + snippet.split('\n').length - 1;
    ref += end > start ? `#L${start}-L${end}` : `#L${start}`;
  }
  const longest = Math.max(2, ...(snippet.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  return `${ref}\n${fence}${lang}\n${snippet}\n${fence}\n`;
}

function PreviewModal({
  preview,
  chatId,
  highlightLine,
  onClose,
}: {
  preview: PreviewState;
  chatId: string;
  highlightLine: number | null;
  onClose: () => void;
}) {
  // A class rather than the Fullscreen API, which iOS Safari won't grant to arbitrary elements.
  const [full, setFull] = useState(false);
  const [sourceByPath, setSourceByPath] = useState<Record<string, boolean>>({});
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const insertIntoComposer = useStore((s) => s.insertIntoComposer);
  const revealInFileTree = useStore((s) => s.revealInFileTree);
  const cwd = useStore((s) => s.chats.find((x) => x.chatId === s.activeId)?.cwd ?? '');
  const [selected, setSelected] = useState('');
  useModalFocus(panelRef);

  useEffect(() => {
    const onSel = () => {
      const sel = document.getSelection();
      const body = bodyRef.current;
      const inside = !!sel && !sel.isCollapsed && !!body && !!sel.anchorNode && body.contains(sel.anchorNode) && !!sel.focusNode && body.contains(sel.focusNode);
      setSelected(inside ? sel.toString() : '');
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, []);
  useEffect(() => setSelected(''), [preview.path]);

  const download = () => {
    window.open(api.downloadUrl(chatId, preview.path), '_blank');
  };

  const onBackdropClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const showSource = sourceByPath[preview.path] ?? false;
  const canRender = preview.kind === 'html' || preview.kind === 'markdown';
  const showRendered = canRender && !showSource;
  const showText = preview.kind !== 'image' && preview.kind !== 'pdf' && !showRendered;

  const canAsk = showText || (preview.kind === 'markdown' && showRendered);
  const askKiro = () => {
    if (!selected.trim()) return;
    const text = askKiroText(preview.path, preview.content, selected, showText ? langFromFilename(preview.name) ?? '' : '');
    onClose();
    insertIntoComposer(text);
  };

  const canReveal = !preview.path.startsWith('/');
  const targetPath = workspaceAbsolute(cwd, preview.path);
  const showEditor = isDesktop() && !!targetPath;
  const openEditor = () => {
    if (!targetPath) return;
    void (async () => {
      const editors = await detectEditors();
      const editor = editors.find((e) => e.installed) ?? editors[0];
      await openInEditor(targetPath, editor?.id ?? 'vscode');
    })();
  };
  const reveal = () => {
    revealInFileTree(preview.path);
    onClose();
  };

  const lines = preview.content !== null ? splitCodeLines(preview.content) : [];

  // `highlightLine` comes from a grep result or a link: bring that line into view
  // once the code has rendered (and again if the worker finishes afterwards).
  useEffect(() => {
    if (!highlightLine || !showText) return;
    const body = bodyRef.current;
    if (!body) return;
    const target = body.querySelector(`[data-line="${highlightLine}"]`) as HTMLElement | null;
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center' });
      return;
    }
    if (target === null) {
      const code = body.querySelector('.fpreview-code') as HTMLElement | null;
      if (!code) return;
      const lineHeight = Number.parseFloat(window.getComputedStyle(code).lineHeight || '') || 20;
      code.scrollTop = Math.max(0, (highlightLine - 1) * lineHeight);
    }
  }, [highlightLine, showText, preview.path, preview.content, preview.highlightedLines]);

  return (
    <div className="fpreview-backdrop" onClick={onBackdropClick}>
      <div ref={panelRef} className={`fpreview-modal${full ? ' fpreview-full' : ''}`} role="dialog" aria-modal="true" aria-label={preview.path}>
        <div className="fpreview-header">
          {canRender && !preview.error && (
            <div className="fpreview-seg" role="group" aria-label="Preview mode">
              <button
                className={`fpreview-seg-btn${showSource ? '' : ' is-active'}`}
                onClick={() => setSourceByPath((prev) => ({ ...prev, [preview.path]: false }))}
                title="Rendered"
                aria-label="Rendered"
                aria-pressed={!showSource}
              >
                <EyeIcon size={17} />
              </button>
              <button
                className={`fpreview-seg-btn${showSource ? ' is-active' : ''}`}
                onClick={() => setSourceByPath((prev) => ({ ...prev, [preview.path]: true }))}
                title="Source"
                aria-label="Source"
                aria-pressed={showSource}
              >
                <CodeIcon size={17} />
              </button>
            </div>
          )}
          <span className="fpreview-name" title={preview.path}>
            {preview.name}
          </span>
          {canAsk && !preview.error && (
            <button
              type="button"
              className="fpreview-ask"
              onMouseDown={(e) => e.preventDefault()}
              onClick={askKiro}
              disabled={!selected.trim()}
              title={selected.trim() ? 'Ask Kiro about the selection' : 'Select text to ask Kiro about it'}
              aria-label="Ask Kiro"
            >
              <SparkIcon size={15} />
              <span className="fpreview-ask-label">Ask Kiro</span>
            </button>
          )}
          {canReveal && (
            <button
              type="button"
              className="fpreview-reveal"
              onClick={reveal}
              title="Reveal in file tree"
              aria-label="Reveal in file tree"
            >
              <FilesIcon size={17} />
            </button>
          )}
          {showEditor && (
            <button
              type="button"
              className="fpreview-editor"
              onClick={openEditor}
              title="Open in editor"
              aria-label="Open in editor"
            >
              <CodeIcon size={17} />
            </button>
          )}
          <button
            className="fpreview-dl"
            onClick={download}
            title="Download file"
            aria-label="Download file"
          >
            <DownloadIcon size={18} />
          </button>
          <button
            className="fpreview-full-btn"
            onClick={() => setFull((v) => !v)}
            title={full ? 'Exit fullscreen' : 'Fullscreen'}
            aria-label={full ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {full ? <ShrinkIcon size={18} /> : <ExpandIcon size={18} />}
          </button>
          <button className="fpreview-close" onClick={onClose} aria-label="Close preview">
            <CloseIcon size={18} />
          </button>
        </div>
        <div className="fpreview-body" ref={bodyRef}>
          {preview.loading && (
            <div className="fpreview-loading">
              <Spinner size={48} />
            </div>
          )}
          {preview.error && <div className="ftree-error">{preview.error}</div>}
          {!preview.loading && !preview.error && preview.kind === 'image' && (
            <img
              src={api.previewUrl(chatId, preview.path)}
              alt={preview.name}
              className="fpreview-image"
            />
          )}
          {!preview.error && preview.kind === 'pdf' && (
            <iframe
              src={api.previewUrl(chatId, preview.path)}
              title={preview.name}
              className="fpreview-pdf"
            />
          )}
          {!preview.error && preview.kind === 'html' && showRendered && (
            // No allow-same-origin: scripts run but the page can't reach the session
            // cookie or the API. The server sends a matching CSP.
            <iframe
              src={`${api.previewUrl(chatId, preview.path)}&raw=1`}
              title={preview.name}
              className="fpreview-html"
              sandbox="allow-scripts allow-forms"
            />
          )}
          {!preview.loading && !preview.error && preview.kind === 'markdown' && showRendered && preview.content !== null && (
            <div className="fpreview-md">
              <MarkdownRenderer text={preview.content} html />
            </div>
          )}
          {!preview.loading && !preview.error && showText && preview.highlightedLines && (
            <div className="fpreview-highlighted linecode">
              {lines.map((line, i) => {
                const lineNo = i + 1;
                const html = preview.highlightedLines?.[i];
                return (
                  <div
                    key={lineNo}
                    className={`linecode-row${highlightLine === lineNo ? ' is-target-line' : ''}`}
                    data-line={lineNo}
                  >
                    <span className="linecode-no" aria-hidden>
                      {lineNo}
                    </span>
                    {html != null ? (
                      <span
                        className="linecode-text"
                        dangerouslySetInnerHTML={{ __html: html || '\u00a0' }}
                      />
                    ) : (
                      <span className="linecode-text">{line || '\u00a0'}</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {!preview.loading && !preview.error && showText && !preview.highlightedLines && preview.content !== null && (
            // The plain text stays one text node so selecting across lines keeps the
            // exact characters; the line gutter is an overlaid, non-interactive list.
            <pre className="fpreview-code">
              {preview.content}
              <span className="fpreview-gutter" aria-hidden>
                {lines.map((_, i) => {
                  const lineNo = i + 1;
                  return (
                    <span
                      key={lineNo}
                      className={`fpreview-gutter-line${highlightLine === lineNo ? ' is-target-line' : ''}`}
                      data-line={lineNo}
                    >
                      {lineNo}
                    </span>
                  );
                })}
              </span>
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}

export function FilePreview() {
  const path = useStore((s) => s.previewPath);
  const highlightLine = useStore((s) => s.previewLine);
  const chatId = useStore((s) => s.activeId);
  const closeFilePreview = useStore((s) => s.closeFilePreview);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const close = useCallback(() => closeFilePreview(), [closeFilePreview]);

  // `stale` guards against a second file opening while the first is still in flight.
  useEffect(() => {
    if (!path || !chatId) {
      setPreview(null);
      return;
    }
    let stale = false;
    const kind = previewKind(basename(path));
    const needsContent = kind !== 'image' && kind !== 'pdf';
    setPreview({
      path,
      name: basename(path),
      content: null,
      highlightedLines: null,
      kind,
      loading: needsContent,
      error: null,
    });
    if (!needsContent) return;

    void (async () => {
      try {
        const res = await fetch(api.previewUrl(chatId, path), { credentials: 'same-origin' });
        if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
        const text = await res.text();
        if (stale) return;
        setPreview((p) => (p && p.path === path ? { ...p, content: text, loading: false } : p));
      } catch (err) {
        if (stale) return;
        setPreview((p) =>
          p && p.path === path
            ? { ...p, loading: false, error: err instanceof Error ? err.message : 'Could not read the file' }
            : p,
        );
      }
    })();

    return () => {
      stale = true;
    };
  }, [path, chatId]);

  // Highlighting is its own effect so a theme change re-colours the open file without
  // fetching it again. The old rendering stays until the new arrives, so the height holds.
  const resolved = usePreferences((s) => s.resolved);
  const shownPath = preview?.path;
  const shownContent = preview?.content;
  useEffect(() => {
    if (!shownPath || shownContent == null) return;
    const lang = langFromFilename(basename(shownPath));
    if (!lang) return;
    let stale = false;
    void highlightLinesToHtml(shownContent, lang, resolved)
      .then((lines) => {
        if (stale || !lines) return;
        setPreview((p) => (p && p.path === shownPath ? { ...p, highlightedLines: lines } : p));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [shownPath, shownContent, resolved]);

  if (!preview || !chatId) return null;
  return createPortal(
    <PreviewModal
      preview={preview}
      chatId={chatId}
      highlightLine={highlightLine}
      onClose={close}
    />,
    document.body,
  );
}
