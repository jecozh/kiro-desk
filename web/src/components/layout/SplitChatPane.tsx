import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatDetail } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { useStore } from '../../state/store.js';
import { groupToolCalls } from '../../util/toolGroups.js';
import { ReadOnlyTranscriptProvider } from '../chat/readOnlyTranscript.js';
import { TranscriptEntries } from '../chat/TranscriptEntries.js';
import { PopoverMenu } from '../common/PopoverMenu.js';
import { MoreIcon, Spinner } from '../common/icons.js';
import { WorkspaceRail } from './WorkspaceRail.js';

interface Props {
  chatId: string;
  focused: boolean;
  onFocusPane: () => void;
  onReplaceWithNew: () => void;
  onRemoveFromSplit: () => void;
}

const noop = () => {};

/**
 * The second pane of the desktop split. Kiro Desk's store and session controller drive one
 * live session at a time (one socket, one transcript, one pending queue), so this pane shows
 * a read-only snapshot and its composer is disabled with the reason stated.
 */
export function SplitChatPane({
  chatId,
  focused,
  onFocusPane,
  onReplaceWithNew,
  onRemoveFromSplit,
}: Props) {
  const summary = useStore((s) => s.chats.find((c) => c.chatId === chatId));
  const running = useStore((s) => Boolean(s.chatStatus[chatId]?.running));
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevRunning = useRef(running);
  const prevFocused = useRef(focused);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .getChat(chatId)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : 'Could not load this chat.');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [chatId, nonce]);

  // Refresh the snapshot when its turn finishes or when the pane gains focus.
  useEffect(() => {
    const was = prevRunning.current;
    prevRunning.current = running;
    if (was && !running) setNonce((n) => n + 1);
  }, [running]);

  useEffect(() => {
    const was = prevFocused.current;
    prevFocused.current = focused;
    if (focused && !was) setNonce((n) => n + 1);
  }, [focused]);

  useEffect(() => {
    const el = scrollRef.current;
    if (detail && el) el.scrollTop = el.scrollHeight;
  }, [detail]);

  const entries = useMemo(() => groupToolCalls(detail?.transcript ?? []), [detail]);
  const title = detail?.summary.title ?? summary?.title ?? 'Session';

  return (
    <main
      className={`chatpane chatpane-split chatpane-secondary${focused ? ' is-focused-pane' : ''}`}
      data-pane="secondary"
      data-focused={focused ? 'true' : 'false'}
      aria-label={`Read-only pane: ${title}`}
      onPointerDownCapture={onFocusPane}
      onFocusCapture={onFocusPane}
    >
      <div className="chat-col">
        <header className="chat-head">
          <span className="chat-title" title={title}>
            {title}
          </span>
          <span className="pane-readonly-pill" title="Read-only in split view">
            Read-only
          </span>
          <WorkspaceRail isDraft={false} chatId={chatId} detail={detail} />
          <button
            type="button"
            className="chat-head-btn pane-menu-btn"
            aria-label="Pane actions"
            title="Pane actions"
            aria-haspopup="menu"
            aria-expanded={menuAnchor !== null}
            onClick={(e) => {
              const anchor = e.currentTarget;
              setMenuAnchor((prev) => (prev ? null : anchor));
            }}
          >
            <MoreIcon size={18} />
          </button>
          {menuAnchor && (
            <PopoverMenu anchor={menuAnchor} onClose={() => setMenuAnchor(null)}>
              <button
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setMenuAnchor(null);
                  onReplaceWithNew();
                }}
              >
                Replace with new chat
              </button>
              <button
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setMenuAnchor(null);
                  onRemoveFromSplit();
                }}
              >
                Remove from split
              </button>
            </PopoverMenu>
          )}
        </header>

        <div className="chat-body">
          {!detail && loading && (
            <div className="chat-blank" role="status">
              <Spinner size={40} className="chat-spinner" />
              <span className="sr-only">Loading chat…</span>
            </div>
          )}
          {!detail && !loading && error && (
            <div className="chat-blank" role="alert">
              <p className="chat-blank-title">Couldn't open this chat</p>
              <p className="chat-blank-sub">{error}</p>
              <button type="button" className="btn-secondary" onClick={() => setNonce((n) => n + 1)}>
                Retry
              </button>
            </div>
          )}
          {detail && (
            <div className="transcript-wrap">
              <div className="transcript" ref={scrollRef}>
                {detail.transcript.length === 0 && (
                  <div className="transcript-empty">
                    <p className="empty-title">Nothing here yet</p>
                    <p className="empty-sub">This chat has no messages.</p>
                  </div>
                )}
                <ReadOnlyTranscriptProvider value>
                  <TranscriptEntries
                    entries={entries}
                    lastActive={false}
                    chatId={null}
                    onOpenFile={noop}
                    readOnly
                  />
                </ReadOnlyTranscriptProvider>
              </div>
            </div>
          )}
        </div>

        <div className="composer-wrap">
          <div className="composer composer-readonly">
            <div className="composer-box composer-box-readonly" aria-disabled="true">
              <textarea
                className="composer-input"
                disabled
                placeholder="Read-only split pane"
                aria-label="Read-only composer"
                rows={1}
                value=""
                readOnly
              />
              <p className="composer-readonly-note">
                Kiro Desk drives one live session at a time, so this pane is a read-only
                snapshot. Use “Remove from split” to continue this chat.
              </p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
