import type { SubagentSummary, TranscriptItem } from '@kiro-desk/shared';
import { toolPhrase } from './toolRender.js';
import { groupToolCalls } from './toolGroups.js';

export interface TickerInput {
  turnStatus: 'idle' | 'running' | 'cancelling';
  compacting: boolean;
  waitingChoice: boolean;
  waitingPermission: boolean;
  streamingText: string;
  streamingThought: string;
  items: TranscriptItem[];
  pending: ReadonlyArray<{ status: 'sending' | 'failed'; steer?: boolean }>;
  subagents: readonly SubagentSummary[];
}

function subagentLine(subagents: readonly SubagentSummary[]): string | null {
  const working = subagents.find((a) => a.status === 'working' || a.status === 'pending');
  if (!working) return null;
  const activity = working.activity?.trim();
  if (activity) return working.stageName ? `${working.stageName}: ${activity}` : activity;
  return working.stageName ? `subagent ${working.stageName}` : 'running a subagent';
}

/**
 * The one-line activity for a running turn. Everything here already exists in the
 * store or is derived by the transcript's own tool grouping and phrases.
 */
export function tickerLine(input: TickerInput): string | null {
  if (input.turnStatus === 'idle') return null;
  if (input.turnStatus === 'cancelling') return 'stopping';
  if (input.compacting) return 'compacting conversation';
  if (input.waitingChoice) return 'waiting for your choice';
  if (input.waitingPermission) return 'waiting for approval';
  if (input.streamingText) return 'writing a reply';
  if (input.streamingThought) return 'thinking';

  const grouped = groupToolCalls(input.items);
  for (let i = grouped.length - 1; i >= 0; i--) {
    const entry = grouped[i]!;
    if (entry.type === 'tool') {
      if (entry.tool.status === 'in_progress') return toolPhrase(entry.tool, true);
      continue;
    }
    if (entry.type === 'run') {
      for (let j = entry.members.length - 1; j >= 0; j--) {
        const member = entry.members[j]!;
        if (member.type === 'tool' && member.tool.status === 'in_progress') {
          return toolPhrase(member.tool, true);
        }
      }
      continue;
    }
    if (entry.type === 'subagents') {
      const live = entry.tools.some((t) => t.status === 'in_progress');
      if (live) return subagentLine(input.subagents) ?? 'running subagents';
      continue;
    }
  }

  const subagent = subagentLine(input.subagents);
  if (subagent) return subagent;
  if (input.pending.some((p) => p.status === 'sending' && p.steer)) return 'sending to the running turn';
  return 'working';
}
