import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { OfficeAgent, OfficeSessionView } from '@kiro-desk/shared';
import { usePreferences } from '../../state/preferences.js';
import {
  clampOfficeWidth,
  DEFAULT_OFFICE_WIDTH,
  loadOfficeWidth,
  MAX_OFFICE_WIDTH,
  MIN_OFFICE_WIDTH,
  saveOfficeWidth,
} from '../../state/panelSizes.js';
import { activityKindOf, STATIONS, type OfficeStation } from '../../util/officeActivity.js';
import { BOOKS, FURNITURE as F, ROOM } from '../../util/officeArt.js';
import {
  crispCanvasMetrics,
  MAX_STEP_MS,
  OfficeScene,
  stationPoint,
  WORLD_H,
  WORLD_W,
  type CanvasMetrics,
  type OfficeSceneMode,
  type SceneCharacter,
  type SceneZone,
} from '../../util/officeScene.js';
import {
  animationFrame,
  drawCharacter,
  resolveThemePalette,
  SPRITE_H,
  type PixelContext,
  type SpritePalette,
} from '../../util/officeSprites.js';
import { ResizeHandle } from '../common/ResizeHandle.js';

/** The canvas 2D subset the office draws with, so tests can drive it with a recorder. */
export interface OfficeDrawContext extends PixelContext {
  globalAlpha?: number;
  font?: string;
  textAlign?: CanvasTextAlign;
  textBaseline?: CanvasTextBaseline;
  fillText?(text: string, x: number, y: number): void;
  measureText?(text: string): { width: number };
  setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
  imageSmoothingEnabled?: boolean;
}

export interface OfficeCanvasProps {
  mode: OfficeSceneMode;
  /** Session mode: the chat's agents, main first. */
  agents?: OfficeAgent[];
  /** Shared mode: every live session. */
  sessions?: OfficeSessionView[];
  /** Shared mode: called with the session's chat id when its character or zone is clicked. */
  onOpenSession?: (chatId: string) => void;
  /** Accessible name of the canvas image; the page's text list holds the full detail. */
  label: string;
  /** Session mode seed for the session's team colour (the chat id). */
  sessionId?: string;
}

export type OfficeBubbleTone = 'neutral' | 'wait' | 'error' | 'done' | 'info';

export interface OfficeBubble {
  text: string;
  tone: OfficeBubbleTone;
}

/** How many 100ms steps a static (reduced-motion) frame settles the scene for. */
export const MAX_SETTLE_STEPS = 400;

/** While nothing walks, ambience still needs to move; 15 fps is smooth enough and cheap. */
export const AMBIENT_FRAME_MS = 66;

/**
 * The small non-verbal mark over a character's head, derived only from the agent's own
 * activity. Thinking shows an ellipsis, waiting a question mark, failure a bang, delegating
 * its purpose (or activity label), and a finished subagent a tick.
 */
export function bubbleForAgent(agent: OfficeAgent): OfficeBubble | null {
  const kind = activityKindOf(agent);
  switch (kind) {
    case 'thinking':
      return { text: '…', tone: 'neutral' };
    case 'waitingPermission':
    case 'waitingChoice':
      return { text: '?', tone: 'wait' };
    case 'failed':
      return { text: '!', tone: 'error' };
    case 'delegating': {
      const raw = (agent.purpose ?? agent.activity?.label ?? '').trim();
      const text = raw.length > 22 ? `${raw.slice(0, 21)}…` : raw;
      return { text: text || 'Delegating', tone: 'info' };
    }
    case 'done':
      return { text: '✓', tone: 'done' };
    default:
      return null;
  }
}

/* ---------- Canvas drawing ---------- */

const NAMEPLATE_H = 9;

/**
 * Furniture offsets relative to the character's standing point, in world pixels. A negative dy
 * lifts the prop, which is how a station's character reads as standing a step lower (or, with
 * dx, off to the side) than the piece of furniture behind them.
 */
const STATION_FURNITURE_OFFSET: Partial<Record<OfficeStation, { dx: number; dy: number }>> = {
  cabinet: { dx: -13, dy: -5 },
  lounge: { dx: 0, dy: -4 },
  library: { dx: 0, dy: -3 },
  terminal: { dx: 0, dy: -2 },
};

/** Where a station's furniture is drawn: the standing point shifted by its furniture offset. */
function furniturePoint(zone: SceneZone, station: OfficeStation): { x: number; y: number } {
  const p = stationPoint(zone, station, 0);
  const off = STATION_FURNITURE_OFFSET[station];
  return { x: p.x + (off?.dx ?? 0), y: p.y + (off?.dy ?? 0) };
}

/** Station furniture drawn behind the character standing at it (props, not work surfaces). */
const STATIONS_BEHIND_CHARACTER: ReadonlySet<OfficeStation> = new Set<OfficeStation>([
  'lounge',
  'library',
  'terminal',
  'cabinet',
  'archive',
]);
const CHAR_SCALE = 1;
/** Height of the back wall; every station sits below it. */
const WALL_H = 34;
const FONT = 'ui-monospace, SFMono-Regular, Menlo, monospace';

interface ZoneActivity {
  live: boolean;
  waiting: boolean;
}

/** Which zones hold a live or waiting agent: the only places touched by the accent. */
function zoneActivities(scene: OfficeScene): Map<number, ZoneActivity> {
  const map = new Map<number, ZoneActivity>();
  for (const ch of scene.getCharacters()) {
    if (!ch.present) continue;
    const kind = activityKindOf(ch.agent);
    const waiting = kind === 'waitingPermission' || kind === 'waitingChoice';
    const idle = kind === 'idle' || kind === 'done' || kind === 'failed' || kind === 'stopped';
    const current = map.get(ch.zoneIndex) ?? { live: false, waiting: false };
    if (waiting) current.waiting = true;
    else if (!idle) current.live = true;
    map.set(ch.zoneIndex, current);
  }
  return map;
}

/** Frost marks a live or waiting state; idle rooms stay neutral. */
function zoneAccent(pal: SpritePalette, activity: ZoneActivity | undefined): string {
  if (!activity) return pal.line;
  return activity.live || activity.waiting ? pal.live : pal.line;
}

/** Progress through a repeating cycle, 0..1, purely from elapsedMs. */
function wave(elapsedMs: number, periodMs: number, phase = 0): number {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(periodMs) || periodMs <= 0) return 0;
  const t = elapsedMs / periodMs + phase;
  return t - Math.floor(t);
}

/** Smooth 0..1 breathing curve: 0 at the ends of the cycle, 1 in the middle. */
function pulse(elapsedMs: number, periodMs: number, phase = 0): number {
  return 0.5 - 0.5 * Math.cos(wave(elapsedMs, periodMs, phase) * Math.PI * 2);
}

function rect(
  ctx: OfficeDrawContext,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
}

function alphaRect(
  ctx: OfficeDrawContext,
  alpha: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
): void {
  ctx.globalAlpha = alpha;
  rect(ctx, x, y, w, h, color);
  ctx.globalAlpha = 1;
}

/** A chunky pixel-art prop: dark outline, fill and a 1px top highlight. */
function box(
  ctx: OfficeDrawContext,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  edge: string = F.outline,
  highlight: string = F.woodHi,
): void {
  rect(ctx, x - 1, y - 1, w + 2, h + 2, edge);
  rect(ctx, x, y, w, h, fill);
  if (w >= 4 && h >= 3) rect(ctx, x, y, w, 1, highlight);
}

/** Darken the floor under a prop so it sits on the room instead of floating. */
function shade(
  ctx: OfficeDrawContext,
  x: number,
  y: number,
  w: number,
  h: number,
  k = 0.7,
): void {
  alphaRect(ctx, 1 - k, x, y, w, h, ROOM.outline);
}

function shadow(
  ctx: OfficeDrawContext,
  cx: number,
  base: number,
  w: number,
  h = 4,
  k = 0.7,
): void {
  shade(ctx, cx - w / 2, base - h / 2, w, h, k);
}

function measure(ctx: OfficeDrawContext, text: string, fontSize: number): number {
  if (typeof ctx.measureText === 'function') {
    try {
      const width = ctx.measureText(text)?.width;
      if (typeof width === 'number' && Number.isFinite(width)) return width;
    } catch {
      /* fall through to the estimate */
    }
  }
  return text.length * fontSize * 0.62;
}

