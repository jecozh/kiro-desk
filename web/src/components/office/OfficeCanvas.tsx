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
import {
  crispCanvasMetrics,
  MAX_STEP_MS,
  OfficeScene,
  stationPoint,
  TILE,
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

/** The canvas 2D subset the office backdrop draws with, so tests can drive it with a recorder. */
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
  /** Session mode seed for the room's team colour (the chat id). */
  sessionId?: string;
}

export type OfficeBubbleTone = 'neutral' | 'wait' | 'error' | 'done' | 'info';

export interface OfficeBubble {
  text: string;
  tone: OfficeBubbleTone;
}

/** How many 100ms steps a static (reduced-motion) frame settles the scene for. */
export const MAX_SETTLE_STEPS = 400;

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

const NAMEPLATE_H = 8;
const CHAR_SCALE = 1;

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

/** Frost marks a live or waiting state; idle rooms stay neutral (the One Accent Rule). */
function zoneAccent(pal: SpritePalette, activity: ZoneActivity | undefined): string {
  if (!activity) return pal.line;
  return activity.live || activity.waiting ? pal.live : pal.line;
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

function box(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  edge: string = pal.line,
): void {
  rect(ctx, x - 1, y - 1, w + 2, h + 2, edge);
  rect(ctx, x, y, w, h, fill);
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
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, Math.round(x), Math.round(y));
}

function drawFloor(ctx: OfficeDrawContext, pal: SpritePalette, mode: OfficeSceneMode): void {
  rect(ctx, 0, 0, WORLD_W, WORLD_H, pal.backdrop);
  if (mode === 'shared') return;
  const wall = 3;
  rect(ctx, 0, 0, WORLD_W, WORLD_H, pal.line);
  rect(ctx, wall, wall, WORLD_W - wall * 2, WORLD_H - wall * 2, pal.raised);
  const right = WORLD_W - wall;
  const bottom = WORLD_H - wall;
  for (let ty = wall; ty < bottom; ty += TILE) {
    for (let tx = wall; tx < right; tx += TILE) {
      const col = (tx - wall) / TILE + (ty - wall) / TILE;
      if (col % 2 === 1) {
        alphaRect(ctx, 0.32, tx, ty, Math.min(TILE, right - tx), Math.min(TILE, bottom - ty), pal.surface);
      }
    }
  }
}

function drawZoneBackgrounds(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  zones: SceneZone[],
  mode: OfficeSceneMode,
  activities: Map<number, ZoneActivity>,
): void {
  for (const zone of zones) {
    const accent = zoneAccent(pal, activities.get(zone.index));
    if (mode === 'shared') {
      // Each session owns a small neutral room; the status strip carries the frost only live.
      const w = zone.width - 1;
      const h = zone.height - 1;
      rect(ctx, zone.x, zone.y, w, h, pal.surface);
      rect(ctx, zone.x + 3, zone.y + 11, w - 6, h - 15, pal.raised);
      rect(ctx, zone.x, zone.y, w, 1, pal.line);
      rect(ctx, zone.x, zone.y + h - 1, w, 1, pal.line);
      rect(ctx, zone.x, zone.y, 1, h, pal.line);
      rect(ctx, zone.x + w - 1, zone.y, 1, h, pal.line);
      rect(ctx, zone.x + 2, zone.y + 10, w - 4, 1, accent);
    } else {
      rect(ctx, 6, 4, 16, 2, accent);
      rect(ctx, 6, 7, 10, 1, accent);
      alphaRect(ctx, 0.06, 22, 78, 276, 90, pal.faint);
    }
  }
}

