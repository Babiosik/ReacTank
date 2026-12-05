/**
 * Weapons and hulls are described by DATA. The simulation interprets these
 * fields; adding a new turret should mostly mean adding a config entry.
 */

import type { z } from 'zod';
import type { BotProfileSchema, FireKindSchema, GameConfigSchema, HullConfigSchema, OnHitEffectSchema, ScoringSchema, WeaponConfigSchema } from './schema';

// Types are inferred from the Zod schemas in schema.ts (field docs live there).
export type FireKind = z.infer<typeof FireKindSchema>;
export type OnHitEffect = z.infer<typeof OnHitEffectSchema>;
export type WeaponConfig = z.infer<typeof WeaponConfigSchema>;
export type HullConfig = z.infer<typeof HullConfigSchema>;
export type BotProfile = z.infer<typeof BotProfileSchema>;
export type GameConfig = z.infer<typeof GameConfigSchema>;
export type ScoringConfig = z.infer<typeof ScoringSchema>;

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
  return h.height * 0.65;
}

/** Height shots leave from, above the hull's ground point. */
export function muzzleHeight(h: HullConfig): number {
  return turretPivotHeight(h) + 0.25;
}

/** Max distance a shot / stream reaches from the hull center, meters. */
export function weaponReach(w: WeaponConfig): number {
  return w.range + w.muzzleLength;
}
