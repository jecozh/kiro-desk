import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { MessageAttachment, TranscriptItem, TranscriptMessage } from '@kiro-desk/shared';
import { useStore } from '../../state/store.js';
import { promptsAccepted, sessionController } from '../../state/sessionController.js';
import { api } from '../../api/rest.js';
import { formatSize } from '../../util/formatSize.js';
import { formatCredits } from '../../util/credits.js';
import { formatElapsed } from '../../util/duration.js';
import { lazyImageProps } from '../../util/lazyImage.js';
import { classifyTurnFailure } from '../../util/turnFailure.js';
import { lastEntryJoinsStreamingThought, type GroupedEntry, type RunMember } from '../../util/toolGroups.js';
import { downloadMarkdown, slugifyFilename } from '../../util/exportMarkdown.js';
import {
  BranchIcon,
  CheckIcon,
  ChevronIcon,
  CompressIcon,
  CopyIcon,
  DownloadIcon,
  FileIcon,
  InterruptedIcon,
  PencilIcon,
  RefreshIcon,
  UndoIcon,
  WarningIcon,
} from '../common/icons.js';
import { ConfirmDialog } from '../common/ConfirmDialog.js';
import { Collapse } from './Collapse.js';
import { MarkdownRenderer } from './MarkdownRenderer.js';
import { SubagentToolCall } from './SubagentToolCall.js';
import { ToolCallCard, ToolCallGroupCard, ThoughtLineCard, type RunRowInput } from './ToolCallCard.js';

/* The messages, grouped tool calls and thinking of one conversation, shared by the chat
   and by a subagent's row. Memoized so that a streamed chunk of the reply, which changes
   only the text below these entries, does not re-render all of them. */