function drawDesk(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  x: number,
  y: number,
  s: number,
  width: number,
  accent: string,
  lead: boolean,
): void {
  const w = width * s;
  const top = y - 7 * s;
  const h = 3 * s;
  rect(ctx, x - w / 2 + 2 * s, top + h, 2 * s, 6 * s, pal.line);
  rect(ctx, x + w / 2 - 4 * s, top + h, 2 * s, 6 * s, pal.line);
  box(ctx, pal, x - w / 2, top, w, h, pal.raised);
  rect(ctx, x - w / 2, top + h - 1, w, 1, pal.line);
  const mw = 9 * s;
  const mh = 7 * s;
  const mx = x + w / 2 - mw - 2 * s;
  const my = top - mh;
  box(ctx, pal, mx, my, mw, mh, pal.backdrop);
  rect(ctx, mx + 2, my + 2, mw - 4, 1, accent);
  rect(ctx, mx + 2, my + 4, mw - 5, 1, pal.line);
  rect(ctx, mx + mw / 2 - 1, my + mh, 2 * s, 2 * s, pal.line);
  rect(ctx, x - w / 2 + 3 * s, top - 1, 6 * s, 1, pal.muted);
  if (lead) {
    rect(ctx, x - w / 2 + 2, top - 4, 6, 2, pal.ink);
    rect(ctx, x - w / 2 + 2, top - 6, 2, 2, pal.ink);
    rect(ctx, x - w / 2 + 5, top - 6, 2, 2, pal.ink);
  }
}

