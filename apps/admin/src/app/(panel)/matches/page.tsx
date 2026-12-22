import { MAPS } from '@tanks/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/PageHeader';
import { Select } from '@/components/stats/Select';
import { TEAMS, TEAM_TEXT } from '@/components/stats/parts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getDb } from '@/db/client';
import { clock, dateTime } from '@/lib/format';
import { listMatches, type MatchFilter, matchFacets } from '@/lib/matches';
import { listUsers } from '@/lib/users';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Matches' };
export const dynamic = 'force-dynamic';

const PAGE = 30;
const RESULTS = ['win', 'loss', 'draw', '0', '1'] as const;

type Search = { map?: string; player?: string; result?: string; version?: string; page?: string };

function filterOf(q: Search): MatchFilter {
  const accountId = Number(q.player);
  const version = q.version === undefined || q.version === '' ? NaN : Number(q.version);
  const page = Math.max(1, Number(q.page) || 1);
  return {
    mapId: q.map || undefined,
    accountId: Number.isInteger(accountId) && accountId > 0 ? accountId : undefined,
    result: (RESULTS as readonly string[]).includes(q.result ?? '') ? (q.result as MatchFilter['result']) : undefined,
    balanceVersion: Number.isInteger(version) ? version : undefined,
    limit: PAGE,
    offset: (page - 1) * PAGE,
  };
}

export default async function MatchesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const q = await searchParams;
  const f = filterOf(q);
  const db = await getDb();
  const [{ items, total }, facets, users] = await Promise.all([listMatches(db, f), matchFacets(db), listUsers(db)]);
  const page = Math.floor((f.offset ?? 0) / PAGE) + 1;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const link = (p: number) => `/matches?${new URLSearchParams({ ...q, page: String(p) } as Record<string, string>)}`;

  return (
    <>
      <PageHeader title="Matches" description="Every finished round played with at least one human, newest first." />

      <Card className="mb-4 py-4">
        <CardContent className="px-4">
          <form className="flex flex-wrap items-end gap-3" method="get">
            <label className="grid gap-1 text-xs text-muted-foreground">
              Map
              <Select name="map" defaultValue={q.map ?? ''}>
                <option value="">All maps</option>
                {facets.maps.map((m) => (
                  <option key={m} value={m}>
                    {MAPS[m]?.name ?? m}
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              Player
              <Select name="player" defaultValue={q.player ?? ''}>
                <option value="">Anyone</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.login})
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              Result
              <Select name="result" defaultValue={q.result ?? ''}>
                <option value="">Any</option>
                <option value="win">Player won</option>
                <option value="loss">Player lost</option>
                <option value="draw">Draw</option>
                <option value="0">Blue won</option>
                <option value="1">Red won</option>
              </Select>
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              Balance
              <Select name="version" defaultValue={q.version ?? ''}>
                <option value="">Any version</option>
                {facets.versions.map((v) => (
                  <option key={v} value={v}>
                    {v === 0 ? 'built-in' : `v${v}`}
                  </option>
                ))}
              </Select>
            </label>
            <Button type="submit" size="sm">
              Filter
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/matches">Reset</Link>
            </Button>
            <span className="ml-auto text-sm text-muted-foreground">{total} matches</span>
          </form>
          {(q.result === 'win' || q.result === 'loss') && !f.accountId && <p className="mt-2 text-xs text-warning">Pick a player for “won / lost”.</p>}
        </CardContent>
      </Card>

      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Ended</TableHead>
              <TableHead>Battle</TableHead>
              <TableHead>Map</TableHead>
              <TableHead className="text-center">Score</TableHead>
              <TableHead>Players</TableHead>
              <TableHead className="text-right">Duration</TableHead>
              <TableHead className="text-right">Balance</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  No matches yet. Finished rounds appear here once the game server posts them.
                </TableCell>
              </TableRow>
            )}
            {items.map((m) => (
              <TableRow key={m.id}>
                <TableCell className="whitespace-nowrap">
                  <Link href={`/matches/${m.id}`} className="font-medium hover:underline">
                    {dateTime(m.endedAt)}
                  </Link>
                </TableCell>
                <TableCell>
                  {m.battleName}
                  {m.botDifficulty && <span className="ml-2 text-xs text-muted-foreground">bots {m.botDifficulty}</span>}
                </TableCell>
                <TableCell>
                  {MAPS[m.mapId]?.name ?? m.mapId}
                  {m.mode !== 'tdm' && <Badge variant="outline" className="ml-2">{m.mode.toUpperCase()}</Badge>}
                </TableCell>
                <TableCell className="text-center font-semibold tabular-nums whitespace-nowrap">
                  <span className={cn(TEAM_TEXT[0], m.winner === 0 && 'underline')}>{m.score0}</span>
                  <span className="mx-1 text-muted-foreground">:</span>
                  <span className={cn(TEAM_TEXT[1], m.winner === 1 && 'underline')}>{m.score1}</span>
                  {m.winner < 0 && <Badge variant="secondary" className="ml-2">draw</Badge>}
                </TableCell>
                <TableCell>
                  {m.humans.map((h, i) => (
                    <span key={i} className={cn('mr-2', TEAM_TEXT[h.team])} title={TEAMS[h.team]}>
                      {h.name}
                    </span>
                  ))}
                </TableCell>
                <TableCell className="text-right tabular-nums">{clock(m.durationMs)}</TableCell>
                <TableCell className="text-right">
                  <Badge variant="outline">{m.balanceVersion === 0 ? 'built-in' : `v${m.balanceVersion}`}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-2 text-sm">
          {page > 1 && (
            <Button asChild variant="outline" size="sm">
              <Link href={link(page - 1)}>Newer</Link>
            </Button>
          )}
          <span className="text-muted-foreground">
            page {page} / {pages}
          </span>
          {page < pages && (
            <Button asChild variant="outline" size="sm">
              <Link href={link(page + 1)}>Older</Link>
            </Button>
          )}
        </div>
      )}
    </>
  );
}
