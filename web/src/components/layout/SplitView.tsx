import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../state/store.js';
import { resolveSplitSecondary } from '../../state/splitView.js';
import { sessionController } from '../../state/sessionController.js';
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  loadSplitRatio,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  saveSplitRatio,
} from '../../state/panelSizes.js';
import { ChatPane } from './ChatPane.js';
import { SplitChatPane } from './SplitChatPane.js';
import { ResizeHandle } from '../common/ResizeHandle.js';

interface Props {
  isDraft: boolean;
  navOpen: boolean;
  onToggleNav: () => void;
  /** Width the open sidebar takes from the layout, so the divider converts px to ratio. */
  sidebarWidth: number;
  supported: boolean;
}

const fallbackWidth = (): number =>
  typeof window === 'undefined' ? 0 : window.innerWidth;

/**
 * One code path for the single chat and the desktop split: the primary ChatPane stays the
 * live interactive session, and when the split is open a read-only SplitChatPane renders
 * beside it with a ResizeHandle between. The ratio is persisted per browser.
 */
export function SplitView({ isDraft, navOpen, onToggleNav, sidebarWidth, supported }: Props) {
  const chats = useStore((s) => s.chats);
  const activeId = useStore((s) => s.activeId);
  const splitOpen = useStore((s) => s.splitOpen);
  const splitChatId = useStore((s) => s.splitChatId);
  const splitFocused = useStore((s) => s.splitFocused);
  const closeSplit = useStore((s) => s.closeSplit);
  const focusSplitPane = useStore((s) => s.focusSplitPane);

  const [ratio, setRatio] = useState<number>(() => loadSplitRatio());
  const [viewportWidth, setViewportWidth] = useState<number>(fallbackWidth);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setViewportWidth(fallbackWidth());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const secondaryId = resolveSplitSecondary(chats, activeId, {
    open: splitOpen,
    chatId: splitChatId,
  });
  const showSplit = supported && secondaryId !== null;
  const available = Math.max(
    1,
    Math.round(containerRef.current?.getBoundingClientRect().width || 0) ||
      Math.max(1, viewportWidth - sidebarWidth),
  );
  const toPx = (value: number) => Math.round(value * available);

  const handleResize = useCallback(
    (next: number) => {
      setRatio(clampSplitRatio(next / available));
    },
    [available],
  );

  const handleCommit = useCallback(
    (finalValue: number) => {
      const clamped = clampSplitRatio(finalValue / available);
      setRatio(clamped);
      saveSplitRatio(clamped);
    },
    [available],
  );

  const handleReset = useCallback(() => {
    setRatio(DEFAULT_SPLIT_RATIO);
    saveSplitRatio(DEFAULT_SPLIT_RATIO);
  }, []);

  if (!showSplit || secondaryId === null) {
    return <ChatPane isDraft={isDraft} navOpen={navOpen} onToggleNav={onToggleNav} />;
  }

  return (
    <div className="split-view" ref={containerRef}>
      <div className="split-pane" style={{ flexGrow: ratio }}>
        <ChatPane isDraft={isDraft} navOpen={navOpen} onToggleNav={onToggleNav} />
      </div>
      <ResizeHandle
        side="right"
        label="Resize split view"
        value={toPx(ratio)}
        min={toPx(MIN_SPLIT_RATIO)}
        max={toPx(MAX_SPLIT_RATIO)}
        defaultValue={toPx(DEFAULT_SPLIT_RATIO)}
        onChange={handleResize}
        onCommit={handleCommit}
        onReset={handleReset}
      />
      <div className="split-pane" style={{ flexGrow: 1 - ratio }}>
        <SplitChatPane
          key={secondaryId}
          chatId={secondaryId}
          focused={splitFocused === 'secondary'}
          onFocusPane={() => focusSplitPane('secondary')}
          onReplaceWithNew={() => {
            closeSplit();
            sessionController.startDraft();
          }}
          onRemoveFromSplit={() => closeSplit()}
        />
      </div>
    </div>
  );
}