function drawStation(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  zone: SceneZone,
  station: OfficeStation,
  mode: OfficeSceneMode,
  accent: string,
): void {
  const s = mode === 'shared' ? 0.55 : 1;
  const point = stationPoint(zone, station, 0);
  const x = point.x;
  const y = point.y;
  switch (station) {
    case 'desk':
      drawDesk(ctx, pal, x, y, s, 26, accent, false);
      break;
    case 'lead':
      drawDesk(ctx, pal, x, y, s, 34, accent, true);
      break;
    case 'library': {
      const w = 22 * s;
      const h = 26 * s;
      const left = x - w / 2;
      const top = y - h + 2 * s;
      box(ctx, pal, left, top, w, h, pal.raised);
      const books: string[] = [pal.body, pal.head, pal.shade, pal.muted, pal.faint, pal.ink];
      const rowH = (h - 4 * s) / 3;
      for (let row = 0; row < 3; row++) {
        const sy = top + 2 * s + row * rowH;
        rect(ctx, left + 1, sy + rowH - 1, w - 2, 1, pal.line);
        const bw = Math.max(1, Math.floor((w - 4) / 7));
        const bh = Math.max(1, rowH - 2);
        for (let b = 0; b < 6; b++) {
          rect(ctx, left + 2 + b * (bw + 1), sy, bw, bh, books[(row * 6 + b) % books.length]!);
        }
      }
      break;
    }
    case 'cabinet': {
      const w = 16 * s;
      const h = 19 * s;
      const left = x - w / 2;
      const top = y - h;
      box(ctx, pal, left, top, w, h, pal.raised);
      const rowH = h / 3;
      for (let r = 0; r < 3; r++) {
        rect(ctx, left + 1, top + (r + 1) * rowH, w - 2, 1, pal.line);
        rect(ctx, left + w - 4 * s, top + r * rowH + rowH / 2 - 1, 2 * s, 2, pal.muted);
      }
      break;
    }
    case 'workbench': {
      const pegW = 24 * s;
      box(ctx, pal, x - pegW / 2, y - 26 * s, pegW, 12 * s, pal.raised);
      rect(ctx, x - 8 * s, y - 22 * s, 2 * s, 6 * s, pal.shade);
      rect(ctx, x - 9 * s, y - 23 * s, 4 * s, 2, pal.shade);
      rect(ctx, x + 2 * s, y - 21 * s, 5 * s, 2 * s, pal.body);
      rect(ctx, x + 3 * s, y - 19 * s, 2 * s, 4 * s, pal.body);
      const benchW = 28 * s;
      box(ctx, pal, x - benchW / 2, y - 8 * s, benchW, 3 * s, pal.raised);
      rect(ctx, x - benchW / 2 + 2 * s, y - 5 * s, 2 * s, 5 * s, pal.line);
      rect(ctx, x + benchW / 2 - 4 * s, y - 5 * s, 2 * s, 5 * s, pal.line);
      break;
    }
    case 'terminal': {
      const w = 18 * s;
      const h = 24 * s;
      const left = x - w / 2;
      const top = y - h;
      box(ctx, pal, left, top, w, h, pal.backdrop);
      const rowH = (h - 4 * s) / 5;
      for (let r = 0; r < 5; r++) {
        const sy = top + 2 * s + r * rowH;
        rect(ctx, left + 2 * s, sy + 1, w - 8 * s, 1, pal.line);
        const led = r % 3 === 0 ? pal.head : r % 3 === 1 ? pal.faint : pal.muted;
        rect(ctx, left + w - 4 * s, sy, 2 * s, 2 * s, led);
      }
      break;
    }
    case 'whiteboard': {
      const w = 28 * s;
      const h = 16 * s;
      const left = x - w / 2;
      const top = y - 27 * s;
      box(ctx, pal, left, top, w, h, pal.surface);
      rect(ctx, left + 3 * s, top + 3 * s, 12 * s, 1, pal.muted);
      rect(ctx, left + 3 * s, top + 6 * s, 18 * s, 1, pal.faint);
      rect(ctx, left + 3 * s, top + 9 * s, 9 * s, 1, pal.head);
      rect(ctx, left, top + h + 1, w, 1, pal.line);
      break;
    }
    case 'planning': {
      const w = 28 * s;
      const h = 16 * s;
      const left = x - w / 2;
      const top = y - 27 * s;
      box(ctx, pal, left, top, w, h, pal.raised);
      const sticky: string[] = [pal.body, pal.head, pal.shade, pal.muted, pal.faint, pal.ink];
      const nw = Math.max(2, 5 * s);
      const nh = Math.max(2, 4 * s);
      for (let i = 0; i < 6; i++) {
        const c = i % 3;
        const r = Math.floor(i / 3);
        rect(ctx, left + 3 * s + c * (nw + 2 * s), top + 2 * s + r * (nh + 2 * s), nw, nh, sticky[i]!);
      }
      break;
    }
    case 'door': {
      const w = 16 * s;
      const h = 31 * s;
      const left = x - w / 2;
      const top = y - h;
      box(ctx, pal, left, top, w, h, pal.backdrop);
      rect(ctx, left + 1, top + 1, w - 6 * s, h - 1, pal.surface);
      rect(ctx, left + w - 4 * s, top + h * 0.55, 2 * s, 2, accent);
      rect(ctx, x - 10 * s, y - 2 * s, 20 * s, 3 * s, pal.raised);
      rect(ctx, x - 10 * s, y - 1 * s, 20 * s, 1, accent);
      break;
    }
    case 'lounge': {
      const w = 24 * s;
      box(ctx, pal, x - w / 2, y - 9 * s, w, 4 * s, pal.raised);
      rect(ctx, x - w / 2 + 2 * s, y - 5 * s, 2 * s, 4 * s, pal.line);
      rect(ctx, x + w / 2 - 4 * s, y - 5 * s, 2 * s, 4 * s, pal.line);
      box(ctx, pal, x + 4 * s, y - 14 * s, 4 * s, 4 * s, pal.surface);
      rect(ctx, x + 8 * s, y - 13 * s, 1 * s, 2 * s, pal.surface);
      rect(ctx, x - 12 * s, y - 16 * s, 4 * s, 6 * s, pal.raised);
      rect(ctx, x - 13 * s, y - 21 * s, 6 * s, 6 * s, pal.faint);
      break;
    }
    case 'archive': {
      box(ctx, pal, x - 10 * s, y - 13 * s, 10 * s, 12 * s, pal.raised);
      rect(ctx, x - 10 * s, y - 10 * s, 10 * s, 1, accent);
      box(ctx, pal, x + 1 * s, y - 21 * s, 9 * s, 12 * s, pal.raised);
      rect(ctx, x + 1 * s, y - 18 * s, 9 * s, 1, accent);
      break;
    }
    case 'failed': {
      box(ctx, pal, x - 7 * s, y - 11 * s, 12 * s, 10 * s, pal.raised);
      rect(ctx, x - 5 * s, y - 8 * s, 8 * s, 1, pal.error);
      rect(ctx, x - 5 * s, y - 5 * s, 8 * s, 1, pal.error);
      rect(ctx, x - 2 * s, y - 10 * s, 2 * s, 8 * s, pal.error);
      break;
    }
  }
}

