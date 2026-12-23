// Deterministic personas and the pixel-art sprite model for office characters.
// No DOM, no assets, no Math.random: the renderer supplies the Canvas-like context and the
// sprite colours come from officeArt. Sprites are hand-drawn 16x24 pixel maps (16 characters
// wide, 24 rows tall) composed from layers — legs, torso, head, head accessory, held arm —
// so a pose only swaps or nudges layers and can never deform the drawing.
//
// Every colour is an art-palette colour: the persona picks skin/hair from curated casts and
// its shirt from the session's team hue, offset a step per archetype so a crew is not one
// solid colour.

import type { OfficeAgent } from '@kiro-desk/shared';
import type { OfficePose } from './officeActivity.js';
import { SPRITE_FIXED, styleForPersona, type PersonaStyleColors } from './officeArt.js';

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
  /** 0..359 team hue; every member of a session/zone shares it, and it picks the shirt. */
  hue: number;
  /** True for the chat's main agent; gets the headset and the lead desk. */
  isLead: boolean;
  accessory: Accessory;
  /** 0..2 hair silhouette: bob, long, bun. */
  variant: number;
  seed: number;
}

export const SPRITE_W = 16;
export const SPRITE_H = 24;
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

const MEMBER_ACCESSORIES: readonly Accessory[] = ['none', 'glasses', 'tie'];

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

/** Deterministic persona for an agent. Pass the zone hue so a session's team shares a colour. */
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

/** Each archetype leans a step away from the team hue so a crew is not one solid colour. */
const ARCHETYPE_SHIRT_OFFSET: Record<Archetype, number> = {
  lead: 0,
  builder: 1,
  validator: 3,
  documenter: 5,
  member: 2,
};

/** The concrete colours a persona wears, picked deterministically from the curated cast. */
export function characterColors(persona: Persona): PersonaStyleColors {
  return styleForPersona(persona.seed, persona.hue, ARCHETYPE_SHIRT_OFFSET[persona.archetype]);
}

/* ---------- Theme palette (bubbles, nameplates, live accents) ---------- */

