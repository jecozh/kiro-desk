// The office's own pixel-art palette: a warm little diorama painted in fixed colours, the way
// a game paints its tileset, instead of borrowing the app's neutral surfaces. The app chrome
// stays monochrome; the office is the one place that is allowed to be lush.

/** Room shell: navy back wall, warm plank floor, tiled entry. */
export const ROOM = {
  outline: '#161921',
  wall: '#2b3550',
  wallShade: '#212940',
  wallHi: '#3b4870',
  base: '#4a5780',
  floor: '#8a5a33',
  floorAlt: '#7e512d',
  floorHi: '#9a683c',
  seam: '#6e4728',
  tileLight: '#e8e1cd',
  tileDark: '#2f3340',
  carpet: '#3d5a70',
  carpetShade: '#31485b',
  carpetHi: '#496a82',
  glass: '#141a2b',
  star: '#f4f1e4',
  moon: '#f4e9c8',
} as const;

/** Furniture, props and everything that sits in the room. */
export const FURNITURE = {
  outline: '#161921',
  wood: '#b07a45',
  woodHi: '#d29b60',
  woodShade: '#7c5230',
  woodEdge: '#5a3a20',
  metal: '#98a1b4',
  metalHi: '#c2c9d6',
  metalDk: '#5b6478',
  crt: '#e3dcc6',
  crtShade: '#b8b09a',
  crtBezel: '#8d8672',
  keyboard: '#cdc6b2',
  screen: '#241f33',
  screenOn: '#37d67a',
  screenDim: '#1f8f4f',
  screenText: '#c9ffe2',
  chair: '#46965a',
  chairShade: '#2f6f41',
  chairEdge: '#1f4d2c',
  plant: '#4fae52',
  plantShade: '#357f3c',
  plantHi: '#7bd06a',
  pot: '#a35c3a',
  potShade: '#7a4227',
  sofa: '#c0306f',
  sofaShade: '#8e2352',
  sofaHi: '#e05590',
  paper: '#f3efe2',
  paperShade: '#cdc6b2',
  white: '#f5f2e6',
  dark: '#22242e',
  gold: '#d6a84a',
  water: '#6fd3e8',
  waterShade: '#3a9fb8',
  crate: '#c9a77a',
  mat: '#3f6a5c',
  matHi: '#578476',
  door: '#a9713f',
  doorShade: '#7c4f2a',
} as const;

/** Book spines on the shelves. */
export const BOOKS: readonly string[] = [
  '#cb4f4f',
  '#e0a83c',
  '#4f8fc9',
  '#8f6bc9',
  '#e6dfcb',
  '#4fae52',
  '#c94f8f',
  '#3f8f9e',
  '#c4603e',
  '#627aa8',
];

export type Ramp = readonly [base: string, shade: string];

interface PersonaStyle {
  skin: Ramp;
  neck: string;
  hair: Ramp;
  hairHi: string;
  shirt: Ramp;
  hem: string;
  pants: Ramp;
}

export const SKINS: readonly Ramp[] = [
  ['#f4d0a8', '#d4a87e'],
  ['#fae2c4', '#d8ba98'],
  ['#deac7e', '#ba8c62'],
  ['#c48c62', '#a06e4a'],
  ['#9c6642', '#7a4e30'],
  ['#f6d6b4', '#d4ae8a'],
  ['#e6be94', '#c49a72'],
  ['#805436', '#62381a'],
];

export const HAIRS: readonly Ramp[] = [
  ['#5d3b22', '#3f2614'],
  ['#3a3a46', '#22222b'],
  ['#5c3424', '#401f16'],
  ['#2c2828', '#1c1a1a'],
  ['#d6d0be', '#aaa286'],
  ['#a83c2c', '#7a2618'],
  ['#543a2a', '#382418'],
  ['#24222c', '#16151c'],
];

export const SHIRTS: readonly Ramp[] = [
  ['#d94c3d', '#a83427'],
  ['#3f9e63', '#287a45'],
  ['#7a5fc9', '#58409e'],
  ['#2f8f9e', '#1e6b78'],
  ['#e0a83c', '#b07f22'],
  ['#3f8fc9', '#2a6d9e'],
  ['#c94f8f', '#96316a'],
  ['#c4603e', '#964628'],
];