function presentCharacters(scene: OfficeScene): SceneCharacter[] {
  return scene
    .getCharacters()
    .filter((c) => c.present)
    .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function drawSceneCharacters(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  scene: OfficeScene,
  elapsedMs: number,
): void {
  for (const ch of presentCharacters(scene)) {
    const frame = animationFrame(ch.pose, elapsedMs + (ch.persona.seed % 900));
    alphaRect(ctx, 0.55, ch.x - 5 * CHAR_SCALE, ch.y - 1, 10 * CHAR_SCALE, 2, pal.line);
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

function drawBubble(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  bubble: OfficeBubble,
  ch: SceneCharacter,
  zone: SceneZone | null,
): void {
  const fontSize = 6;
  const glyph = bubble.text.length <= 1;
  const text = glyph ? bubble.text : fitText(ctx, bubble.text, 50, fontSize);
  const textWidth = glyph ? 4 : measure(ctx, text, fontSize);
  const w = Math.max(9, Math.min(56, Math.round(textWidth + 6)));
  const h = 10;
  let bx = Math.round(ch.x - w / 2);
  let by = Math.round(ch.y - SPRITE_H * CHAR_SCALE - h - 2);
  if (zone) {
    bx = Math.min(zone.x + zone.width - w - 2, Math.max(zone.x + 2, bx));
    by = Math.min(zone.y + zone.height - h - 2, Math.max(zone.y + 12, by));
  } else {
    bx = Math.min(WORLD_W - w - 2, Math.max(2, bx));
    by = Math.min(WORLD_H - h - 2, Math.max(2, by));
  }
  const tone =
    bubble.tone === 'wait'
      ? pal.live
      : bubble.tone === 'error'
        ? pal.error
        : bubble.tone === 'done'
          ? pal.ok
          : bubble.tone === 'info'
            ? pal.live
            : pal.line;
  rect(ctx, bx - 1, by - 1, w + 2, h + 2, tone);
  rect(ctx, bx, by, w, h, pal.raised);
  rect(ctx, Math.round(ch.x) - 1, by + h + 1, 3, 2, tone);
  const textColor = bubble.tone === 'neutral' ? pal.text : tone;
  drawText(ctx, text, bx + w / 2, by + h / 2, textColor, fontSize, 'center');
}

function drawSceneBubbles(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  scene: OfficeScene,
): void {
  const zones = new Map(scene.getZones().map((z) => [z.index, z]));
  for (const ch of presentCharacters(scene)) {
    const bubble = bubbleForAgent(ch.agent);
    if (!bubble) continue;
    drawBubble(ctx, pal, bubble, ch, zones.get(ch.zoneIndex) ?? null);
  }
}

function drawNameplates(
  ctx: OfficeDrawContext,
  pal: SpritePalette,
  zones: SceneZone[],
  activities: Map<number, ZoneActivity>,
): void {
  for (const zone of zones) {
    const accent = zoneAccent(pal, activities.get(zone.index));
    const w = zone.width - 6;
    const x = zone.x + 2;
    const y = zone.y + 1;
    box(ctx, pal, x, y, w, NAMEPLATE_H, pal.surface);
    rect(ctx, x + 1, y + 2, 3, 4, accent);
    const title = (zone.title ?? '').trim() || 'Untitled session';
    const text = fitText(ctx, title, w - 8, 6);
    drawText(ctx, text, x + 6, y + NAMEPLATE_H / 2, pal.text, 6, 'left');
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
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = 1;
  drawFloor(ctx, palette, mode);
  drawZoneBackgrounds(ctx, palette, zones, mode, activities);
  for (const zone of zones) {
    const accent = zoneAccent(palette, activities.get(zone.index));
    for (const station of STATIONS) drawStation(ctx, palette, zone, station, mode, accent);
  }
  drawSceneCharacters(ctx, palette, scene, elapsedMs);
  drawSceneBubbles(ctx, palette, scene);
  if (mode === 'shared') drawNameplates(ctx, palette, zones, activities);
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
  const [metrics, setMetrics] = useState<CanvasMetrics>(() => crispCanvasMetrics(stageWidth, 1));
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
    elapsedRef.current = 0;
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
      const bucket = Math.floor(elapsedRef.current / 125);
      const anyPresent = scene.getCharacters().some((c) => c.present);
      if (changed || dirtyRef.current || (anyPresent && bucket !== bucketRef.current)) {
        dirtyRef.current = false;
        bucketRef.current = bucket;
        drawRef.current();
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (disposedRef.current || reducedRef.current || !ctxRef.current) return;
      if (rafRef.current !== null) return;
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      lastRef.current = null;
      rafRef.current = window.requestAnimationFrame(tick);
    };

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
  }, [scene, mode, agents, sessions]);

  const toWorld = (e: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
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
