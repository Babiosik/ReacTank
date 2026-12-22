import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MapEditor } from '@/components/maps/MapEditor';
import { getDb } from '@/db/client';
import { requireAdmin } from '@/lib/authz';
import { env } from '@/lib/env';
import { getMapDraft, getMapForEdit, listMapVersions } from '@/lib/maps';
import { getActive } from '@/lib/versions';

export const metadata: Metadata = { title: 'Map editor' };
export const dynamic = 'force-dynamic';

export default async function MapEditorPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const db = await getDb();
  const row = await getMapForEdit(db, id);
  if (!row) notFound();
  const [draft, versions, active] = await Promise.all([getMapDraft(db, id), listMapVersions(db, id), getActive(db)]);
  return (
    <>
      <div className="mb-2 flex items-baseline gap-3">
        <Link href="/maps" className="text-sm text-muted-foreground hover:underline">
          ← Maps
        </Link>
        <h1 className="text-xl font-semibold">{row.json.name}</h1>
        <span className="font-mono text-xs text-muted-foreground">{id}</span>
      </div>
      <MapEditor
        key={row.id}
        initial={row.json}
        hulls={active.json.hulls}
        gameUrl={env.gameUrl}
        dropClearance={active.json.drops.clearance}
        hasDraft={!!draft}
        versions={versions.map((v) => ({ id: v.id, comment: v.comment, publishedAt: v.publishedAt?.toISOString() ?? null, isActive: v.isActive }))}
      />
    </>
  );
}
