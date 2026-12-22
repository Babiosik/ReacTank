import { isContinuous, type HullConfig, type WeaponConfig } from '@tanks/shared';

/** One stat row of the garage: label, shown value, and 0..1 for the bar (vs the best item). */
export interface StatRow {
  label: string;
  value: string;
  bar: number;
  /** Raw number for comparisons (same unit for the same label). */
  num: number;
  /** 1: more is better, -1: less is better (reload). */
  better: 1 | -1;
}

/** "+12" / "−0.3" difference of a stat vs the equipped item's row with the same label (null when equal / absent). */
export function statDelta(row: StatRow, base: readonly StatRow[]): { text: string; good: boolean } | null {
  const b = base.find((x) => x.label === row.label);
  if (!b) return null;
  const d = row.num - b.num;
  if (Math.abs(d) < 1e-6) return null;
  const abs = Math.abs(d);
  const text = `${d > 0 ? '+' : '−'}${abs >= 10 ? Math.round(abs) : r1(abs)}`;
  return { text, good: d * row.better > 0 };
}

const r1 = (v: number) => (Math.round(v * 10) / 10).toString();

function sumEffect(w: WeaponConfig, key: 'damage' | 'heal'): number {
  let s = 0;
  for (const e of w.onHit) if (key in e) s += (e as Record<string, number>)[key]!;
  return s;
}

/** Damage per second, comparable across discrete and continuous weapons. */
function dps(w: WeaponConfig): number {
  const dmg = sumEffect(w, 'damage');
  if (isContinuous(w)) return dmg;
  return dmg / Math.max(0.1, (w.reloadMs + (w.chargeMs ?? 0)) / 1000);
}

export function hullStats(h: HullConfig, all: HullConfig[]): StatRow[] {
  const max = (f: (x: HullConfig) => number) => Math.max(...all.map(f));
  return [
    { label: 'Міцність', value: `${h.maxHp} HP`, bar: h.maxHp / max((x) => x.maxHp), num: h.maxHp, better: 1 },
    { label: 'Швидкість', value: `${Math.round(h.maxSpeed * 3.6)} км/год`, bar: h.maxSpeed / max((x) => x.maxSpeed), num: Math.round(h.maxSpeed * 3.6), better: 1 },
    { label: 'Поворот', value: `${Math.round((h.turnRate * 180) / Math.PI)}°/с`, bar: h.turnRate / max((x) => x.turnRate), num: Math.round((h.turnRate * 180) / Math.PI), better: 1 },
  ];
}

export function weaponStats(w: WeaponConfig, all: WeaponConfig[]): StatRow[] {
  const max = (f: (x: WeaponConfig) => number) => Math.max(...all.map(f));
  const cont = isContinuous(w);
  const dmg = sumEffect(w, 'damage');
  const heal = sumEffect(w, 'heal');
  const rows: StatRow[] = [];
  if (dmg > 0) rows.push({ label: cont ? 'Шкода за секунду' : 'Шкода за постріл', value: r1(dmg), bar: dps(w) / max(dps), num: dmg, better: 1 });
  if (dmg > 0 && !cont) rows.push({ label: 'Шкода за секунду (DPS)', value: r1(dps(w)), bar: dps(w) / max(dps), num: dps(w), better: 1 });
  if (heal > 0) rows.push({ label: 'Лікування за секунду', value: r1(heal), bar: 1, num: heal, better: 1 });
  if (cont) {
    const secs = (w.energyMax ?? 100) / Math.max(1, w.energyDrain ?? 1);
    rows.push({ label: 'Безперервний вогонь', value: `${r1(secs)} с`, bar: Math.min(1, secs / 8), num: secs, better: 1 });
  } else {
    const reload = w.reloadMs / 1000;
    rows.push({ label: 'Перезарядка', value: `${r1(reload)} с`, bar: 1 - reload / (max((x) => x.reloadMs) / 1000 + 0.5), num: reload, better: -1 });
  }
  rows.push({ label: 'Дальність', value: `${Math.round(w.range)} м`, bar: w.range / max((x) => x.range), num: Math.round(w.range), better: 1 });
  return rows;
}

/** Short notes about what makes a turret special (from its data). */
export function weaponTraits(w: WeaponConfig): string[] {
  const t: string[] = [];
  for (const e of w.onHit) {
    if ('slow' in e) t.push(`сповільнює до ${Math.round(e.slow * 100)}% на ${r1(e.ms / 1000)} с`);
    if ('burn' in e) t.push('підпалює');
    if ('heal' in e) t.push('лікує союзників');
  }
  if (w.chargeMs) t.push(`заряд ${r1(w.chargeMs / 1000)} с`);
  if (w.pierce) t.push('пробиває кілька цілей');
  if (w.bounces) t.push(`рикошет до ${w.bounces} разів`);
  if (w.aoeRadius) t.push(`вибух ${r1(w.aoeRadius)} м`);
  if (w.barrels && w.barrels > 1) t.push(`${w.barrels} стволи по черзі`);
  if (w.fire === 'cone') t.push('бʼє конусом');
  if (w.fire === 'beam') t.push('промінь із захопленням цілі');
  return t;
}
