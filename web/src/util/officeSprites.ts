// Deterministic personas and procedural 16x16 pixel sprites for office characters.
// No DOM, no assets, no Math.random: the renderer supplies the Canvas-like context and the
// theme palette (read from theme.css custom properties), and every colour is a theme token.

import type { OfficeAgent } from '@kiro-desk/shared';
import type { OfficePose } from './officeActivity.js';

export type Archetype = 'lead' | 'builder' | 'validator' | 'documenter' | 'member';
export type Accessory = 'helmet' | 'glasses' | 'book' | 'tie' | 'none';

/** Theme colour roles a persona palette is drawn from (resolved by resolveThemePalette). */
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

export interface PersonaPalette {
  skin: PersonaColor;
  hair: PersonaColor;
  shirt: PersonaColor;
  pants: PersonaColor;
  accent: PersonaColor;
}

export interface Persona {
  id: string;
  archetype: Archetype;
  /** 0..359 team hue; every member of a session/zone shares it. */
  hue: number;
  isLead: boolean;
  palette: PersonaPalette;
  accessory: Accessory;
  hairStyle: number;
  seed: number;
}

export const SPRITE_W = 16;
export const SPRITE_H = 16;
/** Frames per second for resting poses; walking swaps legs faster. */
export const CHARACTER_FPS = 4;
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

const ACCENT_COLORS: readonly PersonaColor[] = [
  'yellow',
  'orange',
  'red',
  'purple',
  'teal',
  'frost',
  'green',
  'blue',
];

const HAIR_COLORS: readonly PersonaColor[] = ['n2', 'n3', 'n5', 'n6'];
const MEMBER_ACCESSORIES: readonly Accessory[] = ['none', 'helmet', 'glasses', 'book'];

/** The shared team colour for a session hue (0..359); every member's shirt uses it. */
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

function accessoryFor(archetype: Archetype, seed: number): Accessory {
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
  const isLead = archetype === 'lead';
  const hue = normalizeHue(zoneHue ?? hueForSeed(agent.id));
  const shirt = teamColorForHue(hue);

  let accent: PersonaColor = 'n6';
  if (!isLead) {
    for (let i = 0; i < ACCENT_COLORS.length; i++) {
      const candidate = ACCENT_COLORS[(seed + i) % ACCENT_COLORS.length]!;
      if (candidate !== shirt) {
        accent = candidate;
        break;
      }
    }
  }

  return {
    id: agent.id,
    archetype,
    hue,
    isLead,
    palette: {
      skin: seed % 3 === 0 ? 'n3' : 'n4',
      hair: isLead ? 'n5' : HAIR_COLORS[seed % HAIR_COLORS.length]!,
      shirt,
      pants: isLead ? 'n2' : seed % 2 === 0 ? 'n2' : 'n3',
      accent,
    },
    accessory: accessoryFor(archetype, seed),
    hairStyle: seed % 3,
    seed,
  };
}

/** Resolved theme colours for sprites and the office backdrop. */
export interface SpritePalette {
  colors: Record<PersonaColor, string>;
  ink: string;
  error: string;
  backdrop: string;
  surface: string;
  raised: string;
  line: string;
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
    colors,
    ink: pick(['--n6', '--n5'], 'CanvasText'),
    error: pick(['--aurora-red', '--aurora-orange'], 'CanvasText'),
    backdrop: pick(['--n-abyss', '--n0'], 'Canvas'),
    surface: pick(['--n0', '--n1'], 'Canvas'),
    raised: pick(['--n1', '--n2'], 'Canvas'),
    line: pick(['--n2', '--n3'], 'Canvas'),
    text: pick(['--n5', '--n6'], 'CanvasText'),
    muted: pick(['--n4', '--n3'], 'CanvasText'),
  };
}

