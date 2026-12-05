/**
 * Sandbox: 24x24 cells of 4 m = 96 m square, 5v5 team match.
 * Players' team spawns along the west wall (P + 4 allied bots), enemies along
 * the east wall. A 2 m plateau in the middle with 4 ramps (2 cells wide,
 * 2 cells long); pillars on the plateau and walls in the lowlands break up
 * long sight lines. Mirror-symmetric left/right, so both teams are equal.
 */
export const SANDBOX_CELL_SIZE = 4;

export const SANDBOX_ROWS: readonly string[] = [
  '########################',
  '#......................#',
  '#....#....####....#....#',
  '#.b..#............#..B.#',
  '#....#............#....#',
  '#......................#',
  '#..........DD..........#',
  '#...##.....DD.....##...#',
  '#.b.##..^^^^^^^^..##.B.#',
  '#.......^^^^^^^^.......#',
  '#.......^^#^^#^^.......#',
  '#.....RR^^^^^^^^LL.....#',
  '#.P...RR^^^^^^^^LL...B.#',
  '#.......^^#^^#^^.......#',
  '#.......^^^^^^^^.......#',
  '#.b.##..^^^^^^^^..##.B.#',
  '#...##.....UU.....##...#',
  '#..........UU..........#',
  '#......................#',
  '#....#............#....#',
  '#.b..#............#..B.#',
  '#....#....####....#....#',
  '#......................#',
  '########################',
];
