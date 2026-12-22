import { dayKey, itemInfo, playerPace, rankProgress, type GameConfig } from '@tanks/shared';
import Link from 'next/link';
import { RankBadge } from '@/components/balance/EconomyPanel';
import { EconomyActions } from '@/components/stats/EconomyActions';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { Db } from '@/db/client';
import { earnedSample, lastWinBonus, listMods, listOwned, listTransactions } from '@/lib/economy';
import { dateTime, num } from '@/lib/format';
import type { PublicUser } from '@/lib/users';
import { cn } from '@/lib/utils';

const REASON: Record<string, string> = { round: 'Round', rank: 'Rank reward', buy: 'Purchase', upgrade: 'Modification', grant: 'Admin', reset: 'Reset', box: 'Supply drop' };

function hrs(h: number | null): string {
  if (h === null) return '—';
  if (h === 0) return 'reached';
  return h < 10 ? `${num(h, 1)} h` : `${num(h, 0)} h`;
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/** Progression of an account: rank, crystals, purchases, the transaction journal (+ admin tools). */
export async function ProgressCard({ db, user, config, admin }: { db: Db; user: PublicUser; config: GameConfig; admin: boolean }) {
  const [owned, mods, log, bonusAt, earned] = await Promise.all([
    listOwned(db, user.id),
    listMods(db, user.id),
    listTransactions(db, user.id, 30),
    lastWinBonus(db, user.id),
    earnedSample(db, user.id),
  ]);
  const pace = playerPace(config.progression, user.xp, earned);
  const top = config.progression.ranks.at(-1)!;
  const tz = config.progression.dayTimeZone;
  const p = rankProgress(config.progression, user.xp);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <RankBadge icon={p.def} size={24} /> {p.def.name}
          <span className="text-sm font-normal text-muted-foreground">
            rank {p.rank} of {config.progression.ranks.length}
          </span>
        </CardTitle>
        <CardDescription>
          {user.xp} XP{p.next ? ` · ${p.next.xp - user.xp} XP to ${p.next.name}` : ' · top rank'} · {user.crystals} crystals
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="h-2 w-full max-w-md bg-muted">
          <div className="h-full origin-left bg-primary" style={{ transform: `scaleX(${p.fraction})` }} />
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">Pace: </span>
          {pace.xpPerHour === null
            ? `not enough play yet (${num(pace.hoursPlayed * 60, 0)} min in battle)`
            : `${num(pace.xpPerHour, 0)} XP and ${num(pace.crystalsPerHour ?? 0, 0)} crystals per hour of play (${hrs(pace.hoursPlayed)} in battle since the last reset)`}
          {pace.xpPerHour !== null && (
            <>
              <span className="text-muted-foreground"> · forecast at this pace: </span>
              {p.next ? `${p.next.name} in ${hrs(pace.hoursToNext)}, ` : ''}
              {top.name} {pace.hoursToTop === 0 ? 'reached' : `in ${hrs(pace.hoursToTop)}`}
            </>
          )}
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">Bought: </span>
          {owned.length ? owned.map((o) => `${itemInfo(config, o.kind, o.itemId)?.name ?? o.itemId} (${o.price})`).join(', ') : 'nothing yet (starter kit only)'}
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">Modifications: </span>
          {mods.length ? mods.map((m) => `${itemInfo(config, m.kind, m.itemId)?.name ?? m.itemId} M${m.level}`).join(', ') : 'none (all M0)'}
        </div>
        <div className="text-sm">
          <span className="text-muted-foreground">Last first-win bonus: </span>
          {bonusAt ? `${dateTime(bonusAt)} (day ${dayKey(bonusAt.getTime(), tz)}, ${tz})` : 'never'}
        </div>
        {admin && <EconomyActions id={user.id} name={user.name} />}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>What</TableHead>
              <TableHead className="text-right">XP</TableHead>
              <TableHead className="text-right">Crystals</TableHead>
              <TableHead className="text-right">After</TableHead>
              <TableHead>Note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {log.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-muted-foreground">
                  No transactions yet.
                </TableCell>
              </TableRow>
            )}
            {log.map((t) => (
              <TableRow key={t.id}>
                <TableCell className="whitespace-nowrap">{dateTime(t.createdAt)}</TableCell>
                <TableCell>{REASON[t.reason] ?? t.reason}</TableCell>
                <TableCell className="text-right tabular-nums">{t.xp ? signed(t.xp) : ''}</TableCell>
                <TableCell className={cn('text-right tabular-nums', t.crystals < 0 && 'text-destructive')}>{t.crystals ? signed(t.crystals) : ''}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">
                  {t.xpAfter} XP · {t.crystalsAfter}
                </TableCell>
                <TableCell className="max-w-72 truncate text-xs text-muted-foreground" title={t.ref}>
                  {(t.reason === 'round' || t.reason === 'box') && t.matchId ? <Link href={`/matches/${t.matchId}`}>{t.ref}</Link> : t.ref}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
