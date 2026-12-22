import { modLabel, PLAYABLE_HULLS, type GameConfig, type ProgressionConfig, type RankConfig } from '../config';
import type { MatchResult, ParticipantStats } from '../mode/stats';

export * from './icons';
export * from './botgear';
export * from './botnames';
export * from './firstwin';
export * from './economy';

/**
 * Progression rules (stage 9a), pure: ranks from XP, round rewards,
 * ownership / purchase checks. The game server, the admin panel and the
 * client all call these, so they can never disagree.
 *
 * Ranks are 1-based wherever a player sees them (rank 1 = the first entry);
 * 0 means "no rank" (guests, bots without insignia).
 */

/** What a signed-in player has. Purchased ids only; free items come from the config. */
export interface PlayerProgress {
  xp: number;
  crystals: number;
  hulls: string[];
  weapons: string[];
  /**
   * Bought modification levels by `modSlot` ('weapon:perun' -> 2). Absent /
   * missing key = M0. Only meaningful for owned items.
   */
  mods?: Record<string, number>;
  /** Bought paints (stage 9c); absent in progress stored before paints existed. */
  paints?: string[];
  /** Epoch ms of the last first-win-of-the-day bonus (null / absent = never). */
  lastWinBonusAt?: number | null;
}

/** A guest: rank 1, nothing bought, starter kit only. */
export const GUEST_PROGRESS: Readonly<PlayerProgress> = { xp: 0, crystals: 0, hulls: [], weapons: [], mods: {}, paints: [] };

export function emptyProgress(): PlayerProgress {
  return { xp: 0, crystals: 0, hulls: [], weapons: [], paints: [] };
}

/** Rank (1-based) for total XP. */
export function rankForXp(p: ProgressionConfig, xp: number): number {
  let r = 0;
  while (r + 1 < p.ranks.length && xp >= p.ranks[r + 1]!.xp) r++;
  return r + 1;
}

/** Rank definition by 1-based number (clamped), null for 0. */
export function rankDef(p: ProgressionConfig, rank: number): RankConfig | null {
  if (rank <= 0) return null;
  return p.ranks[Math.min(rank, p.ranks.length) - 1]!;
}

export interface RankProgress {
  rank: number;
  def: RankConfig;
  next: RankConfig | null;
  /** XP earned since the current rank / needed for the next one (both 0 at the top). */
  into: number;
  span: number;
  /** 0..1 towards the next rank (1 at the top). */
  fraction: number;
}

export function rankProgress(p: ProgressionConfig, xp: number): RankProgress {
  const rank = rankForXp(p, xp);
  const def = p.ranks[rank - 1]!;
  const next = p.ranks[rank] ?? null;
  if (!next) return { rank, def, next, into: 0, span: 0, fraction: 1 };
  const span = next.xp - def.xp;
  const into = Math.max(0, xp - def.xp);
  return { rank, def, next, into, span, fraction: Math.min(1, into / span) };
}

// ---- Items -------------------------------------------------------------------

export type ItemKind = 'hull' | 'weapon' | 'paint';
export const ITEM_KINDS = ['hull', 'weapon', 'paint'] as const satisfies readonly ItemKind[];

export function isItemKind(v: unknown): v is ItemKind {
  return v === 'hull' || v === 'weapon' || v === 'paint';
}

export interface ItemInfo {
  id: string;
  name: string;
  rankRequired: number;
  price: number;
}

/** A buyable item, or null (unknown id, or a non-playable hull like the practice dummy). */
export function itemInfo(config: GameConfig, kind: ItemKind, id: string): ItemInfo | null {
  if (kind === 'hull') {
    if (!(PLAYABLE_HULLS as readonly string[]).includes(id)) return null;
    const h = config.hulls[id];
    return h ? { id, name: h.name, rankRequired: h.rankRequired, price: h.price } : null;
  }
  if (kind === 'paint') {
    const p = config.paints[id];
    return p ? { id, name: p.name, rankRequired: p.rankRequired, price: p.price } : null;
  }
  const w = config.weapons[id];
  return w ? { id, name: w.name, rankRequired: w.rankRequired, price: w.price } : null;
}

