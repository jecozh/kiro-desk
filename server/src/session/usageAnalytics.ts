import type {
  UsageAnalyticsDaily,
  UsageAnalyticsModel,
  UsageAnalyticsProject,
  UsageAnalyticsResponse,
} from '@kiro-desk/shared';
import { db } from './db.js';

export interface TurnUsageEntry {
  chatId: string;
  projectId?: string;
  modelId?: string;
  credits?: number;
  elapsedMs?: number;
  createdAt?: string;
}

/** Records a completed turn's resource usage in `turn_usage`. */
export function recordTurnUsage(entry: TurnUsageEntry): void {
  const credits =
    typeof entry.credits === 'number' && Number.isFinite(entry.credits) && entry.credits > 0
      ? entry.credits
      : 0;
  const elapsedMs =
    typeof entry.elapsedMs === 'number' && Number.isFinite(entry.elapsedMs) && entry.elapsedMs > 0
      ? Math.round(entry.elapsedMs)
      : 0;
  const createdAt = entry.createdAt ?? new Date().toISOString();

  db()
    .prepare(
      `INSERT INTO turn_usage (chat_id, project_id, model_id, credits, elapsed_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.chatId,
      entry.projectId ?? null,
      entry.modelId ?? null,
      credits,
      elapsedMs,
      createdAt,
    );
}

function utcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Aggregates usage analytics over the last `days` UTC calendar days (clamped to 1..365). */
export function getUsageAnalytics(
  rawDays: number,
  projects: { projectId: string; name: string }[],
): UsageAnalyticsResponse {
  const days = Number.isFinite(rawDays)
    ? Math.max(1, Math.min(365, Math.trunc(rawDays)))
    : 30;

  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dayMs = 24 * 60 * 60 * 1000;

  const daily: UsageAnalyticsDaily[] = [];
  const dailyMap = new Map<string, UsageAnalyticsDaily>();
  for (let i = days - 1; i >= 0; i -= 1) {
    const key = utcDayKey(new Date(todayUtc - i * dayMs));
    const bucket: UsageAnalyticsDaily = { date: key, credits: 0, turns: 0, elapsedMs: 0 };
    daily.push(bucket);
    dailyMap.set(key, bucket);
  }

  const cutoffIso = `${daily[0]!.date}T00:00:00.000Z`;
  const rows = db()
    .prepare(
      `SELECT chat_id, project_id, model_id, credits, elapsed_ms, created_at
       FROM turn_usage
       WHERE created_at >= ?`,
    )
    .all(cutoffIso) as {
    chat_id: string;
    project_id: string | null;
    model_id: string | null;
    credits: number;
    elapsed_ms: number;
    created_at: string;
  }[];

  const projectNames = new Map<string, string>(projects.map((p) => [p.projectId, p.name]));
  const activeChatIds = new Set<string>();
  const modelMap = new Map<string, UsageAnalyticsModel>();
  const projectMap = new Map<string, UsageAnalyticsProject>();

  let totalCredits = 0;
  let totalTurns = 0;
  let totalElapsedMs = 0;

  for (const row of rows) {
    const credits = Number.isFinite(row.credits) ? row.credits : 0;
    const elapsedMs = Number.isFinite(row.elapsed_ms) ? row.elapsed_ms : 0;

    totalCredits += credits;
    totalTurns += 1;
    totalElapsedMs += elapsedMs;
    activeChatIds.add(row.chat_id);

    const dayKey = row.created_at.slice(0, 10);
    const dayBucket = dailyMap.get(dayKey);
    if (dayBucket) {
      dayBucket.credits += credits;
      dayBucket.turns += 1;
      dayBucket.elapsedMs += elapsedMs;
    }

    const modelId = row.model_id || 'unknown';
    let modelBucket = modelMap.get(modelId);
    if (!modelBucket) {
      modelBucket = { modelId, credits: 0, turns: 0 };
      modelMap.set(modelId, modelBucket);
    }
    modelBucket.credits += credits;
    modelBucket.turns += 1;

    const projKey = row.project_id ?? '';
    let projBucket = projectMap.get(projKey);
    if (!projBucket) {
      const name = row.project_id ? (projectNames.get(row.project_id) ?? 'Scratch') : 'Scratch';
      projBucket = {
        ...(row.project_id ? { projectId: row.project_id } : {}),
        name,
        credits: 0,
        turns: 0,
      };
      projectMap.set(projKey, projBucket);
    }
    projBucket.credits += credits;
    projBucket.turns += 1;
  }

  const byModel = [...modelMap.values()].sort(
    (a, b) => b.credits - a.credits || b.turns - a.turns,
  );
  const byProject = [...projectMap.values()].sort(
    (a, b) => b.credits - a.credits || b.turns - a.turns,
  );

  return {
    days,
    totals: {
      credits: totalCredits,
      turns: totalTurns,
      elapsedMs: totalElapsedMs,
      activeChats: activeChatIds.size,
    },
    daily,
    byModel,
    byProject,
  };
}
