import type { ChatStatus } from '../../state/store.js';
import { KeyIcon, QuestionIcon, RunningDotIcon, StopIcon } from './icons.js';

/** The accessible label and visual kind for a live chat status, or null when idle. */
export function chatStatusLabel(status: ChatStatus): string | null {
  if (status.waitingFor === 'choice') return 'waiting for your answer';
  if (status.waitingFor === 'permission') return 'waiting for permission';
  if (status.running) return 'running';
  if (status.stopped) return 'stopped';
  return null;
}

/** A fixed-width status glyph for chat rows: running, waiting (choice/permission) or stopped. */
export function ChatStatusGlyph({ status }: { status: ChatStatus }) {
  const label = chatStatusLabel(status);
  if (!label) return null;
  const kind =
    status.waitingFor === 'choice'
      ? 'waiting-choice'
      : status.waitingFor === 'permission'
        ? 'waiting-permission'
        : status.running
          ? 'running'
          : 'stopped';
  return (
    <span
      className={`chat-status is-${kind}`}
      role="img"
      aria-label={label}
      title={label}
    >
      {kind === 'waiting-choice' ? (
        <QuestionIcon size={14} />
      ) : kind === 'waiting-permission' ? (
        <KeyIcon size={14} />
      ) : kind === 'running' ? (
        <RunningDotIcon size={14} />
      ) : (
        <StopIcon size={12} />
      )}
    </span>
  );
}
