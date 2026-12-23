import { useEffect, useRef } from 'react';
import { useStore } from '../../state/store.js';
import { sessionController } from '../../state/sessionController.js';
import {
  downloadMarkdown,
  fetchFullTranscript,
  formatConversationMarkdown,
  slugifyFilename,
} from '../../util/exportMarkdown.js';
import { CodeIcon, FileIcon, FolderIcon, WorkflowIcon } from '../common/icons.js';

export interface ComposerTrigger {
  kind: 'file' | 'slash';
  query: string;
  start: number;
  end: number;
}

export interface BuiltInCommand {
  name: string;
  label: string;
  description: string;
  requiresChat?: boolean;
  run: () => void | Promise<void>;
}

export interface ComposerPopoverItem {
  id: string;
  kind: 'file' | 'directory' | 'command' | 'skill' | 'workflow';
  label: string;
  description?: string;
  value: string;
  run?: () => void | Promise<void>;
}

/**
 * Detect whether the caret sits inside a `/` command trigger (at the start of the
 * input, with no whitespace before the caret) or an `@file` mention trigger.
 */
export function detectComposerTrigger(text: string, cursor: number): ComposerTrigger | null {
  const end = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, end);

  const slashMatch = /^\/([^\s]*)$/.exec(before);
  if (slashMatch) {
    return {
      kind: 'slash',
      query: slashMatch[1] ?? '',
      start: 0,
      end,
    };
  }

  const fileMatch = /(?:^|[\s(])@([^\s]*)$/.exec(before);
  if (fileMatch) {
    const query = fileMatch[1] ?? '';
    return {
      kind: 'file',
      query,
      start: end - query.length - 1,
      end,
    };
  }

  return null;
}

async function archiveActiveConversation(): Promise<void> {
  const activeId = useStore.getState().activeId;
  if (!activeId) return;
  await sessionController.archiveChat(activeId, true);
}

async function exportActiveConversation(): Promise<void> {
  const { activeId, items, remainingOlder, chats } = useStore.getState();
  if (!activeId) return;
  const summary = chats.find((c) => c.chatId === activeId);
  const meta = summary
    ? {
        title: summary.title,
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        modelId: summary.modelId,
        cwd: summary.cwd,
      }
    : undefined;
  try {
    const fullItems = await fetchFullTranscript(activeId, items, remainingOlder);
    if (useStore.getState().activeId !== activeId) return;
    const md = formatConversationMarkdown(fullItems, meta);
    downloadMarkdown(slugifyFilename(summary?.title), md);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    useStore.getState().setChatNotice({
      title: "Couldn't export the conversation",
      fix: detail,
      detail,
    });
  }
}

export const BUILT_IN_COMMANDS: BuiltInCommand[] = [
  {
    name: 'compact',
    label: '/compact',
    description: 'Compact conversation history',
    requiresChat: true,
    run: () => sessionController.compact(),
  },
  {
    name: 'new',
    label: '/new',
    description: 'Start a new chat',
    requiresChat: false,
    run: () => sessionController.startDraft(),
  },
  {
    name: 'export',
    label: '/export',
    description: 'Download conversation as Markdown',
    requiresChat: true,
    run: () => exportActiveConversation(),
  },
  {
    name: 'close',
    label: '/close',
    description: 'Archive this chat (read-only)',
    requiresChat: true,
    run: () => archiveActiveConversation(),
  },
];

interface Props {
  kind: 'file' | 'slash';
  items: ComposerPopoverItem[];
  activeIndex: number;
  loading?: boolean;
  emptyMessage?: string;
  onHover: (index: number) => void;
  onSelect: (item: ComposerPopoverItem) => void;
}

export function ComposerPopover({
  kind,
  items,
  activeIndex,
  loading = false,
  emptyMessage,
  onHover,
  onSelect,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('.composer-popover-item.is-active');
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, items]);

  return (
    <div
      ref={listRef}
      className="composer-popover"
      role="listbox"
      aria-label={kind === 'file' ? 'Workspace files' : 'Commands and skills'}
    >
      {items.length === 0 ? (
        <div className="composer-popover-empty">
          {loading
            ? 'Loading…'
            : (emptyMessage ??
              (kind === 'file' ? 'No matching files or folders' : 'No matching commands'))}
        </div>
      ) : (
        items.map((item, i) => {
          const active = i === activeIndex;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={active}
              className={`composer-popover-item${active ? ' is-active' : ''}`}
              onMouseEnter={() => onHover(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
            >
              <span className="composer-popover-icon">
                {item.kind === 'file' ? (
                  <FileIcon size={14} />
                ) : item.kind === 'directory' ? (
                  <FolderIcon size={14} />
                ) : item.kind === 'workflow' ? (
                  <WorkflowIcon size={14} />
                ) : (
                  <CodeIcon size={14} />
                )}
              </span>
              <span className="composer-popover-label">{item.label}</span>
              {item.description && (
                <span className="composer-popover-desc">{item.description}</span>
              )}
              {item.kind === 'workflow' && <span className="composer-popover-badge">workflow</span>}
              {item.kind === 'skill' && <span className="composer-popover-badge">skill</span>}
            </button>
          );
        })
      )}
    </div>
  );
}
