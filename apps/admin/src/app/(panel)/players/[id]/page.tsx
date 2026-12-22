import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/PageHeader';
import { PlayerProfile } from '@/components/stats/PlayerProfile';
import { ProgressCard } from '@/components/stats/ProgressCard';
import { getDb } from '@/db/client';
import { currentUser } from '@/lib/authz';
import { getUser, toPublic } from '@/lib/users';
import { getActive } from '@/lib/versions';

export const metadata: Metadata = { title: 'Player' };
export const dynamic = 'force-dynamic';

export default async function PlayerPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const db = await getDb();
  const u = Number.isInteger(id) ? await getUser(db, id) : null;
  if (!u) notFound();
  const [me, active] = await Promise.all([currentUser(), getActive(db)]);
  return (
    <>
      <PageHeader title={u.name} description="Player profile: rank and crystals, totals, favourite loadouts and recent matches." />
      <div className="grid gap-4">
        <ProgressCard db={db} user={toPublic(u)} config={active.json} admin={me?.role === 'admin'} />
        <PlayerProfile db={db} user={toPublic(u)} />
      </div>
    </>
  );
}
