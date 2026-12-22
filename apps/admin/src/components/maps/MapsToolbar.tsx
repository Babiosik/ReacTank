'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { createMapAction, importMapAction } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** «New map» (size, cell size; starts with outer walls) and «Import JSON». */
export function MapsToolbar() {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ id: '', name: '', width: 80, height: 80, cellSize: 1 });
  const [error, setError] = useState<string | null>(null);

  const done = (r: { ok: boolean; message: string; errors?: string[]; mapId?: string }) => {
    if (r.ok && r.mapId) router.push(`/maps/${r.mapId}`);
    else setError([r.message, ...(r.errors ?? [])].slice(0, 4).join(' · '));
  };

  return (
    <div className="grid justify-items-end gap-2">
      <div className="flex gap-2">
        <Button size="sm" onClick={() => setOpen((o) => !o)}>New map</Button>
        <Button size="sm" variant="outline" onClick={() => file.current?.click()}>Import JSON</Button>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={async (e) => {
            const fl = e.target.files?.[0];
            e.target.value = '';
            if (fl) done(await importMapAction(await fl.text()));
          }}
        />
      </div>
      {open && (
        <form
          className="flex flex-wrap items-end gap-2 rounded border p-2 text-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            done(await createMapAction(f));
          }}
        >
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Id (latin, a-z 0-9 -)</span>
            <Input className="w-32" required pattern="[a-z0-9][a-z0-9\-]{0,31}" value={f.id} onChange={(e) => setF({ ...f, id: e.target.value })} />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Name</span>
            <Input className="w-40" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Width × height, cells</span>
            <div className="flex gap-1">
              <Input className="w-20" type="number" min={8} max={256} value={f.width} onChange={(e) => setF({ ...f, width: Number(e.target.value) })} />
              <Input className="w-20" type="number" min={8} max={256} value={f.height} onChange={(e) => setF({ ...f, height: Number(e.target.value) })} />
            </div>
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Cell, m</span>
            <Input className="w-20" type="number" min={0.5} max={8} step={0.5} value={f.cellSize} onChange={(e) => setF({ ...f, cellSize: Number(e.target.value) })} />
          </label>
          <Button size="sm" type="submit">Create</Button>
        </form>
      )}
      {error && <div className="max-w-xl text-xs text-destructive">{error}</div>}
    </div>
  );
}
