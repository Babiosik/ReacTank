import type { Metadata } from 'next';
import Link from 'next/link';
import { MapsToolbar } from '@/components/maps/MapsToolbar';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getDb } from '@/db/client';
import { requireAdmin } from '@/lib/authz';
import { listMapSummaries } from '@/lib/maps';

export const metadata: Metadata = { title: 'Maps' };
export const dynamic = 'force-dynamic';

export default async function MapsPage() {
  await requireAdmin();
  const maps = await listMapSummaries(await getDb());
  return (
    <>
      <PageHeader title="Maps" description="Draw maps, publish them: new battles list them in «Create battle»; running battles keep their version.">
        <MapsToolbar />
      </PageHeader>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Map</TableHead>
            <TableHead>Id</TableHead>
            <TableHead>Size</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {maps.map((m) => (
            <TableRow key={m.mapId}>
              <TableCell>
                <Link className="font-medium text-primary hover:underline" href={`/maps/${m.mapId}`}>
                  {m.name}
                </Link>
              </TableCell>
              <TableCell className="font-mono text-xs">{m.mapId}</TableCell>
              <TableCell>
                {m.width}×{m.height}
              </TableCell>
              <TableCell className="flex gap-1">
                {m.active !== null ? <Badge>v{m.active}</Badge> : <Badge variant="outline">archived / unpublished</Badge>}
                {!m.battle && <Badge variant="outline">practice</Badge>}
                {m.hasDraft && <Badge variant="secondary">draft</Badge>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