function purchased(progress: Readonly<PlayerProgress>, kind: ItemKind, id: string): boolean {
  const list = kind === 'hull' ? progress.hulls : kind === 'weapon' ? progress.weapons : (progress.paints ?? []);
  return list.includes(id);
}

/** Owned = bought, or free (price 0) and the rank is reached. A guest (null) is rank 1 with nothing bought. */
export function ownsItem(config: GameConfig, progress: Readonly<PlayerProgress> | null, kind: ItemKind, id: string): boolean {
  const item = itemInfo(config, kind, id);
  if (!item) return false;
  const pr = progress ?? GUEST_PROGRESS;
  if (purchased(pr, kind, id)) return true;
  return item.price === 0 && rankForXp(config.progression, pr.xp) >= item.rankRequired;
}

export type ItemState = 'owned' | 'buy' | 'locked';

/** Garage card state: owned / can be bought now (maybe not affordable yet) / locked by rank. */
export function itemState(config: GameConfig, progress: Readonly<PlayerProgress> | null, kind: ItemKind, id: string): ItemState {
  if (ownsItem(config, progress, kind, id)) return 'owned';
  const item = itemInfo(config, kind, id);
  const rank = rankForXp(config.progression, (progress ?? GUEST_PROGRESS).xp);
  return item && rank >= item.rankRequired ? 'buy' : 'locked';
}

export type BuyRefusal = 'unknown' | 'owned' | 'rank' | 'crystals';

export type BuyCheck = { ok: true; price: number } | { ok: false; reason: BuyRefusal };

/** Whether a purchase is allowed (the admin re-checks it inside the transaction). */
export function canBuy(config: GameConfig, progress: Readonly<PlayerProgress>, kind: ItemKind, id: string): BuyCheck {
  const item = itemInfo(config, kind, id);
  if (!item) return { ok: false, reason: 'unknown' };
  if (ownsItem(config, progress, kind, id)) return { ok: false, reason: 'owned' };
  if (rankForXp(config.progression, progress.xp) < item.rankRequired) return { ok: false, reason: 'rank' };
  if (progress.crystals < item.price) return { ok: false, reason: 'crystals' };
  return { ok: true, price: item.price };
}

export const BUY_REFUSAL_TEXT: Record<BuyRefusal, string> = {
  unknown: 'Невідомий предмет',
  owned: 'Вже куплено',
  rank: 'Недостатній ранг',
  crystals: 'Недостатньо кристалів',
};

/** The loadout is allowed in battle (both parts owned). */
export function canUseLoadout(config: GameConfig, progress: Readonly<PlayerProgress> | null, hullId: string, weaponId: string): boolean {
  return ownsItem(config, progress, 'hull', hullId) && ownsItem(config, progress, 'weapon', weaponId);
}

/** First owned hull / turret in config order (the config always has a starter kit, see the schema). */
export function defaultLoadout(config: GameConfig, progress: Readonly<PlayerProgress> | null): { hullId: string; weaponId: string } {
  const hullId = PLAYABLE_HULLS.find((id) => ownsItem(config, progress, 'hull', id)) ?? PLAYABLE_HULLS[0];
  const weaponId = Object.keys(config.weapons).find((id) => ownsItem(config, progress, 'weapon', id)) ?? Object.keys(config.weapons)[0]!;
  return { hullId, weaponId };
}

/** First owned paint in config order (the schema guarantees one free at rank 1). */
export function defaultPaint(config: GameConfig, progress: Readonly<PlayerProgress> | null): string {
  const ids = Object.keys(config.paints);
  return ids.find((id) => ownsItem(config, progress, 'paint', id)) ?? ids[0]!;
}

/** The wanted paint if owned, else the default one. */
export function ownedPaint(config: GameConfig, progress: Readonly<PlayerProgress> | null, paintId: unknown): string {
  return typeof paintId === 'string' && ownsItem(config, progress, 'paint', paintId) ? paintId : defaultPaint(config, progress);
}

