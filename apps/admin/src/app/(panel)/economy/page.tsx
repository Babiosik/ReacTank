import type { Metadata } from 'next';
import { Workspace } from '@/components/balance/Workspace';
import { PageHeader } from '@/components/PageHeader';
import { requireAdmin } from '@/lib/authz';
import { loadWorkspace } from '@/lib/workspace-data';

export const metadata: Metadata = { title: 'Economy' };
export const dynamic = 'force-dynamic';

export default async function EconomyPage() {
  await requireAdmin();
  const data = await loadWorkspace();
  return (
    <>
      <PageHeader
        title="Economy"
        description="Simulated progression (ranks, crystals, price of what is open) under the balance draft vs the active version. Shares the draft with the Balance page."
      />
      <Workspace sections={['simulator', 'economy']} {...data} />
    </>
  );
}
