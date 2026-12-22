import { HOUSE_STYLES, type HouseFinish, type HouseStyle, type RoofKind } from '../config/houses';
import { createRng, rngInt, rngNext, rngPick, rngRange, type Rng } from '../rng';

/**
 * Procedural houses (stage 14): a map's house = footprint rectangle + style +
 * seed; `designHouse` turns them into a design, deterministic for the same
 * input. The sim uses only `top` (the whole footprint is solid up to it); the
 * render builds the low-poly model from the rest.
 *
 * Local frame: meters, origin at the footprint center, x east, y south (the
 * sim's axes). Sides: 0 = north (-y), 1 = east (+x), 2 = south (+y), 3 = west
 * (-x); an opening's `u` runs along its side from the side's west / north end.
 */

export type HouseSide = 0 | 1 | 2 | 3;

export interface HouseOpening {
  side: HouseSide;
  /** Center along the side, meters from its west / north end (of the body). */
  u: number;
  /** Bottom above the ground, meters. */
  z: number;
  w: number;
  h: number;
  door: boolean;
}

export interface HouseDesign {
  style: string;
  finish: HouseFinish;
  /** Walls' rectangle (local meters, inside the footprint; a porch takes a strip). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  floors: number;
  /** Wall height up to the eaves. */
  eaves: number;
  roof: RoofKind;
  /** Roof rise above the eaves (0 for flat roofs, which get a parapet). */
  rise: number;
  /** Ridge runs along x (gable / hip). */
  ridgeAlongX: boolean;
  overhang: number;
  wallColor: number;
  roofColor: number;
  trimColor: number;
  openings: HouseOpening[];
  porch: { side: HouseSide; x0: number; y0: number; x1: number; y1: number; roofZ: number } | null;
  chimney: { x: number; y: number; size: number; top: number } | null;
  /** Highest solid point of the house body (the sim's wall top above the ground). */
  top: number;
}

const INSET = 0.12;
const PARAPET = 0.35;

const hex = (c: string) => parseInt(c.slice(1), 16);

/** Side length of the body along side `s`. */
function sideLen(d: { x0: number; y0: number; x1: number; y1: number }, s: HouseSide): number {
  return s === 0 || s === 2 ? d.x1 - d.x0 : d.y1 - d.y0;
}

/**
 * The design of a house with footprint `w` × `h` meters. Unknown styles fall
 * back to the first one (a map is validated before it gets here).
 */
