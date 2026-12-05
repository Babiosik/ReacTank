import { formatKd, formatScore, MAPS, summarize, summarizeBy } from '@tanks/shared';
import Link from 'next/link';
import { GroupTable, SummaryKpis, TEAM_TEXT, Turret } from '@/components/stats/parts';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { Db } from '@/db/client';
import { dateTime } from '@/lib/format';
import { listMatches, loadRows } from '@/lib/matches';
import type { PublicUser } from '@/lib/users';
import { cn } from '@/lib/utils';

/** A player's page: totals, favourite turrets / hulls, garage, recent matches. */
export async function PlayerProfile({ db, user }: { db: Db; user: PublicUser }) {
  const [rows, recent] = await Promise.all([loadRows(db, { accountIds: [user.id] }), listMatches(db, { accountId: user.id, limit: 15 })]);
  const s = summarize(rows);
  const turrets = summarizeBy(rows, 'weaponId');
  const fav = turrets[0];
  const mine = new Map(rows.map((r) => [r.matchId, r]));

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Badge variant={user.role === 'admin' ? 'default' : 'secondary'}>{user.role}</Badge>
        <span>login {user.login}</span>
        {user.garage && (
          <span className="flex items-center gap-1">
            · garage <Turret id={user.garage.weaponId} /> on {user.garage.hullId}
          </span>
        )}
        {fav && (
          <span className="flex items-center gap-1">
            · favourite <Turret id={fav.id} />
          </span>
        )}
      </div>
      <SummaryKpis s={s} />
      <div className="grid gap-4 2xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Turrets</CardTitle>
            <CardDescription>Counters split by the time each turret was driven (garage changes mid-match included).</CardDescription>
          </CardHeader>
          <CardContent>
            <GroupTable rows={turrets} kind="Turret" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Hulls</CardTitle>
          </CardHeader>
          <CardContent>
            <GroupTable rows={summarizeBy(rows, 'hullId')} kind="Hull" />
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Recent matches</CardTitle>
          <CardDescription>
            <Link href={`/matches?player=${user.id}`} className="hover:underline">
              All {recent.total} matches →
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ended</TableHead>
                <TableHead>Map</TableHead>
                <TableHead>Result</TableHead>
                <TableHead>Turret</TableHead>
                <TableHead className="text-right">Score</TableHead>
                <TableHead className="text-right">K/D</TableHead>
                <TableHead className="text-right">Damage</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.items.map((m) => {
                const r = mine.get(m.id);
                const seg = r?.segments.reduce((best, x) => (x.ms > best.ms ? x : best), r.segments[0]!);
                return (
                  <TableRow key={m.id}>
                    <TableCell>
                      <Link href={`/matches/${m.id}`} className="font-medium hover:underline">
                        {dateTime(m.endedAt)}
                      </Link>
                    </TableCell>
                    <TableCell>{MAPS[m.mapId]?.name ?? m.mapId}</TableCell>
                    <TableCell>
                      {r?.won === true && <Badge variant="success">win</Badge>}
                      {r?.won === false && <Badge variant="destructive">loss</Badge>}
                      {r?.won === null && <Badge variant="secondary">draw</Badge>}
                      <span className={cn('ml-2 text-xs', r && TEAM_TEXT[r.team])}>
                        {m.score0}:{m.score1}
                      </span>
                    </TableCell>
                    <TableCell>{seg ? <Turret id={seg.weaponId} /> : '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatScore(r?.score)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatKd(r?.kills ?? 0, r?.deaths ?? 0)}</TableCell>
                    <TableCell className="text-right tabular-nums">{r?.damage ?? 0}</TableCell>
                  </TableRow>
                );
              })}
              {!recent.items.length && (
                <TableRow>
                  <TableCell colSpan={7} className="py-6 text-center text-muted-foreground">
                    No matches yet. Sign in from the game lobby so battles count for this account.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
