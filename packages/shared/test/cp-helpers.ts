import { asciiToMapData, HULLS, mapDataOrThrow, type MapData } from '../src';

/** 40 x 14 cells of 2 m: blue zone west, red zone east, points A / B / C (`3` `4` `5`) on the middle row. */
export function cpRows(): string[] {
  const w = 40;
  const rows: string[] = [];
  for (let y = 0; y < 14; y++) {
    if (y === 0 || y === 13) {
      rows.push('#'.repeat(w));
      continue;
    }
    const c: string[] = Array.from({ length: w }, (_, x) => (x === 0 || x === w - 1 ? '#' : '.'));
    if (y >= 3 && y <= 10) c[1] = c[2] = '1';
    if (y >= 3 && y <= 10) c[w - 2] = c[w - 3] = '2';
    if (y === 7) {
      c[10] = '3';
      c[20] = '4';
      c[30] = '5';
    }
    rows.push(c.join(''));
  }
  return rows;
}

export function cpMap(id = 'cp-test', rows = cpRows()): MapData {
  return mapDataOrThrow(asciiToMapData(rows, 2, { id, teamSize: [3, 3] }), HULLS);
}
