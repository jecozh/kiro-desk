import { useMemo, useState } from 'react';
import type { AgentMode, TranscriptItem } from '@kiro-desk/shared';
import { sessionController } from '../../state/sessionController.js';
import { useStore } from '../../state/store.js';
import { CloseIcon, CompressIcon } from '../common/icons.js';

export const PLAN_HANDOFF_THRESHOLD = 30;
export const PLAN_HANDOFF_DISMISS_KEY = 'kiro-desk.planHandoffDismissed';

const PLAN_MODE_RE = /plan|architect|spec/i;

/** True when a mode id or name reads as a planning/architecture/spec mode. */
export function isPlanMode(modeId: string | undefined, modes: AgentMode[] = []): boolean {
  if (!modeId) return false;
  if (PLAN_MODE_RE.test(modeId)) return true;
  const mode = modes.find((m) => m.id === modeId);
  return mode ? PLAN_MODE_RE.test(mode.name) || PLAN_MODE_RE.test(mode.id) : false;
}

export function handoffDismissKey(chatId: string): string {
  return `${PLAN_HANDOFF_DISMISS_KEY}:${chatId}`;
}

export function isHandoffDismissed(chatId: string): boolean {
  try {
    return localStorage.getItem(handoffDismissKey(chatId)) === '1';
  } catch {
    return false;
  }
}

export function dismissHandoff(chatId: string): void {
  try {
    localStorage.setItem(handoffDismissKey(chatId), '1');
  } catch {
    // storage blocked: dismissal lasts until reload
  }
}

export interface ExtractedPlan {
  text: string;
  specPath?: string;
}

const SPEC_PATH_RE = /(?:^|[\s(`'"[])((?:specs|\.kiro)\/[\w./-]+\.md|[\w.-]+\/[\w./-]+\.md)/i;

/** Latest assistant plan text, plus a linked spec file when the conversation names one. */
export function extractLatestPlan(items: TranscriptItem[]): ExtractedPlan {
  let text = '';
  let specPath: string | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.type === 'message' && item.message.role === 'assistant' && !text) {
      const candidate = item.message.text.trim();
      if (candidate) {
        text = candidate;
        const match = SPEC_PATH_RE.exec(candidate);
        if (match?.[1]) specPath = match[1];
      }
    }
    if (!specPath) {
      if (item.type === 'message') {
        const match = SPEC_PATH_RE.exec(item.message.text);
        if (match?.[1]) specPath = match[1];
      } else if (item.type === 'tool_call') {
        const raw = JSON.stringify(item.tool.input ?? '');
        const match = SPEC_PATH_RE.exec(raw);
        if (match?.[1]) specPath = match[1];
      }
    }
    if (text && specPath) break;
  }
  return specPath ? { text, specPath } : { text };
}

/** Structured handoff prompt preserving the plan across kiro's internal compaction. */
export function buildHandoffPrompt(plan: ExtractedPlan, modeName?: string): string {
  const parts: string[] = [
    'Continue implementation from the preserved plan below.',
    'The conversation was compacted and the agent mode was switched to complete the work.',
  ];
  if (modeName) parts.push(`Implement mode: ${modeName}`);
  if (plan.specPath) parts.push(`Plan spec: ${plan.specPath}`);
  if (plan.text) parts.push(`Preserved plan:\n${plan.text}`);
  return parts.join('\n\n');
}

interface Props {
  chatId: string | null;
}

/**
 * Shown above the composer once a planning-mode conversation reaches 30% context.
 * Lets the user compact and carry the plan into an implement mode without losing it.
 */
export function PlanHandoffBanner({ chatId }: Props) {
  const pct = useStore((s) => s.observability.contextUsagePercentage);
  const currentModeId = useStore((s) => s.currentModeId);
  const modes = useStore((s) => s.modes);
  const agents = useStore((s) => s.agents);
  const items = useStore((s) => s.items);
  const [dismissedTick, setDismissedTick] = useState(0);
  const [pickedMode, setPickedMode] = useState<string | null>(null);

  const effectiveModes = modes.length > 0 ? modes : agents;
  const implementOptions = useMemo(() => {
    const pool = effectiveModes.filter((m) => !isPlanMode(m.id, effectiveModes) && !isPlanMode(m.name, effectiveModes));
    if (pool.length > 0) return pool;
    return [{ id: 'vibe', name: 'Default (vibe)' }];
  }, [effectiveModes]);

  void dismissedTick;
  const dismissed = chatId ? isHandoffDismissed(chatId) : true;
  const visible =
    Boolean(chatId) &&
    typeof pct === 'number' &&
    pct >= PLAN_HANDOFF_THRESHOLD &&
    isPlanMode(currentModeId, effectiveModes) &&
    !dismissed;

  if (!visible || !chatId) return null;

  const plan = extractLatestPlan(items);
  const hasPlan = Boolean(plan.text || plan.specPath);
  const selected =
    implementOptions.find((m) => m.id === pickedMode) ??
    implementOptions.find((m) => m.id === 'vibe') ??
    implementOptions[0]!;

  const runHandoff = () => {
    if (!hasPlan) return;
    const prompt = buildHandoffPrompt(plan, selected.name);
    dismissHandoff(chatId);
    setDismissedTick((n) => n + 1);
    sessionController.handoffPlan(prompt, selected.id);
  };

  const dismiss = () => {
    dismissHandoff(chatId);
    setDismissedTick((n) => n + 1);
  };

  return (
    <section
      className="plan-handoff-banner"
      aria-label="Plan handoff"
      data-context-pct={Math.round(pct ?? 0)}
    >
      <span className="plan-handoff-icon" aria-hidden>
        <CompressIcon size={16} />
      </span>
      <div className="plan-handoff-text">
        <p className="plan-handoff-title">
          Context is {Math.round(pct ?? 0)}% full — ready to implement this plan?
        </p>
        <p className="plan-handoff-sub">
          Compaction keeps a copy of the plan and switches to an implement mode.
        </p>
      </div>
      <div className="plan-handoff-actions">
        <select
          className="plan-handoff-mode"
          aria-label="Implement mode"
          value={selected.id}
          onChange={(e) => setPickedMode(e.target.value)}
        >
          {implementOptions.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="plan-handoff-btn"
          disabled={!hasPlan}
          title={hasPlan ? 'Compact and switch to implement mode' : 'No plan text found yet'}
          onClick={runHandoff}
        >
          Compact &amp; Switch to Implement
        </button>
        <button
          type="button"
          className="iconbtn plan-handoff-x"
          aria-label="Dismiss plan handoff"
          title="Dismiss for this chat"
          onClick={dismiss}
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </section>
  );
}