export const TranscriptEntries = memo(function TranscriptEntries({
  entries,
  lastActive,
  streamingThought = '',
  arrivedLive = () => false,
  chatId,
  onOpenFile,
  readOnly = false,
}: {
  entries: GroupedEntry[];
  /** The conversation is still running, so its last line shimmers. */
  lastActive: boolean;
  streamingThought?: string;
  arrivedLive?: (toolId: string) => boolean;
  chatId: string | null;
  onOpenFile: (path: string) => void;
  /** A subagent's conversation: nothing in it can be retried. */
  readOnly?: boolean;
}) {
  const rowsByRun = useMemo(() => {
    const map = new Map<GroupedEntry, RunRowInput[]>();
    for (const entry of entries) {
      if (entry.type === 'run') map.set(entry, entry.members.map(runRowOf));
    }
    return map;
  }, [entries]);

  const { assistantOwnerIds, lastAssistantIdx, showModelBadge } = useMemo(() => {
    const ownerIds = new Map<number, string>();
    const assistantRows: { idx: number; modelId?: string }[] = [];
    const distinctModels = new Set<string>();
    let currentOwnerId: string | undefined;
    let lastAssistant = -1;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      if (entry.type !== 'other' || entry.item.type !== 'message') continue;
      const msg = entry.item.message;
      if (msg.role === 'user' && !msg.steer) {
        currentOwnerId = msg.messageId;
      } else if (msg.role === 'assistant') {
        if (currentOwnerId) ownerIds.set(i, currentOwnerId);
        lastAssistant = i;
        assistantRows.push({ idx: i, modelId: msg.modelId });
        if (msg.modelId) distinctModels.add(msg.modelId);
      }
    }
    const show = new Set<number>();
    const multiModel = distinctModels.size > 1;
    let prevModelId: string | undefined;
    for (const { idx, modelId } of assistantRows) {
      if (modelId && (multiModel || (prevModelId !== undefined && prevModelId !== modelId))) {
        show.add(idx);
      }
      if (modelId) prevModelId = modelId;
    }
    return { assistantOwnerIds: ownerIds, lastAssistantIdx: lastAssistant, showModelBadge: show };
  }, [entries]);

  return (
    <>
      {entries.map((entry, i) => {
        const isLast = i === entries.length - 1;
        const active = isLast && lastActive;
        const joiningThought =
          isLast && streamingThought && lastEntryJoinsStreamingThought(entry)
            ? streamingThought
            : undefined;

        if (entry.type === 'run') {
          // Keyed by the first member, so a row joining the run keeps it mounted.
          const first = entry.members[0]!;
          const key = first.type === 'tool' ? first.tool.id : first.item.message.id;
          const arriving = entry.members.some(
            (m) => m.type === 'tool' && arrivedLive(m.tool.id),
          );
          return (
            <ToolCallGroupCard
              key={key}
              rows={rowsByRun.get(entry)!}
              liveThought={joiningThought}
              arriving={arriving}
              active={active}
            />
          );
        }
        if (entry.type === 'tool') {
          if (joiningThought !== undefined) {
            return (
              <ToolCallGroupCard
                key={entry.tool.id}
                rows={[runRowOf(entry)]}
                liveThought={joiningThought}
                arriving={arrivedLive(entry.tool.id)}
                active={active}
              />
            );
          }
          return (
            <ToolCallCard
              key={entry.tool.id}
              tool={entry.tool}
              arriving={arrivedLive(entry.tool.id)}
              active={active}
            />
          );
        }
        if (entry.type === 'subagents') {
          // Keyed by the first call, so a call joining the fold keeps it mounted.
          return <SubagentToolCall key={entry.tools[0]!.id} tools={entry.tools} />;
        }
        if (entry.type === 'thought') {
          if (joiningThought !== undefined) {
            return (
              <ToolCallGroupCard
                key={entry.item.message.id}
                rows={[runRowOf(entry)]}
                liveThought={joiningThought}
              />
            );
          }
          return <ThoughtLineCard key={entry.item.message.id} text={entry.text} live={active} />;
        }
        const item = entry.item;
        return item.type === 'message' ? (
          item.message.role === 'thinking' ? (
            <ThoughtLineCard key={item.message.id} text={item.message.text} live={isLast && lastActive} />
          ) : item.message.role === 'assistant' ? (
            <AssistantMessage
              key={item.message.id}
              message={item.message}
              chatId={chatId}
              branchMessageId={assistantOwnerIds.get(i)}
              isLatest={i === lastAssistantIdx}
              showModel={showModelBadge.has(i)}
              readOnly={readOnly}
            />
          ) : (
            <UserMessage
              key={item.message.id}
              message={item.message}
              chatId={chatId}
              onOpenFile={onOpenFile}
              readOnly={readOnly}
            />
          )
        ) : item.type === 'tool_call' ? (
          <ToolCallCard key={item.tool.id} tool={item.tool} arriving={arrivedLive(item.tool.id)} />
        ) : item.type === 'turn_error' ? (
          <TurnEndCard
            key={item.id}
            id={item.id}
            message={item.message}
            readOnly={readOnly}
            shake={arrivedLive(item.id)}
          />
        ) : item.type === 'turn_interrupted' ? (
          <TurnEndCard key={item.id} id={item.id} readOnly={readOnly} />
        ) : item.type === 'turn_stats' ? (
          <TurnStatsLine key={item.id} elapsedMs={item.elapsedMs} credits={item.credits} />
        ) : (
          <CompactionBlock key={item.id} summary={item.summary} />
        );
      })}
    </>
  );
});

function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };

  return { copied, copy };
}

