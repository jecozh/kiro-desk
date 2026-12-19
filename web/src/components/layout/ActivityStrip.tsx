import { Link } from 'react-router';
import type { ChatSummary } from '@kiro-desk/shared';
import { ACTIVITY_PAGE } from '../../util/route.js';

interface Props {
  sessions: ChatSummary[];
  onOpen?: () => void;
}

/**
 * Compact live status bar in the sidebar, shown only while at least one
 * session is running or waiting on user input.
 */
export function ActivityStrip({ sessions, onOpen }: Props) {
  let waiting = 0;
  let running = 0;
  for (const s of sessions) {
    if (s.waitingFor === 'choice' || s.waitingFor === 'permission') waiting++;
    else if (s.running) running++;
  }
  if (waiting === 0 && running === 0) return null;

  const parts: string[] = [];
  if (waiting > 0) parts.push(`${waiting} waiting`);
  if (running > 0) parts.push(`${running} running`);

  return (
    <Link
      className="activity-strip"
      to={ACTIVITY_PAGE}
      onClick={onOpen}
      aria-label={`Activity: ${parts.join(', ')}`}
    >
      <span className={`activity-strip-dot${waiting > 0 ? ' is-waiting' : ''}`} aria-hidden />
      <span className="activity-strip-text">{parts.join(' · ')}</span>
    </Link>
  );
}