function fitText(ctx: OfficeDrawContext, text: string, maxWidth: number, fontSize: number): string {
  if (maxWidth <= 0) return '';
  if (measure(ctx, text, fontSize) <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && measure(ctx, `${out}…`, fontSize) > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

function drawText(
  ctx: OfficeDrawContext,
  text: string,
  x: number,
  y: number,
  color: string,
  fontSize: number,
  align: CanvasTextAlign = 'center',
): void {
  if (!text || typeof ctx.fillText !== 'function') return;
  ctx.fillStyle = color;
  ctx.font = `700 ${fontSize}px ${FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, Math.round(x), Math.round(y));
}

/* ---------- Room shell ---------- */

/** Back wall: panel seams, a darker dado and a lighter skirting board. */
function drawWall(ctx: OfficeDrawContext): void {
  rect(ctx, 0, 0, WORLD_W, WORLD_H, ROOM.outline);
  rect(ctx, 2, 0, WORLD_W - 4, WALL_H, ROOM.wallShade);
  rect(ctx, 2, 2, WORLD_W - 4, WALL_H - 8, ROOM.wall);
  for (let x = 30; x < WORLD_W - 8; x += 36) rect(ctx, x, 3, 1, WALL_H - 9, ROOM.wallShade);
  rect(ctx, 2, WALL_H - 9, WORLD_W - 4, 4, ROOM.wallShade);
  rect(ctx, 2, WALL_H - 6, WORLD_W - 4, 1, ROOM.wallHi);
  rect(ctx, 2, WALL_H - 5, WORLD_W - 4, 3, ROOM.base);
}

/** Warm plank floor with the wall's shadow along the top and a vignette at the bottom. */
function drawFloor(ctx: OfficeDrawContext): void {
  const inner = 2;
  rect(ctx, 0, WALL_H, WORLD_W, WORLD_H - WALL_H, ROOM.outline);
  rect(ctx, inner, WALL_H, WORLD_W - inner * 2, WORLD_H - WALL_H - inner, ROOM.floor);
  let row = 0;
  for (let y = WALL_H; y < WORLD_H - inner; y += 12, row++) {
    rect(ctx, inner, y, WORLD_W - inner * 2, 12, row % 2 ? ROOM.floorAlt : ROOM.floor);
    rect(ctx, inner, y, WORLD_W - inner * 2, 1, ROOM.seam);
    rect(ctx, inner, y + 1, WORLD_W - inner * 2, 1, ROOM.floorHi);
    const off = row % 2 === 0 ? 22 : 46;
    for (let x = inner + off; x < WORLD_W - inner; x += 48) rect(ctx, x, y, 1, 12, ROOM.seam);
  }
  // The wall casts a soft shadow onto the boards, and the far edge falls away.
  for (let i = 0; i < 6; i++) {
    alphaRect(ctx, 0.22 - i * 0.03, inner, WALL_H + i, WORLD_W - inner * 2, 1, ROOM.outline);
  }
  for (let i = 0; i < 8; i++) {
    alphaRect(ctx, 0.04 + i * 0.02, inner, WORLD_H - inner - 1 - i, WORLD_W - inner * 2, 1, ROOM.outline);
  }
}

/* ---------- Wall decor ---------- */

function drawPoster(ctx: OfficeDrawContext, x: number, y: number, w: number, h: number): void {
  box(ctx, x, y, w, h, F.paper, F.woodEdge, F.white);
  const lines = Math.min(4, Math.max(2, Math.floor((h - 4) / 3)));
  for (let i = 0; i < lines; i++) {
    rect(ctx, x + 2, y + 2 + i * 3, w - 4 - (i % 2) * 3, 1, F.dark);
  }
  rect(ctx, x + 2, y + h - 6, 6, 3, '#cb4f4f');
}

function drawPicture(
  ctx: OfficeDrawContext,
  x: number,
  y: number,
  w: number,
  h: number,
  style: number,
): void {
  box(ctx, x, y, w, h, F.gold, F.woodEdge, '#f0d080');
  const sky = style % 2 === 0 ? '#6084b0' : '#7a6040';
  const ground = style % 2 === 0 ? '#84b0c8' : '#a88c60';
  rect(ctx, x + 2, y + 2, w - 4, h - 4, sky);
  rect(ctx, x + 2, y + 2 + Math.floor((h - 4) / 2), w - 4, Math.floor((h - 4) / 2), ground);
  rect(ctx, x + 4, y + 3, 1, 1, F.paper);
}

function drawWallClock(ctx: OfficeDrawContext, x: number, y: number, size = 18): void {
  box(ctx, x, y, size, size, F.paper, F.woodEdge, F.white);
  const cx = x + size / 2;
  const cy = y + size / 2;
  rect(ctx, cx - 1, y + 2, 2, 1, F.dark);
  rect(ctx, cx - 1, y + size - 3, 2, 1, F.dark);
  rect(ctx, x + 2, cy, 1, 1, F.dark);
  rect(ctx, x + size - 3, cy, 1, 1, F.dark);
  const now = new Date();
  const hand = (angle: number, length: number, color: string, thick: number) => {
    for (let i = 0; i <= Math.round(length * 2); i++) {
      const px = cx + Math.sin(angle) * (i / 2);
      const py = cy - Math.cos(angle) * (i / 2);
      rect(ctx, px - (thick - 1) / 2, py - (thick - 1) / 2, thick, thick, color);
    }
  };
  const second = now.getSeconds();
  const minutes = now.getMinutes() + second / 60;
  const hours = (now.getHours() % 12) + minutes / 60;
  hand((hours / 12) * Math.PI * 2, 4, F.dark, 2);
  hand((minutes / 60) * Math.PI * 2, 6, F.dark, 1);
  hand((second / 60) * Math.PI * 2, 6.4, '#b03a2e', 1);
  rect(ctx, cx - 1, cy - 1, 2, 2, '#b03a2e');
}

/** Night window: glass, twinkling stars, a crescent moon and a mullion cross. */
function drawWindow(ctx: OfficeDrawContext, x: number, y: number, w: number, h: number, elapsedMs: number): void {
  rect(ctx, x - 2, y + h + 1, w + 4, 2, ROOM.wallShade);
  box(ctx, x, y, w, h, ROOM.glass, F.woodEdge, ROOM.wallHi);
  for (let i = 0; i < 16; i++) {
    const seed = ((i + 3) * 2246822519) % 1000003;
    const sx = x + 3 + (seed % (w - 8));
    const sy = y + 2 + ((seed >>> 6) % (h - 7));
    const twinkle = 0.25 + 0.6 * pulse(elapsedMs, 2200 + (i % 5) * 640, (seed % 97) / 97);
    alphaRect(ctx, twinkle, sx, sy, 1, 1, ROOM.star);
  }
  const mx = x + w - 16;
  const my = y + 8;
  rect(ctx, mx - 4, my - 1, 9, 3, ROOM.moon);
  rect(ctx, mx - 1, my - 4, 3, 9, ROOM.moon);
  rect(ctx, mx - 3, my - 3, 7, 7, ROOM.moon);
  rect(ctx, mx - 3, my - 3, 7, 7, ROOM.moon);
  rect(ctx, mx + 1, my - 3, 6, 7, ROOM.glass);
  rect(ctx, x + w / 2 - 1, y, 2, h, ROOM.wallHi);
  rect(ctx, x, y + h / 2 - 1, w, 2, ROOM.wallHi);
}

/** A pot on the wall with a vine trailing down. */
function drawHangingPlant(ctx: OfficeDrawContext, x: number, y: number, h: number, elapsedMs: number): void {
  box(ctx, x, y, 10, 7, F.pot, F.outline, F.pot);
  const sway = Math.round(Math.sin((elapsedMs / 2400 + x * 0.05) * Math.PI * 2));
  for (let i = 0; i < h; i++) {
    const cx = x + 1 + ((i + sway) >> 2) % 3;
    rect(ctx, cx, y + 6 + i, 1, 1, i % 3 === 0 ? F.plantHi : F.plant);
    rect(ctx, cx + 1, y + 6 + i, 1, 1, F.plantShade);
  }
}

/** Entry tiles by the door and the lounge carpet. */
function drawFloorZones(ctx: OfficeDrawContext): void {
  // Checkerboard entry under the door.
  const tx = 4;
  const ty = WALL_H + 1;
  for (let j = 0; j < 34; j += 8) {
    for (let i = 0; i < 48; i += 8) {
      const light = ((i / 8 + j / 8) % 2) === 0;
      rect(ctx, tx + i, ty + j, 8, Math.min(8, 34 - j), light ? ROOM.tileLight : ROOM.tileDark);
    }
  }
  // Doormat at the entrance threshold: floor decor, so no character can be covered by it.
  box(ctx, 10, 42, 26, 9, ROOM.carpet, F.outline, F.matHi);
  for (let i = 0; i < 20; i += 4) rect(ctx, 13 + i, 44, 2, 5, '#31584c');

  // Lounge carpet: dark border, lighter field.
  const cx = 198;
  const cy = 126;
  const cw = 112;
  const ch = 50;
  rect(ctx, cx - 1, cy - 1, cw + 2, ch + 2, ROOM.carpetShade);
  rect(ctx, cx, cy, cw, ch, ROOM.carpet);
  rect(ctx, cx + 3, cy + 3, cw - 6, ch - 6, ROOM.carpetHi);
  rect(ctx, cx + 6, cy + 6, cw - 12, ch - 12, ROOM.carpet);
}

/** Slow dust motes in the shaft of window light. */
function drawMotes(ctx: OfficeDrawContext, elapsedMs: number): void {
  if (elapsedMs <= 0) return;
  const t = elapsedMs / 1000;
  for (let i = 0; i < 8; i++) {
    const seed = ((i + 1) * 2654435761) % 1000003;
    const bx = 120 + (seed % 56);
    const by = WALL_H + 12 + ((seed >>> 7) % 40);
    const x = bx + Math.sin(t * 0.32 + i * 1.7) * 3;
    const y = by + Math.cos(t * 0.24 + i * 0.9) * 2;
    alphaRect(ctx, 0.1 + 0.2 * pulse(elapsedMs, 6000 + i * 480, i * 0.17), x, y, 1, 1, F.white);
  }
}

/* ---------- Furniture ---------- */

function drawPlant(ctx: OfficeDrawContext, cx: number, base: number, tall = 1, elapsedMs = 0): void {
  box(ctx, cx - 4, base - 7, 8, 7, F.pot, F.outline, F.pot);
  rect(ctx, cx - 4, base - 3, 8, 2, F.potShade);
  const sway = Math.round(Math.sin((elapsedMs / 2600 + cx * 0.03) * Math.PI * 2));
  for (let i = 0; i < 6 * tall; i++) {
    const y = base - 8 - i;
    const spread = 1 + Math.floor(i / 3);
    rect(ctx, cx - spread + (i > 3 ? sway : 0), y, 1, 1, F.plantShade);
    rect(ctx, cx + spread + (i > 3 ? sway : 0), y, 1, 1, F.plant);
    rect(ctx, cx, y, 1, 1, i % 2 ? F.plantHi : F.plant);
  }
}

/** Desk with a CRT, keyboard, mouse and mug; the sitter stands behind it. */
function drawDesk(
  ctx: OfficeDrawContext,
  cx: number,
  y: number,
  s: number,
  width: number,
  elapsedMs: number,
  lead = false,
  withMonitor = true,
): void {
  const w = width * s;
  const x = cx - w / 2;
  const top = y - 9 * s;
  const h = 5 * s;
  shadow(ctx, cx, y, w + 4, 5, 0.72);
  rect(ctx, x + 4 * s, top + h, 3 * s, 4 * s, F.metalDk);
  rect(ctx, x + w - 7 * s, top + h, 3 * s, 4 * s, F.metalDk);
  box(ctx, x, top, w, h, F.wood, F.woodEdge, F.woodHi);
  rect(ctx, x + 1, top + h - 1, w - 2, 1, F.woodShade);

  // CRT on the right end of the desk, clear of the sitter's head.
  if (!withMonitor) return;
  const mw = 13 * s;
  const mh = 10 * s;
  const mx = x + w - mw - 2 * s;
  const my = top - mh;
  box(ctx, mx, my, mw, mh, F.crt, F.crtBezel, F.white);
  rect(ctx, mx + 2 * s, my + 2 * s, mw - 4 * s, mh - 5 * s, F.screen);
  rect(ctx, mx + 3 * s, my + 3 * s, mw - 6 * s, 1, F.screenDim);
  rect(ctx, mx + 3 * s, my + 5 * s, (mw - 6 * s) / 2, 1, F.screenOn);
  rect(ctx, mx + 3 * s, my + 7 * s, mw - 9 * s, 1, F.screenDim);
  if (elapsedMs > 0 && wave(elapsedMs + mx * 13, 900) < 0.5) {
    rect(ctx, mx + mw - 5 * s, my + 7 * s, 2 * s, 1, F.screenText);
  }
  rect(ctx, mx + mw / 2 - 1, my + mh, 2 * s, 2 * s, F.crtShade);

  // Keyboard, mouse and a mug on the left half.
  rect(ctx, x + 4 * s, top + 1 * s, 11 * s, 2 * s, F.keyboard);
  rect(ctx, x + 5 * s, top + 1 * s, 9 * s, 1, F.crtBezel);
  rect(ctx, x + 17 * s, top + 2 * s, 1 * s, 1 * s, F.keyboard);
  rect(ctx, x + 20 * s, top + 1 * s, 3 * s, 3 * s, F.white);
  rect(ctx, x + 23 * s, top + 2 * s, 1 * s, 1 * s, F.white);
  if (elapsedMs > 0) {
    for (let i = 0; i < 2; i++) {
      const ph = wave(elapsedMs, 2600, i * 0.5 + x * 0.01);
      const sx = x + 21 * s + Math.sin((elapsedMs / 1100 + i) * Math.PI * 2) * 1.4;
      alphaRect(ctx, 0.3 * (1 - ph), sx, top - 2 - ph * 6, 1, 1, F.white);
    }
  }
  if (lead) {
    rect(ctx, x + 4 * s, top - 2, 11 * s, 2, F.woodShade);
    rect(ctx, x + 5 * s, top - 2, 9 * s, 1, F.gold);
  }
}

/** Shared bench: several CRTs along one long desk for the flanking seats. */
function drawBench(
  ctx: OfficeDrawContext,
  cx: number,
  y: number,
  s: number,
  elapsedMs: number,
  withMonitor = true,
): void {
  const w = 104 * s;
  const x = cx - w / 2;
  const top = y - 9 * s;
  const h = 5 * s;
  shadow(ctx, cx, y, w + 4, 6, 0.72);
  for (const off of [-32, 0, 32]) {
    rect(ctx, cx + off * s - 1, top + h, 3 * s, 4 * s, F.metalDk);
  }
  box(ctx, x, top, w, h, F.wood, F.woodEdge, F.woodHi);
  rect(ctx, x + 1, top + h - 1, w - 2, 1, F.woodShade);
  if (!withMonitor) return;
  for (const [off, on] of [
    [-46, true],
    [46, true],
  ] as const) {
    const mw = 9 * s;
    const mh = 8 * s;
    const mx = cx + off * s;
    const my = top - mh;
    box(ctx, mx, my, mw, mh, F.crt, F.crtBezel, F.white);
    rect(ctx, mx + 2 * s, my + 2 * s, mw - 4 * s, mh - 5 * s, F.screen);
    if (on) {
      rect(ctx, mx + 3 * s, my + 3 * s, mw - 6 * s, 1, F.screenDim);
      rect(ctx, mx + 3 * s, my + 5 * s, (mw - 6 * s) / 2, 1, F.screenOn);
      if (elapsedMs > 0 && wave(elapsedMs + mx * 11, 1100) < 0.5) {
        rect(ctx, mx + mw - 5 * s, my + 5 * s, 2 * s, 1, F.screenText);
      }
    }
    rect(ctx, mx + mw / 2 - 1, my + mh, 2 * s, 2 * s, F.crtShade);
    rect(ctx, mx - 12 * s, top + 2 * s, 8 * s, 2 * s, F.keyboard);
    rect(ctx, mx - 11 * s, top + 2 * s, 6 * s, 1, F.crtBezel);
  }
  // The middle seats stay open: two mugs and a keyboard run instead of a centre monitor.
  for (const mx of [-9, 6]) {
    rect(ctx, cx + mx * s, top + 1 * s, 3 * s, 3 * s, F.white);
    rect(ctx, cx + (mx + 3) * s, top + 2 * s, 1 * s, 1 * s, F.white);
  }
  rect(ctx, cx - 6 * s, top + 1 * s, 10 * s, 2 * s, F.keyboard);
  rect(ctx, cx - 5 * s, top + 1 * s, 8 * s, 1, F.crtBezel);
}

function drawShelf(ctx: OfficeDrawContext, x: number, y: number, s: number): void {
  const w = 24 * s;
  const h = 26 * s;
  shadow(ctx, x + w / 2, y + h, w + 2, 5, 0.72);
  box(ctx, x, y, w, h, F.wood, F.woodEdge, F.woodHi);
  const rowH = (h - 4 * s) / 3;
  let k = 0;
  for (let row = 0; row < 3; row++) {
    const sy = y + 2 * s + row * rowH;
    rect(ctx, x + 1, sy + rowH - 1, w - 2, Math.max(1, s), F.woodEdge);
    const bw = Math.max(2, Math.floor((w - 4) / 9));
    for (let b = 0; b < 8; b++) {
      const bh = Math.max(2, rowH - 2 - ((row + b) % 3) * s);
      rect(
        ctx,
        x + 2 + b * (bw + 1),
        sy + (rowH - 1 - bh),
        bw,
        bh,
        BOOKS[k % BOOKS.length]!,
      );
      k++;
    }
  }
}

function drawCabinet(ctx: OfficeDrawContext, x: number, y: number, s: number): void {
  const w = 20 * s;
  const h = 18 * s;
  shadow(ctx, x + w / 2, y + h, w + 2, 5, 0.72);
  box(ctx, x, y, w, h, F.metal, F.outline, F.metalHi);
  const rowH = h / 3;
  for (let r = 0; r < 3; r++) {
    rect(ctx, x + 1, y + (r + 1) * rowH, w - 2, 1, F.metalDk);
    rect(ctx, x + w / 2 - 2 * s, y + r * rowH + rowH / 2, 4 * s, 1, F.metalDk);
  }
}

function drawRack(ctx: OfficeDrawContext, x: number, y: number, s: number, elapsedMs: number): void {
  const w = 18 * s;
  const h = 26 * s;
  shadow(ctx, x + w / 2, y + h, w + 2, 5, 0.72);
  box(ctx, x, y, w, h, F.metalDk, F.outline, F.metal);
  const rowH = (h - 4 * s) / 5;
  for (let r = 0; r < 5; r++) {
    const sy = y + 2 * s + r * rowH;
    rect(ctx, x + 2 * s, sy, w - 8 * s, Math.max(1, rowH - 2 * s), ROOM.outline);
    rect(ctx, x + 3 * s, sy + 1, w - 10 * s, 1, F.metal);
    const lit = wave(elapsedMs + x * 11, 1300, r * 0.27) < 0.5;
    const led = !lit ? F.metalDk : r % 3 === 0 ? F.screenOn : r % 3 === 1 ? F.gold : '#cb4f4f';
    rect(ctx, x + w - 4 * s, sy + 1, 2 * s, 2 * s, led);
  }
  if (elapsedMs > 0) {
    const scan = wave(elapsedMs + x * 17, 3200);
    alphaRect(ctx, 0.22, x + 2 * s, y + 2 * s + scan * (h - 5 * s), w - 4 * s, 1, F.screenOn);
  }
}

/** A standing board on two legs: whiteboard or cork planning board. */
function drawBoard(
  ctx: OfficeDrawContext,
  cx: number,
  y: number,
  s: number,
  kind: 'whiteboard' | 'planning' | 'failed',
): void {
  const w = (kind === 'whiteboard' ? 36 : 32) * s;
  const h = 18 * s;
  const x = cx - w / 2;
  const top = y - 34 * s;
  shadow(ctx, cx, y, w - 6 * s, 4, 0.72);
  rect(ctx, x + 3 * s, top + h, 2 * s, 16 * s, F.woodEdge);
  rect(ctx, x + w - 5 * s, top + h, 2 * s, 16 * s, F.woodEdge);
  if (kind === 'whiteboard') {
    box(ctx, x, top, w, h, F.white, F.metalDk, F.white);
    rect(ctx, x + 3 * s, top + 4 * s, 14 * s, 1, '#3f8fc9');
    rect(ctx, x + 3 * s, top + 8 * s, 24 * s, 1, F.dark);
    rect(ctx, x + 3 * s, top + 12 * s, 10 * s, 1, '#cb4f4f');
    rect(ctx, x + 16 * s, top + 12 * s, 9 * s, 1, F.dark);
    rect(ctx, x, top + h + 1, w, 2 * s, F.metalDk);
    rect(ctx, x + 5 * s, top + h, 4 * s, 1, '#cb4f4f');
    rect(ctx, x + 12 * s, top + h, 4 * s, 1, '#3f8fc9');
  } else if (kind === 'planning') {
    box(ctx, x, top, w, h, '#a9754a', F.woodEdge, '#c08b58');
    const notes = ['#f2d16b', '#f2a1a1', '#a1d6f2', '#b7e8a1'];
    const nw = Math.max(3, 5 * s);
    const nh = Math.max(3, 4 * s);
    for (let i = 0; i < 6; i++) {
      const c = i % 3;
      const r = Math.floor(i / 3);
      const nx = x + 3 * s + c * (nw + 3 * s);
      const ny = top + 3 * s + r * (nh + 3 * s);
      rect(ctx, nx, ny, nw, nh, notes[i % notes.length]!);
      rect(ctx, nx + 1, ny + 1, 1, 1, F.dark);
    }
  } else {
    box(ctx, x, top, w, h, F.paper, F.outline, F.white);
    rect(ctx, cx - 5 * s, top + 4 * s, 3 * s, 11 * s, '#cb4f4f');
    rect(ctx, cx - 9 * s, top + 8 * s, 11 * s, 3 * s, '#cb4f4f');
  }
}

function drawWorkbench(ctx: OfficeDrawContext, cx: number, y: number, s: number, withTools = true): void {
  const w = 32 * s;
  const x = cx - w / 2;
  const top = y - 9 * s;
  // Pegboard hangs above the bench, high enough to clear the tallest character head (y-24).
  const pegH = 13 * s;
  const pegTop = y - 27 * s - pegH;
  if (withTools) {
    box(ctx, x, pegTop, w, pegH, F.woodShade, F.woodEdge, F.wood);
    rect(ctx, x + 6 * s, pegTop + 3 * s, 2 * s, 6 * s, F.metal);
  rect(ctx, x + 4 * s, pegTop + 2 * s, 6 * s, 2 * s, F.metalDk);
  rect(ctx, x + 20 * s, pegTop + 4 * s, 2 * s, 6 * s, F.metalHi);
  rect(ctx, x + 22 * s, pegTop + 3 * s, 3 * s, 2 * s, F.metalHi);
    rect(ctx, x + 19 * s, pegTop + 9 * s, 4 * s, 2 * s, F.metalHi);
  }
  // Closed cabinet front so a sitter's legs never show under the bench.
  shadow(ctx, cx, y, w + 2, 5, 0.72);
  box(ctx, x, top + 4 * s, w, 5 * s, F.woodShade, F.woodEdge, F.wood);
  for (let i = x + 4 * s; i < x + w - 6 * s; i += 14 * s) {
    rect(ctx, i, top + 6 * s, 10 * s, 2 * s, F.wood);
  }
  box(ctx, x, top, w, 4 * s, F.wood, F.woodEdge, F.woodHi);
  // The project on the bench.
  rect(ctx, x + 8 * s, top - 4 * s, 10 * s, 4 * s, F.crt);
  rect(ctx, x + 10 * s, top - 3 * s, 2 * s, 2 * s, F.screenOn);
  rect(ctx, x + 15 * s, top - 3 * s, 2 * s, 2 * s, '#cb4f4f');
}

function drawCrates(ctx: OfficeDrawContext, cx: number, y: number, s: number): void {
  const base = y - 2 * s;
  shadow(ctx, cx, y, 26 * s, 5, 0.72);
  box(ctx, cx - 13 * s, base - 10 * s, 12 * s, 10 * s, F.crate, F.woodEdge, F.paperShade);
  box(ctx, cx + 1 * s, base - 12 * s, 11 * s, 12 * s, F.paperShade, F.woodEdge, F.paper);
  box(ctx, cx - 9 * s, base - 18 * s, 10 * s, 8 * s, F.wood, F.woodEdge, F.woodHi);
  rect(ctx, cx - 6 * s, base - 15 * s, 4 * s, 1, F.woodEdge);
  rect(ctx, cx + 4 * s, base - 8 * s, 4 * s, 1, F.dark);
}

function drawSofa(ctx: OfficeDrawContext, cx: number, y: number, s: number): void {
  const w = 92 * s;
  const x = cx - w / 2;
  const top = y - 8 * s;
  const h = 16 * s;
  shadow(ctx, cx, y + 8 * s, w, 7, 0.68);
  box(ctx, x, top, w, h, F.sofa, F.outline, F.sofaHi);
  rect(ctx, x + 1, top + h - 5 * s, w - 2, 3 * s, F.sofaShade);
  const seats = 4;
  const sw = (w - 4) / seats;
  for (let i = 0; i < seats; i++) {
    rect(ctx, x + 2 + i * sw, top + 2 * s, sw - 1, 7 * s, F.sofaShade);
    rect(ctx, x + 2 + i * sw, top + 2 * s, sw - 1, 1, F.sofaHi);
  }
  rect(ctx, x + 2, top + h - 2 * s, 2 * s, 2 * s, F.outline);
  rect(ctx, x + w - 4 * s, top + h - 2 * s, 2 * s, 2 * s, F.outline);
}

/**
 * The lounge coffee table sits in FRONT of the sitter (drawn after the characters), so a
 * seated character's feet disappear behind it instead of resting on the sofa.
 */
function drawCoffeeTable(ctx: OfficeDrawContext, cx: number, feetY: number, s: number): void {
  const tw = 30 * s;
  const tx = cx - tw / 2;
  const ty = feetY - 5 * s;
  shadow(ctx, cx, ty + 11 * s, tw, 4, 0.7);
  box(ctx, tx, ty, tw, 7 * s, F.wood, F.woodEdge, F.woodHi);
  rect(ctx, tx, ty + 6 * s, tw, Math.max(1, s), F.woodShade);
  rect(ctx, tx + 2 * s, ty + 7 * s, 2 * s, 4 * s, F.woodShade);
  rect(ctx, tx + tw - 4 * s, ty + 7 * s, 2 * s, 4 * s, F.woodShade);
  // A mug and a folded paper at the far end, clear of the sitter's lap.
  rect(ctx, tx + tw - 9 * s, ty - 4 * s, 4 * s, 4 * s, F.white);
  rect(ctx, tx + tw - 5 * s, ty - 3 * s, 1 * s, 2 * s, F.white);
  rect(ctx, tx + 3 * s, ty + 1 * s, 5 * s, 2 * s, F.paperShade);
}

function drawDoorway(ctx: OfficeDrawContext, cx: number, y: number, s: number): void {
  const w = 30 * s;
  const h = 26 * s;
  const x = cx - w / 2;
  // The leaf ends above the tallest character head (y - 24) so nothing can cover a face.
  const top = y - 56 * s;
  shadow(ctx, cx, y - 30 * s, w, 5, 0.7);
  // Frame, leaf, glass pane and handle.
  box(ctx, x - 2, top - 2, w + 4, h + 3, F.woodShade, F.woodEdge, F.wood);
  box(ctx, x, top, w, h, F.door, F.woodEdge, F.woodHi);
  rect(ctx, x + 3, top + 3, w - 6, 10 * s, ROOM.glass);
  rect(ctx, x + 4, top + 4, 2, 8 * s, ROOM.wallHi);
  rect(ctx, x + 3, top + 15 * s, w - 6, 9 * s, F.doorShade);
  rect(ctx, x + 3, top + 15 * s, w - 6, 1, F.woodEdge);
  rect(ctx, x + 4, top + 12 * s, 2, 3, F.gold);
  // Lamp above the frame.
  box(ctx, cx - 3, top - 7, 6, 3, F.paper, F.outline, F.white);
  // Doormat at the threshold, on the tiled entry.

}

/** Water cooler and the tea counter: room furniture that never hosts an agent. */
function drawCooler(ctx: OfficeDrawContext, x: number, y: number): void {
  shadow(ctx, x + 6, y + 22, 16, 5, 0.72);
  box(ctx, x, y + 8, 12, 14, F.crt, F.outline, F.white);
  box(ctx, x + 1, y - 1, 10, 9, F.water, F.outline, '#aeeaf5');
  rect(ctx, x + 2, y - 4, 8, 3, F.water);
  rect(ctx, x + 1, y - 4, 1, 3, F.outline);
  rect(ctx, x + 10, y - 4, 1, 3, F.outline);
  rect(ctx, x + 2, y - 4, 8, 1, F.outline);
  rect(ctx, x + 4, y + 12, 3, 3, F.metalDk);
  rect(ctx, x + 2, y + 21, 8, 2, F.metalDk);
}

function drawTeaCounter(ctx: OfficeDrawContext, x: number, y: number, w: number): void {
  shadow(ctx, x + w / 2, y + 18, w, 5, 0.72);
  box(ctx, x, y, w, 16, F.wood, F.woodEdge, F.woodHi);
  rect(ctx, x, y, w, 3, F.woodHi);
  rect(ctx, x, y + 4, w, 1, F.woodShade);
  rect(ctx, x + 1, y + 12, w - 2, 3, F.woodShade);
  for (let i = x + 4; i < x + w - 12; i += 20) {
    rect(ctx, i, y + 6, 14, 6, F.woodShade);
    rect(ctx, i, y + 6, 14, 1, F.woodEdge);
    rect(ctx, i + 7, y + 9, 1, 1, F.gold);
  }
  box(ctx, x + 5, y - 10, 10, 10, F.metal, F.outline, F.metalHi);
  rect(ctx, x + 15, y - 8, 3, 3, F.metalDk);
  rect(ctx, x + 8, y - 13, 4, 3, F.metalDk);
  for (let i = 0; i < 3; i++) {
    const mx = x + 24 + i * 9;
    box(ctx, mx, y - 5, 5, 5, F.white, F.outline, F.white);
    rect(ctx, mx + 5, y - 3, 1, 2, F.white);
  }
  box(ctx, x + w - 16, y - 9, 8, 9, F.pot, F.outline, F.pot);
  for (let i = 0; i < 6; i++) {
    rect(ctx, x + w - 14, y - 10 - i, 1, 1, F.plant);
    rect(ctx, x + w - 12, y - 10 - i, 1, 1, i % 2 ? F.plantHi : F.plantShade);
    if (i > 2) rect(ctx, x + w - 16, y - 10 - i, 1, 1, F.plantShade);
  }
}

/** Every station is a real piece of furniture, scaled to its room. */
function drawStation(
  ctx: OfficeDrawContext,
  zone: SceneZone,
  station: OfficeStation,
  mode: OfficeSceneMode,
  accent: string,
  elapsedMs: number,
): void {
  const s = mode === 'shared' ? 0.55 : 1;
  const point = furniturePoint(zone, station);
  const x = point.x;
  const y = point.y;
  // In a shared mini-room there is no space for standing boards; they would sit on a head.
  if (mode === 'shared' && (station === 'whiteboard' || station === 'planning' || station === 'failed')) {
    return;
  }
  switch (station) {
    case 'desk':
      drawBench(ctx, x, y, s, elapsedMs, mode === 'session');
      break;
    case 'lead':
      drawDesk(ctx, x, y, s, 46, elapsedMs, true, mode === 'session');
      break;
    case 'library':
      drawShelf(ctx, x - 12 * s, y - 28 * s, s);
      break;
    case 'cabinet':
      drawCabinet(ctx, x - 10 * s, y - 20 * s, s);
      break;
    case 'workbench':
      drawWorkbench(ctx, x, y, s, mode === 'session');
      break;
    case 'terminal':
      drawRack(ctx, x - 9 * s, y - 28 * s, s, elapsedMs);
      break;
    case 'whiteboard':
      drawBoard(ctx, x - 28 * s, y, s, 'whiteboard');
      break;
    case 'planning':
      drawBoard(ctx, x + 28 * s, y, s, 'planning');
      break;
    case 'door':
      if (mode === 'session') drawDoorway(ctx, x, y, s);
      break;
    case 'lounge':
      drawSofa(ctx, x, y, s);
      break;
    case 'archive':
      drawCrates(ctx, x, y, s);
      break;
    case 'failed':
      drawBoard(ctx, x - 24 * s, y, s, 'failed');
      break;
  }
}

/* ---------- Shared-mode zone rooms ---------- */

function drawZones(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  zones: SceneZone[],
  mode: OfficeSceneMode,
  activities: Map<number, ZoneActivity>,
  elapsedMs: number,
): void {
  if (mode !== 'shared') return;
  for (const zone of zones) {
    const activity = activities.get(zone.index);
    const accent = zoneAccent(pal, activity);
    const w = zone.width - 1;
    const h = zone.height - 1;
    const lit = activity?.live || activity?.waiting;
    const p = lit ? pulse(elapsedMs, activity?.waiting ? 1500 : 3400, zone.index * 0.21) : 0;
    rect(ctx, zone.x, zone.y, w, h, F.outline);
    rect(ctx, zone.x + 1, zone.y + 1, w - 2, 11, ROOM.wall);
    rect(ctx, zone.x + 1, zone.y + 9, w - 2, 3, ROOM.base);
    rect(ctx, zone.x + 1, zone.y + 12, w - 2, h - 13, ROOM.floor);
    for (let ty = zone.y + 12; ty < zone.y + h - 1; ty += 9) {
      rect(ctx, zone.x + 1, ty, w - 2, 1, ROOM.seam);
    }
    // A small night window on the wall and the session's status strip beside it.
    rect(ctx, zone.x + 4, zone.y + 2, 12, 6, ROOM.glass);
    rect(ctx, zone.x + 5, zone.y + 3, 2, 2, ROOM.star);
    rect(ctx, zone.x + 11, zone.y + 5, 2, 1, ROOM.star);
    rect(ctx, zone.x + 4, zone.y + 2, 12, 1, ROOM.wallHi);
    rect(ctx, zone.x + 4, zone.y + 7, 12, 1, ROOM.wallHi);
    rect(ctx, zone.x + 21, zone.y + 3, w - 26, 2, accent);
    if (p > 0) alphaRect(ctx, 0.25 + 0.55 * p, zone.x + 21, zone.y + 3, w - 26, 2, accent);
    rect(ctx, zone.x + 21, zone.y + 6, Math.max(6, Math.floor((w - 26) / 2)), 1, ROOM.wallHi);
  }
}

/* ---------- Characters and marks ---------- */

function presentCharacters(scene: OfficeScene): SceneCharacter[] {
  return scene
    .getCharacters()
    .filter((c) => c.present)
    .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The little drifting z above a sleeping character (3x3 pixel glyph). */
function drawZ(ctx: OfficeDrawContext, x: number, y: number, alpha: number, color: string): void {
  alphaRect(ctx, alpha, x, y, 3, 1, color);
  alphaRect(ctx, alpha, x + 1, y + 1, 1, 1, color);
  alphaRect(ctx, alpha, x, y + 2, 3, 1, color);
}

function drawSceneCharacters(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  chars: SceneCharacter[],
  elapsedMs: number,
): void {
  for (const ch of chars) {
    const frame = animationFrame(ch.pose, elapsedMs + (ch.persona.seed % 900));
    alphaRect(ctx, 0.32, ch.x - 8, ch.y - 2, 16, 3, ROOM.outline);
    if (ch.pose === 'waiting') {
      const p = pulse(elapsedMs + ch.persona.seed * 31, 1300);
      const spread = 8 + Math.round(p * 4);
      alphaRect(ctx, 0.5 * (1 - p), ch.x - spread - 2, ch.y - 1, 2, 1, pal.live);
      alphaRect(ctx, 0.5 * (1 - p), ch.x + spread, ch.y - 1, 2, 1, pal.live);
    }
    if (ch.pose === 'sleeping' && elapsedMs > 0) {
      const p = wave(elapsedMs + ch.persona.seed * 53, 2800);
      drawZ(ctx, ch.x + 6 + Math.round(p * 3), ch.y - SPRITE_H - 1 - Math.round(p * 7), 0.85 * (1 - p), F.paper);
    }
    if ((ch.pose === 'running' || ch.pose === 'editing' || ch.pose === 'searching') && elapsedMs > 0) {
      const ph = wave(elapsedMs + (ch.persona.seed % 700), 1200);
      if (ph < 0.3) {
        const side = ch.facing === 'left' ? -1 : 1;
        alphaRect(ctx, 0.8 * (1 - ph / 0.3), ch.x + side * 7, ch.y - 13 - Math.round(ph * 12), 1, 1, F.white);
      }
    }
    drawCharacter(
      ctx,
      {
        x: ch.x,
        y: ch.y,
        scale: CHAR_SCALE,
        persona: ch.persona,
        pose: ch.pose,
        frame,
        facing: ch.facing,
      },
      pal,
    );
  }
}

/** Speech bubble: paper-white, dark outline, small tail, one motion per tone. */
function drawBubble(
  ctx: OfficeDrawContext,
  bubble: OfficeBubble,
  ch: SceneCharacter,
  zone: SceneZone | null,
  elapsedMs: number,
): void {
  const fontSize = 6;
  const glyph = bubble.text.length <= 1;
  const text = glyph ? bubble.text : fitText(ctx, bubble.text, 50, fontSize);
  const textWidth = glyph ? 4 : measure(ctx, text, fontSize);
  const w = Math.max(10, Math.min(58, Math.round(textWidth + 8)));
  const h = 11;
  const tone =
    bubble.tone === 'wait'
      ? '#b07f22'
      : bubble.tone === 'error'
        ? '#a83427'
        : bubble.tone === 'done'
          ? '#287a45'
          : F.dark;
  let dy = 0;
  let dx = 0;
  if (elapsedMs > 0) {
    if (bubble.tone === 'wait') dy = -Math.round(pulse(elapsedMs, 1100) * 2);
    else if (bubble.tone === 'error') {
      const step = Math.floor(elapsedMs / 140) % 6;
      dx = step === 1 ? -1 : step === 3 ? 1 : 0;
    } else if (bubble.tone === 'done') dy = -Math.round(wave(elapsedMs, 1800) * 2);
    else dy = -Math.round(pulse(elapsedMs, 1700));
  }
  let bx = Math.round(ch.x - w / 2) + dx;
  let by = Math.round(ch.y - SPRITE_H * CHAR_SCALE - h - 3) + dy;
  if (zone) {
    bx = Math.min(zone.x + zone.width - w - 2, Math.max(zone.x + 2, bx));
    by = Math.min(zone.y + zone.height - h - 4, Math.max(zone.y + 12, by));
  } else {
    bx = Math.min(WORLD_W - w - 2, Math.max(2, bx));
    by = Math.min(WORLD_H - h - 4, Math.max(WALL_H + 2, by));
  }
  rect(ctx, bx - 1, by - 1, w + 2, h + 2, F.outline);
  rect(ctx, bx, by, w, h, F.paper);
  rect(ctx, bx, by, w, 1, F.white);
  rect(ctx, bx, by + h - 1, w, 1, tone);
  rect(ctx, Math.round(ch.x) - 1, by + h, 3, 2, F.outline);
  rect(ctx, Math.round(ch.x), by + h, 1, 1, F.paper);
  drawText(ctx, text, bx + w / 2, by + h / 2 - 0.5, bubble.tone === 'neutral' ? F.dark : tone, fontSize);
}

function drawSceneBubbles(
  ctx: OfficeDrawContext,
  zones: SceneZone[],
  chars: SceneCharacter[],
  elapsedMs: number,
): void {
  const byZone = new Map(zones.map((z) => [z.index, z]));
  for (const ch of chars) {
    const bubble = bubbleForAgent(ch.agent);
    if (!bubble) continue;
    drawBubble(ctx, bubble, ch, byZone.get(ch.zoneIndex) ?? null, elapsedMs);
  }
}

/** Shared mode: a nameplate per room with the session title and its status lamp. */
function drawNameplates(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  zones: SceneZone[],
  activities: Map<number, ZoneActivity>,
  elapsedMs: number,
): void {
  for (const zone of zones) {
    const activity = activities.get(zone.index);
    const accent = zoneAccent(pal, activity);
    const lit = Boolean(activity?.live || activity?.waiting);
    const w = zone.width - 8;
    const x = zone.x + 4;
    const y = zone.y + 14;
    rect(ctx, x - 1, y - 1, w + 2, NAMEPLATE_H + 2, F.outline);
    rect(ctx, x, y, w, NAMEPLATE_H, F.dark);
    rect(ctx, x, y, w, 1, F.metalDk);
    const lamp = lit ? accent : F.metalDk;
    rect(ctx, x + 2, y + 2, 4, 5, lamp);
    if (lit) {
      alphaRect(
        ctx,
        0.3 + 0.5 * pulse(elapsedMs, activity?.waiting ? 1500 : 3400, zone.index * 0.21),
        x + 2,
        y + 2,
        4,
        5,
        accent,
      );
    }
    const title = (zone.title ?? '').trim() || 'Untitled session';
    const text = fitText(ctx, title, w - 12, 6);
    drawText(ctx, text, x + 8, y + NAMEPLATE_H / 2, F.white, 6, 'left');
  }
}

/** Draw one complete office frame in logical world coordinates (320 x 180). */
export function drawOfficeFrame(
  ctx: OfficeDrawContext,
  scene: OfficeScene,
  palette: SpritePalette,
  mode: OfficeSceneMode,
  elapsedMs = 0,
): void {
  const zones = scene.getZones();
  const activities = zoneActivities(scene);
  const chars = presentCharacters(scene);
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = 1;

  rect(ctx, 0, 0, WORLD_W, WORLD_H, ROOM.outline);
  if (mode === 'session') {
    // The room: wall and its decor, plank floor, entry tiles, carpet, fixed furniture.
    drawWall(ctx);
    drawPoster(ctx, 44, 8, 15, 18);
    drawWallClock(ctx, 68, 5, 18);
    drawPicture(ctx, 92, 8, 18, 12, 0);
    drawWindow(ctx, 116, 6, 64, 21, elapsedMs);
    drawHangingPlant(ctx, 38, 2, 18, elapsedMs);
    drawHangingPlant(ctx, 296, 2, 16, elapsedMs);
    drawFloor(ctx);
    drawFloorZones(ctx);
    // Fixed room furniture that never hosts an agent.
    drawCooler(ctx, 186, 96);
    drawTeaCounter(ctx, 32, 160, 80);
    drawPlant(ctx, 152, 172, 2, elapsedMs);
    drawPlant(ctx, 184, 150, 1, elapsedMs);
    drawPlant(ctx, 12, 138, 1, elapsedMs);
    drawPlant(ctx, 304, 122, 1, elapsedMs);
    drawMotes(ctx, elapsedMs);
  }
  drawZones(ctx, palette, zones, mode, activities, elapsedMs);
  // Shared-mode nameplates live in the room layer, under the characters, so a plate can never
  // cover a face; the page's session list carries the same titles as accessible text.
  if (mode === 'shared') drawNameplates(ctx, palette, zones, activities, elapsedMs);

  // Furniture and characters share one y-sorted list so a character behind a desk is drawn
  // behind it, the way a top-down diorama sorts its sprites.
  type Drawable = { y: number; order: number; draw: () => void };
  const drawables: Drawable[] = [];
  for (const zone of zones) {
    const accent = zoneAccent(palette, activities.get(zone.index));
    for (const station of STATIONS) {
      const p = furniturePoint(zone, station);
      // Props the character stands IN FRONT OF (sofa, shelf, rack, files, crates) sort a
      // little earlier so the character is drawn over them; desks, benches and the workbench
      // are furniture the character stands BEHIND, so they keep their floor line and draw
      // over the character's legs.
      const sortY = STATIONS_BEHIND_CHARACTER.has(station) ? p.y - 24 : p.y;
      drawables.push({
        y: sortY,
        order: 0,
        draw: () => drawStation(ctx, zone, station, mode, accent, elapsedMs),
      });
    }
  }
  for (const ch of chars) {
    drawables.push({
      y: ch.y - 1,
      order: 1,
      draw: () => drawSceneCharacters(ctx, palette, [ch], elapsedMs),
    });
  }
  drawables.sort((a, b) => a.y - b.y || a.order - b.order);
  for (const d of drawables) d.draw();

  // Foreground pass: the coffee table overlaps the sitter's feet.
  for (const zone of zones) {
    const s = mode === 'shared' ? 0.55 : 1;
    const feet = stationPoint(zone, 'lounge', 0);
    drawCoffeeTable(ctx, feet.x, feet.y, s);
  }

  drawSceneBubbles(ctx, zones, chars, elapsedMs);
  ctx.globalAlpha = 1;
}

/* ---------- Component ---------- */

function resolvePalette(): SpritePalette {
  let style: CSSStyleDeclaration | null = null;
  if (typeof document !== 'undefined' && typeof getComputedStyle === 'function') {
    try {
      style = getComputedStyle(document.documentElement);
    } catch {
      style = null;
    }
  }
  return resolveThemePalette((name) => (style ? style.getPropertyValue(name) : ''));
}

/** Run the scene forward synchronously so a reduced-motion frame is not left at the door. */
function settleScene(scene: OfficeScene): void {
  for (let i = 0; i < MAX_SETTLE_STEPS; i++) {
    if (!scene.step(MAX_STEP_MS)) break;
  }
}

function worldWidth(canvas: HTMLCanvasElement): number {
  return canvas.width > 0 ? canvas.width : WORLD_W;
}

function worldHeight(canvas: HTMLCanvasElement): number {
  return canvas.height > 0 ? canvas.height : WORLD_H;
}

function sameMetrics(a: CanvasMetrics, b: CanvasMetrics): boolean {
  return (
    a.scale === b.scale &&
    a.width === b.width &&
    a.height === b.height &&
    a.cssWidth === b.cssWidth &&
    a.cssHeight === b.cssHeight
  );
}

/**
 * Canvas 2D office floor for both office pages. It keeps one OfficeScene for its lifetime,
 * animates with one requestAnimationFrame loop only while visible and allowed motion, and
 * draws a settled static frame when the user prefers reduced motion or jsdom has no 2D
 * context. The stage width is remembered per browser and snaps to integer world-pixel scale
 * so the canvas stays crisp at any devicePixelRatio. The page's text list is the accessible
 * alternative; the canvas carries a label.
 */
export function OfficeCanvas({
  mode,
  agents,
  sessions,
  onOpenSession,
  label,
  sessionId,
}: OfficeCanvasProps) {
  const themeVersion = usePreferences((s) => s.themeVersion);
  const sceneKey = `${mode}:${sessionId ?? ''}`;
  const sceneRef = useRef<{ key: string; scene: OfficeScene } | null>(null);
  if (!sceneRef.current || sceneRef.current.key !== sceneKey) {
    sceneRef.current = {
      key: sceneKey,
      scene: new OfficeScene(mode, sessionId ? { sessionId } : {}),
    };
  }
  const scene = sceneRef.current.scene;

  const [stageWidth, setStageWidth] = useState<number>(() => loadOfficeWidth());
  const [metrics, setMetrics] = useState<CanvasMetrics>(() =>
    crispCanvasMetrics(
      stageWidth,
      typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1,
    ),
  );
  const widthRef = useRef(stageWidth);
  widthRef.current = stageWidth;

  const shellRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const paletteRef = useRef<SpritePalette | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const bucketRef = useRef(-1);
  const dirtyRef = useRef(true);
  const reducedRef = useRef(false);
  const disposedRef = useRef(false);
  const resizeRef = useRef<() => void>(() => {});
  const startLoopRef = useRef<() => void>(() => {});

  const drawRef = useRef<() => void>(() => {});
  drawRef.current = () => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const palette = paletteRef.current ?? resolvePalette();
    paletteRef.current = palette;
    drawOfficeFrame(ctx, scene, palette, mode, elapsedRef.current);
  };

  // One setup per scene and theme: context, palette, resize, visibility, reduced motion, rAF.
  useEffect(() => {
    const canvas = canvasRef.current;
    let ctx: CanvasRenderingContext2D | null = null;
    if (canvas && typeof canvas.getContext === 'function') {
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
    }
    ctxRef.current = ctx;
    paletteRef.current = resolvePalette();
    disposedRef.current = false;
    // The clock is not reset: a theme change repaints with the new palette but keeps every
    // sprite where it was in its cycle.
    bucketRef.current = -1;
    dirtyRef.current = true;

    const media =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let prefersReduced = Boolean(media?.matches);
    reducedRef.current = prefersReduced;

    const stopLoop = () => {
      if (rafRef.current !== null) {
        if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafRef.current);
        }
        rafRef.current = null;
      }
    };

    const resize = () => {
      const el = canvasRef.current;
      const shell = shellRef.current;
      const host = shell?.parentElement ?? null;
      const available = host && host.clientWidth > 0 ? host.clientWidth : 0;
      const dpr =
        typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const wanted = available > 0 ? Math.min(widthRef.current, available) : widthRef.current;
      const next = crispCanvasMetrics(wanted, dpr);
      setMetrics((prev) => (sameMetrics(prev, next) ? prev : next));
      if (el && (el.width !== next.width || el.height !== next.height)) {
        el.width = next.width;
        el.height = next.height;
      }
      const context = ctxRef.current;
      if (context) {
        if (typeof context.setTransform === 'function') {
          context.setTransform(next.scale, 0, 0, next.scale, 0, 0);
        }
        context.imageSmoothingEnabled = false;
      }
      dirtyRef.current = true;
    };
    resizeRef.current = resize;

    const tick = (now: number) => {
      rafRef.current = null;
      if (disposedRef.current || reducedRef.current || !ctxRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const last = lastRef.current ?? now;
      lastRef.current = now;
      const delta = Math.max(0, now - last);
      elapsedRef.current += delta;
      const changed = scene.step(delta);
      const present = scene.hasPresent();
      const bucket = Math.floor(elapsedRef.current / AMBIENT_FRAME_MS);
      if (changed || dirtyRef.current || (present && bucket !== bucketRef.current)) {
        dirtyRef.current = false;
        bucketRef.current = bucket;
        drawRef.current();
      }
      // Park once the room is settled and empty: an empty office costs nothing until data,
      // visibility or the motion preference wakes the loop again.
      if (changed || present || dirtyRef.current) {
        rafRef.current = window.requestAnimationFrame(tick);
      }
    };

    const startLoop = () => {
      if (disposedRef.current || reducedRef.current || !ctxRef.current) return;
      if (rafRef.current !== null) return;
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      lastRef.current = null;
      rafRef.current = window.requestAnimationFrame(tick);
    };
    startLoopRef.current = startLoop;

    const applyMotion = () => {
      reducedRef.current = prefersReduced;
      if (prefersReduced) {
        stopLoop();
        settleScene(scene);
        drawRef.current();
      } else {
        startLoop();
      }
    };

    const onMotionChange = (event?: { matches?: boolean }) => {
      prefersReduced =
        event && typeof event.matches === 'boolean' ? event.matches : Boolean(media?.matches);
      applyMotion();
    };

    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        stopLoop();
        return;
      }
      lastRef.current = null;
      if (!prefersReduced) startLoop();
    };

    const onResize = () => {
      resize();
      drawRef.current();
    };

    resize();
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    if (media) {
      if (typeof media.addEventListener === 'function') {
        media.addEventListener('change', onMotionChange);
      } else if (typeof media.addListener === 'function') {
        media.addListener(onMotionChange);
      }
    }
    // A window moved to a display with another scale factor fires no resize; watch the dpr.
    let dprQuery: MediaQueryList | null = null;
    const onDprChange = () => {
      onResize();
      watchDpr();
    };
    const unwatchDpr = () => {
      if (!dprQuery) return;
      if (typeof dprQuery.removeEventListener === 'function') {
        dprQuery.removeEventListener('change', onDprChange);
      } else if (typeof dprQuery.removeListener === 'function') {
        dprQuery.removeListener(onDprChange);
      }
      dprQuery = null;
    };
    const watchDpr = () => {
      unwatchDpr();
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      try {
        dprQuery = window.matchMedia(`(resolution: ${dpr}dppx)`);
      } catch {
        dprQuery = null;
        return;
      }
      if (typeof dprQuery.addEventListener === 'function') {
        dprQuery.addEventListener('change', onDprChange);
      } else if (typeof dprQuery.removeListener === 'function') {
        dprQuery.addListener(onDprChange);
      }
    };
    watchDpr();

    let observer: ResizeObserver | null = null;
    const observed = shellRef.current?.parentElement ?? wrapRef.current;
    if (typeof ResizeObserver === 'function' && observed) {
      observer = new ResizeObserver(onResize);
      observer.observe(observed);
    }

    // No 2D context (jsdom) or reduced motion: settle synchronously and draw one frame.
    if (prefersReduced || !ctxRef.current) {
      settleScene(scene);
      drawRef.current();
    } else {
      startLoop();
    }

    return () => {
      disposedRef.current = true;
      stopLoop();
      unwatchDpr();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      if (media) {
        if (typeof media.removeEventListener === 'function') {
          media.removeEventListener('change', onMotionChange);
        } else if (typeof media.removeListener === 'function') {
          media.removeListener(onMotionChange);
        }
      }
      observer?.disconnect();
    };
  }, [scene, themeVersion]);

  // Stage width changes re-fit the crisp backing store and repaint.
  useEffect(() => {
    resizeRef.current();
    drawRef.current();
  }, [stageWidth, themeVersion]);

  // Data changes update the same scene instance so seats and z-order do not jump.
  useEffect(() => {
    if (mode === 'session') scene.setAgents(agents ?? []);
    else scene.setSessions(sessions ?? []);
    dirtyRef.current = true;
    if (reducedRef.current || !ctxRef.current) settleScene(scene);
    drawRef.current();
    // New agents may unpark a loop that went to sleep on an empty room.
    startLoopRef.current();
  }, [scene, mode, agents, sessions]);

  const toWorld = (e: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect =
      typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
    const laidOut = Boolean(rect && rect.width > 0 && rect.height > 0);
    const width = laidOut ? rect!.width : worldWidth(canvas);
    const height = laidOut ? rect!.height : worldHeight(canvas);
    if (width <= 0 || height <= 0) return null;
    const left = laidOut ? rect!.left : 0;
    const top = laidOut ? rect!.top : 0;
    return {
      x: ((e.clientX - left) / width) * WORLD_W,
      y: ((e.clientY - top) / height) * WORLD_H,
    };
  };

  const sessionAt = (x: number, y: number): string | null => {
    if (mode !== 'shared') return null;
    const hit = scene.hitTestCharacter(x, y);
    const zones = scene.getZones();
    if (hit) {
      const zone = zones.find((z) => z.index === hit.zoneIndex);
      if (zone) return zone.sessionId;
    }
    const zone = scene.zoneAt(x, y);
    return zone ? zone.sessionId : null;
  };

  const onClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (mode !== 'shared' || !onOpenSession) return;
    const point = toWorld(e);
    if (!point) return;
    const session = sessionAt(point.x, point.y);
    if (session) onOpenSession(session);
  };

  const onMouseMove = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (mode !== 'shared' || !onOpenSession) {
      canvas.style.cursor = '';
      return;
    }
    const point = toWorld(e);
    canvas.style.cursor = point && sessionAt(point.x, point.y) ? 'pointer' : '';
  };

  const onMouseLeave = () => {
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = '';
  };

  return (
    <div className="office-stage-shell" ref={shellRef}>
      <div
        className="office-stage"
        ref={wrapRef}
        style={{ width: `${metrics.cssWidth}px`, height: `${metrics.cssHeight}px` }}
      >
        <canvas
          ref={canvasRef}
          className="office-canvas"
          role="img"
          aria-label={label}
          data-office-mode={mode}
          onClick={onClick}
          onMouseMove={onMouseMove}
          onMouseLeave={onMouseLeave}
        />
      </div>
      <ResizeHandle
        side="left"
        label="Resize office"
        value={stageWidth}
        min={MIN_OFFICE_WIDTH}
        max={MAX_OFFICE_WIDTH}
        defaultValue={DEFAULT_OFFICE_WIDTH}
        onChange={(next) => setStageWidth(clampOfficeWidth(next))}
        onCommit={(final) => saveOfficeWidth(clampOfficeWidth(final))}
        onReset={() => {
          setStageWidth(DEFAULT_OFFICE_WIDTH);
          saveOfficeWidth(DEFAULT_OFFICE_WIDTH);
        }}
      />
    </div>
  );
}