/** Keeps the owned parts of a wanted loadout, replaces the rest with the default. */
export function ownedLoadout(
  config: GameConfig,
  progress: Readonly<PlayerProgress> | null,
  hullId: string | undefined,
  weaponId: string | undefined,
): { hullId: string; weaponId: string } {
  const d = defaultLoadout(config, progress);
  return {
    hullId: hullId && ownsItem(config, progress, 'hull', hullId) ? hullId : d.hullId,
    weaponId: weaponId && ownsItem(config, progress, 'weapon', weaponId) ? weaponId : d.weaponId,
  };
}

// ---- Round rewards -------------------------------------------------------------

export interface Reward {
  xp: number;
  crystals: number;
}

/** Share of the round (0..1) the participant spent in it. */
export function participation(r: Pick<MatchResult, 'startTick' | 'endTick'>, p: Pick<ParticipantStats, 'joinedTick' | 'leftTick'>): number {
  const total = r.endTick - r.startTick;
  if (total <= 0) return 0;
  const from = Math.max(p.joinedTick, r.startTick);
  const stop = p.leftTick >= 0 ? Math.min(p.leftTick, r.endTick) : r.endTick;
  return Math.max(0, Math.min(1, (stop - from) / total));
}

/** Reward of one participant (see ProgressionSchema for the formula). */
export function roundReward(p: ProgressionConfig, r: Pick<MatchResult, 'startTick' | 'endTick' | 'winner'>, who: ParticipantStats): Reward {
  const score = who.score;
  if (who.bot || score < p.minScore || score <= 0) return { xp: 0, crystals: 0 };
  const share = participation(r, who);
  if (share <= 0) return { xp: 0, crystals: 0 };
  const won = r.winner === who.team;
  const draw = r.winner < 0;
  const xp = (score * p.xpPerScore + (won ? p.winXp : draw ? p.drawXp : 0)) * share;
  const crystals = (p.baseCrystals + score * p.crystalsPerScore + (won ? p.winCrystals : draw ? p.drawCrystals : 0)) * share;
  return { xp: Math.round(xp), crystals: Math.round(crystals) };
}

export interface AccountReward extends Reward {
  accountId: number;
  /**
   * Crystals from supply drops picked up this round (stage 12b): paid even
   * below minScore and never multiplied by the first win of the day. Not in
   * `crystals` (that is the round reward).
   */
  boxCrystals?: number;
}

/**
 * Rewards of every signed-in participant of a round (guests / bots earn
 * nothing; a player who left and came back has one entry per stint, merged here).
 */
export function roundRewards(p: ProgressionConfig, r: MatchResult): AccountReward[] {
  const by = new Map<number, AccountReward>();
  for (const who of r.participants) {
    if (who.bot || who.accountId === null) continue;
    const rw = roundReward(p, r, who);
    const cur = by.get(who.accountId) ?? { accountId: who.accountId, xp: 0, crystals: 0, boxCrystals: 0 };
    cur.xp += rw.xp;
    cur.crystals += rw.crystals;
    cur.boxCrystals = (cur.boxCrystals ?? 0) + (who.boxCrystals ?? 0);
    by.set(who.accountId, cur);
  }
  return [...by.values()].filter((x) => x.xp > 0 || x.crystals > 0 || (x.boxCrystals ?? 0) > 0);
}

/** Applies a reward to a progress copy. */
export function withReward(progress: Readonly<PlayerProgress>, r: Reward): PlayerProgress {
  return { ...copyProgress(progress), xp: progress.xp + r.xp, crystals: progress.crystals + r.crystals };
}

/** Deep copy (arrays and the mods map). */
export function copyProgress(progress: Readonly<PlayerProgress>): PlayerProgress {
  return { ...progress, hulls: [...progress.hulls], weapons: [...progress.weapons], mods: { ...(progress.mods ?? {}) }, paints: [...(progress.paints ?? [])] };
}

// ---- Modifications (stage 9b) --------------------------------------------------

/** Key of an item in PlayerProgress.mods / the owned_items table: 'weapon:perun'. */
export function modSlot(kind: ItemKind, id: string): string {
  return `${kind}:${id}`;
}

