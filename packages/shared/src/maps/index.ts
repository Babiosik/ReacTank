import { ARENA_CELL_SIZE, ARENA_ROWS } from './arena';
import { SANDBOX_CELL_SIZE, SANDBOX_ROWS } from './sandbox';

export * from './arena';
export * from './sandbox';

export interface MapDef {
  id: string;
  name: string;
  rows: readonly string[];
  cellSize: number;
  /** Listed in "create battle" (symmetric team spawns); false = practice map, dev shortcut only. */
  battle: boolean;
}

export const MAPS: Record<string, MapDef> = {
  sandbox: { id: 'sandbox', name: 'Пісочниця (5×5)', rows: SANDBOX_ROWS, cellSize: SANDBOX_CELL_SIZE, battle: true },
  arena: { id: 'arena', name: 'Арена (1+1 проти 7)', rows: ARENA_ROWS, cellSize: ARENA_CELL_SIZE, battle: false },
};

export const DEFAULT_MAP = 'sandbox';
