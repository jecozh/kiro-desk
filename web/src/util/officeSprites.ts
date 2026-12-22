// Deterministic personas and a small geometric sprite model for office characters.
// No DOM, no assets, no Math.random: the renderer supplies the Canvas-like context and the
// theme palette (read from theme.css custom properties), and every colour is a theme token.
//
// Model: a figure is built on one 16x16 pixel grid from fixed-size anatomy blocks (legs,
// torso, head, arms, props, accessories). Poses are data: an animation table lists 2-4
// frames of integer offsets only (limb dx/dy and an upper-body bob), so animating can move
// parts but can never change a block's size. Bodies use neutral --n* roles only; --frost is
// reserved for live states (the waiting mark). The waiting pose is a symmetric front-facing
// figure with a small frost chest mark, independent of the walking facing.

import type { OfficeAgent } from '@kiro-desk/shared';
import type { OfficePose } from './officeActivity.js';

export type Archetype = 'lead' | 'builder' | 'validator' | 'documenter' | 'member';
export type Accessory = 'antenna' | 'helmet' | 'glasses' | 'book' | 'tie' | 'none';

/** Theme colour roles a zone/team palette can be drawn from (resolved by resolveThemePalette). */
export type PersonaColor =
  | 'frost'
  | 'teal'
  | 'blue'
  | 'green'
  | 'yellow'
  | 'orange'
  | 'red'
  | 'purple'
  | 'n2'
  | 'n3'
  | 'n4'
  | 'n5'
  | 'n6';

export interface Persona {
  id: string;
  archetype: Archetype;
  /** 0..359 team hue; every member of a session/zone shares it (data only, no colour). */
  hue: number;
  /** True for the chat's main agent; gets the antenna and the lead station. */
  isLead: boolean;
  accessory: Accessory;
  /** 0..2 deterministic silhouette detail (hair/back variation). */
  variant: number;
  seed: number;
}

export const SPRITE_W = 16;
export const SPRITE_H = 16;
/** Frames per second for resting poses; walking swaps legs faster. */
export const CHARACTER_FPS = 2;
export const WALK_FPS = 8;

/** FNV-1a 32-bit hash: stable across runs and platforms. */
export function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A stable 0..359 hue for a session/zone seed (e.g. chatId). */
export function hueForSeed(seed: string): number {
  return hashSeed(seed) % 360;
}

