import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  BranchIcon,
  CloseIcon,
  FileCodeIcon,
  FileConfigIcon,
  FileIcon,
  FileImageIcon,
  FileStyleIcon,
  FileTerminalIcon,
  FileTextIcon,
  FolderIcon,
  SparkIcon,
  TerminalIcon,
} from '../common/icons.js';

interface IconProps {
  size?: number;
  className?: string;
}

/** Curated emoji set for thread icons, grouped only by what reads well at 14-16px. */
export const THREAD_EMOJIS = [
  '🐛',
  '✨',
  '🔧',
  '🚀',
  '📌',
  '📝',
  '📚',
  '🧪',
  '🧭',
  '🗺️',
  '💡',
  '🔥',
  '⚡',
  '🎯',
  '🧠',
  '🤖',
  '🛠️',
  '🔍',
  '📦',
  '🗂️',
  '🧩',
  '🌱',
  '🐳',
  '☁️',
] as const;

export interface ProjectFileIcon {
  id: string;
  label: string;
  render: (props: IconProps) => React.ReactNode;
}

/** Project-file SVG icons, stored by id so they stay theme-aware and crisp at any size. */
export const PROJECT_FILE_ICONS: ProjectFileIcon[] = [
  { id: 'file-code', label: 'Code file', render: (p) => <FileCodeIcon {...p} /> },
  { id: 'file-text', label: 'Document', render: (p) => <FileTextIcon {...p} /> },
  { id: 'file-config', label: 'Config file', render: (p) => <FileConfigIcon {...p} /> },
  { id: 'file-style', label: 'Stylesheet', render: (p) => <FileStyleIcon {...p} /> },
  { id: 'file-terminal', label: 'Script', render: (p) => <FileTerminalIcon {...p} /> },
  { id: 'file-image', label: 'Image file', render: (p) => <FileImageIcon {...p} /> },
  { id: 'folder', label: 'Folder', render: (p) => <FolderIcon {...p} /> },
  { id: 'branch', label: 'Branch', render: (p) => <BranchIcon {...p} /> },
  { id: 'terminal', label: 'Terminal', render: (p) => <TerminalIcon {...p} /> },
  { id: 'spark', label: 'Spark', render: (p) => <SparkIcon {...p} /> },
];

const FILE_ICON_MAP = new Map(PROJECT_FILE_ICONS.map((entry) => [entry.id, entry]));

export function isProjectFileIcon(icon: string): boolean {
  return FILE_ICON_MAP.has(icon);
}

/** Renders a stored chat icon: a project-file SVG id or a plain emoji. */
export function renderThreadIcon(
  icon: string | null | undefined,
  props: IconProps = {},
): React.ReactNode {
  if (!icon) return null;
  const fileIcon = FILE_ICON_MAP.get(icon);
  if (fileIcon) {
    return (
      <span className={`thread-icon thread-icon-svg${props.className ? ` ${props.className}` : ''}`}>
        {fileIcon.render({ size: props.size ?? 15 })}
      </span>
    );
  }
  return (
    <span
      className={`thread-icon thread-icon-emoji${props.className ? ` ${props.className}` : ''}`}
      style={{ fontSize: props.size ?? 14 }}
      aria-hidden
    >
      {icon}
    </span>
  );
}

interface Props {
  /** The chat's current icon, if any. */
  icon?: string | null;
  /** Persist the picked icon, or null to remove it. */
  onSelect: (icon: string | null) => void;
  onClose: () => void;
  /** Optional chat title for the dialog label. */
  title?: string;
}

/** Portaled popover/dialog for picking a thread icon from emoji or project-file SVGs. */
export function ThreadIconPicker({ icon, onSelect, onClose, title }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = (value: string | null) => {
    onSelect(value);
    onClose();
  };

  return createPortal(
    <div
      className="icon-picker-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="icon-picker"
        role="dialog"
        aria-modal="true"
        aria-label={title ? `Choose chat icon for ${title}` : 'Choose chat icon'}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="icon-picker-head">
          <span className="icon-picker-title">Chat icon</span>
          <button
            type="button"
            className="iconbtn icon-picker-close"
            aria-label="Close icon picker"
            onClick={onClose}
          >
            <CloseIcon size={15} />
          </button>
        </header>
        <div className="icon-picker-body">
          <p className="icon-picker-label">Emoji</p>
          <div className="icon-picker-grid" role="group" aria-label="Emoji icons">
            {THREAD_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className={`icon-picker-opt${icon === emoji ? ' is-selected' : ''}`}
                aria-label={`Use ${emoji} icon`}
                aria-pressed={icon === emoji}
                onClick={() => pick(emoji)}
              >
                <span className="icon-picker-emoji">{emoji}</span>
              </button>
            ))}
          </div>
          <p className="icon-picker-label">Project file</p>
          <div className="icon-picker-grid" role="group" aria-label="Project file icons">
            {PROJECT_FILE_ICONS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`icon-picker-opt icon-picker-svg${icon === entry.id ? ' is-selected' : ''}`}
                aria-label={`Use ${entry.label} icon`}
                aria-pressed={icon === entry.id}
                title={entry.label}
                onClick={() => pick(entry.id)}
              >
                {entry.render({ size: 17 })}
              </button>
            ))}
          </div>
        </div>
        <footer className="icon-picker-foot">
          <button
            type="button"
            className="btn-sm btn-ghost icon-picker-none"
            aria-label="Remove icon"
            disabled={!icon}
            onClick={() => pick(null)}
          >
            <FileIcon size={13} />
            No icon
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
