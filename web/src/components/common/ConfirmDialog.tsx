import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocus } from './useModalFocus.js';

interface Props {
  title: string;
  message?: string;
  confirmLabel?: string;
  /** Style the confirm button as destructive. */
  danger?: boolean;
  /** The request the confirm button started is running: both buttons are held and Escape waits. */
  pending?: boolean;
  /** What the confirm button says while `pending`. */
  pendingLabel?: string;
  /** Why the confirmed action failed. Passing a string, even an empty one, reserves two lines
   *  for it, so the message appearing moves nothing. */
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A small centered confirmation modal. Escape or backdrop click cancels. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  pending = false,
  pendingLabel,
  error,
  onConfirm,
  onCancel,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);

  // Rendered at the top of the document: it can be opened from the session panel, which is
  // transformed while it slides, and that would scope fixed positioning to the panel.
  return createPortal(
    <div
      className="confirm-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !pending) onCancel();
      }}
    >
      <div ref={panelRef} className="confirm-modal" role="dialog" aria-modal="true" aria-label={title}>
        <h3 className="confirm-title">{title}</h3>
        {message && <p className="confirm-message">{message}</p>}
        {error !== undefined && (
          <p className="confirm-error" role="alert">
            {error}
          </p>
        )}
        <div className={`confirm-actions${error !== undefined ? ' has-status' : ''}`}>
          <button className="btn-secondary" onClick={onCancel} disabled={pending}>
            Cancel
          </button>
          <button
            className={danger ? 'btn-danger' : 'btn-primary'}
            onClick={pending ? undefined : onConfirm}
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
            autoFocus
          >
            {pending && pendingLabel ? pendingLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
