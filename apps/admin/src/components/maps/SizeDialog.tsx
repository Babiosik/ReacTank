'use client';

import { MAP_SIZE, mapWeight } from '@tanks/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { lossCount, type Anchor, type ResizeLoss } from './edit';

export interface SizeValue {
  w: number;
  h: number;
  anchor: Anchor;
}

interface Props {
  value: SizeValue;
  onChange: (v: SizeValue) => void;
  /** Current size. */
  width: number;
  height: number;
  cellSize: number;
  turLength: number;
  loss: ResizeLoss | null;
  onApply: () => void;
  onCancel: () => void;
}

const ARROWS = ['↖', '↑', '↗', '←', '•', '→', '↙', '↓', '↘'];

/** «Map size»: width / height in cells (+ meters, Тур lengths) and a 9-point anchor; the canvas shows what a cut removes. */
export function SizeDialog({ value, onChange, width, height, cellSize, turLength, loss, onApply, onCancel }: Props) {
  const lost = loss ? lossCount(loss) : 0;
  const weight = mapWeight(value.w, value.h, cellSize);
  const side = (label: string, n: number, set: (n: number) => void) => (
    <label className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{label}, cells</span>
      <Input type="number" min={MAP_SIZE.min} max={MAP_SIZE.max} value={n} onChange={(e) => set(Math.min(MAP_SIZE.max, Math.max(1, Math.round(Number(e.target.value)) || 1)))} />
      <span className="text-xs text-muted-foreground">
        {(n * cellSize).toFixed(n * cellSize < 100 ? 1 : 0)} m · {((n * cellSize) / turLength).toFixed(1)} Тур
      </span>
    </label>
  );
  return (
    <div className="absolute right-2 top-2 z-10 grid w-72 gap-2 rounded-md border bg-background/95 p-3 text-sm shadow-lg" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between">
        <span className="font-medium">Map size</span>
        <span className="text-xs text-muted-foreground">now {width}×{height}</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {side('Width', value.w, (w) => onChange({ ...value, w }))}
        {side('Height', value.h, (h) => onChange({ ...value, h }))}
      </div>
      <div className="flex items-center gap-3">
        <div className="grid shrink-0 grid-cols-3 gap-0.5" title="Anchor: the content sticks to this side; cells are added / cut on the others">
          {ARROWS.map((a, i) => {
            const anchor = { x: (i % 3) as Anchor['x'], y: Math.floor(i / 3) as Anchor['y'] };
            const on = anchor.x === value.anchor.x && anchor.y === value.anchor.y;
            return (
              <button
                key={i}
                type="button"
                aria-label={`anchor ${i}`}
                className={cn('size-7 rounded border text-xs', on ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
                onClick={() => onChange({ ...value, anchor })}
              >
                {on ? '■' : a}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-muted-foreground">Anchor: the content stays on this side, cells are added or cut on the others.</span>
      </div>
      {lost > 0 && loss && (
        <div className="rounded border border-destructive/50 p-1.5 text-xs text-destructive">
          Cuts away (red on the map): {[loss.cells.length && `${loss.cells.length} cells`, loss.ramps.length && `${loss.ramps.length} ramps`, loss.objects.length && `${loss.objects.length} objects`, loss.points && `${loss.points} targets`].filter(Boolean).join(', ')}
        </div>
      )}
      {(value.w < MAP_SIZE.min || value.h < MAP_SIZE.min) && <div className="text-xs text-destructive">At least {MAP_SIZE.min} cells per side (at most {MAP_SIZE.max})</div>}
      {weight.heavy.length > 0 && (
        <div className="rounded border border-amber-500/50 p-1.5 text-xs text-amber-600 dark:text-amber-400">
          Heavy map: {weight.heavy.join('; ')}
        </div>
      )}
      <div className="flex justify-end gap-1">
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant={lost ? 'destructive' : 'default'} disabled={(value.w === width && value.h === height) || value.w < MAP_SIZE.min || value.h < MAP_SIZE.min} onClick={onApply}>
          {lost ? 'Cut and resize' : 'Resize'}
        </Button>
      </div>
    </div>
  );
}
