import { useEffect, useMemo, useRef, useState } from 'react';
import type { UsageAnalyticsDaily, UsageAnalyticsResponse } from '@kiro-desk/shared';
import { api } from '../../api/rest.js';
import { formatCredits } from '../../util/credits.js';
import { formatElapsed } from '../../util/duration.js';
import { useFadingScrollbar } from '../common/useFadingScrollbar.js';
import { MenuIcon } from '../common/icons.js';
import { WidthToggleButton, WindowMaximizeButton } from '../controls/AppearanceControls.js';

interface Props {
  navOpen: boolean;
  onToggleNav: () => void;
}

type PeriodDays = 7 | 30 | 90;

const PERIODS: { value: PeriodDays; label: string }[] = [
  { value: 7, label: '7d' },
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
];

const CHART_W = 640;
const CHART_H = 180;
const PAD_TOP = 16;
const PAD_BOTTOM = 26;
const PAD_LEFT = 8;
const PAD_RIGHT = 8;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

function shortDate(iso: string): string {
  // YYYY-MM-DD -> MM/DD
  const parts = iso.split('-');
  if (parts.length === 3) return `${Number(parts[1])}/${Number(parts[2])}`;
  return iso;
}

function DailyCreditsChart({ daily, days }: { daily: UsageAnalyticsDaily[]; days: PeriodDays }) {
  const maxCredits = useMemo(
    () => daily.reduce((m, d) => Math.max(m, d.credits), 0),
    [daily],
  );

  if (daily.length === 0 || maxCredits === 0) {
    return <p className="analytics-empty">No usage recorded in the last {days} days.</p>;
  }

  const plotW = CHART_W - PAD_LEFT - PAD_RIGHT;
  const step = plotW / daily.length;
  const gap = Math.min(4, step * 0.25);
  const barW = Math.max(2, step - gap);
  const baselineY = PAD_TOP + PLOT_H;
  const labelIndices = new Set<number>([
    0,
    Math.floor((daily.length - 1) / 2),
    daily.length - 1,
  ]);

  return (
    <svg
      className="analytics-chart"
      viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      role="img"
      aria-label={`Daily credits over the last ${days} days`}
    >
      <line
        x1={PAD_LEFT}
        y1={PAD_TOP}
        x2={CHART_W - PAD_RIGHT}
        y2={PAD_TOP}
        stroke="var(--n2)"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      <line
        x1={PAD_LEFT}
        y1={baselineY}
        x2={CHART_W - PAD_RIGHT}
        y2={baselineY}
        stroke="var(--n2)"
        strokeWidth="1"
      />
      {daily.map((d, i) => {
        const rawH = (d.credits / maxCredits) * PLOT_H;
        const h = d.credits > 0 ? Math.max(2, rawH) : 0;
        const x = PAD_LEFT + i * step + gap / 2;
        const y = baselineY - h;
        const turnsLabel = d.turns === 1 ? '1 turn' : `${d.turns} turns`;
        return (
          <g key={d.date}>
            <rect
              className="analytics-chart-bar"
              x={x}
              y={y}
              width={barW}
              height={h}
              rx={Math.min(3, barW / 2)}
              fill="var(--frost)"
            >
              <title>{`${d.date}: ${formatCredits(d.credits)} credits (${turnsLabel})`}</title>
            </rect>
            {labelIndices.has(i) && (
              <text
                x={x + barW / 2}
                y={CHART_H - 6}
                textAnchor={i === 0 ? 'start' : i === daily.length - 1 ? 'end' : 'middle'}
                fill="var(--n4)"
                fontSize="11"
              >
                {shortDate(d.date)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** Full-pane usage and credit analytics dashboard. */
export function AnalyticsPage({ navOpen, onToggleNav }: Props) {
  const [days, setDays] = useState<PeriodDays>(30);
  const [data, setData] = useState<UsageAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const periodRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const { scrolled, onScroll } = useFadingScrollbar();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .usageAnalytics(days)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load usage analytics.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days]);

  const onPeriodKeyDown = (e: React.KeyboardEvent, i: number) => {
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % PERIODS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + PERIODS.length) % PERIODS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = PERIODS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setDays(PERIODS[next]!.value);
    periodRefs.current[next]?.focus();
  };

  const models = useMemo(
    () =>
      data
        ? [...data.byModel].sort((a, b) => b.credits - a.credits || b.turns - a.turns)
        : [],
    [data],
  );
  const projects = useMemo(
    () =>
      data
        ? [...data.byProject].sort((a, b) => b.credits - a.credits || b.turns - a.turns)
        : [],
    [data],
  );
  const maxModelCredits = models[0]?.credits ?? 0;
  const maxProjectCredits = projects[0]?.credits ?? 0;

  return (
    <main className="chatpane chats-page analytics-page">
      <div className="chats-scroll fade-scroll" onScroll={onScroll}>
        <header className={`chats-head${scrolled ? ' is-scrolled' : ''}`}>
          <div className="chats-head-row">
            <button
              className="navbtn"
              onClick={onToggleNav}
              aria-label={navOpen ? 'Hide sessions' : 'Show sessions'}
              aria-expanded={navOpen}
            >
              <MenuIcon size={20} />
            </button>
            <h1 className="chats-heading">Analytics</h1>
            <div className="segmented segmented-control analytics-period" role="radiogroup" aria-label="Period">
              {PERIODS.map((p, i) => {
                const checked = days === p.value;
                return (
                  <button
                    key={p.value}
                    ref={(el) => {
                      periodRefs.current[i] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    tabIndex={checked ? 0 : -1}
                    className={`segmented-opt${checked ? ' is-checked' : ''}`}
                    onClick={() => setDays(p.value)}
                    onKeyDown={(e) => onPeriodKeyDown(e, i)}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <WidthToggleButton />
            <WindowMaximizeButton />
          </div>
        </header>

        <div className="chats-body analytics-body">
          {error ? (
            <p className="chats-error analytics-error" role="alert">
              {error}
            </p>
          ) : loading && !data ? (
            <p className="chats-empty">Loading analytics…</p>
          ) : data ? (
            <>
              <section className="analytics-kpis" aria-label="Summary">
                <div className="analytics-kpi">
                  <span className="analytics-kpi-label">Total Credits</span>
                  <span className="analytics-kpi-value">{formatCredits(data.totals.credits)}</span>
                </div>
                <div className="analytics-kpi">
                  <span className="analytics-kpi-label">Total Turns</span>
                  <span className="analytics-kpi-value">{data.totals.turns.toLocaleString()}</span>
                </div>
                <div className="analytics-kpi">
                  <span className="analytics-kpi-label">Active Time</span>
                  <span className="analytics-kpi-value">
                    {formatElapsed(data.totals.elapsedMs / 1000)}
                  </span>
                </div>
                <div className="analytics-kpi">
                  <span className="analytics-kpi-label">Active Chats</span>
                  <span className="analytics-kpi-value">
                    {data.totals.activeChats.toLocaleString()}
                  </span>
                </div>
              </section>

              <section className="analytics-card" aria-label="Daily credits">
                <header className="analytics-card-head">
                  <h2 className="analytics-card-title">Daily credits</h2>
                </header>
                <DailyCreditsChart daily={data.daily} days={days} />
              </section>

              <div className="analytics-grid">
                <section className="analytics-card" aria-label="By Model">
                  <header className="analytics-card-head">
                    <h2 className="analytics-card-title">By Model</h2>
                  </header>
                  {models.length === 0 ? (
                    <p className="analytics-empty">No model usage in this period.</p>
                  ) : (
                    <ul className="analytics-breakdown">
                      {models.map((m) => {
                        const pct = maxModelCredits > 0 ? Math.min(100, (m.credits / maxModelCredits) * 100) : 0;
                        return (
                          <li key={m.modelId} className="analytics-item">
                            <div className="analytics-item-head">
                              <span className="analytics-item-name" title={m.modelId}>
                                {m.modelId}
                              </span>
                              <span className="analytics-item-meta">
                                {formatCredits(m.credits)} · {m.turns === 1 ? '1 turn' : `${m.turns} turns`}
                              </span>
                            </div>
                            <div className="analytics-bar-track" aria-hidden>
                              <div className="analytics-bar-fill" style={{ width: `${pct}%` }} />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="analytics-card" aria-label="By Project">
                  <header className="analytics-card-head">
                    <h2 className="analytics-card-title">By Project</h2>
                  </header>
                  {projects.length === 0 ? (
                    <p className="analytics-empty">No project usage in this period.</p>
                  ) : (
                    <ul className="analytics-breakdown">
                      {projects.map((p) => {
                        const pct = maxProjectCredits > 0 ? Math.min(100, (p.credits / maxProjectCredits) * 100) : 0;
                        return (
                          <li key={p.projectId ?? p.name} className="analytics-item">
                            <div className="analytics-item-head">
                              <span className="analytics-item-name" title={p.name}>
                                {p.name}
                              </span>
                              <span className="analytics-item-meta">
                                {formatCredits(p.credits)} · {p.turns === 1 ? '1 turn' : `${p.turns} turns`}
                              </span>
                            </div>
                            <div className="analytics-bar-track" aria-hidden>
                              <div className="analytics-bar-fill" style={{ width: `${pct}%` }} />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}
