/**
 * Weapons and hulls are described by DATA. The simulation interprets these
 * fields; adding a new turret should mostly mean adding a config entry.
 */

import type { z } from 'zod';
import type { BotGearSchema, BotSkillSchema, BuffSchema, BuffStatSchema, DropsSchema, DropSymbolSchema, DropTypeSchema, FireKindSchema, GameConfigSchema, HullConfigSchema, OnHitEffectSchema, PaintConfigSchema, ProgressionSchema, RankSchema, QuickChatSchema, ScoringSchema, CtfSchema, CpSchema, StreaksSchema, WeaponConfigSchema } from './schema';

// Types are inferred from the Zod schemas in schema.ts (field docs live there).
export type FireKind = z.infer<typeof FireKindSchema>;
export type OnHitEffect = z.infer<typeof OnHitEffectSchema>;
export type WeaponConfig = z.infer<typeof WeaponConfigSchema>;
export type HullConfig = z.infer<typeof HullConfigSchema>;
export type BotSkillConfig = z.infer<typeof BotSkillSchema>;
export type GameConfig = z.infer<typeof GameConfigSchema>;
export type ScoringConfig = z.infer<typeof ScoringSchema>;
export type CtfConfig = z.infer<typeof CtfSchema>;
export type CpConfig = z.infer<typeof CpSchema>;
export type StreaksConfig = z.infer<typeof StreaksSchema>;
export type QuickChatConfig = z.infer<typeof QuickChatSchema>;
export type ProgressionConfig = z.infer<typeof ProgressionSchema>;
export type RankConfig = z.infer<typeof RankSchema>;
export type BotGearConfig = z.infer<typeof BotGearSchema>;
export type PaintConfig = z.infer<typeof PaintConfigSchema>;
export type DropsConfig = z.infer<typeof DropsSchema>;
export type DropTypeConfig = z.infer<typeof DropTypeSchema>;
export type BuffConfig = z.infer<typeof BuffSchema>;
export type BuffStat = z.infer<typeof BuffStatSchema>;
export type DropSymbol = z.infer<typeof DropSymbolSchema>;

export function isContinuous(w: WeaponConfig): boolean {
  return w.fire === 'cone' || w.fire === 'beam';
}

/** True if any onHit effect heals (the weapon can support allies). */
export function weaponHeals(w: WeaponConfig): boolean {
  for (let i = 0; i < w.onHit.length; i++) if ('heal' in w.onHit[i]!) return true;
  return false;
}

/** Height of the turret pivot above the hull's ground point (render + sim agree). */
export function turretPivotHeight(h: HullConfig): number {
  return h.turretMountHeight;
}

/** Turret pivot offset along the hull's heading from its center (render + sim agree). */
export function turretMountOffset(h: HullConfig): number {
  return h.turretMountX;
}

/** Height shots leave from, above the hull's ground point. */
export function muzzleHeight(h: HullConfig): number {
  return turretPivotHeight(h) + 0.25;
}

/** Max distance a shot / stream reaches from the hull center, meters. */
export function weaponReach(w: WeaponConfig): number {
  return w.range + w.muzzleLength;
}