export const PANTS: readonly Ramp[] = [
  ['#4a5a82', '#344060'],
  ['#5c4e7a', '#40345a'],
  ['#4e4e5c', '#343440'],
  ['#42506e', '#2e3854'],
];

const HEM = ['#7a221a', '#1a5830', '#3e2c74', '#144e58', '#844418', '#1c5078', '#6e2044', '#6e2814'];

/** The curated cast: hair never shares a hue with the shirt or the skin. */
const CAST: readonly PersonaStyle[] = [
  {
    skin: SKINS[0]!, neck: '#aa805c', hair: HAIRS[0]!, hairHi: '#82562e',
    shirt: SHIRTS[0]!, hem: HEM[0]!, pants: PANTS[2]!,
  },
  {
    skin: SKINS[1]!, neck: '#b09274', hair: HAIRS[1]!, hairHi: '#5c5c6c',
    shirt: SHIRTS[1]!, hem: HEM[1]!, pants: PANTS[1]!,
  },
  {
    skin: SKINS[2]!, neck: '#926a46', hair: HAIRS[2]!, hairHi: '#84583a',
    shirt: SHIRTS[2]!, hem: HEM[2]!, pants: PANTS[2]!,
  },
  {
    skin: SKINS[3]!, neck: '#7a5236', hair: HAIRS[3]!, hairHi: '#4e4844',
    shirt: SHIRTS[3]!, hem: HEM[3]!, pants: PANTS[0]!,
  },
  {
    skin: SKINS[4]!, neck: '#5c3a22', hair: HAIRS[4]!, hairHi: '#eeeada',
    shirt: SHIRTS[4]!, hem: HEM[4]!, pants: PANTS[0]!,
  },
  {
    skin: SKINS[5]!, neck: '#ac8766', hair: HAIRS[5]!, hairHi: '#ce644e',
    shirt: SHIRTS[5]!, hem: HEM[5]!, pants: PANTS[1]!,
  },
  {
    skin: SKINS[6]!, neck: '#9c7654', hair: HAIRS[6]!, hairHi: '#76563e',
    shirt: SHIRTS[6]!, hem: HEM[6]!, pants: PANTS[2]!,
  },
  {
    skin: SKINS[7]!, neck: '#46281a', hair: HAIRS[7]!, hairHi: '#403e4e',
    shirt: SHIRTS[7]!, hem: HEM[7]!, pants: PANTS[0]!,
  },
];

/** The colours one persona wears, resolved from its stable seed and team hue. */
export interface PersonaStyleColors {
  skin: string;
  skinShade: string;
  neck: string;
  hair: string;
  hairShade: string;
  hairHi: string;
  shirt: string;
  shirtShade: string;
  hem: string;
  pants: string;
  pantsShade: string;
}

/** Deterministic style index: the seed picks the face, the team hue picks the shirt. */
export function styleForPersona(seed: number, hue: number, archetypeSlot: number): PersonaStyleColors {
  const s = seed >>> 0;
  const style = CAST[s % CAST.length]!;
  const shirtIndex = (Math.floor(((hue % 360) + 360) % 360 / 45) + archetypeSlot) % SHIRTS.length;
  const shirt = SHIRTS[shirtIndex]!;
  const pants = PANTS[(s >>> 7) % PANTS.length]!;
  return {
    skin: style.skin[0],
    skinShade: style.skin[1],
    neck: style.neck,
    hair: style.hair[0],
    hairShade: style.hair[1],
    hairHi: style.hairHi,
    shirt: shirt[0],
    shirtShade: shirt[1],
    hem: HEM[shirtIndex]!,
    pants: pants[0],
    pantsShade: pants[1],
  };
}

/** Accessory and prop colours that do not change per persona. */
export const SPRITE_FIXED = {
  outline: '#161921',
  eye: '#181a24',
  white: '#f6f2e6',
  shoe: '#56422f',
  sole: '#b0a082',
  dark: '#2e303c',
  metal: '#c6cdda',
  metalDim: '#969eac',
  hat: '#e8b93c',
  hatShade: '#b8892a',
  paper: '#f3efe2',
  paperShade: '#cdc6b2',
  notebook: '#96663f',
  notebookShade: '#704a2c',
} as const;
