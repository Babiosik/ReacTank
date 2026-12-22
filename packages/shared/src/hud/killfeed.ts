import { streakCallout, unpackStreak } from '../mode/streaks';
import { FALL_WEAPON } from '../sim/combat';
import type { GameEvent, World } from '../sim/types';

/** Rows shown at once; a newer kill pushes the oldest out. */
export const KILL_FEED_SIZE = 5;
/** A row disappears this long after the kill… */
export const KILL_FEED_MS = 6000;
/** …fading out over the last part of it. */
export const KILL_FEED_FADE_MS = 700;
/** Weapon label of a kill without a killer (self-destruct, fall). */
export const SELF_KILL_LABEL = '💥';
/** Weapon text of a fall (stage 14): self-kill / credited to the enemy that pushed or hit the tank. */
export const SELF_FALL_LABEL = '🕳';
export const FALL_LABEL = 'падіння';

export const FeedState = { Empty: 0, Shown: 1, Fading: 2 } as const;
export type FeedState = (typeof FeedState)[keyof typeof FeedState];

/** One pooled row; `killer` is '' for a kill without a killer. */
export interface KillFeedEntry {
  state: FeedState;
  at: number;
  killer: string;
  /** Team of the killer / victim (colors: blue / red), -1 = none. */
  killerTeam: number;
  victim: string;
  victimTeam: number;
  /** Short turret name from the config (or SELF_KILL_LABEL). */
  weapon: string;
  /** The viewer killed or died: highlighted row. */
  mine: boolean;
  /** Progression ranks shown before the names (0 = none). */
  killerRank: number;
  victimRank: number;
  /** Kill streak callout next to the killer ('' = none): milestone, ended streak, first blood. */
  tag: string;
  /** Team quick chat row: `killer` said `weapon` (the phrase); no victim. */
  chat: boolean;
}

function emptyEntry(): KillFeedEntry {
  return { state: FeedState.Empty, at: 0, killer: '', killerTeam: -1, victim: '', victimTeam: -1, weapon: '', mine: false, killerRank: 0, victimRank: 0, tag: '', chat: false };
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
  push(now: number, killer: string, killerTeam: number, victim: string, victimTeam: number, weapon: string, mine: boolean, killerRank = 0, victimRank = 0, tag = ''): void {
    const e = this.entries.pop()!;
    this.entries.unshift(e);
    e.state = FeedState.Shown;
    e.at = now;
    e.killer = killer;
    e.killerTeam = killerTeam;
    e.victim = victim;
    e.victimTeam = victimTeam;
    e.weapon = weapon;
    e.mine = mine;
    e.killerRank = killerRank;
    e.victimRank = victimRank;
    e.tag = tag;
    e.chat = false;
    this.version++;
  }

  /** Adds a team quick chat row on top: «Name: phrase» in its own color. */
  pushChat(now: number, name: string, team: number, phrase: string, mine: boolean): void {
    this.push(now, name, team, '', -1, phrase, mine);
    this.entries[0]!.chat = true;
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
 * Adds a Kill event to the feed; returns its kill streak callout ('' = none). Names come from `nameOf` (scoreboard); the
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
  now: number,
  rankOf: (tankId: number) => number = () => 0,
): string {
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
  const fall = e.weaponId === FALL_WEAPON;
  const weapon = fall ? (self ? SELF_FALL_LABEL : FALL_LABEL) : self ? SELF_KILL_LABEL : (world.config.weapons[weaponId]?.name ?? weaponId);
  feed.push(
    now,
    self ? '' : nameOf(e.sourceId),
    self ? -1 : killerTeam,
    nameOf(e.tankId),
    victimTeam,
    weapon,
    e.tankId === viewerId || (!self && e.sourceId === viewerId),
    self ? 0 : rankOf(e.sourceId),
    rankOf(e.tankId),
    self ? '' : streakCallout(world.config.streaks, unpackStreak(e.value, streakScratch)),
  );
  return self ? '' : feed.entries[0]!.tag;
}

const streakScratch = { streak: 0, ended: 0, firstBlood: false };