export function designHouse(styleId: string, seed: number, w: number, h: number): HouseDesign {
  const style: HouseStyle = HOUSE_STYLES[styleId] ?? Object.values(HOUSE_STYLES)[0]!;
  const rng = createRng(seed ^ 0x5eed1234);
  rngNext(rng);
  const floors = style.floors[0] + rngInt(rng, style.floors[1] - style.floors[0] + 1);
  const eaves = floors * style.floorHeight * rngRange(rng, 0.96, 1.04);
  const roof = rngPick(rng, style.roofs);
  const ridgeAlongX = w >= h;
  const halfSpan = (ridgeAlongX ? h : w) / 2;
  const pitch = rngRange(rng, style.roofPitch[0], style.roofPitch[1]);
  const rise = roof === 'flat' ? 0 : Math.min(halfSpan * pitch, 4.5);
  const wallColor = hex(rngPick(rng, style.walls));
  const roofColor = hex(rngPick(rng, style.roofColors));
  const trimColor = hex(rngPick(rng, style.trim));

  const body = { x0: -w / 2 + INSET, y0: -h / 2 + INSET, x1: w / 2 - INSET, y1: h / 2 - INSET };
  // Door on a long side (either one), sometimes on a short one.
  const long: HouseSide[] = ridgeAlongX ? [0, 2] : [1, 3];
  const short: HouseSide[] = ridgeAlongX ? [1, 3] : [0, 2];
  const doorSide = rngNext(rng) < 0.8 ? rngPick(rng, long) : rngPick(rng, short);

  // Porch: a strip of the footprint in front of the door, if the house is deep enough.
  let porch: HouseDesign['porch'] = null;
  const depthAcross = doorSide === 0 || doorSide === 2 ? h : w;
  const wantPorch = rngNext(rng) < style.porch;
  if (wantPorch && depthAcross >= 5) {
    const pd = Math.min(rngRange(rng, 1.2, 1.8), depthAcross * 0.3);
    const along = sideLen(body, doorSide);
    const pw = Math.min(along, rngRange(rng, 2.4, 3.6));
    const pu = rngRange(rng, pw / 2, along - pw / 2);
    const roofZ = style.doorSize[1] + 0.45;
    if (doorSide === 0) {
      porch = { side: 0, x0: body.x0 + pu - pw / 2, x1: body.x0 + pu + pw / 2, y0: body.y0, y1: body.y0 + pd, roofZ };
      body.y0 += pd;
    } else if (doorSide === 2) {
      porch = { side: 2, x0: body.x0 + pu - pw / 2, x1: body.x0 + pu + pw / 2, y0: body.y1 - pd, y1: body.y1, roofZ };
      body.y1 -= pd;
    } else if (doorSide === 1) {
      porch = { side: 1, x0: body.x1 - pd, x1: body.x1, y0: body.y0 + pu - pw / 2, y1: body.y0 + pu + pw / 2, roofZ };
      body.x1 -= pd;
    } else {
      porch = { side: 3, x0: body.x0, x1: body.x0 + pd, y0: body.y0 + pu - pw / 2, y1: body.y0 + pu + pw / 2, roofZ };
      body.x0 += pd;
    }
  }

  const openings: HouseOpening[] = [];
  const [dw, dh] = style.doorSize;
  const doorLen = sideLen(body, doorSide);
  let doorU: number;
  if (porch) doorU = doorSide === 0 || doorSide === 2 ? (porch.x0 + porch.x1) / 2 - body.x0 : (porch.y0 + porch.y1) / 2 - body.y0;
  else doorU = rngRange(rng, Math.min(dw, doorLen / 2), Math.max(doorLen - dw, doorLen / 2));
  openings.push({ side: doorSide, u: doorU, z: 0, w: Math.min(dw, doorLen - 0.4), h: Math.min(dh, style.floorHeight - 0.3), door: true });

  if (style.windowSpacing > 0) addWindows(rng, style, body, floors, doorSide, doorU, dw, openings);

  let chimney: HouseDesign['chimney'] = null;
  if (roof !== 'flat' && rngNext(rng) < style.chimney) {
    const size = 0.55;
    const along = rngRange(rng, -0.3, 0.3);
    const bx = (body.x0 + body.x1) / 2;
    const by = (body.y0 + body.y1) / 2;
    const off = rngRange(rng, 0.25, 0.45) * (ridgeAlongX ? body.y1 - body.y0 : body.x1 - body.x0) * (rngNext(rng) < 0.5 ? -1 : 1) * 0.5;
    const x = ridgeAlongX ? bx + along * (body.x1 - body.x0) : bx + off;
    const y = ridgeAlongX ? by + off : by + along * (body.y1 - body.y0);
    chimney = { x, y, size, top: eaves + rise + 0.6 };
  }

  return {
    style: styleId,
    finish: style.finish,
    ...body,
    floors,
    eaves,
    roof,
    rise,
    ridgeAlongX,
    overhang: roof === 'flat' ? 0 : 0.35,
    wallColor,
    roofColor,
    trimColor,
    openings,
    porch,
    chimney,
    top: eaves + (roof === 'flat' ? PARAPET : rise),
  };
}

function addWindows(
  rng: Rng,
  style: HouseStyle,
  body: { x0: number; y0: number; x1: number; y1: number },
  floors: number,
  doorSide: HouseSide,
  doorU: number,
  doorW: number,
  out: HouseOpening[],
): void {
  const [ww, wh] = style.windowSize;
  const sill = Math.min(0.95, style.floorHeight - wh - 0.3);
  for (let s = 0 as HouseSide; s < 4; s = (s + 1) as HouseSide) {
    const len = sideLen(body, s);
    const n = Math.floor((len - 0.6) / style.windowSpacing);
    if (n <= 0) continue;
    // Some walls of barns / short gables stay blank.
    if (rngNext(rng) < 0.12) continue;
    const step = len / n;
    for (let f = 0; f < floors; f++) {
      for (let k = 0; k < n; k++) {
        const u = step * (k + 0.5);
        if (f === 0 && s === doorSide && Math.abs(u - doorU) < (doorW + ww) / 2 + 0.25) continue;
        out.push({ side: s, u, z: f * style.floorHeight + sill, w: ww, h: wh, door: false });
      }
    }
  }
}
