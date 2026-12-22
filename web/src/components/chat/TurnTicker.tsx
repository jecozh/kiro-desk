import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../state/store.js';
import { tickerLine } from '../../util/turnTicker.js';
import { RunningDotIcon } from '../common/icons.js';

interface Layer {
  text: string | null;
  key: number;
}

/** One mono activity line in a fixed slot between the transcript and the composer. */
export function TurnTicker() {
  const turnStatus = useStore((s) => s.observability.turnStatus);
  const compacting = useStore((s) => s.observability.compacting);
  const waitingChoice = useStore((s) => !!s.observability.waitingChoice);
  const waitingPermission = useStore((s) => !!s.observability.waitingPermission);
  const streamingText = useStore((s) => s.streamingText);
  const streamingThought = useStore((s) => s.streamingThought);
  const items = useStore((s) => s.items);
  const pending = useStore((s) => s.pending);
  const subagents = useStore((s) => s.subagents);

  const line = useMemo(
    () =>
      tickerLine({
        turnStatus,
        compacting,
        waitingChoice,
        waitingPermission,
        streamingText,
        streamingThought,
        items,
        pending,
        subagents,
      }),
    [
      turnStatus,
      compacting,
      waitingChoice,
      waitingPermission,
      streamingText,
      streamingThought,
      items,
      pending,
      subagents,
    ],
  );

  const [shown, setShown] = useState<Layer>(() => ({ text: line, key: 0 }));
  const [leaving, setLeaving] = useState<{ text: string; key: number } | null>(null);

  useEffect(() => {
    if (line === shown.text) return;
    if (shown.text && line) setLeaving({ text: shown.text, key: shown.key });
    else setLeaving(null);
    setShown({ text: line, key: shown.key + 1 });
  }, [line, shown]);

  return (
    <div
      className="turn-ticker"
      data-state={shown.text ? 'live' : 'idle'}
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="turn-ticker-line">
        {leaving && (
          <span
            key={`leave-${leaving.key}`}
            className="turn-ticker-text is-leaving"
            aria-hidden
            onAnimationEnd={() => setLeaving(null)}
          >
            {leaving.text}
          </span>
        )}
        {shown.text && (
          <span key={`show-${shown.key}`} className="turn-ticker-text is-current">
            <RunningDotIcon size={8} className="turn-ticker-dot" />
            <span className="turn-ticker-value">{shown.text}</span>
          </span>
        )}
      </div>
    </div>
  );
}
