import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ProjectSummary } from '@kiro-desk/shared';
import { sessionController } from '../../state/sessionController.js';
import { isDesktop, pickDirectory } from '../../util/desktop.js';
import { useModalFocus } from '../common/useModalFocus.js';
import { DirectoryPicker } from './DirectoryPicker.js';

interface Props {
  /** Called with the saved project, just before the sheet closes. */
  onAdded: (project: ProjectSummary) => void;
  onClose: () => void;
}

/** The last path segment, which names a project until the user types something else. */
export function folderName(dir: string): string {
  const parts = dir.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/**
 * Remember a folder as a project. Browses like ChangeFolderSheet, and the name starts as the
 * folder's own, following it until the user edits the field.
 */
export function ProjectSheet({ onAdded, onClose }: Props) {
  const [cwd, setCwd] = useState('');
  const [pickerSeed, setPickerSeed] = useState({ path: '', key: 0 });
  /** Null until the user types: the name then follows the folder. */
  const [typedName, setTypedName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useModalFocus(panelRef);
  /** A drag out of an input raises a click on the backdrop; the press must have started there too. */
  const pressedBackdrop = useRef(false);

  const desktop = isDesktop();
  const name = typedName ?? folderName(cwd);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const browse = async () => {
    if (saving) return;
    try {
      const picked = await pickDirectory();
      const target = picked?.trim();
      if (!target) return;
      setCwd(target);
      setPickerSeed((prev) => ({ path: target, key: prev.key + 1 }));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const submit = async () => {
    const target = cwd.trim();
    if (!target || saving) return;
    setSaving(true);
    setError(null);
    try {
      const project = await sessionController.addProject(target, name.trim() || undefined);
      onAdded(project);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  // Portaled: the sidebar is transformed while it slides on mobile, which would make this
  // fixed backdrop cover the sidebar instead of the viewport.
  return createPortal(
    <div
      className="sheet-backdrop"
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedBackdrop.current) onClose();
        pressedBackdrop.current = false;
      }}
    >
      <div ref={panelRef} className="sheet" role="dialog" aria-modal="true" aria-labelledby="project-sheet-title">
        <div className="sheet-head">
          <h2 className="sheet-title" id="project-sheet-title">
            Add project
          </h2>
          {desktop && (
            <button
              type="button"
              className="btn-secondary sheet-browse-btn"
              onClick={() => void browse()}
              disabled={saving}
            >
              Browse…
            </button>
          )}
        </div>

        <DirectoryPicker
          key={pickerSeed.key}
          initialPath={pickerSeed.path}
          onChange={setCwd}
          onSubmit={submit}
        />

        <label className="sheet-field" htmlFor={nameId}>
          <span className="sheet-label">Name</span>
          <input
            id={nameId}
            className="settings-input"
            value={name}
            placeholder="Project name"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setTypedName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
            }}
          />
        </label>

        {error && (
          <div className="sheet-error" role="alert">
            {error}
          </div>
        )}

        <div className="sheet-actions">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => void submit()} disabled={saving || !cwd.trim()}>
            {saving ? 'Adding…' : 'Add project'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
