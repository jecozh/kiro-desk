import { useState } from 'react';
import type { PendingPermission, PermissionOption } from '@kiro-desk/shared';
import { useStore } from '../../state/store.js';
import { sessionController } from '../../state/sessionController.js';
import { WarningIcon } from '../common/icons.js';

function optionLabel(opt: PermissionOption): string {
  if (opt.name?.trim()) return opt.name.trim();
  switch (opt.kind) {
    case 'allow_once':
      return 'Allow once';
    case 'allow_always':
      return 'Allow always';
    case 'reject_once':
      return 'Reject once';
    case 'reject_always':
      return 'Reject always';
    default:
      return opt.kind;
  }
}

function isAllowOption(opt: PermissionOption): boolean {
  return opt.kind.startsWith('allow');
}

function isRejectOption(opt: PermissionOption): boolean {
  return opt.kind.startsWith('reject');
}

/**
 * Approval prompt above the composer when kiro asks permission to run a tool
 * under `ask_shell` or `ask_all` mode.
 */
export function PermissionPanel() {
  const waiting = useStore((s) => s.observability.waitingPermission);
  return waiting ? <PermissionPrompt key={waiting.requestId} permission={waiting} /> : null;
}

function PermissionPrompt({ permission }: { permission: PendingPermission }) {
  const [busy, setBusy] = useState(false);
  const hasReject = permission.options.some(isRejectOption);

  const decide = (optionId?: string, cancelled?: boolean) => {
    if (busy) return;
    if (sessionController.answerPermission(permission.requestId, optionId, cancelled)) {
      setBusy(true);
    }
  };

  return (
    <div className="permission-panel" role="group" aria-label="Permission request">
      <div className="permission-panel-head">
        <WarningIcon size={16} className="permission-panel-icon" />
        <div className="permission-panel-text">
          <div className="permission-panel-title-row">
            <span className="permission-panel-title">{permission.title}</span>
            {permission.kind && <span className="permission-panel-kind">{permission.kind}</span>}
          </div>
          <span className="permission-panel-sub">Approve this tool call to continue.</span>
        </div>
      </div>
      <div className="permission-panel-actions">
        {permission.options.map((opt) => (
          <button
            key={opt.optionId}
            type="button"
            className={`btn-sm ${isAllowOption(opt) ? 'btn-primary' : 'btn-secondary'}`}
            disabled={busy}
            onClick={() => decide(opt.optionId)}
          >
            {optionLabel(opt)}
          </button>
        ))}
        {!hasReject && (
          <button
            type="button"
            className="btn-sm btn-ghost"
            disabled={busy}
            onClick={() => decide(undefined, true)}
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
