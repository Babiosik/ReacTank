import { MAPS, type BattleStatus } from '@tanks/shared';
import { Activity, Cpu, PackageOpen, Swords } from 'lucide-react';
import type { ReactNode } from 'react';
import { AutoRefresh } from '@/components/AutoRefresh';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getDb } from '@/db/client';
import { clock, duration, num } from '@/lib/format';
import { fetchServerStatus } from '@/lib/game-server';
import { getActive } from '@/lib/versions';

export const dynamic = 'force-dynamic';

function Stat({ icon, label, value, hint }: { icon: ReactNode; label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <Card className="gap-2">
      <CardHeader>
        <CardDescription className="flex items-center gap-2">
          {icon}
          {label}
        </CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {hint && <CardContent className="text-xs text-muted-foreground">{hint}</CardContent>}
    </Card>
  );
}

function limits(b: BattleStatus): string {
  const s = b.settings;
  return [s.killLimit ? `${s.killLimit} kills` : null, s.timeLimitMs ? `${s.timeLimitMs / 60000} min` : null].filter(Boolean).join(' · ');
}

export default async function OverviewPage() {
  const [status, active] = await Promise.all([fetchServerStatus(), getDb().then(getActive)]);
  const battles = status.ok ? status.value.battles : [];
  const worstTick = battles.reduce((m, b) => Math.max(m, b.tickMsAvg), 0);
  const worstTickMax = battles.reduce((m, b) => Math.max(m, b.tickMsMax), 0);
  const biggestSnap = battles.reduce((m, b) => Math.max(m, b.snapshotBytes), 0);
  const serverVersion = status.ok ? status.value.configVersion : null;

  return (
    <>
      <AutoRefresh ms={3000} />
      <PageHeader title="Overview" description="Live state of the game server, refreshed every 3 seconds." />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          icon={<Activity className="size-4" />}
          label="Game server"
          value={status.ok ? <Badge variant="success">online</Badge> : <Badge variant="destructive">offline</Badge>}
          hint={status.ok ? `protocol v${status.value.protocol} · up ${duration(status.value.uptimeS)}` : status.error}
        />
        <Stat
          icon={<PackageOpen className="size-4" />}
          label="Balance version"
          value={serverVersion === null ? `v${active.id}` : `v${serverVersion}`}
          hint={
            serverVersion === null ? (
              'active in the admin DB; the server is offline'
            ) : serverVersion === active.id ? (
              'server runs the active version'
            ) : (
              <span className="text-warning">admin has v{active.id} active — the server will pick it up on publish or restart</span>
            )
          }
        />
        <Stat
          icon={<Cpu className="size-4" />}
          label="Tick cost"
          value={battles.length ? `${num(worstTick, 2)} ms` : '—'}
          hint={battles.length ? `worst battle average · peak ${num(worstTickMax, 2)} ms · budget 33.3 ms` : 'no battles running'}
        />
        <Stat
          icon={<Swords className="size-4" />}
          label="Snapshot size"
          value={biggestSnap ? `${biggestSnap} B` : '—'}
          hint={biggestSnap ? `largest battle · ${num((biggestSnap * 15) / 1024, 1)} KiB/s per player at 15 Hz` : 'no snapshots sent yet'}
        />
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Active battles</CardTitle>
          <CardDescription>{battles.length ? `${battles.length} running` : 'Nothing is running right now.'}</CardDescription>
        </CardHeader>
        {battles.length > 0 && (
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Battle</TableHead>
                  <TableHead>Map · mode</TableHead>
                  <TableHead>Limits</TableHead>
                  <TableHead>Bots</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                  <TableHead className="text-right">Time left</TableHead>
                  <TableHead>Players</TableHead>
                  <TableHead className="text-right">Tick · snapshot</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {battles.map((b) => (
                  <TableRow key={b.roomId}>
                    <TableCell>
                      <div className="font-medium">{b.settings.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {b.roomId} · balance v{b.configVersion}
                      </div>
                    </TableCell>
                    <TableCell>
                      {MAPS[b.settings.mapId]?.name ?? b.settings.mapId} · {b.settings.mode.toUpperCase()}
                    </TableCell>
                    <TableCell>{limits(b)}</TableCell>
                    <TableCell>
                      bots ~rank {b.settings.creatorRank ?? 1}{b.settings.botSkillRank ? ` (skill ${b.settings.botSkillRank})` : ''} · {b.bots}/{b.bots + b.players.length}
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {b.score[0]} : {b.score[1]}
                      {b.phase === 1 && (
                        <Badge variant="secondary" className="ml-2">
                          results
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{clock(b.timeLeftMs)}</TableCell>
                    <TableCell className="whitespace-normal">
                      {b.players.length === 0 && <span className="text-muted-foreground">bots only</span>}
                      <div className="flex flex-wrap gap-1">
                        {b.players.map((p) => (
                          <Badge key={`${p.name}-${p.team}`} variant={p.connected ? 'outline' : 'warning'} title={`${p.hullId} + ${p.weaponId}`}>
                            <span className={p.team === 0 ? 'text-sky-400' : 'text-rose-400'}>●</span>
                            {p.name} {p.kills}/{p.deaths}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                      {num(b.tickMsAvg, 2)} ms · {b.snapshotBytes} B
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        )}
      </Card>
    </>
  );
}
