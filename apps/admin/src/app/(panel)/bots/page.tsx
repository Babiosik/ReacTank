import type { Metadata } from 'next';
import { Workspace } from '@/components/balance/Workspace';
import { PageHeader } from '@/components/PageHeader';
import { loadWorkspace } from '@/lib/workspace-data';

export const metadata: Metadata = { title: 'Bots' };
export const dynamic = 'force-dynamic';

export default async function BotsPage() {
  const data = await loadWorkspace();
  return (
    <>
      <PageHeader
        title="Bots"
        description="Difficulty profiles. They share the balance draft: edits here and on the Balance page publish together."
      />
      <Workspace sections={['bots']} {...data} />
    </>
  );
}
