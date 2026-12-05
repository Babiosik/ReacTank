import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/PageHeader';
import { Turret } from '@/components/stats/parts';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getDb } from '@/db/client';
import { requireAdmin } from '@/lib/authz';
import { listUsers } from '@/lib/users';
import { CreateAccountForm, ResetPassword } from './AccountForms';

export const metadata: Metadata = { title: 'Accounts' };
export const dynamic = 'force-dynamic';

export default async function AccountsPage() {
  await requireAdmin();
  const users = await listUsers(await getDb());
  return (
    <>
      <PageHeader title="Accounts" description="Who can sign in here and in the game lobby. Players see matches and stats; balance, bots and accounts are admin-only." />
      <Card className="mb-4">
        <CardHeader>
          <CardTitle>New account</CardTitle>
          <CardDescription>Give the login and password to the player; they sign in from the game lobby (Увійти) and here.</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateAccountForm />
        </CardContent>
      </Card>
      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Login</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Garage</TableHead>
              <TableHead className="text-right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((u) => (
              <TableRow key={u.id}>
                <TableCell>
                  <Link href={`/players/${u.id}`} className="font-medium hover:underline">
                    {u.name}
                  </Link>
                </TableCell>
                <TableCell className="font-mono text-sm">{u.login}</TableCell>
                <TableCell>
                  <Badge variant={u.role === 'admin' ? 'default' : 'secondary'}>{u.role}</Badge>
                </TableCell>
                <TableCell>
                  {u.garage ? (
                    <span className="flex items-center gap-2">
                      <Turret id={u.garage.weaponId} /> <span className="text-muted-foreground">{u.garage.hullId}</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <ResetPassword id={u.id} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
