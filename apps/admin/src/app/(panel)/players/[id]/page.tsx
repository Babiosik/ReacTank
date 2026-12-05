import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/PageHeader';
import { PlayerProfile } from '@/components/stats/PlayerProfile';
import { getDb } from '@/db/client';
import { getUser, toPublic } from '@/lib/users';

export const metadata: Metadata = { title: 'Player' };
export const dynamic = 'force-dynamic';

export default async function PlayerPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const db = await getDb();
  const u = Number.isInteger(id) ? await getUser(db, id) : null;
  if (!u) notFound();
  return (
    <>
      <PageHeader title={u.name} description="Player profile: totals, favourite loadouts and recent matches." />
      <PlayerProfile db={db} user={toPublic(u)} />
    </>
  );
}