function AssistantMessage({
  message,
  chatId,
  branchMessageId,
  isLatest,
  showModel,
  readOnly,
}: {
  message: TranscriptMessage;
  chatId: string | null;
  branchMessageId?: string;
  isLatest: boolean;
  showModel: boolean;
  readOnly: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const { copied, copy } = useCopyFeedback();
  const idle = useStore((s) => promptsAccepted(s) && s.pending.length === 0);
  const chatTitle = useStore((s) => (chatId ? s.chats.find((c) => c.chatId === chatId)?.title : undefined));
  const models = useStore((s) => s.models);
  const currentModelId = useStore((s) => (chatId && s.activeId === chatId ? s.currentModelId : undefined));

  const canCopy = message.text.length > 0;
  const canBranch = !readOnly && Boolean(chatId && branchMessageId);
  const shouldShowModel =
    Boolean(message.modelId) &&
    (showModel || Boolean(currentModelId && currentModelId !== message.modelId));
  const modelLabel = shouldShowModel
    ? (models.find((m) => m.modelId === message.modelId)?.modelName ?? message.modelId)
    : undefined;

  const branch = async () => {
    if (!branchMessageId || busy) return;
    setBusy(true);
    await sessionController.branchFrom(branchMessageId);
    setBusy(false);
  };

  return (
    <div className={`msg msg-assistant${isLatest ? ' is-latest' : ''}`}>
      <MarkdownRenderer text={message.text} />
      {(canCopy || canBranch || modelLabel) && (
        <div className="msg-assistant-actions">
          {canCopy && (
            <button
              type="button"
              className={`msg-action${copied ? ' is-copied' : ''}`}
              aria-label="Copy message"
              title={copied ? 'Copied' : 'Copy message'}
              onClick={() => copy(message.text)}
            >
              {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            </button>
          )}
          {canBranch && (
            <button
              type="button"
              className="msg-action"
              aria-label="Branch in new chat"
              title="Branch in new chat from this turn"
              disabled={!idle || busy}
              onClick={() => void branch()}
            >
              <BranchIcon size={14} />
            </button>
          )}
          {canCopy && (
            <button
              type="button"
              className="msg-action"
              aria-label="Export message as Markdown"
              title="Download as Markdown"
              onClick={() =>
                downloadMarkdown(
                  slugifyFilename(chatTitle ? `${chatTitle}-reply` : undefined, 'message'),
                  message.text,
                )
              }
            >
              <DownloadIcon size={14} />
            </button>
          )}
          {modelLabel && (
            <span className="msg-model-badge" title={message.modelId}>
              {modelLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A message the user sent. One kiro has saved can be edited, which cuts the chat back to
 * before it and sends the new text, or branched, which opens a new chat that keeps the
 * conversation up to this message's turn.
 */
function UserMessage({
  message,
  chatId,
  onOpenFile,
  readOnly,
}: {
  message: TranscriptMessage;
  chatId: string | null;
  onOpenFile: (path: string) => void;
  readOnly: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [draft, setDraft] = useState(message.text);
  const [busy, setBusy] = useState(false);
  const { copied, copy } = useCopyFeedback();
  const idle = useStore((s) => promptsAccepted(s) && s.pending.length === 0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messageId = message.messageId;
  const actionable = !readOnly && Boolean(chatId && messageId);
  const canCopy = message.text.length > 0;

  useEffect(() => {
    if (!editing) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);

  // The box fits its text, since it cannot be resized by hand.
  useEffect(() => {
    const el = inputRef.current;
    if (!editing || !el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [editing, draft]);

  const attachments = message.attachments ?? [];
  const canSend = idle && !busy && (draft.trim().length > 0 || attachments.length > 0);

  const submit = async () => {
    if (!messageId || !canSend) return;
    setBusy(true);
    const done = await sessionController.editPrompt(messageId, draft, attachments);
    // On success this message is gone from the transcript, and this component with it.
    if (!done) setBusy(false);
  };

  const branch = async () => {
    if (!messageId || busy) return;
    setBusy(true);
    await sessionController.branchFrom(messageId);
    setBusy(false);
  };

  const revert = async () => {
    if (!messageId || busy) return;
    setBusy(true);
    const done = await sessionController.revertCheckpoint(messageId);
    setConfirmRevert(false);
    if (!done) setBusy(false);
  };

  return (
    <div className={`msg-user-wrap${editing ? ' is-editing' : ''}`}>
      <div className={`msg msg-user${editing ? ' is-editing' : ''}`}>
        {chatId && attachments.length > 0 && (
          <AttachmentList chatId={chatId} attachments={attachments} onOpen={onOpenFile} />
        )}
        {editing ? (
          <div className="msg-edit">
            <textarea
              ref={inputRef}
              className="msg-edit-input"
              aria-label="Edit message"
              value={draft}
              rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditing(false);
                  setDraft(message.text);
                } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <div className="msg-edit-actions">
              <button
                type="button"
                className="btn-sm btn-ghost"
                onClick={() => {
                  setEditing(false);
                  setDraft(message.text);
                }}
              >
                Cancel
              </button>
              <button type="button" className="btn-sm btn-primary" disabled={!canSend} onClick={() => void submit()}>
                {busy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </div>
        ) : (
          message.text && <div className="msg-user-text">{message.text}</div>
        )}
      </div>
      {!editing && (canCopy || actionable) && (
        <div className="msg-user-actions">
          {canCopy && (
            <button
              type="button"
              className={`msg-action${copied ? ' is-copied' : ''}`}
              aria-label="Copy message"
              title={copied ? 'Copied' : 'Copy message'}
              onClick={() => copy(message.text)}
            >
              {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            </button>
          )}
          {actionable && (
            <>
              <button
                type="button"
                className="msg-action"
                aria-label="Edit message"
                title="Edit message"
                disabled={!idle || busy}
                onClick={() => {
                  setDraft(message.text);
                  setEditing(true);
                }}
              >
                <PencilIcon size={14} />
              </button>
              <button
                type="button"
                className="msg-action"
                aria-label="Branch from here"
                title="Branch from here: a new chat with the conversation up to this message's reply"
                disabled={!idle || busy}
                onClick={() => void branch()}
              >
                <BranchIcon size={14} />
              </button>
              <button
                type="button"
                className="msg-action"
                aria-label="Revert checkpoint"
                title="Revert files and conversation to before this turn"
                disabled={!idle || busy}
                onClick={() => setConfirmRevert(true)}
              >
                <UndoIcon size={14} />
              </button>
            </>
          )}
        </div>
      )}
      {confirmRevert && (
        <ConfirmDialog
          title="Revert to before this turn?"
          message="File changes and messages from this turn onward will be reverted using Kiro's checkpoint. This can't be undone."
          confirmLabel="Revert"
          danger
          pending={busy}
          pendingLabel="Reverting…"
          onConfirm={() => void revert()}
          onCancel={() => setConfirmRevert(false)}
        />
      )}
    </div>
  );
}

export function AttachmentList({
  chatId,
  attachments,
  onOpen,
}: {
  chatId: string;
  attachments: MessageAttachment[];
  onOpen: (path: string) => void;
}) {
  return (
    <div className="msg-attachments">
      {attachments.map((a) =>
        a.kind === 'image' ? (
          <a
            key={a.path}
            href={api.previewUrl(chatId, a.path)}
            target="_blank"
            rel="noopener noreferrer"
            className="msg-image-link"
          >
            <img
              src={api.previewUrl(chatId, a.path)}
              alt={a.name}
              className="msg-image"
              {...lazyImageProps}
            />
          </a>
        ) : (
          <button
            key={a.path}
            type="button"
            className="msg-file"
            title={a.path}
            onClick={() => onOpen(a.path)}
          >
            <FileIcon size={14} />
            <span className="msg-file-name">{a.name}</span>
            <span className="msg-file-size">{formatSize(a.size)}</span>
          </button>
        ),
      )}
    </div>
  );
}

function runRowOf(member: RunMember): RunRowInput {
  return member.type === 'tool' ? { kind: 'tool', tool: member.tool } : { kind: 'thought', text: member.text };
}

/** Whether the user has written since this card, which ends it as the latest turn. */
function settledAfter(items: TranscriptItem[], pending: number, id: string): boolean {
  if (pending > 0) return true;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if ((it.type === 'turn_error' || it.type === 'turn_interrupted') && it.id === id) return false;
    if (it.type === 'message' && it.message.role === 'user') return true;
  }
  return false;
}

function TurnEndCard({
  id,
  message,
  readOnly = false,
  shake = false,
}: {
  id: string;
  /** Present for a failed turn, absent for an interrupted one. */
  message?: string;
  readOnly?: boolean;
  /** The failure arrived live, so shake it once on mount. */
  shake?: boolean;
}) {
  const failed = message !== undefined;
  const [shaking, setShaking] = useState(failed && shake);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const failure = failed ? classifyTurnFailure(message) : null;
  const settled = useStore((s) => !readOnly && settledAfter(s.items, s.pending.length, id));
  const lastPrompt = useStore((s) => {
    for (let i = s.items.length - 1; i >= 0; i--) {
      const it = s.items[i]!;
      if (it.type === 'message' && it.message.role === 'user' && !it.message.steer) return it.message.text;
    }
    return '';
  });

  if (settled && !failed) return null;

  const copy = () => {
    void navigator.clipboard?.writeText(message ?? '').then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };

  const canRetry = Boolean(lastPrompt) && !readOnly && !settled;

  return (
    <div
      className={`turn-end${failed ? ' is-failed' : ''}${settled ? ' is-settled' : ''}${
        failed && shaking ? ' is-shaking' : ''
      }`}
      role="status"
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setShaking(false);
      }}
    >
      <div className="turn-end-row">
        <span className="turn-end-icon">
          {failed ? <WarningIcon size={16} /> : <InterruptedIcon size={16} />}
        </span>
        <span className="turn-end-text">{failure ? failure.title : "Kiro Desk's response was interrupted"}</span>
        <span className="turn-end-actions">
          {failed && (
            <button className="btn-sm btn-ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? 'Hide details' : 'Details'}
              <span className={`toolline-chevron ${open ? 'is-open' : ''}`}>
                <ChevronIcon size={13} />
              </span>
            </button>
          )}
          {canRetry && (
            <button className="btn-sm" onClick={() => sessionController.retryTurn(lastPrompt)}>
              <RefreshIcon size={13} />
              Retry
            </button>
          )}
        </span>
      </div>
      {failed && (
        <Collapse open={open}>
          <div className="turn-end-body">
            {failure?.fix && <p className="turn-end-fix">{failure.fix}</p>}
            <pre className="turn-end-raw">{message}</pre>
            <button className="btn-sm" onClick={copy}>
              {copied ? 'Copied' : 'Copy details'}
            </button>
          </div>
        </Collapse>
      )}
    </div>
  );
}

/** What a turn took, under its reply. */
export function TurnStatsLine({ elapsedMs, credits }: { elapsedMs?: number; credits?: number }) {
  const parts = [
    ...(elapsedMs ? [elapsedMs < 10_000 ? `${(elapsedMs / 1000).toFixed(1)}s` : formatElapsed(elapsedMs / 1000)] : []),
    ...(credits ? [`${formatCredits(credits)} credits`] : []),
  ];
  if (parts.length === 0) return null;
  return <div className="turn-stats">{parts.join(' · ')}</div>;
}

function CompactionBlock({ summary }: { summary: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="compaction">
      <div className="compaction-rule">
        <button
          className="compaction-head"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          <CompressIcon size={14} className="compaction-icon" />
          <span className="compaction-label">Conversation compacted</span>
          <span className="compaction-toggle">{open ? 'Hide summary' : 'Show summary'}</span>
        </button>
      </div>
      {open && (
        <div className="compaction-body">
          <MarkdownRenderer text={summary} />
        </div>
      )}
    </div>
  );
}
