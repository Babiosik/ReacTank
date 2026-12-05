import type { MatchRecord } from '@tanks/shared';
import type { AdminLink } from './config';

const TIMEOUT_MS = 3000;

/** Account as the admin returns it to the game. */
export interface GameAccount {
  id: number;
  name: string;
  role: string;
  garage: { hullId: string; weaponId: string } | null;
}

export interface AdminReply {
  status: number;
  body: unknown;
}

/** One call to the admin panel's machine API (Bearer ADMIN_TOKEN). Never throws: unreachable = status 0. */
export async function callAdmin(link: AdminLink, path: string, method: 'POST' | 'PUT', body: unknown, fetchImpl: typeof fetch = fetch): Promise<AdminReply> {
  try {
    const res = await fetchImpl(new URL(path, link.url), {
      method,
      headers: { authorization: `Bearer ${link.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* empty / non-JSON body */
    }
    return { status: res.status, body: json };
  } catch (err) {
    return { status: 0, body: { error: `admin unreachable: ${err instanceof Error ? err.message : String(err)}` } };
  }
}

function accountOf(body: unknown): GameAccount | null {
  const u = (body as { user?: Partial<GameAccount> } | null)?.user;
  if (!u || typeof u.id !== 'number' || typeof u.name !== 'string') return null;
  return { id: u.id, name: u.name, role: String(u.role ?? 'player'), garage: u.garage ?? null };
}

/** Game token → account; null when the token is bad or the admin is unreachable (the player joins as a guest). */
export async function verifyToken(link: AdminLink | null, token: unknown, fetchImpl?: typeof fetch): Promise<GameAccount | null> {
  if (!link || typeof token !== 'string' || !token || token.length > 256) return null;
  const r = await callAdmin(link, '/api/game/verify', 'POST', { token }, fetchImpl);
  return r.status === 200 ? accountOf(r.body) : null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Posts finished rounds to the admin (`POST /api/matches`). The admin being
 * down never affects a battle: a failed post is retried after each delay,
 * then dropped with a log line. Idempotent on the admin side (record key),
 * so a retry after a lost reply is harmless.
 */
export class MatchReporter {
  /** Posts still in flight (tests await them). */
  readonly pending = new Set<Promise<boolean>>();

  constructor(
    private readonly link: AdminLink,
    private readonly delaysMs: readonly number[] = [1000, 5000, 15000],
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  report(record: MatchRecord): Promise<boolean> {
    const p = this.send(record).finally(() => this.pending.delete(p));
    this.pending.add(p);
    return p;
  }

  private async send(record: MatchRecord): Promise<boolean> {
    let last = '';
    for (let attempt = 0; attempt <= this.delaysMs.length; attempt++) {
      if (attempt > 0) await sleep(this.delaysMs[attempt - 1]!);
      const r = await callAdmin(this.link, '/api/matches', 'POST', record, this.fetchImpl);
      if (r.status === 200 || r.status === 201) return true;
      last = r.status ? `admin answered ${r.status} ${JSON.stringify(r.body).slice(0, 200)}` : String((r.body as { error?: string }).error);
      // A rejected record will be rejected again: don't retry 4xx (except 401 / 429, which can be transient).
      if (r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 429) break;
    }
    console.warn(`[matches] dropped ${record.key} after retries: ${last}`);
    return false;
  }
}
