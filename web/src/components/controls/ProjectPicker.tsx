import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../state/store.js';
import { sessionController } from '../../state/sessionController.js';
import { CheckIcon, ChevronIcon, FolderIcon, PlusIcon } from '../common/icons.js';
import { ProjectSheet } from '../sessions/ProjectSheet.js';

/** Recent projects listed; the open draft's own project is added when it falls outside. */
export const RECENT_PROJECTS = 8;

const MARGIN = 8;
const GAP = 6;

type Row = { kind: 'project'; id: string } | { kind: 'add' } | { kind: 'scratch' };

/**
 * Chip on the draft composer that says where the first message will work: a project's folder
 * or Scratch, an empty workspace. Choosing one moves the URL but keeps the draft's chat id.
 */
export function ProjectPicker() {
  const projects = useStore((s) => s.projects);
  const draftProjectId = useStore((s) => s.draftProjectId);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const current = projects.find((p) => p.projectId === draftProjectId) ?? null;
  const recent = projects.slice(0, RECENT_PROJECTS);
  if (current && !recent.includes(current)) recent.push(current);
  const rows: Row[] = [
    ...recent.map((p): Row => ({ kind: 'project', id: p.projectId })),
    { kind: 'add' },
    { kind: 'scratch' },
  ];
  const isCurrent = (r: Row) =>
    r.kind === 'scratch' ? current === null : r.kind === 'project' && r.id === current?.projectId;

  const close = () => setOpen(false);

  const choose = (r: Row) => {
    if (r.kind === 'add') {
      close();
      setSheetOpen(true);
      return;
    }
    close();
    triggerRef.current?.focus();
    const id = r.kind === 'project' ? r.id : null;
    if (id !== (current?.projectId ?? null)) sessionController.chooseDraftProject(id);
  };

  // Start the keyboard row on the current choice.
  useEffect(() => {
    if (!open) return;
    const i = rows.findIndex(isCurrent);
    setActive(i >= 0 ? i : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Placed from the chip's rect after mount, below it when there is room and above otherwise.
  // Portaled because the draft column scrolls and would clip or grow around a floating panel.
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!open || !trigger || !panel) return;
    const a = trigger.getBoundingClientRect();
    const h = panel.getBoundingClientRect().height;
    const roomBelow = window.innerHeight - a.bottom - GAP - MARGIN;
    const roomAbove = a.top - GAP - MARGIN;
    const below = h <= roomBelow || roomBelow >= roomAbove;
    const maxHeight = Math.max(120, below ? roomBelow : roomAbove);
    const shown = Math.min(h, maxHeight);
    const width = panel.getBoundingClientRect().width;
    setPos({
      top: below ? a.bottom + GAP : a.top - GAP - shown,
      left: Math.min(Math.max(MARGIN, a.left), Math.max(MARGIN, window.innerWidth - width - MARGIN)),
      maxHeight,
    });
  }, [open]);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close();
      triggerRef.current?.focus();
    };
    // The panel's own list may scroll; the page moving under a fixed panel is what dismisses it.
    const onScroll = (e: Event) => {
      if (!panelRef.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, rows.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const r = rows[active];
      if (r) choose(r);
    }
  };

  const label = current?.name ?? 'Scratch';

  const option = (r: Row, i: number) => {
    const project = r.kind === 'project' ? projects.find((p) => p.projectId === r.id) : undefined;
    const selected = isCurrent(r);
    const cls = `dd-option pp-option${i === active ? ' is-active' : ''}${selected ? ' is-selected' : ''}`;
    const common = { type: 'button' as const, tabIndex: -1, className: cls, onMouseEnter: () => setActive(i), onClick: () => choose(r) };
    if (r.kind === 'add') {
      return (
        <button key="add" role="menuitem" {...common}>
          <span className="dd-check">
            <PlusIcon size={14} />
          </span>
          <span className="dd-option-label">Add folder…</span>
        </button>
      );
    }
    if (r.kind === 'scratch') {
      return (
        <button key="scratch" role="menuitemradio" aria-checked={selected} {...common}>
          <span className="dd-check">{selected && <CheckIcon size={15} />}</span>
          <span className="dd-option-label">Scratch (empty workspace)</span>
        </button>
      );
    }
    if (!project) return null;
    return (
      <button key={project.projectId} role="menuitemradio" aria-checked={selected} title={project.cwd} {...common}>
        <span className="dd-check">{selected && <CheckIcon size={15} />}</span>
        <span className="pp-option-text">
          <span className="pp-option-name">{project.name}</span>
          <span className="pp-option-path">{project.cwd}</span>
        </span>
      </button>
    );
  };

  const addIndex = rows.findIndex((r) => r.kind === 'add');

  return (
    <div className="pp">
      <button
        ref={triggerRef}
        type="button"
        className={`dd-trigger pp-trigger${current ? '' : ' is-scratch'}${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`Project: ${label}`}
        title={current ? current.cwd : 'Scratch: an empty workspace'}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onKeyDown}
        // Tabbing away leaves a floating panel behind otherwise. A click inside the panel
        // never blurs the chip, because the panel cancels mousedown's focus change.
        onBlur={(e) => {
          if (!panelRef.current?.contains(e.relatedTarget as Node | null)) close();
        }}
      >
        <FolderIcon size={14} className="pp-icon" />
        <span className="dd-value pp-label">{label}</span>
        <ChevronIcon size={13} className="dd-chevron" />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={panelId}
            className="pp-panel"
            role="menu"
            aria-label="Project"
            onKeyDown={onKeyDown}
            onMouseDown={(e) => e.preventDefault()}
            style={pos ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight } : { visibility: 'hidden' }}
          >
            {rows.slice(0, addIndex).map((r, i) => option(r, i))}
            {addIndex > 0 && <div className="mp-divider" role="separator" />}
            {rows.slice(addIndex).map((r, i) => option(r, addIndex + i))}
          </div>,
          document.body,
        )}

      {sheetOpen && (
        <ProjectSheet
          onAdded={(p) => sessionController.chooseDraftProject(p.projectId)}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </div>
  );
}