export type RectColorKey = 'skin' | 'hair' | 'shirt' | 'pants' | 'accent' | 'ink' | 'error';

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

  const f = Number.isFinite(frame) ? Math.abs(Math.trunc(frame)) : 0;
  const step = f % 2;
  const resting = pose === 'idle' || pose === 'waiting' || pose === 'sleeping' || pose === 'compacting';
  const bob = (pose === 'walk' && step === 1) || (resting && step === 1) ? 1 : 0;
  const sleeping = pose === 'sleeping';
  const headY = 2 + bob + (sleeping ? 1 : 0);
  const bodyY = 8 + bob;

  // Legs and shoes.
  if (pose === 'walk' && step === 1) {
    push(4, 12, 2, 3, 'pants');
    push(4, 15, 2, 1, 'ink');
    push(10, 13, 2, 2, 'pants');
    push(10, 15, 2, 1, 'ink');
  } else if (sleeping) {
    push(5, 13, 2, 2, 'pants');
    push(5, 15, 2, 1, 'ink');
    push(9, 13, 2, 2, 'pants');
    push(9, 15, 2, 1, 'ink');
  } else if (pose === 'waiting' && step === 1) {
    push(5, 12, 2, 3, 'pants');
    push(5, 15, 2, 1, 'ink');
    push(9, 13, 2, 2, 'pants');
    push(9, 15, 2, 1, 'ink');
  } else {
    push(5, 12, 2, 3, 'pants');
    push(5, 15, 2, 1, 'ink');
    push(9, 12, 2, 3, 'pants');
    push(9, 15, 2, 1, 'ink');
  }

  // Torso.
  push(4, bodyY, 8, 4, 'shirt');

  // Arms and hands, varied by pose.
  switch (pose) {
    case 'walk': {
      const leftLen = step === 1 ? 2 : 3;
      const rightLen = step === 1 ? 3 : 2;
      push(3, 8 + bob, 1, leftLen, 'shirt');
      push(3, 8 + bob + leftLen, 1, 1, 'skin');
      push(12, 8 + bob, 1, rightLen, 'shirt');
      push(12, 8 + bob + rightLen, 1, 1, 'skin');
      break;
    }
    case 'typing':
    case 'running': {
      const handY = 10 + bob + (pose === 'running' && step === 1 ? 1 : 0);
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      push(11, 9 + bob, 2, 1, 'shirt');
      push(12, handY, 1, 1, 'skin');
      break;
    }
    case 'thinking':
    case 'planning': {
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      push(11, 6 + bob, 1, 3, 'shirt');
      push(11, 5 + bob, 1, 1, 'skin');
      break;
    }
    case 'reading':
    case 'compacting': {
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      push(11, 9 + bob, 2, 2, 'shirt');
      push(12, 11 + bob, 1, 1, 'skin');
      break;
    }
    case 'searching':
    case 'fetching': {
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      const armTop = pose === 'fetching' ? 4 : 6;
      const armLen = 10 - armTop;
      push(11, armTop + bob, 1, armLen, 'shirt');
      push(11, armTop - 1 + bob, 1, 1, 'skin');
      break;
    }
    case 'editing': {
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      push(11, 9 + bob, 2, 2, 'shirt');
      push(12, 11 + bob, 1, 1, 'skin');
      break;
    }
    case 'browsing': {
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      push(11, 8 + bob, 3, 1, 'shirt');
      push(13, 8 + bob, 1, 1, 'skin');
      break;
    }
    case 'delegating': {
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      push(11, 8 + bob, 2, 1, 'shirt');
      push(12, 8 + bob, 1, 1, 'skin');
      break;
    }
    case 'sleeping': {
      push(3, 8 + bob, 1, 2, 'shirt');
      push(12, 8 + bob, 1, 2, 'shirt');
      break;
    }
    default: {
      push(3, 8 + bob, 1, 3, 'shirt');
      push(3, 11 + bob, 1, 1, 'skin');
      push(12, 8 + bob, 1, 3, 'shirt');
      push(12, 11 + bob, 1, 1, 'skin');
      break;
    }
  }

  // Head, hair and eyes.
  push(4, headY, 8, 6, 'skin');
  push(4, headY - 1, 8, 2, 'hair');
  push(3, headY + 1, 2, persona.hairStyle === 1 ? 4 : 3, 'hair');
  if (persona.hairStyle === 2) push(8, headY, 3, 1, 'hair');
  if (sleeping) {
    push(9, headY + 3, 2, 1, 'ink');
  } else if (pose === 'error') {
    push(9, headY + 2, 1, 2, 'ink');
  } else {
    push(6, headY + 2, 1, 1, 'ink');
    push(9, headY + 2, 1, 2, 'ink');
  }

  // Accessory per archetype/member variant.
  switch (persona.accessory) {
    case 'helmet':
      push(4, headY - 2, 8, 2, 'accent');
      push(12, headY, 2, 1, 'accent');
      break;
    case 'glasses':
      push(8, headY + 2, 4, 1, 'ink');
      push(12, headY + 2, 1, 1, 'ink');
      break;
    case 'book':
      push(4, bodyY, 8, 1, 'accent');
      push(10, bodyY + 1, 4, 4, 'accent');
      push(11, bodyY + 2, 2, 1, 'ink');
      break;
    case 'tie':
      push(7, bodyY, 2, 4, 'accent');
      push(7, bodyY, 2, 1, 'ink');
      break;
    default:
      break;
  }

  // Archetype tool held at rest (builder's wrench, validator's magnifier).
  if (persona.archetype === 'builder' && pose !== 'walk') {
    push(13, bodyY + 2, 1, 3, 'accent');
    push(12, bodyY + 4, 3, 1, 'accent');
  } else if (
    persona.archetype === 'validator' &&
    pose !== 'walk' &&
    pose !== 'searching' &&
    pose !== 'fetching'
  ) {
    push(12, bodyY, 2, 2, 'accent');
    push(11, bodyY + 2, 1, 1, 'accent');
  }

  // Pose-specific props.
  switch (pose) {
    case 'reading':
      push(9, bodyY, 5, 4, 'accent');
      push(10, bodyY + 1, 3, 1, 'ink');
      break;
    case 'searching':
      push(12, headY - 1, 3, 3, 'accent');
      push(13, headY, 1, 1, 'ink');
      push(11, headY + 2, 1, 2, 'accent');
      break;
    case 'editing':
      push(13, bodyY, 1, 4, 'accent');
      push(13, bodyY + 4, 1, 1, 'ink');
      break;
    case 'compacting':
      push(10, bodyY, 4, 3, 'accent');
      push(11, bodyY + 1, 2, 1, 'ink');
      break;
    case 'delegating':
      push(13, bodyY, 2, 3, 'accent');
      push(12, bodyY + 1, 1, 1, 'accent');
      break;
    case 'error':
      push(13, 0, 2, 3, 'error');
      push(13, 4, 2, 1, 'error');
      break;
    default:
      break;
  }

  if (facing === 'left') {
    return rects.map((r) => ({ ...r, x: SPRITE_W - r.x - r.w }));
  }
  return rects;
}

