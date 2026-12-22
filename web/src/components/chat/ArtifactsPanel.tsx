import { useMemo } from 'react';
import type { TranscriptItem } from '@kiro-desk/shared';
import { useStore } from '../../state/store.js';
import { widgetCallOf, prettyWidgetTitle } from '../../util/widgetCall.js';
import { classifyTool } from '../../util/toolRender.js';
import { workspaceRelative } from '../../util/workspacePath.js';
import { FileIcon, CodeIcon } from '../common/icons.js';
import { EmptyState } from '../common/EmptyState.js';
import { MermaidBlock } from './MermaidBlock.js';

export type Artifact =
  | { kind: 'widget'; id: string; title: string; code: string }
  | { kind: 'mermaid'; id: string; code: string }
  | { kind: 'file'; id: string; path: string; verb: 'Written' | 'Edited' };

const MERMAID = /```mermaid[^\S\n]*\n([\s\S]*?)```/g;
const WRITE_COMMANDS = new Set(['create', 'insert']);

/** show_widget calls, mermaid blocks in assistant text and files the tools wrote. */
export function extractArtifacts(items: TranscriptItem[], cwd: string): Artifact[] {
  const out: Artifact[] = [];
  const files = new Map<string, Artifact>();
  for (const item of items) {
    if (item.type === 'message' && item.message.role === 'assistant') {
      let n = 0;
      for (const m of item.message.text.matchAll(MERMAID)) {
        out.push({ kind: 'mermaid', id: `${item.message.id}:${n++}`, code: m[1]!.trim() });
      }
    } else if (item.type === 'tool_call') {
      const t = item.tool;
      const w = widgetCallOf(t);
      if (w) {
        if (w.code) out.push({ kind: 'widget', id: t.id, title: prettyWidgetTitle(w.title) || 'Widget', code: w.code });
        continue;
      }
      if (classifyTool(t) !== 'write' || t.status === 'failed') continue;
      const inp = (t.input ?? {}) as Record<string, unknown>;
      const raw = typeof inp.path === 'string' ? inp.path : '';
      const rel = raw ? workspaceRelative(cwd || (raw.startsWith('/') ? '' : '/'), raw) : null;
      if (!rel) continue;
      const had = files.has(rel);
      const isCreate = t.name === 'write' || (typeof inp.command === 'string' && WRITE_COMMANDS.has(inp.command));
      const verb: 'Written' | 'Edited' = had ? 'Edited' : isCreate ? 'Written' : 'Edited';
      files.delete(rel);
      files.set(rel, { kind: 'file', id: `file:${rel}`, path: rel, verb });
    }
  }
  return [...out, ...files.values()];
}

export function ArtifactsPanel() {
  const items = useStore((s) => s.items);
  const cwd = useStore((s) => s.chats.find((c) => c.chatId === s.activeId)?.cwd ?? '');
  const openFilePreview = useStore((s) => s.openFilePreview);
  const artifacts = useMemo(() => extractArtifacts(items, cwd), [items, cwd]);

  return (
    <div className="ftree-panel art-panel">
      <div className="ftree-header">
        <span className="ftree-title">Artifacts</span>
      </div>
      <div className="art-body">
        {artifacts.length === 0 && (
          <EmptyState className="ftree-empty" kind="artifacts" title="Nothing yet" />
        )}
        {artifacts.map((a) =>
          a.kind === 'file' ? (
            <button key={a.id} type="button" className="art-file" onClick={() => openFilePreview(a.path)} title={a.path}>
              <FileIcon size={14} />
              <span className="art-file-name">{a.path}</span>
              <span className="art-verb">{a.verb}</span>
            </button>
          ) : a.kind === 'mermaid' ? (
            <div key={a.id} className="art-card">
              <div className="art-card-title">
                <CodeIcon size={14} /> Diagram
              </div>
              <MermaidBlock code={a.code} />
            </div>
          ) : (
            <div key={a.id} className="art-card">
              <div className="art-card-title">
                <CodeIcon size={14} /> {a.title}
              </div>
              <pre className="art-code">{a.code}</pre>
            </div>
          ),
        )}
      </div>
    </div>
  );
}
