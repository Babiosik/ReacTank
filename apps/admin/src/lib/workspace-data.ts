import 'server-only';
import type { WorkspaceProps } from '@/components/balance/Workspace';
import { getDb } from '@/db/client';
import { requireAdmin } from '@/lib/authz';
import { getActive, getDraft, listPublished } from './versions';

/** Everything the balance / bots editors need, loaded on the server (admin only, whatever the proxy did). */
export async function loadWorkspace(): Promise<Omit<WorkspaceProps, 'sections'>> {
  await requireAdmin();
  const db = await getDb();
  const [active, draft, published] = await Promise.all([getActive(db), getDraft(db), listPublished(db)]);
  return {
    active: { id: active.id, config: active.json },
    draft: draft?.json ?? null,
    history: published.map((v) => ({ id: v.id, comment: v.comment, publishedAt: v.publishedAt, isActive: v.isActive })),
  };
}