function colorFor(key: RectColorKey, persona: Persona, palette: SpritePalette): string {
  if (key === 'ink') return palette.ink;
  if (key === 'error') return palette.error;
  const token = persona.palette[key];
  return palette.colors[token] ?? palette.ink;
}

/** Draw a character with integer pixel rects, anchored at its feet centre (x, y). */
export function drawCharacter(
  ctx: PixelContext,
  opts: DrawCharacterOptions,
  palette: SpritePalette,
): void {
  const scale = Number.isFinite(opts.scale) && opts.scale > 0 ? opts.scale : 1;
  const originX = Math.round(opts.x - (SPRITE_W / 2) * scale);
  const originY = Math.round(opts.y - SPRITE_H * scale);
  const rects = characterRects(opts.persona, opts.pose, opts.frame ?? 0, opts.facing ?? 'right');
  for (const r of rects) {
    ctx.fillStyle = colorFor(r.colorKey, opts.persona, palette);
    ctx.fillRect(
      Math.round(originX + r.x * scale),
      Math.round(originY + r.y * scale),
      Math.max(1, Math.round(r.w * scale)),
      Math.max(1, Math.round(r.h * scale)),
    );
  }
}

/** Deterministic animation frame index for a pose at an elapsed time in milliseconds. */
export function animationFrame(pose: OfficePose, elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const fps = pose === 'walk' ? WALK_FPS : CHARACTER_FPS;
  return Math.floor((elapsedMs / 1000) * fps);
}
