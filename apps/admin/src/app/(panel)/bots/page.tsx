import type { Metadata } from 'next';
import { Workspace } from '@/components/balance/Workspace';
import { PageHeader } from '@/components/PageHeader';
import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { activeMapsForServer } from '@/lib/maps';
import { loadWorkspace } from '@/lib/workspace-data';

export const metadata: Metadata = { title: 'Bots' };
export const dynamic = 'force-dynamic';

export default async function BotsPage() {
  const data = await loadWorkspace(); // requireAdmin inside
  const { maps } = await activeMapsForServer(await getDb());
  return (
    <>
      <PageHeader
        title="Bots"
        description="How well bots play by their rank (stage 15a): parameters, feature unlocks, the sawtooth, the difficulty benchmark. Shares the balance draft: edits here and on the Balance page publish together."
      />
      <Workspace sections={['bots']} {...data} bots={{ maps: maps.map((m) => m.map), gameUrl: env.gameUrl }} />
    </>
  );
}
