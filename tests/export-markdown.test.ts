import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptItem } from '@kiro-desk/shared';
import {
  formatConversationMarkdown,
  slugifyFilename,
  fetchFullTranscript,
} from '../web/src/util/exportMarkdown.js';

const userMsg = (
  id: string,
  text: string,
  attachments?: { path: string; name: string; size: number; kind: 'image' | 'text' | 'binary' }[],
): TranscriptItem => ({
  type: 'message',
  message: { id, role: 'user', text, attachments },
});

const assistantMsg = (id: string, text: string): TranscriptItem => ({
  type: 'message',
  message: { id, role: 'assistant', text },
});

const thinkingMsg = (id: string, text: string): TranscriptItem => ({
  type: 'message',
  message: { id, role: 'thinking', text },
});

describe('formatConversationMarkdown', () => {
  it('formats a multi-turn conversation with attachments, tools, compaction, errors, and skips thinking/stats', () => {
    const items: TranscriptItem[] = [
      userMsg('u1', 'Please inspect these files.', [
        { path: '/tmp/a.ts', name: 'a.ts', size: 120, kind: 'text' },
        { path: '/tmp/shot.png', name: 'shot.png', size: 4096, kind: 'image' },
      ]),
      thinkingMsg('th1', 'Internal chain of thought that should be omitted.'),
      {
        type: 'tool_call',
        tool: {
          id: 'tc1',
          name: 'read',
          title: 'Read a.ts',
          status: 'completed',
          input: { secretBlob: { nested: [1, 2, 3] } },
          output: { rawJson: 'should-not-appear' },
          content: [{ type: 'text', text: 'raw-content-blob' }],
        },
      },
      {
        type: 'tool_call',
        tool: {
          id: 'tc2',
          title: '   ',
          status: 'completed',
          content: [],
        },
      },
      assistantMsg('a1', 'I checked `a.ts` and everything looks good.'),
      { type: 'turn_stats', id: 'st1', elapsedMs: 1200, credits: 0.42 },
      { type: 'compaction', id: 'c1', summary: 'Earlier messages were summarized.' },
      userMsg('u2', 'Now run the tests.'),
      { type: 'turn_error', id: 'e1', message: 'Process exited with code 1\nSecond error line' },
      userMsg('u3', 'Try again.'),
      { type: 'turn_interrupted', id: 'i1' },
    ];

    const md = formatConversationMarkdown(items, {
      title: 'Debug Session',
      modelId: 'claude-sonnet-4',
      createdAt: '2026-05-01T10:00:00Z',
    });

    assert.ok(md.startsWith('# Debug Session\n\n*Model: claude-sonnet-4 · Created: 2026-05-01T10:00:00Z*\n\n---\n\n'));
    assert.ok(md.includes('## User\n\n*Attached: a.ts, shot.png*\n\nPlease inspect these files.'));
    assert.ok(md.includes('- Tool: Read a.ts'));
    assert.ok(md.includes('## Assistant\n\nI checked `a.ts` and everything looks good.'));
    assert.ok(md.includes('> **Conversation compacted**'));
    assert.ok(md.includes('<details>\n<summary>Compaction summary</summary>\n\nEarlier messages were summarized.\n\n</details>'));
    assert.ok(md.includes('> **Error:** Process exited with code 1\n> Second error line'));
    assert.ok(md.includes('> *Response was interrupted.*'));

    // Excluded items and raw tool payloads must not leak into the export.
    assert.ok(!md.includes('Internal chain of thought'));
    assert.ok(!md.includes('secretBlob'));
    assert.ok(!md.includes('should-not-appear'));
    assert.ok(!md.includes('raw-content-blob'));
    assert.ok(!md.includes('0.42'));
  });

  it('handles an empty transcript with default title and no metadata line', () => {
    const md = formatConversationMarkdown([]);
    assert.equal(md, '# Conversation\n');
  });

  it('omits compaction details block when summary is empty', () => {
    const md = formatConversationMarkdown([{ type: 'compaction', id: 'c1', summary: '  ' }], {
      title: 'Short',
    });
    assert.equal(md, '# Short\n\n---\n\n> **Conversation compacted**\n');
  });
});

