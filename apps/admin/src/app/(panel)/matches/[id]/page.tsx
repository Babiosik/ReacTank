import { formatKd, formatScore, MAPS } from '@tanks/shared';
import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/PageHeader';
import { Kpi, pct, PlayerLink, TEAMS, TEAM_TEXT, Turret, minutes } from '@/components/stats/parts';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getDb } from '@/db/client';
import type { MatchPlayerRow } from '@/db/schema';
import { clock, dateTime, num } from '@/lib/format';
import { getMatch, teamRows } from '@/lib/matches';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Match' };
export const dynamic = 'force-dynamic';

function TeamTable({ team, players, won }: { team: number; players: MatchPlayerRow[]; won: boolean }) {
  const rows = teamRows(players, team);
  return (
    <Card>
      <CardHeader>
        <CardTitle className={cn('flex items-center gap-2', TEAM_TEXT[team])}>
          {TEAMS[team]}
          {won && <Badge variant="success">winner</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Player</TableHead>
              <TableHead>Loadout</TableHead>
              <TableHead className="text-right">Score</TableHead>
              <TableHead className="text-right">K/D</TableHead>
              <TableHead className="text-right">Damage</TableHead>
              <TableHead className="text-right">Healing</TableHead>
              <TableHead className="text-right">Accuracy</TableHead>
              <TableHead className="text-right">Played</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((p) => (
              <TableRow key={p.id} className={cn(p.bot && 'text-muted-foreground')}>
                <TableCell>
                  <PlayerLink accountId={p.accountId} name={p.name} bot={p.bot} />
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    {p.loadouts.map((l, i) => (
                      <span key={i} className="text-xs" title={`${minutes(l.ms)} · ${l.kills}/${l.deaths} · ${l.damage} dmg`}>
                        <Turret id={l.weaponId} /> <span className="text-muted-foreground">{l.hullId}</span>
                        {p.loadouts.length > 1 && <span className="ml-1 text-muted-foreground">{minutes(l.ms)}</span>}
                      </span>
                    ))}
                  </div>
                </TableCell>
                <TableCell className="text-right font-semibold tabular-nums">{formatScore(p.score)}</TableCell>
                <TableCell className="text-right tabular-nums whitespace-nowrap">{formatKd(p.kills, p.deaths)}</TableCell>
                <TableCell className="text-right tabular-nums">{num(p.damage, 0)}</TableCell>
                <TableCell className="text-right tabular-nums">{p.healing ? num(p.healing, 0) : '—'}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {p.shots ? (
                    <>
                      {pct(p.hits / p.shots)} <span className="text-xs text-muted-foreground">{p.hits}/{p.shots}</span>
                    </>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{clock(p.playedMs)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export default async function MatchPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const data = Number.isInteger(id) ? await getMatch(await getDb(), id) : null;
  if (!data) notFound();
  const { match: m, players } = data;
  const s = m.settings;

  return (
    <>
      <Link href="/matches" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Matches
      </Link>
      <PageHeader
        title={`${m.battleName} · ${MAPS[m.mapId]?.name ?? m.mapId}`}
        description={`Ended ${dateTime(m.endedAt)} · room ${m.roomId} · ${s.botsPerTeam} per team · bots ${s.botDifficulty}`}
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Score"
          value={
            <>
              <span className={TEAM_TEXT[0]}>{m.score0}</span> : <span className={TEAM_TEXT[1]}>{m.score1}</span>
            </>
          }
          hint={m.winner < 0 ? 'draw' : `${TEAMS[m.winner]} won`}
        />
        <Kpi label="Duration" value={clock(m.durationMs)} hint={[s.killLimit ? `${s.killLimit} kills` : null, s.timeLimitMs ? `${s.timeLimitMs / 60000} min` : null].filter(Boolean).join(' · ')} />
        <Kpi
          label="Balance"
          value={m.balanceVersion === 0 ? 'built-in' : `v${m.balanceVersion}`}
          hint={<span className="font-mono">config #{m.configHash}</span>}
        />
        <Kpi label="Seed" value={<span className="font-mono text-xl">{m.seed}</span>} hint="kept as data (map spawns, bot RNG)" />
      </div>

      <div className="grid gap-4 2xl:grid-cols-2">
        <TeamTable team={0} players={players} won={m.winner === 0} />
        <TeamTable team={1} players={players} won={m.winner === 1} />
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Score: points for kills, damage and healing (weights from the balance version); rounds recorded before scoring show “—”.
        Accuracy: shots that damaged or healed a tank; cone / beam turrets count one shot per firing tick.
      </p>
    </>
  );
}
