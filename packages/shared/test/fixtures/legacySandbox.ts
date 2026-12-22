import { HULLS } from '../../src/config';

/**
 * Sandbox v2 (owner's sketch `docs/sandbox-v2-sketch.png`), 5v5 team match.
 * Every size is derived from the hull config, so the map keeps its proportions:
 * the scale unit is the length of Тур (the biggest hull), the plateau height
 * comes from Отаман (hull + half the turret). 1 m cells, so thin walls and the
 * round tower fit the grid that collisions, shots, sight and nav already use.
 *
 *   ┌───────────────────────────────┐
 *   │  H                            │   H  houses (solid)
 *   │ 1                             │   ^  plateau, cliff on every side
 *   │ 1      ┌──── v ────┐       2  │      (drive off anywhere)
 *   │ 1      │ Г         O       2  │   v > < A  ramps inside the plateau,
 *   │ 1      >           <       2  │      rising in that direction
 *   │ 1      │ Г         Г       2  │   O  water tower (solid circle)
 *   │ 1      └──── A ────┘       2  │   Г  thin corner walls
 *   │                            H  │   1 / 2  blue / red spawn zones
 *   └───────────────────────────────┘
 *
 * Point-symmetric (180°) except the tower (top right) vs the fourth corner wall.
 */
export const SANDBOX_CELL_SIZE = 1;

/** Scale unit, meters: Тур's length. */
const TUR = HULLS.tur!.length;
const otaman = HULLS.otaman!;

/** Plateau height: Отаман's hull (turret pivot) + half its turret. */
export const SANDBOX_PLATEAU_HEIGHT = otaman.turretMountHeight + (otaman.height - otaman.turretMountHeight) / 2;
/** Steepest ramp, rise per meter (same as the pre-v2 ramps: 2 m over 8 m). */
export const SANDBOX_RAMP_SLOPE = 0.25;

const even = (v: number) => 2 * Math.round(v / 2);

/** Map side incl. the 1-cell outer walls: ~15 Тур lengths. */
const SIZE = even(15 * TUR);
const PLATEAU = even(5.8 * TUR);
const P0 = (SIZE - PLATEAU) / 2;
const P1 = P0 + PLATEAU; // exclusive
const RAMP_W = even(2 * HULLS.tur!.width);
const RAMP_L = Math.ceil(SANDBOX_PLATEAU_HEIGHT / SANDBOX_RAMP_SLOPE - 1e-9);
const R0 = (SIZE - RAMP_W) / 2;
const R1 = R0 + RAMP_W;
const HOUSE = Math.round(1.5 * TUR);
/** Free lane between a house and the outer walls. */
const HOUSE_GAP = Math.round(1.2 * TUR);
/** Spawn zone: spawn centers this far from walls / houses, this wide. */
const ZONE_MARGIN = 4;
const ZONE_W = 5;
/** Corner walls stand this far in from the cliff edges: a lane along the edge stays open (any hull fits). */
const WALL_INSET = 6;
const WALL_ARM = Math.round(TUR);
const TOWER_R = Math.round(0.6 * TUR);

function build(): string[] {
  const g: string[][] = [];
  for (let y = 0; y < SIZE; y++) g.push(new Array<string>(SIZE).fill('.'));
  const rect = (x0: number, y0: number, x1: number, y1: number, ch: string) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g[y]![x] = ch;
  };
  /** Rect and its 180° mirror. */
  const pair = (x0: number, y0: number, x1: number, y1: number, ch: string) => {
    rect(x0, y0, x1, y1, ch);
    rect(SIZE - x1, SIZE - y1, SIZE - x0, SIZE - y0, ch);
  };

  rect(0, 0, SIZE, SIZE, '#');
  rect(1, 1, SIZE - 1, SIZE - 1, '.');
  rect(P0, P0, P1, P1, '^');
  // Ramps lie inside the plateau: foot on the cliff edge, top inside.
  rect(R0, P0, R1, P0 + RAMP_L, 'D');
  rect(R0, P1 - RAMP_L, R1, P1, 'U');
  rect(P0, R0, P0 + RAMP_L, R1, 'R');
  rect(P1 - RAMP_L, R0, P1, R1, 'L');

  // Houses: top left and bottom right of the lowland.
  const h0 = 1 + HOUSE_GAP;
  pair(h0, h0, h0 + HOUSE, h0 + HOUSE, 'H');

  // Spawn zones along the side walls: blue from below its house to the plateau's
  // bottom edge, red mirrored (plateau's top edge to its house).
  rect(1 + ZONE_MARGIN, h0 + HOUSE + ZONE_MARGIN, 1 + ZONE_MARGIN + ZONE_W, P1, '1');
  rect(SIZE - 1 - ZONE_MARGIN - ZONE_W, P0, SIZE - 1 - ZONE_MARGIN, SIZE - h0 - HOUSE - ZONE_MARGIN, '2');

  // Thin corner walls (Г), corner toward the plateau edge, open toward the center.
  const a = P0 + WALL_INSET;
  const b = P1 - 1 - WALL_INSET;
  const corner = (cx: number, cy: number, sx: number, sy: number) => {
    for (let k = 0; k < WALL_ARM; k++) {
      g[cy]![cx + sx * k] = '#';
      g[cy + sy * k]![cx] = '#';
    }
  };
  corner(a, a, 1, 1);
  corner(a, b, 1, -1);
  corner(b, b, -1, -1);

  // Water tower: solid circle of cells in the top-right part of the plateau,
  // between the north and east ramps (lanes along the cliff edges stay open).
  const tx = R1 + TOWER_R;
  const ty = R0 - TOWER_R;
  for (let y = ty - TOWER_R; y < ty + TOWER_R; y++) {
    for (let x = tx - TOWER_R; x < tx + TOWER_R; x++) {
      const dx = x + 0.5 - tx;
      const dy = y + 0.5 - ty;
      if (dx * dx + dy * dy <= TOWER_R * TOWER_R) g[y]![x] = 'O';
    }
  }
  return g.map((r) => r.join(''));
}

export const SANDBOX_ROWS: readonly string[] = build();
