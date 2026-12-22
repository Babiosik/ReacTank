'use client';

import { PATTERN_TILE, patternAt, type GameConfig, type PaintConfig } from '@tanks/shared';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PAINT_GROUPS } from '@/lib/fields';
import { FieldGrid } from './FieldGrid';
import type { Editor } from './useEditor';

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** One pattern tile in the paint's colors (the same mask the game's atlas uses). */
function PatternSwatch({ paint, size }: { paint: PaintConfig; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(size, size);
    const cols = [paint.primary, paint.secondary, paint.accent];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const c = cols[patternAt(paint.pattern, (x / size) * PATTERN_TILE, (y / size) * PATTERN_TILE)]!;
        const o = (y * size + x) * 4;
        img.data[o] = (c >> 16) & 255;
        img.data[o + 1] = (c >> 8) & 255;
        img.data[o + 2] = c & 255;
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [paint, size]);
  return <canvas ref={ref} width={size} height={size} className="rounded border" style={{ width: size, height: size }} />;
}

export function PaintsPanel({ ed, active }: { ed: Editor; active: GameConfig }) {
  const ids = Object.keys(ed.config.paints);
  const [sel, setSel] = useState(ids[0]!);
  const p = ed.config.paints[sel]!;
  const changed = (id: string) => ed.changes.filter((c) => c.path.startsWith(`paints.${id}.`)).length;
  const invalid = (id: string) => [...ed.errors.keys()].some((k) => k.startsWith(`paints.${id}.`));
  return (
    <div className="grid gap-4">
      <Card className="py-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Paint</TableHead>
              <TableHead>Colors</TableHead>
              <TableHead>Pattern</TableHead>
              <TableHead className="text-right">Rank</TableHead>
              <TableHead className="pr-5 text-right">Price</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ids.map((id) => {
              const x = ed.config.paints[id]!;
              return (
                <TableRow key={id} data-state={id === sel ? 'selected' : undefined} className="cursor-pointer" onClick={() => setSel(id)}>
                  <TableCell className="pl-5 font-medium">
                    {x.name} <span className="text-xs text-muted-foreground">{id}</span>
                    <span className="ml-2 inline-flex gap-1 align-middle">
                      {changed(id) > 0 && <Badge variant="default">{changed(id)} changed</Badge>}
                      {invalid(id) && <Badge variant="destructive">invalid</Badge>}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="inline-flex gap-1 align-middle">
                      {[x.primary, x.secondary, x.accent].map((c, i) => (
                        <span key={i} className="inline-block size-3 rounded-sm border" style={{ background: hex(c) }} />
                      ))}
                    </span>
                  </TableCell>
                  <TableCell>{x.pattern}</TableCell>
                  <TableCell className="text-right tabular-nums">{x.rankRequired}</TableCell>
                  <TableCell className="pr-5 text-right tabular-nums">{x.price}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{p.name}</CardTitle>
          <CardDescription>
            {sel} · cosmetics only: a paint never changes stats. Ids are fixed; colors, pattern, rank and price can change (hot reload).
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-[1fr_auto]">
          <FieldGrid groups={PAINT_GROUPS} value={p} baseline={active.paints[sel]} pathPrefix={`paints.${sel}`} errorAt={ed.errorAt} onChange={(k, v) => ed.setPaint(sel, k, v)} />
          <div className="grid content-start justify-items-center gap-2">
            <PatternSwatch paint={p} size={128} />
            <span className="text-xs text-muted-foreground">One pattern tile (medium+)</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
