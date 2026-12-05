import type { GameEvent, World } from '../sim/types';

/** Rows shown at once; a newer kill pushes the oldest out. */
export const KILL_FEED_SIZE = 5;
/** A row disappears this long after the kill… */
export const KILL_FEED_MS = 6000;
/** …fading out over the last part of it. */
export const KILL_FEED_FADE_MS = 700;
/** Weapon label of a kill without a killer (self-destruct, fall). */
export const SELF_KILL_LABEL = '💥';

export const FeedState = { Empty: 0, Shown: 1, Fading: 2 } as const;
export type FeedState = (typeof FeedState)[keyof typeof FeedState];

/** One pooled row; `killer` is '' for a kill without a killer. */
export interface KillFeedEntry {
  state: FeedState;
  at: number;
  killer: string;
  killerAlly: boolean;
  victim: string;
  victimAlly: boolean;
  /** Short turret name from the config (or SELF_KILL_LABEL). */
  weapon: string;
  /** The viewer killed or died: highlighted row. */
  mine: boolean;
}

function emptyEntry(): KillFeedEntry {
  return { state: FeedState.Empty, at: 0, killer: '', killerAlly: false, victim: '', victimAlly: false, weapon: '', mine: false };
}

/**
 * Kill feed model: a fixed pool of rows, newest first. No allocation per
 * kill or per frame; `version` bumps on every visible change so the DOM view
 * rewrites only then. Times are whatever clock the caller passes (ms).
 */
export class KillFeed {
  /** Newest first; Empty rows are at the end. */
  readonly entries: KillFeedEntry[] = [];
  version = 0;

  constructor(readonly size = KILL_FEED_SIZE) {
    for (let i = 0; i < size; i++) this.entries.push(emptyEntry());
  }

  /** Adds a row on top (the oldest row is recycled). */
  push(now: number, killer: string, killerAlly: boolean, victim: string, victimAlly: boolean, weapon: string, mine: boolean): void {
    const e = this.entries.pop()!;
    this.entries.unshift(e);
    e.state = FeedState.Shown;
    e.at = now;
    e.killer = killer;
    e.killerAlly = killerAlly;
    e.victim = victim;
    e.victimAlly = victimAlly;
    e.weapon = weapon;
    e.mine = mine;
    this.version++;
  }

  /** Ages the rows: Shown → Fading → Empty. Returns true when something changed. */
  update(now: number): boolean {
    let changed = false;
    for (const e of this.entries) {
      if (e.state === FeedState.Empty) continue;
      const age = now - e.at;
      const next = age >= KILL_FEED_MS ? FeedState.Empty : age >= KILL_FEED_MS - KILL_FEED_FADE_MS ? FeedState.Fading : FeedState.Shown;
      if (next !== e.state) {
        e.state = next;
        changed = true;
      }
    }
    if (changed) this.version++;
    return changed;
  }

  clear(): void {
    for (const e of this.entries) e.state = FeedState.Empty;
    this.version++;
  }

  /** Visible rows (Shown or Fading). */
  get count(): number {
    let n = 0;
    for (const e of this.entries) if (e.state !== FeedState.Empty) n++;
    return n;
  }
}

/**
 * Adds a Kill event to the feed. Names come from `nameOf` (scoreboard); the
 * turret is the killer's weapon name from the config (afterburn kills are
 * credited to the killer's turret). A kill without another tank as the
 * killer shows only the victim.
 */
export function pushKill(
  feed: KillFeed,
  world: Readonly<World>,
  e: Readonly<GameEvent>,
  nameOf: (tankId: number) => string,
  viewerId: number,
  viewerTeam: number,
  now: number,
): void {
  let victimTeam = -1;
  let killerTeam = -1;
  let killerWeapon = '';
  for (const t of world.tanks) {
    if (t.id === e.tankId) victimTeam = t.team;
    if (t.id === e.sourceId) {
      killerTeam = t.team;
      killerWeapon = t.weaponId;
    }
  }
  const self = e.sourceId < 0 || e.sourceId === e.tankId || killerTeam < 0;
  const weaponId = world.config.weapons[e.weaponId] ? e.weaponId : killerWeapon;
  const weapon = self ? SELF_KILL_LABEL : (world.config.weapons[weaponId]?.name ?? weaponId);
  feed.push(
    now,
    self ? '' : nameOf(e.sourceId),
    !self && killerTeam === viewerTeam,
    nameOf(e.tankId),
    victimTeam === viewerTeam,
    weapon,
    e.tankId === viewerId || (!self && e.sourceId === viewerId),
  );
}