describe('slugifyFilename', () => {
  it('slugifies plain ASCII titles', () => {
    assert.equal(slugifyFilename('Fix Sidebar Overflow'), 'fix-sidebar-overflow.md');
  });

  it('normalizes Unicode and Vietnamese characters including đ/Đ', () => {
    assert.equal(
      slugifyFilename('Hướng dẫn đặt tên tiếng Việt'),
      'huong-dan-dat-ten-tieng-viet.md',
    );
    assert.equal(slugifyFilename('Đồng hồ & Điện thoại'), 'dong-ho-dien-thoai.md');
  });

  it('strips punctuation and collapses separators', () => {
    assert.equal(slugifyFilename('  Hello, World!!! (v2.0) -- test?  '), 'hello-world-v2-0-test.md');
  });

  it('falls back cleanly for empty, punctuation-only, or undefined titles', () => {
    assert.equal(slugifyFilename(undefined), 'conversation.md');
    assert.equal(slugifyFilename('   '), 'conversation.md');
    assert.equal(slugifyFilename('***///???'), 'conversation.md');
    assert.equal(slugifyFilename('', 'chat-42'), 'chat-42.md');
    assert.equal(slugifyFilename('', 'chat-42.md'), 'chat-42.md');
  });

  it('caps filename base length at 64 characters without trailing hyphens', () => {
    const longTitle = 'a'.repeat(40) + ' ' + 'b'.repeat(40);
    const filename = slugifyFilename(longTitle);
    assert.ok(filename.endsWith('.md'));
    const base = filename.slice(0, -3);
    assert.ok(base.length <= 64);
    assert.ok(!base.endsWith('-'));
    assert.equal(base, `${'a'.repeat(40)}-${'b'.repeat(23)}`);
  });

  it('trims trailing hyphen when length cap lands on a separator', () => {
    const title = 'a'.repeat(63) + ' ' + 'b'.repeat(10);
    const filename = slugifyFilename(title);
    assert.equal(filename, `${'a'.repeat(63)}.md`);
  });
});

describe('fetchFullTranscript', () => {
  it('returns currentItems immediately without calling fetchPage when remainingOlder is 0', async () => {
    const current = [userMsg('u1', 'hello')];
    let calls = 0;
    const result = await fetchFullTranscript('chat-1', current, 0, async () => {
      calls += 1;
      return [];
    });
    assert.equal(calls, 0);
    assert.equal(result, current);
  });

  it('fetches a single older page and prepends it before currentItems', async () => {
    const older = [userMsg('u0', 'older'), assistantMsg('a0', 'older reply')];
    const current = [userMsg('u1', 'newer')];
    const calls: Array<{ id: string; offset: number; limit: number }> = [];

    const result = await fetchFullTranscript('chat-1', current, 2, async (id, offset, limit) => {
      calls.push({ id, offset, limit });
      return older;
    });

    assert.deepEqual(calls, [{ id: 'chat-1', offset: 0, limit: 2 }]);
    assert.deepEqual(result, [...older, ...current]);
  });

  it('fetches multiple chunks in order when remainingOlder exceeds 200', async () => {
    const totalOlder = 450;
    const allOlder: TranscriptItem[] = Array.from({ length: totalOlder }, (_, idx) =>
      userMsg(`old-${idx}`, `msg ${idx}`),
    );
    const current = [userMsg('cur-0', 'latest')];
    const calls: Array<{ offset: number; limit: number }> = [];

    const result = await fetchFullTranscript('chat-2', current, totalOlder, async (_id, offset, limit) => {
      calls.push({ offset, limit });
      return allOlder.slice(offset, offset + limit);
    });

    assert.deepEqual(calls, [
      { offset: 0, limit: 200 },
      { offset: 200, limit: 200 },
      { offset: 400, limit: 50 },
    ]);
    assert.equal(result.length, totalOlder + 1);
    assert.deepEqual(result, [...allOlder, ...current]);
  });
});