export interface SpritePalette {
  body: string;
  head: string;
  shade: string;
  ink: string;
  cut: string;
  live: string;
  liveDeep: string;
  error: string;
  warn: string;
  ok: string;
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
 * Read theme.css custom properties through `getVar` (e.g. getComputedStyle) into the
 * accent/UI palette. Missing or empty tokens fall through to the next token in the chain,
 * then to a CSS system colour, so a half-loaded theme never throws or paints nothing.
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

/* ---------- Pixel maps ---------- */

/** A rectangular block of pixel characters: '.' is transparent, every other key is a colour. */
type PixelMap = readonly string[];

const HEAD_BOB: PixelMap = [
  '......oooo......',
  '....ooHHHHoo....',
  '...oHHLLHHHHo...',
  '..oHHHHHHHHHHo..',
  '..oHHHHHHHHHHo..',
  '..oHHSSHHSSHHo..',
  '..oHSWESSWESHo..',
  '..oHSEESSEESHo..',
  '..oHSSSssSSSHo..',
  '...oSSSSSSSSo...',
  '......onno......',
];

const HEAD_LONG: PixelMap = [
  '......oooo......',
  '....ooHHHHoo....',
  '...oHHLLHHHHo...',
  '..oHHHHHHHHHHo..',
  '..oHHHHHHHHHHo..',
  '..oHHSSHHSSHHo..',
  '..oHSWESSWESHo..',
  '..oHSEESSEESHo..',
  '..oHSSSssSSSHo..',
  '..oHSSSSSSSSHo..',
  '..oHonnnoooHo...',
];

const HEAD_BUN: PixelMap = [
  '......oHHo......',
  '....ooHLLHoo....',
  '...oHHHHHHHHo...',
  '..oHHLLHHHHHHo..',
  '..oHHHHHHHHHHo..',
  '..oHHSSHHSSHHo..',
  '..oHSWESSWESHo..',
  '..oHSEESSEESHo..',
  '..oHSSSssSSSHo..',
  '...oSSSSSSSSo...',
  '......onno......',
];

const TORSO_IDLE: PixelMap = [
  '....oCCCCCCo....',
  '..oCCcCCCCcCCo..',
  '..oCcCCCCCCcCo..',
  '..oCcCCCCCCcCo..',
  '..oSsCCCCCCsSo..',
  '..oSsCCCCCCsSo..',
  '...ovvvvvvvvo...',
];

const TORSO_TYPE_A: PixelMap = [
  '....oCCCCCCo....',
  '..oCCcCCCCcCCo..',
  '..oCcCCCCCCcCo..',
  '..oCcSSCCCCcCo..',
  '..oCcCCCCSScCo..',
  '..oCcCCCCCCcCo..',
  '...ovvvvvvvvo...',
];

const TORSO_TYPE_B: PixelMap = [
  '....oCCCCCCo....',
  '..oCCcCCCCcCCo..',
  '..oCcCCCCCCcCo..',
  '..oCcCCCSScCCo..',
  '..oCcSSCCCCcCo..',
  '..oCcCCCCCCcCo..',
  '...ovvvvvvvvo...',
];

const TORSO_READ: PixelMap = [
  '....oCCCCCCo....',
  '..oCCcCCoNNNKCo.',
  '..oCcCCCoNnNKCo.',
  '..oCcCCCoNnNKSo.',
  '..oSsCSSoNnNKSo.',
  '..oSsCCCCCCcCo..',
  '...ovvvvvvvvo...',
];

const TORSO_WAVE: PixelMap = [
  '....oCCCCCCo....',
  '..oCCcCCCCcCCo..',
  '..oCcCCCCCCcCo..',
  '..oCcCCCCCCcCo..',
  '..oSsCCCCCCcCo..',
  '..oSsCCCCCCcCo..',
  '...ovvvvvvvvo...',
];

const TORSO_CARDIGAN: PixelMap = [
  '....oCCCCCCo....',
  '..oCCcWWMMcCCo..',
  '..oCcCWWMmCcCo..',
  '..oSsCWWMmcSSo..',
  '..oSsCWWMmcSSo..',
  '..oSsCWWMmcSSo..',
  '...ovvvvvvvvo...',
];

const ARM_WAVE: PixelMap = [
  '............oSo.',
  '............oSo.',
  '...........oCCo.',
  '...........oCCo.',
  '...........oCCo.',
];

const LEGS_STAND: PixelMap = [
  '...oPPPoPPPo....',
  '...oPPPoPPPo....',
  '...opppopPpo....',
  '..oBBBBoBBBBo...',
  '.oBBBBBoBBBBBo..',
  '.oZZZZZoZZZZZo..',
];

const LEGS_WALK_A: PixelMap = [
  '...oPPPooPPo....',
  '...oPPPo.oPPo...',
  '..oPPPo..oPpo...',
  '..oBBBo..oBBBo..',
  '.oBBBoo..oBBBoo.',
  '.oZZZo....oZZZo.',
];

const LEGS_WALK_B: PixelMap = [
  '...ooPPPPoPPo...',
  '....oPPPoPPPo...',
  '....oPPpoPPpo...',
  '...oBBBBoBBBBo..',
  '..oBBBBooBBBBo..',
  '..oZZZZooZZZZo..',
];

const HEADSET: PixelMap = [
  '......mmmm......',
  '....mmo..omm....',
  '...m........m...',
  '..m..........m..',
  '.oDD........DDo.',
  '.oDD........DDo.',
  '.oDD........DDo.',
  '.ooo........ooo.',
];

const HELMET: PixelMap = [
  '......oooo......',
  '....ooYYYYoo....',
  '...oYYyyYYYYo...',
  '..oYYYYYYYYYYo..',
  '.oYYyyyyyyyyYYo.',
  '.ooooooooooooo..',
];

const GLASSES: PixelMap = [
  '................',
  '................',
  '................',
  '................',
  '................',
  '.....MM..MM.....',
  '....M..MM..M....',
  '....M..MM..M....',
  '.....MM..MM.....',
];

const BADGE: PixelMap = [
  '.......MM.......',
  '......M..M......',
  '......oKKo......',
  '......oKkKo.....',
  '......oKKKo.....',
  '......oooo......',
  '................',
];

const TIE: PixelMap = [
  '.......DD.......',
  '.......DD.......',
  '......oDDo......',
  '......oDDo......',
  '......oDDo......',
  '......oDDo......',
  '.......oo.......',
];

/* ---------- Pose model ---------- */

type TorsoKind = 'idle' | 'typeA' | 'typeB' | 'read' | 'wave' | 'cardigan';
type LegsKind = 'stand' | 'walkA' | 'walkB';

interface PoseFrame {
  torso?: TorsoKind;
  legs?: LegsKind;
  /** Head, accessory and raised arm slide down by a pixel. */
  bob?: number;
  headDx?: number;
  headDy?: number;
  armDy?: number;
}

interface PoseAnim {
  fps: number;
  eyes?: 'closed';
  /** Draws the raised arm layer (waving, pointing). */
  arm?: boolean;
  frames: readonly PoseFrame[];
}

const IDLE: PoseAnim = { fps: CHARACTER_FPS, frames: [{}, { bob: 1 }] };
const TYPE: PoseAnim = { fps: 5, frames: [{ torso: 'typeA' }, { torso: 'typeB', bob: 1 }] };
const READ: PoseAnim = { fps: 2.5, frames: [{ torso: 'read' }, { torso: 'read', headDx: 1 }] };
const WAVE: PoseAnim = {
  fps: 3,
  arm: true,
  frames: [{ torso: 'wave' }, { torso: 'wave', armDy: -1, bob: 1 }],
};
const THINK: PoseAnim = { fps: 1.5, frames: [{}, { headDx: 1 }, {}, { bob: 1 }] };

const POSE_ANIM: Record<OfficePose, PoseAnim> = {
  idle: IDLE,
  walk: { fps: WALK_FPS, frames: [{ legs: 'walkA' }, { legs: 'walkB', bob: 1 }] },
  typing: TYPE,
  editing: { ...TYPE, fps: 6 },
  running: { ...TYPE, fps: 8 },
  compacting: { ...TYPE, fps: 2 },
  reading: READ,
  browsing: READ,
  searching: WAVE,
  fetching: { ...WAVE, fps: 4 },
  thinking: THINK,
  planning: THINK,
  delegating: { ...WAVE, fps: 2.5 },
  waiting: { fps: 1.2, frames: [{}, { bob: 1 }, {}, { headDx: -1 }] },
  sleeping: {
    fps: 1,
    eyes: 'closed',
    frames: [{ torso: 'cardigan', headDy: 1 }, { torso: 'cardigan', headDy: 1, bob: 1 }],
  },
  error: { fps: 5, frames: [{}, { headDx: -1 }, {}, { headDx: 1 }] },
};

function poseAnimFor(pose: OfficePose): PoseAnim {
  return POSE_ANIM[pose] ?? IDLE;
}

const HEADS: readonly PixelMap[] = [HEAD_BOB, HEAD_LONG, HEAD_BUN];

const TORSOS: Record<TorsoKind, PixelMap> = {
  idle: TORSO_IDLE,
  typeA: TORSO_TYPE_A,
  typeB: TORSO_TYPE_B,
  read: TORSO_READ,
  wave: TORSO_WAVE,
  cardigan: TORSO_CARDIGAN,
};

const LEGS: Record<LegsKind, PixelMap> = {
  stand: LEGS_STAND,
  walkA: LEGS_WALK_A,
  walkB: LEGS_WALK_B,
};

/** Sleeping keeps the character's own hair and closes the eyes instead. */
function closedEyes(head: PixelMap): PixelMap {
  return head.map((row, y) => {
    if (y === 6) return row.replace(/[WE]/g, 'S');
    if (y === 7) return row.replace(/E/g, 'n');
    return row;
  });
}

function colorOf(ch: string, colors: PersonaStyleColors): string | null {
  switch (ch) {
    case 'o':
      return SPRITE_FIXED.outline;
    case 'S':
      return colors.skin;
    case 's':
      return colors.skinShade;
    case 'n':
      return colors.neck;
    case 'H':
      return colors.hair;
    case 'h':
      return colors.hairShade;
    case 'L':
      return colors.hairHi;
    case 'C':
      return colors.shirt;
    case 'c':
      return colors.shirtShade;
    case 'v':
      return colors.hem;
    case 'P':
      return colors.pants;
    case 'p':
      return colors.pantsShade;
    case 'B':
      return SPRITE_FIXED.shoe;
    case 'Z':
      return SPRITE_FIXED.sole;
    case 'E':
      return SPRITE_FIXED.eye;
    case 'W':
      return SPRITE_FIXED.white;
    case 'D':
      return SPRITE_FIXED.dark;
    case 'M':
      return SPRITE_FIXED.metal;
    case 'm':
      return SPRITE_FIXED.metalDim;
    case 'Y':
      return SPRITE_FIXED.hat;
    case 'y':
      return SPRITE_FIXED.hatShade;
    case 'K':
      return SPRITE_FIXED.paper;
    case 'k':
      return SPRITE_FIXED.paperShade;
    case 'N':
      return SPRITE_FIXED.notebook;
    case 'G':
      return SPRITE_FIXED.notebookShade;
    default:
      return null;
  }
}

export interface SpritePixel {
  x: number;
  y: number;
  color: string;
}

interface Layer {
  rows: PixelMap;
  y: number;
}

function blitPixels(
  pixels: Map<string, SpritePixel>,
  layer: Layer,
  colors: PersonaStyleColors,
): void {
  for (let row = 0; row < layer.rows.length; row++) {
    const line = layer.rows[row]!;
    for (let col = 0; col < line.length; col++) {
      const ch = line[col]!;
      if (ch === '.') continue;
      const x = col;
      const y = layer.y + row;
      if (x < 0 || x >= SPRITE_W || y < 0 || y >= SPRITE_H) continue;
      const color = colorOf(ch, colors);
      if (color === null) continue;
      pixels.set(`${x},${y}`, { x, y, color });
    }
  }
}

/** The composed pixel list for a persona in a pose, frame and facing, in draw order. */
export function characterPixels(
  persona: Persona,
  pose: OfficePose,
  frame = 0,
  facing: 'left' | 'right' = 'right',
): SpritePixel[] {
  const spec = poseAnimFor(pose);
  const count = spec.frames.length;
  const rawFrame = Number.isFinite(frame) ? Math.abs(Math.trunc(frame)) : 0;
  const fr = spec.frames[rawFrame % count] ?? {};
  const bob = fr.bob ?? 0;
  const headDx = fr.headDx ?? 0;
  const headDy = fr.headDy ?? 0;

  const colors = characterColors(persona);
  const pixels = new Map<string, SpritePixel>();
  const layers: Layer[] = [{ rows: LEGS[fr.legs ?? 'stand'], y: 18 }];
  layers.push({ rows: TORSOS[fr.torso ?? 'idle'], y: 11 });
  if (persona.accessory === 'book') layers.push({ rows: BADGE, y: 11 });
  if (persona.accessory === 'tie') layers.push({ rows: TIE, y: 11 });
  const head = HEADS[persona.variant % HEADS.length]!;
  const headRows = spec.eyes === 'closed' ? closedEyes(head) : head;
  layers.push({ rows: headRows, y: bob + headDy });
  if (persona.accessory === 'antenna') layers.push({ rows: HEADSET, y: bob + headDy });
  if (persona.accessory === 'helmet') layers.push({ rows: HELMET, y: bob + headDy });
  if (persona.accessory === 'glasses') layers.push({ rows: GLASSES, y: bob + headDy });
  if (spec.arm) layers.push({ rows: ARM_WAVE, y: 7 + (fr.armDy ?? 0) + bob });
  for (const layer of layers) blitPixels(pixels, layer, colors);

  const out = [...pixels.values()];
  const shifted = headDx === 0 ? out : out.map((p) => ({ ...p, x: p.x + headDx }));
  if (facing === 'left') {
    return shifted.map((p) => ({ ...p, x: SPRITE_W - 1 - p.x }));
  }
  return shifted;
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

/** Draw a character with integer pixels, anchored at its feet centre (x, y). */
export function drawCharacter(
  ctx: PixelContext,
  opts: DrawCharacterOptions,
  _palette?: SpritePalette,
): void {
  const rawScale = Number.isFinite(opts.scale) && opts.scale > 0 ? opts.scale : 1;
  const scale = Math.max(1, Math.round(rawScale));
  const originX = Math.round(opts.x - (SPRITE_W / 2) * scale);
  const originY = Math.round(opts.y - SPRITE_H * scale);
  const pixels = characterPixels(opts.persona, opts.pose, opts.frame ?? 0, opts.facing ?? 'right');
  for (const p of pixels) {
    ctx.fillStyle = p.color;
    ctx.fillRect(originX + p.x * scale, originY + p.y * scale, scale, scale);
  }
}

/** Deterministic animation frame index for a pose at an elapsed time in milliseconds. */
export function animationFrame(pose: OfficePose, elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const spec = poseAnimFor(pose);
  const count = spec.frames.length;
  const frame = Math.floor((elapsedMs / 1000) * spec.fps);
  return ((frame % count) + count) % count;
}