function modsOf(config: GameConfig, kind: ItemKind, id: string): readonly { rankRequired: number; price: number }[] | null {
  if (kind === 'paint' || !itemInfo(config, kind, id)) return null; // paints have no modifications
  return kind === 'hull' ? config.hulls[id]!.mods : config.weapons[id]!.mods;
}

/**
 * Modification level the player drives with: the bought level of an owned
 * item (clamped to the levels the item has now), else 0. Unrestricted
 * (null: offline sandbox / tests) = 0.
 */
export function ownedModLevel(config: GameConfig, progress: Readonly<PlayerProgress> | null, kind: ItemKind, id: string): number {
  if (!progress || !ownsItem(config, progress, kind, id)) return 0;
  const mods = modsOf(config, kind, id);
  if (!mods) return 0;
  return Math.max(0, Math.min(progress.mods?.[modSlot(kind, id)] ?? 0, mods.length));
}

export interface ModOffer {
  /** Level the upgrade leads to (1..3). */
  level: number;
  label: string;
  rankRequired: number;
  price: number;
}

/** The next level of an item after `current`, or null at the top / for an unknown item. */
export function nextMod(config: GameConfig, kind: ItemKind, id: string, current: number): ModOffer | null {
  const m = modsOf(config, kind, id)?.[current];
  return m ? { level: current + 1, label: modLabel(current + 1), rankRequired: m.rankRequired, price: m.price } : null;
}

/** Garage button state: not owned yet / top level / can upgrade (maybe not affordable) / locked by rank. */
export type ModState = 'unowned' | 'max' | 'upgrade' | 'locked';

export function modState(config: GameConfig, progress: Readonly<PlayerProgress> | null, kind: ItemKind, id: string): ModState {
  const pr = progress ?? GUEST_PROGRESS;
  if (!ownsItem(config, pr, kind, id)) return 'unowned';
  const next = nextMod(config, kind, id, ownedModLevel(config, pr, kind, id));
  if (!next) return 'max';
  return rankForXp(config.progression, pr.xp) >= next.rankRequired ? 'upgrade' : 'locked';
}

export type UpgradeRefusal = 'unknown' | 'unowned' | 'max' | 'order' | 'rank' | 'crystals';

export type UpgradeCheck = { ok: true; level: number; price: number } | { ok: false; reason: UpgradeRefusal };

/**
 * Whether an upgrade to `level` is allowed: strictly the next level
 * (M1 -> M2 -> M3), item owned, rank reached, crystals enough. The admin
 * re-checks it inside the purchase transaction.
 */
export function canUpgrade(config: GameConfig, progress: Readonly<PlayerProgress>, kind: ItemKind, id: string, level: number): UpgradeCheck {
  const mods = modsOf(config, kind, id);
  if (!mods) return { ok: false, reason: 'unknown' };
  if (!ownsItem(config, progress, kind, id)) return { ok: false, reason: 'unowned' };
  const cur = ownedModLevel(config, progress, kind, id);
  if (cur >= mods.length) return { ok: false, reason: 'max' };
  if (!Number.isInteger(level) || level !== cur + 1) return { ok: false, reason: 'order' };
  const m = mods[cur]!;
  if (rankForXp(config.progression, progress.xp) < m.rankRequired) return { ok: false, reason: 'rank' };
  if (progress.crystals < m.price) return { ok: false, reason: 'crystals' };
  return { ok: true, level, price: m.price };
}

export const UPGRADE_REFUSAL_TEXT: Record<UpgradeRefusal, string> = {
  unknown: 'Невідомий предмет',
  unowned: 'Спершу купіть предмет',
  max: 'Вже максимальна модифікація',
  order: 'Модифікації купуються по черзі',
  rank: 'Недостатній ранг',
  crystals: 'Недостатньо кристалів',
};

/** Progress after a paid upgrade (copy). */
export function withUpgrade(progress: Readonly<PlayerProgress>, kind: ItemKind, id: string, level: number, price: number): PlayerProgress {
  const out = copyProgress(progress);
  out.mods![modSlot(kind, id)] = level;
  out.crystals -= price;
  return out;
}
