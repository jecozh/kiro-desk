import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../state/store.js';
import { CopyIcon, QuoteIcon } from '../common/icons.js';

const EXCLUDED =
  '.codeblock, .code-block, .mermaid-block, .mermaid-wrap, button, input, textarea, select, [contenteditable="true"]';
const MARGIN = 8;
const GAP = 8;

interface Anchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

interface ActiveSelection {
  text: string;
  anchor: Anchor;
}

function elementOf(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function rectOf(range: Range): Anchor {
  const rects = typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
  const r =
    rects.length > 0
      ? rects[rects.length - 1]!
      : typeof range.getBoundingClientRect === 'function'
        ? range.getBoundingClientRect()
        : null;
  return r
    ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
    : { top: 0, bottom: 0, left: 0, right: 0 };
}

function sameAnchor(a: Anchor, b: Anchor): boolean {
  return a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right;
}

async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    /* Fall back when the page is not a secure context or permission is denied. */
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand?.('copy');
  } finally {
    textarea.remove();
  }
}

export function quoteSelection(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** Offers Copy and Quote for prose selected inside the transcript. */
export function TranscriptSelectionToolbar({
  containerRef,
}: {
  containerRef: RefObject<HTMLElement | null>;
}) {
  const insertIntoComposer = useStore((s) => s.insertIntoComposer);
  const [active, setActive] = useState<ActiveSelection | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<ActiveSelection | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  activeRef.current = active;

  const dismiss = useCallback((restoreFocus: boolean) => {
    if (!activeRef.current) return;
    const toolbar = toolbarRef.current;
    const focusedInside = Boolean(
      toolbar && document.activeElement && toolbar.contains(document.activeElement),
    );
    setActive(null);
    setPos(null);
    if (restoreFocus && focusedInside) {
      const opener = openerRef.current;
      if (opener?.isConnected) opener.focus();
    }
    openerRef.current = null;
  }, []);

  const sync = useCallback(() => {
    const container = containerRef.current;
    const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!container || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      dismiss(false);
      return;
    }
    const range = selection.getRangeAt(0);
    const text = selection.toString();
    const startEl = elementOf(range.startContainer);
    const endEl = elementOf(range.endContainer);
    if (
      !text.trim() ||
      !startEl ||
      !endEl ||
      !container.contains(startEl) ||
      !container.contains(endEl) ||
      startEl.closest(EXCLUDED) ||
      endEl.closest(EXCLUDED)
    ) {
      dismiss(false);
      return;
    }
    const anchor = rectOf(range);
    if (!activeRef.current && !openerRef.current) {
      openerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    setActive((prev) =>
      prev && prev.text === text && sameAnchor(prev.anchor, anchor) ? prev : { text, anchor },
    );
  }, [containerRef, dismiss]);

  useEffect(() => {
    let pressed = false;
    const inToolbar = (target: EventTarget | null) =>
      Boolean(target && toolbarRef.current?.contains(target as Node));

    const onMouseDown = (e: MouseEvent) => {
      pressed = true;
      if (inToolbar(e.target)) return;
      dismiss(false);
    };
    const onMouseUp = (e: MouseEvent) => {
      pressed = false;
      if (inToolbar(e.target)) return;
      sync();
    };
    const onSelectionChange = () => {
      if (pressed) return;
      sync();
    };

    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [dismiss, sync]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      dismiss(true);
    };
    const onScroll = () => dismiss(false);
    const onResize = () => dismiss(false);
    const scrollOpts = { capture: true, passive: true } as const;
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, scrollOpts);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, scrollOpts);
      window.removeEventListener('resize', onResize);
    };
  }, [active, dismiss]);

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!active || !toolbar) return;
    const m = toolbar.getBoundingClientRect();
    const { anchor } = active;
    const below = anchor.bottom + GAP;
    const fitsBelow = below + m.height + MARGIN <= window.innerHeight;
    const top = fitsBelow ? below : Math.max(MARGIN, anchor.top - GAP - m.height);
    const centered = (anchor.left + anchor.right) / 2 - m.width / 2;
    const left = Math.min(
      Math.max(MARGIN, centered),
      Math.max(MARGIN, window.innerWidth - m.width - MARGIN),
    );
    setPos({ top, left });
  }, [active]);

  if (!active) return null;

  const copy = () => {
    void copyText(active.text);
    dismiss(true);
  };

  const quote = () => {
    const quoted = quoteSelection(active.text);
    dismiss(false);
    window.getSelection()?.removeAllRanges();
    insertIntoComposer(quoted);
  };

  return createPortal(
    <div
      ref={toolbarRef}
      className="selection-toolbar"
      role="toolbar"
      aria-label="Selection actions"
      style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden' }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className="selection-toolbar-btn"
        aria-label="Copy"
        title="Copy selection"
        onClick={copy}
      >
        <CopyIcon size={13} />
        <span>Copy</span>
      </button>
      <button
        type="button"
        className="selection-toolbar-btn"
        aria-label="Quote into composer"
        title="Quote into composer"
        onClick={quote}
      >
        <QuoteIcon size={13} />
        <span>Quote</span>
      </button>
    </div>,
    document.body,
  );
}
