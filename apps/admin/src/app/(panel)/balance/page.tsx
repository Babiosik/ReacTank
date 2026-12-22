import type { Metadata } from 'next';
import { Workspace } from '@/components/balance/Workspace';
import { PageHeader } from '@/components/PageHeader';
import { loadWorkspace } from '@/lib/workspace-data';

export const metadata: Metadata = { title: 'Balance' };
export const dynamic = 'force-dynamic';

export default async function BalancePage() {
  const data = await loadWorkspace();
  return (
    <>
      <PageHeader title="Balance" description="Turrets, hulls and rules. Edit, check the analytics, publish: battles pick it up mid-match." />
      <Workspace sections={['turrets', 'hulls', 'paints', 'rules', 'economy', 'analytics']} {...data} />
    </>
  );
}
