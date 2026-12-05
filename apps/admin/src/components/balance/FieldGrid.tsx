'use client';

import type { FieldDef, FieldGroup } from '@/lib/fields';
import { FieldInput } from './FieldInput';

/** Field groups of one entry (turret / hull) as a responsive form grid. */
export function FieldGrid<T extends object>({
  groups,
  value,
  baseline,
  pathPrefix,
  errorAt,
  onChange,
}: {
  groups: FieldGroup<T>[];
  value: T;
  baseline: T | undefined;
  pathPrefix: string;
  errorAt: (path: string) => string | undefined;
  onChange: (key: keyof T, v: unknown) => void;
}) {
  return (
    <div className="grid gap-6">
      {groups
        .filter((g) => !g.when || g.when(value))
        .map((g) => (
          <section key={g.title}>
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase">{g.title}</h3>
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-3 xl:grid-cols-4">
              {g.fields.map((f: FieldDef<T>) => (
                <FieldInput
                  key={f.key}
                  def={f}
                  value={value[f.key]}
                  baseline={baseline?.[f.key]}
                  error={errorAt(`${pathPrefix}.${f.key}`)}
                  onChange={(v) => onChange(f.key, v)}
                />
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}
