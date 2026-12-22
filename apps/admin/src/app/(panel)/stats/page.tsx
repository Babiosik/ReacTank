import { createDefaultConfig, formatKd, headToHead, kdRatio, NO_VALUE, summarize, summarizeBy, summarizeDrops, weaponByVersion } from '@tanks/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/PageHeader';
import { Select } from '@/components/stats/Select';
import { GroupTable, Kpi, pct, SummaryKpis, turretColor } from '@/components/stats/parts';
import { VersionTrend } from '@/components/stats/VersionTrend';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getDb } from '@/db/client';
import { loadDropRows, loadRows } from '@/lib/matches';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { listUsers } from '@/lib/users';
import { num } from '@/lib/format';

export const metadata: Metadata = { title: 'Stats' };
export const dynamic = 'force-dynamic';

const COLORS = Object.fromEntries(Object.keys(createDefaultConfig().weapons).map((id) => [id, turretColor(id)]));

export default async function StatsPage({ searchParams }: { searchParams: Promise<{ a?: string; b?: string; who?: string }> }) {
  const q = await searchParams;
  const db = await getDb();
  const users = await listUsers(db);
  const pick = (v: string | undefined, fallback: number | undefined) => users.find((u) => u.id === Number(v))?.id ?? fallback;
  const a = pick(q.a, users.find((u) => u.role === 'admin')?.id ?? users[0]?.id);
  const b = pick(q.b, users.find((u) => u.id !== a)?.id);
  const ua = users.find((u) => u.id === a);
  const ub = users.find((u) => u.id === b);
  const who = q.who === 'all' ? 'all' : 'humans';

  const [pair, everyone, dropRows] = await Promise.all([
    a !== undefined && b !== undefined ? loadRows(db, { accountIds: [a, b] }) : Promise.resolve([]),
    loadRows(db, { bots: who === 'all', guests: true }),
    loadDropRows(db),
  ]);
  const drops = summarizeDrops(dropRows);
  const dropNames = createDefaultConfig().drops.types;
  const h = a !== undefined && b !== undefined ? headToHead(pair, a, b) : null;
  const rowsA = pair.filter((r) => r.accountId === a);
  const rowsB = pair.filter((r) => r.accountId === b);
  const humans = everyone.filter((r) => !r.bot);

  return (
    <>
      <PageHeader title="Stats" description="Head to head, favourite loadouts, and how each turret performed across balance versions." />

      <Card className="mb-4 py-4">
        <CardContent className="px-4">
          <form method="get" className="flex flex-wrap items-end gap-3">
            {(['a', 'b'] as const).map((k) => (
              <label key={k} className="grid gap-1 text-xs text-muted-foreground">
                {k === 'a' ? 'Player A' : 'Player B'}
                <Select name={k} defaultValue={String(k === 'a' ? (a ?? '') : (b ?? ''))}>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.login})
                    </option>
                  ))}
                </Select>
              </label>
            ))}
            <label className="grid gap-1 text-xs text-muted-foreground">
              Turret trend over
              <Select name="who" defaultValue={who}>
                <option value="humans">humans</option>
                <option value="all">humans + bots</option>
              </Select>
            </label>
            <Button type="submit" size="sm">
              Show
            </Button>
          </form>
        </CardContent>
      </Card>

      {h && ua && ub ? (
        <section className="mb-6 grid gap-4">
          <h2 className="text-lg font-semibold">
            {ua.name} vs {ub.name}
          </h2>
          <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-5">
            <Kpi label="Played together" value={h.together} hint="matches with both in the battle" />
            <Kpi
              label="Score / round"
              value={`${h.a.avgScore === null ? NO_VALUE : num(h.a.avgScore, 0)} : ${h.b.avgScore === null ? NO_VALUE : num(h.b.avgScore, 0)}`}
              hint={`in the shared matches · ${ua.name} : ${ub.name}`}
            />
            <Kpi
              label="K/D"
              value={`${num(kdRatio(h.a.kills, h.a.deaths), 1)} : ${num(kdRatio(h.b.kills, h.b.deaths), 1)}`}
              hint={`${formatKd(h.a.kills, h.a.deaths)} : ${formatKd(h.b.kills, h.b.deaths)}`}
            />
            <Kpi
              label="Against each other"
              value={`${h.versus.winsA} : ${h.versus.winsB}`}
              hint={`${h.versus.matches} matches · ${h.versus.draws} draws · ${ua.name} : ${ub.name}`}
            />
            <Kpi
              label="Same team"
              value={pct(h.sameTeam.matches ? h.sameTeam.wins / Math.max(1, h.sameTeam.wins + h.sameTeam.losses) : null)}
              hint={`${h.sameTeam.wins}W · ${h.sameTeam.losses}L · ${h.sameTeam.draws}D in ${h.sameTeam.matches}`}
            />
          </div>
          {[
            { u: ua, rows: rowsA },
            { u: ub, rows: rowsB },
          ].map(({ u, rows }) => (
            <Card key={u.id}>
              <CardHeader>
                <CardTitle>
                  <Link href={`/players/${u.id}`} className="hover:underline">
                    {u.name}
                  </Link>
                </CardTitle>
                <CardDescription>All matches of the account (not only the shared ones).</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4">
                <SummaryKpis s={summarize(rows)} />
                <div className="grid gap-4 2xl:grid-cols-2">
                  <GroupTable rows={summarizeBy(rows, 'weaponId')} kind="Turret" />
                  <GroupTable rows={summarizeBy(rows, 'hullId')} kind="Hull" />
                </div>
              </CardContent>
            </Card>
          ))}
        </section>
      ) : (
        <p className="mb-6 text-sm text-muted-foreground">Create a second account on the Accounts page to compare two players.</p>
      )}

      <section className="grid gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Turrets: damage, healing, accuracy</CardTitle>
            <CardDescription>Every human (accounts and guests), all versions. Time is the time a turret was driven.</CardDescription>
          </CardHeader>
          <CardContent>
            <GroupTable rows={summarizeBy(humans, 'weaponId')} kind="Turret" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Turret efficiency by balance version</CardTitle>
            <CardDescription>
              Did a rebalance help? Compare a turret before and after the version that changed it ({who === 'all' ? 'humans and bots' : 'humans only'}
              ; bots play every turret alike, so they make a steadier baseline).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <VersionTrend points={weaponByVersion(everyone)} colors={COLORS} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Supply drops</CardTitle>
            <CardDescription>
              Humans vs bots by drop type (crystals, treasure, buffs, medkit), and the drop crystals an account earns per hour of play: tune the frequency in Balance → Economy (goal ≈ 10 % of a player's crystals).
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Kpi label="Battle time with drops" value={`${num(drops.hours, 1)} h`} hint={`${drops.matches} rounds`} />
              <Kpi label="Crystals from drops" value={num(drops.crystals, 0)} hint="credited to accounts" />
              <Kpi label="Per account hour" value={drops.crystalsPerAccountHour === null ? NO_VALUE : num(drops.crystalsPerAccountHour, 1)} hint="drop crystals / hour played" />
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Drop</TableHead>
                  <TableHead className="text-right">Picked</TableHead>
                  <TableHead className="text-right">Per battle hour</TableHead>
                  <TableHead className="text-right">Humans</TableHead>
                  <TableHead className="text-right">Bots</TableHead>
                  <TableHead className="text-right">Humans %</TableHead>
                  <TableHead className="text-right">Expired</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {drops.byType.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell>{dropNames[t.id]?.name ?? t.id}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.picked}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.perHour === null ? NO_VALUE : num(t.perHour, 1)}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.humans}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.bots}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.humanShare === null ? NO_VALUE : pct(t.humanShare)}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.expired}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </section>
    </>
  );
}
