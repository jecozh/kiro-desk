import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from './icons.js';
import { useModalFocus } from './useModalFocus.js';

interface Props {
  open: boolean;
  onClose: () => void;
}

interface ShortcutEntry {
  keys: string[];
  label: string;
}

const GLOBAL_SHORTCUTS: ShortcutEntry[] = [
  { keys: ['⌘ / Ctrl', 'K'], label: 'Search sessions and messages' },
  { keys: ['⌘ / Ctrl', 'Shift', 'O'], label: 'New chat' },
  { keys: ['⌘ / Ctrl', 'B'], label: 'Toggle sidebar' },
  { keys: ['⌘ / Ctrl', 'Shift', 'F'], label: 'Toggle workspace panel' },
  { keys: ['⌘ / Ctrl', '\\'], label: 'Toggle split view' },
  { keys: ['Ctrl', '`'], label: 'Toggle terminal' },
  { keys: ['?'], label: 'Show keyboard shortcuts' },
];

const COMPOSER_SHORTCUTS: ShortcutEntry[] = [
  { keys: ['Enter'], label: 'Send message' },
  { keys: ['Shift', 'Enter'], label: 'New line' },
  { keys: ['⌘ / Ctrl', 'Enter'], label: 'Queue follow-up while running' },
  { keys: ['↑', '↓'], label: 'Recall prompt history' },
  { keys: ['/'], label: 'Commands and skills' },
  { keys: ['@'], label: 'Mention workspace file' },
];

function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef);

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

  return createPortal(
    <div
      className="confirm-backdrop shortcuts-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="confirm-modal shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
      >
        <header className="shortcuts-head">
          <h2 className="shortcuts-title">Keyboard shortcuts</h2>
          <button
            type="button"
            className="iconbtn shortcuts-close"
            aria-label="Close keyboard shortcuts"
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </header>
        <div className="shortcuts-body fade-scroll">
          <section className="shortcuts-group" aria-label="Global shortcuts">
            <h3 className="shortcuts-group-title">Global</h3>
            <ul className="shortcuts-list">
              {GLOBAL_SHORTCUTS.map((item) => (
                <li key={item.label} className="shortcuts-row">
                  <span className="shortcuts-label">{item.label}</span>
                  <span className="shortcuts-keys">
                    {item.keys.map((k, idx) => (
                      <kbd key={`${item.label}-${idx}`} className="shortcuts-kbd">
                        {k}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="shortcuts-group" aria-label="Composer shortcuts">
            <h3 className="shortcuts-group-title">Composer</h3>
            <ul className="shortcuts-list">
              {COMPOSER_SHORTCUTS.map((item) => (
                <li key={item.label} className="shortcuts-row">
                  <span className="shortcuts-label">{item.label}</span>
                  <span className="shortcuts-keys">
                    {item.keys.map((k, idx) => (
                      <kbd key={`${item.label}-${idx}`} className="shortcuts-kbd">
                        {k}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Portaled keyboard shortcut reference dialog opened via `?`. */
export function ShortcutsModal({ open, onClose }: Props) {
  return open ? <ShortcutsDialog onClose={onClose} /> : null;
}
