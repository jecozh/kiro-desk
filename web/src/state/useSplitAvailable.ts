import { useEffect, useState } from 'react';
import { isSplitAvailable, SPLIT_MEDIA_QUERY } from './splitView.js';

/** Tracks the desktop split-view breakpoint, re-rendering when it flips. */
export function useSplitAvailable(): boolean {
  const [available, setAvailable] = useState<boolean>(() => isSplitAvailable());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onChange = () => setAvailable(isSplitAvailable());
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia(SPLIT_MEDIA_QUERY) : null;
    mq?.addEventListener?.('change', onChange);
    window.addEventListener('resize', onChange);
    onChange();
    return () => {
      mq?.removeEventListener?.('change', onChange);
      window.removeEventListener('resize', onChange);
    };
  }, []);

  return available;
}
