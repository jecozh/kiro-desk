import type { ExternalOrigin, ExternalSessionSummary } from '@kiro-desk/shared';
import { ChatBubbleIcon, CodeIcon, EllipsisIcon, LockIcon, TerminalIcon } from '../common/icons.js';

export const ORIGIN_LABEL: Record<ExternalOrigin, string> = {
  ide: 'IDE',
  terminal: 'Terminal',
  desk: 'Kiro Desk',
  other: 'Other',
};

export const ORIGIN_ORDER: readonly ExternalOrigin[] = ['ide', 'terminal', 'desk', 'other'];

function OriginIcon({ origin, size }: { origin: ExternalOrigin; size: number }) {
  if (origin === 'ide') return <CodeIcon size={size} />;
  if (origin === 'terminal') return <TerminalIcon size={size} />;
  if (origin === 'desk') return <ChatBubbleIcon size={size} />;
  return <EllipsisIcon size={size} />;
}

/** The program that made a session: an icon and a word, so it never rests on colour alone. */
export function OriginPill({ origin }: { origin: ExternalOrigin }) {
  return (
    <span className="ext-pill" data-origin={origin}>
      <OriginIcon origin={origin} size={12} />
      {ORIGIN_LABEL[origin]}
    </span>
  );
}

/** The last two folders of a path: enough to tell projects apart in a row. */
export function cwdTail(cwd: string): string {
  const parts = cwd.split('/').filter(Boolean);
  return parts.length === 0 ? 'No folder' : parts.slice(-2).join('/');
}

/** Who holds a session open, as the list and the viewer both say it. */
export function leaseNote(lease: NonNullable<ExternalSessionSummary['lease']>): string {
  return `Open in ${lease.clientName || 'another program'} (pid ${lease.pid})`;
}

/** The lease note of a row. Its text is the same whole sentence as `leaseNote`; the parts let a
 *  phone drop the pid, which the tooltip still gives. */
export function LeaseNote({ lease }: { lease: NonNullable<ExternalSessionSummary['lease']> }) {
  return (
    <span className="ext-note is-live" title={leaseNote(lease)}>
      Open in {lease.clientName || 'another program'}
      <span className="ext-note-pid"> (pid {lease.pid})</span>
    </span>
  );
}

/** The outside-the-root note of a row. On a phone, beside a lease note, only the icon is shown;
 *  the words stay in the page for a screen reader. */
export function OutsideNote() {
  return (
    <span className="ext-note ext-outside" title="Its folder is outside the file root, so Kiro Desk cannot open it">
      <span className="ext-outside-text">outside file root</span>
      <LockIcon size={14} className="ext-outside-icon" />
    </span>
  );
}
