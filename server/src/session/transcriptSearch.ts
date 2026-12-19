import type { ChatSummary, TranscriptItem, TranscriptSearchHit } from '@kiro-desk/shared';
import { db } from './db.js';

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const MAX_LAZY_INDEX_PER_SEARCH = 50;
const MAX_QUERY_TOKENS = 12;

/** Replaces prior FTS5 rows for a chat with its current user/assistant messages. */
export function indexChatTranscript(chatId: string, items: TranscriptItem[]): void {
  const d = db();
  const messages: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const item of items) {
    if (item.type !== 'message') continue;
    const role = item.message.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = item.message.text.trim();
    if (!text) continue;
    messages.push({ role, text });
  }

  d.exec('BEGIN');
  try {
    d.prepare('DELETE FROM transcript_fts WHERE chat_id = ?').run(chatId);
    const insert = d.prepare('INSERT INTO transcript_fts (chat_id, role, content) VALUES (?, ?, ?)');
    for (const msg of messages) {
      insert.run(chatId, msg.role, msg.text);
    }
    d.prepare(
      `INSERT INTO transcript_fts_meta (chat_id, indexed_at, item_count)
       VALUES (?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET indexed_at = excluded.indexed_at, item_count = excluded.item_count`,
    ).run(chatId, Date.now(), messages.length);
    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

/** Removes a chat from the FTS5 index and metadata table. */
export function removeChatFromSearch(chatId: string): void {
  const d = db();
  d.prepare('DELETE FROM transcript_fts WHERE chat_id = ?').run(chatId);
  d.prepare('DELETE FROM transcript_fts_meta WHERE chat_id = ?').run(chatId);
}

/** Turns raw user input into safe quoted FTS5 prefix tokens. */
export function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/"/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => /[\p{L}\p{N}]/u.test(tok))
    .slice(0, MAX_QUERY_TOKENS);
  if (tokens.length === 0) return '';
  return tokens.map((tok) => `"${tok}"*`).join(' ');
}

export interface SearchTranscriptsOptions {
  chats: ChatSummary[];
  hydrate: (chatId: string) => Promise<TranscriptItem[]>;
  projectId?: string;
  limit?: number;
}

/** Searches indexed chat transcripts with BM25 ranking, lazily indexing missing chats. */
export async function searchTranscripts(
  query: string,
  opts: SearchTranscriptsOptions,
): Promise<TranscriptSearchHit[]> {
  const ftsQuery = sanitizeFtsQuery(query);
  if (!ftsQuery) return [];

  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_LIMIT, MAX_LIMIT));
  const candidates = opts.projectId
    ? opts.chats.filter((c) => c.projectId === opts.projectId)
    : opts.chats;
  if (candidates.length === 0) return [];

  const chatMap = new Map<string, ChatSummary>(candidates.map((c) => [c.chatId, c]));

  const d = db();
  const indexedRows = d.prepare('SELECT chat_id FROM transcript_fts_meta').all() as {
    chat_id: string;
  }[];
  const indexed = new Set(indexedRows.map((r) => r.chat_id));

  let indexedNow = 0;
  for (const chat of candidates) {
    if (indexed.has(chat.chatId)) continue;
    if (indexedNow >= MAX_LAZY_INDEX_PER_SEARCH) break;
    indexedNow += 1;
    try {
      const items = await opts.hydrate(chat.chatId);
      indexChatTranscript(chat.chatId, items);
    } catch {
      // Skip chats whose transcript cannot be read.
    }
  }

  const fetchLimit = Math.min(limit * 6, 300);
  const rows = d
    .prepare(
      `SELECT chat_id, role, snippet(transcript_fts, 2, '[[', ']]', '…', 18) AS snippet
       FROM transcript_fts
       WHERE transcript_fts MATCH ?
       ORDER BY bm25(transcript_fts)
       LIMIT ?`,
    )
    .all(ftsQuery, fetchLimit) as { chat_id: string; role: string; snippet: string }[];

  const hits: TranscriptSearchHit[] = [];
  const seenChats = new Set<string>();
  for (const row of rows) {
    if (seenChats.has(row.chat_id)) continue;
    const chat = chatMap.get(row.chat_id);
    if (!chat) continue;
    seenChats.add(row.chat_id);
    hits.push({
      chatId: chat.chatId,
      title: chat.title,
      ...(chat.projectId ? { projectId: chat.projectId } : {}),
      role: row.role === 'user' ? 'user' : 'assistant',
      snippet: row.snippet,
      updatedAt: chat.updatedAt,
    });
    if (hits.length >= limit) break;
  }

  return hits;
}
