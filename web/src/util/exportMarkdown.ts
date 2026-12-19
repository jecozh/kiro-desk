import type { TranscriptItem } from '@kiro-desk/shared';
import { api } from '../api/rest.js';

export interface ExportConversationMeta {
  title?: string;
  createdAt?: string;
  updatedAt?: string;
  modelId?: string;
  cwd?: string;
}

const MAX_SLUG_LENGTH = 64;
const TRANSCRIPT_PAGE_SIZE = 200;

function sanitizeSlug(raw: string): string {
  const normalized = raw
    .replace(/[đĐ]/g, 'd')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (normalized.length <= MAX_SLUG_LENGTH) return normalized;
  return normalized.slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, '');
}

/** Build a filesystem-safe `.md` filename from a conversation title. */
export function slugifyFilename(title: string | undefined, fallback = 'conversation'): string {
  const fromTitle = title ? sanitizeSlug(title) : '';
  if (fromTitle) return `${fromTitle}.md`;
  const cleanFallback = sanitizeSlug(fallback.replace(/\.md$/i, '')) || 'conversation';
  return `${cleanFallback}.md`;
}

function formatBlockquote(prefix: string, text: string): string {
  const lines = text.split('\n');
  const first = lines[0] ?? '';
  const rest = lines.slice(1).map((line) => (line.length > 0 ? `> ${line}` : '>'));
  return [`> ${prefix}${first}`, ...rest].join('\n');
}

/** Render a conversation transcript as readable Markdown. */
export function formatConversationMarkdown(
  items: TranscriptItem[],
  meta?: ExportConversationMeta,
): string {
  const heading = meta?.title?.trim() || 'Conversation';
  const headerLines = [`# ${heading}`];

  const metaParts: string[] = [];
  if (meta?.modelId?.trim()) metaParts.push(`Model: ${meta.modelId.trim()}`);
  if (meta?.createdAt?.trim()) metaParts.push(`Created: ${meta.createdAt.trim()}`);
  if (meta?.cwd?.trim()) metaParts.push(`Workspace: ${meta.cwd.trim()}`);
  if (metaParts.length > 0) {
    headerLines.push('', `*${metaParts.join(' · ')}*`);
  }

  const blocks: string[] = [];
  let pendingTools: string[] = [];

  const flushTools = () => {
    if (pendingTools.length > 0) {
      blocks.push(pendingTools.join('\n'));
      pendingTools = [];
    }
  };

  for (const item of items) {
    if (item.type === 'turn_stats') continue;

    if (item.type === 'tool_call') {
      const label = (item.tool.title || item.tool.name || '').trim();
      if (label) pendingTools.push(`- Tool: ${label}`);
      continue;
    }

    if (item.type === 'message') {
      if (item.message.role === 'thinking') continue;
      flushTools();

      const roleHeading = item.message.role === 'user' ? '## User' : '## Assistant';
      const bodyParts: string[] = [roleHeading];

      if (item.message.role === 'user' && item.message.attachments && item.message.attachments.length > 0) {
        const names = item.message.attachments.map((a) => a.name).join(', ');
        bodyParts.push(`*Attached: ${names}*`);
      }

      const text = item.message.text.trim();
      if (text) bodyParts.push(text);

      blocks.push(bodyParts.join('\n\n'));
      continue;
    }

    flushTools();

    if (item.type === 'compaction') {
      const summary = item.summary.trim();
      if (summary) {
        blocks.push(
          [
            '> **Conversation compacted**',
            '',
            '<details>',
            '<summary>Compaction summary</summary>',
            '',
            summary,
            '',
            '</details>',
          ].join('\n'),
        );
      } else {
        blocks.push('> **Conversation compacted**');
      }
      continue;
    }

    if (item.type === 'turn_error') {
      const detail = item.message.trim() || 'Turn failed.';
      blocks.push(formatBlockquote('**Error:** ', detail));
      continue;
    }

    if (item.type === 'turn_interrupted') {
      blocks.push('> *Response was interrupted.*');
    }
  }

  flushTools();

  const sections = [headerLines.join('\n'), ...blocks];
  return `${sections.join('\n\n---\n\n')}\n`;
}

/** Trigger a browser download of a UTF-8 Markdown file. */
export function downloadMarkdown(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}

/** Fetch any unloaded older transcript pages `[0, remainingOlder)` and prepend them. */
export async function fetchFullTranscript(
  chatId: string,
  currentItems: TranscriptItem[],
  remainingOlder: number,
  fetchPage?: (id: string, offset: number, limit: number) => Promise<TranscriptItem[]>,
): Promise<TranscriptItem[]> {
  if (remainingOlder <= 0) return currentItems;

  const loader =
    fetchPage ??
    ((id: string, offset: number, limit: number) =>
      api.transcriptPage(id, offset, limit).then((r) => r.items));

  const olderItems: TranscriptItem[] = [];
  for (let offset = 0; offset < remainingOlder; offset += TRANSCRIPT_PAGE_SIZE) {
    const limit = Math.min(TRANSCRIPT_PAGE_SIZE, remainingOlder - offset);
    const page = await loader(chatId, offset, limit);
    olderItems.push(...page);
  }

  return [...olderItems, ...currentItems];
}