function normalizeHue(hue: number): number {
  if (!Number.isFinite(hue)) return 0;
  const wrapped = Math.round(hue) % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

const TEAM_COLORS: readonly PersonaColor[] = [
  'frost',
  'teal',
  'blue',
  'green',
  'yellow',
  'orange',
  'red',
  'purple',
];

/** The shared team colour for a session hue (0..359). Kept for zone data only. */
export function teamColorForHue(hue: number): PersonaColor {
  const h = normalizeHue(hue);
  return TEAM_COLORS[Math.floor(h / 45) % TEAM_COLORS.length]!;
}

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function hasStem(words: string[], stems: readonly string[]): boolean {
  return words.some((word) => stems.some((stem) => word.startsWith(stem)));
}

/** Archetype from role and the subagent's name/stageName, case-insensitive. */
export function archetypeForAgent(
  agent: Pick<OfficeAgent, 'role' | 'name' | 'stageName'>,
): Archetype {
  if (agent.role === 'main') return 'lead';
  const words = wordsOf(`${agent.name} ${agent.stageName ?? ''}`);
  if (hasStem(words, ['build', 'implement', 'engineer', 'coder', 'developer'])) return 'builder';
  if (hasStem(words, ['validat', 'review', 'qa', 'checker', 'check', 'verif'])) return 'validator';
  if (hasStem(words, ['document', 'docs', 'writer'])) return 'documenter';
  if (hasStem(words, ['lead', 'orchestrat', 'coordinator', 'manager'])) return 'lead';
  return 'member';
}

const MEMBER_ACCESSORIES: readonly Accessory[] = ['none', 'glasses', 'book', 'tie'];

function accessoryFor(archetype: Archetype, seed: number, isLead: boolean): Accessory {
  if (isLead) return 'antenna';
  switch (archetype) {
    case 'lead':
      return 'tie';
    case 'builder':
      return 'helmet';
    case 'validator':
      return 'glasses';
    case 'documenter':
      return 'book';
    default:
      return MEMBER_ACCESSORIES[seed % MEMBER_ACCESSORIES.length]!;
  }
}

/** Deterministic persona for an agent. Pass the zone hue so a session's team shares a tone. */
export function personaForAgent(
  agent: Pick<OfficeAgent, 'id' | 'role' | 'name' | 'stageName'>,
  zoneHue?: number,
): Persona {
  const seed = hashSeed(`${agent.id}|${agent.stageName ?? ''}|${agent.name}`);
  const archetype = archetypeForAgent(agent);
  const isLead = agent.role === 'main';
  const hue = normalizeHue(zoneHue ?? hueForSeed(agent.id));
  return {
    id: agent.id,
    archetype,
    hue,
    isLead,
    accessory: accessoryFor(archetype, seed, isLead),
    variant: seed % 3,
    seed,
  };
}

/** Resolved theme colours for sprites and the office backdrop. */
export interface SpritePalette {
  /** Neutral body tone (--n4): torso, arms, legs, hair and held objects. */
  body: string;
  /** Strong neutral (--n5): head and hands, flips light/dark with the theme. */
  head: string;
  /** Quiet neutral (--n2): belt, book cover and frames over the head. */
  shade: string;
  /** Strongest neutral (--n6): shoes, antenna, ties and crisp accents. */
  ink: string;
  /** Canvas-neutral negative space (--n0): eyes and lens fills over the head. */
  cut: string;
  /** The one accent (--frost), reserved for live/waiting marks. */
  live: string;
  liveDeep: string;
  error: string;
  warn: string;
  ok: string;
  /** Existing per-role colour map, kept for zone metadata and station accents. */
  colors: Record<PersonaColor, string>;
  backdrop: string;
  surface: string;
  raised: string;
  line: string;
  faint: string;
  text: string;
  muted: string;
}

const TOKEN_CHAINS: Record<PersonaColor, readonly string[]> = {
  frost: ['--frost', '--frost-deep', '--frost-blue'],
  teal: ['--frost-teal', '--frost'],
  blue: ['--frost-blue', '--frost'],
  green: ['--aurora-green', '--frost-teal'],
  yellow: ['--aurora-yellow', '--aurora-orange'],
  orange: ['--aurora-orange', '--aurora-yellow'],
  red: ['--aurora-red', '--aurora-orange'],
  purple: ['--aurora-purple', '--frost'],
  n2: ['--n2', '--n3', '--n1'],
  n3: ['--n3', '--n4', '--n2'],
  n4: ['--n4', '--n5', '--n3'],
  n5: ['--n5', '--n6', '--n4'],
  n6: ['--n6', '--n5'],
};

/**
 * Read theme.css custom properties through `getVar` (e.g. getComputedStyle) into sprite
 * colours. Missing or empty tokens fall through to the next token in the chain, then to a
 * CSS system colour, so a half-loaded theme never throws or paints nothing.
 */
export function resolveThemePalette(getVar: (name: string) => string): SpritePalette {
  const read = (name: string): string => {
    try {
      const value = getVar(name);
      return typeof value === 'string' ? value.trim() : '';
    } catch {
      return '';
    }
  };
  const pick = (names: readonly string[], fallback: string): string => {
    for (const name of names) {
      const value = read(name);
      if (value) return value;
    }
    return fallback;
  };

  const colors = {} as Record<PersonaColor, string>;
  for (const key of Object.keys(TOKEN_CHAINS) as PersonaColor[]) {
    colors[key] = pick(TOKEN_CHAINS[key], 'CanvasText');
  }
  return {
    body: pick(['--n4'], 'CanvasText'),
    head: pick(['--n5', '--n6'], 'CanvasText'),
    shade: pick(['--n2', '--n3'], 'CanvasText'),
    ink: pick(['--n6', '--n5'], 'CanvasText'),
    cut: pick(['--n0', '--n-abyss'], 'Canvas'),
    live: pick(['--frost', '--frost-deep'], 'CanvasText'),
    liveDeep: pick(['--frost-deep', '--frost'], 'CanvasText'),
    error: pick(['--aurora-red', '--aurora-orange'], 'CanvasText'),
    warn: pick(['--aurora-orange', '--aurora-yellow'], 'CanvasText'),
    ok: pick(['--aurora-green', '--frost-teal'], 'CanvasText'),
    colors,
    backdrop: pick(['--n-abyss', '--n0'], 'Canvas'),
    surface: pick(['--n0', '--n1'], 'Canvas'),
    raised: pick(['--n1', '--n2'], 'Canvas'),
    line: pick(['--n2', '--n3'], 'Canvas'),
    faint: pick(['--n3', '--n2'], 'Canvas'),
    text: pick(['--n5', '--n6'], 'CanvasText'),
    muted: pick(['--n4', '--n3'], 'CanvasText'),
  };
}

export type RectColorKey = 'body' | 'head' | 'shade' | 'ink' | 'cut' | 'live' | 'error';

/** One filled pixel block in 16x16 sprite coordinates (origin top-left, facing right). */
export interface CharacterRect {
  x: number;
  y: number;
  w: number;
  h: number;
  colorKey: RectColorKey;
}

/** A CanvasRenderingContext2D-like sink: fillRect plus a writable fillStyle. */
export interface PixelContext {
  fillStyle: unknown;
  fillRect(x: number, y: number, w: number, h: number): void;
}

export interface DrawCharacterOptions {
  /** Feet-centre position in logical world pixels. */
  x: number;
  y: number;
  scale: number;
  persona: Persona;
  pose: OfficePose;
  frame?: number;
  facing?: 'left' | 'right';
}

/* ---------- Data-driven pose model ---------- */

interface Limb {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ArmBase {
  sleeve: Limb;
  hand: Limb;
}

interface LimbOffset {
  dx?: number;
  dy?: number;
}

interface FrameOffset {
  /** Upper-body vertical bob (head, torso, arms and props move together). */
  bob?: number;
  headDx?: number;
  headDy?: number;
  armBack?: LimbOffset;
  armFront?: LimbOffset;
  legBack?: LimbOffset;
  legFront?: LimbOffset;
}

type AnimKind =
  | 'idle'
  | 'walk'
  | 'type'
  | 'read'
  | 'search'
  | 'think'
  | 'point'
  | 'wait'
  | 'sleep'
  | 'error';

interface Anim {
  frames: readonly FrameOffset[];
  /** Explicit arm geometry for the posture; defaults to arms hanging at the sides. */
  armBack?: ArmBase;
  armFront?: ArmBase;
  /** Symmetric front-facing figure that ignores facing (the waiting signature moment). */
  front?: boolean;
  eyes?: 'side' | 'front' | 'closed';
  /** Fixed props drawn in front of the figure, shifted only by the upper-body bob. */
  props?: readonly CharacterRect[];
}

const ARM_BACK: ArmBase = { sleeve: { x: 2, y: 8, w: 2, h: 3 }, hand: { x: 2, y: 11, w: 2, h: 2 } };
const ARM_FRONT: ArmBase = {
  sleeve: { x: 12, y: 8, w: 2, h: 3 },
  hand: { x: 12, y: 11, w: 2, h: 2 },
};

const ANIMS: Record<AnimKind, Anim> = {
  idle: {
    frames: [{}, { bob: 1 }, {}],
  },
  walk: {
    frames: [
      { legBack: { dx: -1 }, legFront: { dx: 1 }, armBack: { dy: -1 }, armFront: { dy: 1 } },
      { legBack: { dy: -1 }, bob: 1 },
      { legBack: { dx: 1 }, legFront: { dx: -1 }, armBack: { dy: 1 }, armFront: { dy: -1 } },
      { legFront: { dy: -1 }, bob: 1 },
    ],
  },
  type: {
    armFront: { sleeve: { x: 12, y: 9, w: 2, h: 2 }, hand: { x: 14, y: 9, w: 2, h: 2 } },
    frames: [{}, { armFront: { dy: 1 }, armBack: { dy: 1 }, bob: 1 }, {}],
  },
  read: {
    props: [
      { x: 11, y: 8, w: 4, h: 4, colorKey: 'shade' },
      { x: 12, y: 9, w: 2, h: 1, colorKey: 'head' },
      { x: 12, y: 10, w: 2, h: 1, colorKey: 'head' },
    ],
    frames: [{}, { headDy: 1 }, {}],
  },
  search: {
    armFront: { sleeve: { x: 12, y: 5, w: 2, h: 4 }, hand: { x: 12, y: 3, w: 2, h: 2 } },
    frames: [{}, { armFront: { dy: -1 }, bob: 1 }],
  },
  think: {
    armFront: { sleeve: { x: 12, y: 8, w: 2, h: 2 }, hand: { x: 10, y: 5, w: 2, h: 4 } },
    frames: [{}, { headDy: 1 }, {}],
  },
  point: {
    armFront: { sleeve: { x: 12, y: 8, w: 3, h: 2 }, hand: { x: 14, y: 8, w: 2, h: 2 } },
    frames: [{}, { armFront: { dy: -1 } }],
  },
  wait: {
    front: true,
    eyes: 'front',
    frames: [{}, { bob: 1 }, {}],
  },
  sleep: {
    eyes: 'closed',
    frames: [{ headDy: 1 }, { headDy: 1, bob: 1 }],
  },
  error: {
    frames: [{}, { headDx: -1 }],
  },
};

interface PoseAnim {
  anim: AnimKind;
  fps: number;
}

/** Cadence is tied to the pose (and so to the agent's state): calm rest, quick work, fast walk. */
const POSE_ANIM: Record<OfficePose, PoseAnim> = {
  idle: { anim: 'idle', fps: CHARACTER_FPS },
  walk: { anim: 'walk', fps: WALK_FPS },
  typing: { anim: 'type', fps: 4 },
  editing: { anim: 'type', fps: 5 },
  running: { anim: 'type', fps: 6 },
  compacting: { anim: 'type', fps: 2 },
  reading: { anim: 'read', fps: 2 },
  browsing: { anim: 'read', fps: 2 },
  searching: { anim: 'search', fps: 3 },
  fetching: { anim: 'search', fps: 4 },
  thinking: { anim: 'think', fps: 1.5 },
  planning: { anim: 'think', fps: 1.5 },
  delegating: { anim: 'point', fps: 2.5 },
  waiting: { anim: 'wait', fps: 1.2 },
  sleeping: { anim: 'sleep', fps: 1 },
  error: { anim: 'error', fps: 2 },
};

function poseAnimFor(pose: OfficePose): PoseAnim {
  return POSE_ANIM[pose] ?? POSE_ANIM.idle;
}

function offsetOf(o: LimbOffset | undefined): { dx: number; dy: number } {
  return { dx: o?.dx ?? 0, dy: o?.dy ?? 0 };
}

/** Deterministic integer rects for a character sprite in a pose, frame and facing. */
export function characterRects(
  persona: Persona,
  pose: OfficePose,
  frame = 0,
  facing: 'left' | 'right' = 'right',
): CharacterRect[] {
  const rects: CharacterRect[] = [];
  const push = (x: number, y: number, w: number, h: number, colorKey: RectColorKey) => {
    const rx = Math.max(0, Math.min(SPRITE_W - 1, Math.round(x)));
    const ry = Math.max(0, Math.min(SPRITE_H - 1, Math.round(y)));
    const rw = Math.max(1, Math.min(SPRITE_W - rx, Math.round(w)));
    const rh = Math.max(1, Math.min(SPRITE_H - ry, Math.round(h)));
    rects.push({ x: rx, y: ry, w: rw, h: rh, colorKey });
  };

  const spec = poseAnimFor(pose);
  const anim = ANIMS[spec.anim];
  const count = anim.frames.length;
  const rawFrame = Number.isFinite(frame) ? Math.abs(Math.trunc(frame)) : 0;
  const fr = anim.frames[rawFrame % count] ?? {};
  const bob = fr.bob ?? 0;
  const headDx = fr.headDx ?? 0;
  const headDy = fr.headDy ?? 0;

  if (anim.front) {
    buildFront(persona, fr, bob, push);
    return rects;
  }

  const legBack = offsetOf(fr.legBack);
  const legFront = offsetOf(fr.legFront);
  const armBack = offsetOf(fr.armBack);
  const armFront = offsetOf(fr.armFront);

  // Legs and shoes.
  push(5 + legBack.dx, 12 + legBack.dy, 2, 3, 'body');
  push(5 + legBack.dx, 15 + legBack.dy, 2, 1, 'ink');
  push(9 + legFront.dx, 12 + legFront.dy, 2, 3, 'body');
  push(9 + legFront.dx, 15 + legFront.dy, 3, 1, 'ink');

  // Torso and belt.
  push(4, 8 + bob, 8, 4, 'body');
  push(4, 11 + bob, 8, 1, 'shade');

  // Back arm.
  const back = anim.armBack ?? ARM_BACK;
  drawArm(push, back, armBack.dx, bob + armBack.dy);

  // Head, hair and eye.
  const hx = 5 + headDx;
  const hy = 2 + bob + headDy;
  push(hx, hy, 6, 6, 'head');
  push(hx, hy, 6, 2, 'body');
  push(hx - 1, hy + 1, 1, persona.variant === 1 ? 5 : 3, 'body');
  if (persona.variant === 2) push(hx + 4, hy, 2, 1, 'body');
  if (anim.eyes === 'closed') {
    push(hx + 3, hy + 3, 2, 1, 'cut');
  } else {
    push(hx + 4, hy + 2, 1, 2, 'cut');
  }

  // Front arm in front of the torso (typing, reading, pointing).
  const front = anim.armFront ?? ARM_FRONT;
  drawArm(push, front, armFront.dx, bob + armFront.dy);

  // Accessories follow the head (and the torso for a tie/book).
  if (!anim.props || persona.accessory !== 'book') {
    drawAccessory(push, persona, hx, hy, bob, false);
  }

  // Held props sit in front of the figure.
  for (const prop of anim.props ?? []) {
    push(prop.x, prop.y + bob, prop.w, prop.h, prop.colorKey);
  }

  if (facing === 'left') {
    return rects.map((r) => ({ ...r, x: SPRITE_W - r.x - r.w }));
  }
  return rects;
}

type Push = (x: number, y: number, w: number, h: number, colorKey: RectColorKey) => void;

function drawArm(push: Push, arm: ArmBase, dx: number, dy: number): void {
  push(arm.sleeve.x + dx, arm.sleeve.y + dy, arm.sleeve.w, arm.sleeve.h, 'body');
  push(arm.hand.x + dx, arm.hand.y + dy, arm.hand.w, arm.hand.h, 'head');
}

function drawAccessory(
  push: Push,
  persona: Persona,
  hx: number,
  hy: number,
  bob: number,
  front: boolean,
): void {
  switch (persona.accessory) {
    case 'antenna':
      push(hx + 2, hy - 1, 2, 1, 'ink');
      push(hx + 1, hy - 2, 4, 1, 'ink');
      break;
    case 'helmet':
      push(hx, hy - 1, 6, 2, 'body');
      push(hx - 1, hy + 1, 8, 1, 'shade');
      break;
    case 'glasses':
      if (front) {
        push(hx + 1, hy + 2, 2, 2, 'cut');
        push(hx + 4, hy + 2, 2, 2, 'cut');
        push(hx + 3, hy + 2, 1, 1, 'shade');
      } else {
        push(hx + 2, hy + 2, 3, 2, 'cut');
        push(hx - 1, hy + 2, 2, 1, 'shade');
      }
      break;
    case 'book':
      push(11, 9 + bob, 4, 4, 'shade');
      push(12, 10 + bob, 2, 1, 'head');
      push(12, 11 + bob, 2, 1, 'head');
      break;
    case 'tie':
      push(7, 8 + bob, 2, 1, 'ink');
      push(7, 9 + bob, 2, 3, 'shade');
      break;
    default:
      break;
  }
}

/** Symmetric, front-facing waiting figure with a subtle frost chest mark. */
function buildFront(persona: Persona, fr: FrameOffset, bob: number, push: Push): void {
  // Legs and shoes, symmetrical.
  push(5, 12, 2, 3, 'body');
  push(5, 15, 2, 1, 'ink');
  push(9, 12, 2, 3, 'body');
  push(9, 15, 2, 1, 'ink');

  // Torso and belt.
  push(4, 8 + bob, 8, 4, 'body');
  push(4, 11 + bob, 8, 1, 'shade');

  // Arms hanging symmetrically.
  push(2, 8 + bob, 2, 3, 'body');
  push(2, 11 + bob, 2, 2, 'head');
  push(12, 8 + bob, 2, 3, 'body');
  push(12, 11 + bob, 2, 2, 'head');

  // Head, hair and two eyes looking at the viewer.
  const hx = 5 + (fr.headDx ?? 0);
  const hy = 2 + bob + (fr.headDy ?? 0);
  push(hx, hy, 6, 6, 'head');
  push(hx, hy, 6, 2, 'body');
  push(hx + 1, hy + 2, 1, 2, 'cut');
  push(hx + 4, hy + 2, 1, 2, 'cut');

  // The signature frost mark: a small square on the chest, reserved for waiting.
  drawAccessory(push, persona, hx, hy, bob, true);
  push(7, 9 + bob, 2, 2, 'live');
}

function colorFor(key: RectColorKey, palette: SpritePalette): string {
  switch (key) {
    case 'body':
      return palette.body;
    case 'head':
      return palette.head;
    case 'shade':
      return palette.shade;
    case 'ink':
      return palette.ink;
    case 'cut':
      return palette.cut;
    case 'live':
      return palette.live;
    case 'error':
      return palette.error;
  }
}

/** Draw a character with integer pixel rects, anchored at its feet centre (x, y). */
export function drawCharacter(
  ctx: PixelContext,
  opts: DrawCharacterOptions,
  palette: SpritePalette,
): void {
  const rawScale = Number.isFinite(opts.scale) && opts.scale > 0 ? opts.scale : 1;
  const scale = Math.max(1, Math.round(rawScale));
  const originX = Math.round(opts.x - (SPRITE_W / 2) * scale);
  const originY = Math.round(opts.y - SPRITE_H * scale);
  const rects = characterRects(opts.persona, opts.pose, opts.frame ?? 0, opts.facing ?? 'right');
  for (const r of rects) {
    ctx.fillStyle = colorFor(r.colorKey, palette);
    ctx.fillRect(
      originX + r.x * scale,
      originY + r.y * scale,
      r.w * scale,
      r.h * scale,
    );
  }
}

/** Deterministic animation frame index for a pose at an elapsed time in milliseconds. */
export function animationFrame(pose: OfficePose, elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const spec = poseAnimFor(pose);
  const count = ANIMS[spec.anim].frames.length;
  const frame = Math.floor((elapsedMs / 1000) * spec.fps);
  return ((frame % count) + count) % count;
}
