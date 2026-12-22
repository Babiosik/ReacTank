/**
 * Rank insignia: simple vector icons in a 24 x 24 box, described as SVG path
 * strings (pure data, no DOM). The lobby / admin inline them as <svg>, the
 * battle draws them into the name atlas with Path2D. A rank config picks one
 * by id, so the admin can re-order or rename ranks without new art.
 */

export const RANK_ICONS = [
  'empty',
  'stripe',
  'chevron',
  'chevron_star',
  'small_star',
  'flag',
  'big_star',
  'sabres',
  'pernach',
  'quill',
  'scales',
  'cannon',
  'bunchuk',
  'bulava',
] as const;

export type RankIcon = (typeof RANK_ICONS)[number];

/** What draws an insignia: the base picture and the grade (I..III = 1..3 marks, 0 = unique, no count). */
export interface RankIconSpec {
  icon: RankIcon;
  grade: number;
}

export interface IconPath {
  d: string;
  fill: string;
}

/** Metal of the insignia: bronze, silver, gold, then red-gold for the top ranks. */
const TIERS = ['#c98a4b', '#c9d2dc', '#f2c14e', '#ff7a45'] as const;
const DARK = '#1b1f24';

const TIER: Record<RankIcon, number> = {
  empty: 0,
  stripe: 0,
  chevron: 0,
  chevron_star: 1,
  small_star: 1,
  flag: 1,
  big_star: 2,
  sabres: 2,
  pernach: 2,
  quill: 3,
  scales: 3,
  cannon: 3,
  bunchuk: 3,
  bulava: 3,
};

function chevron(y: number): string {
  return `M4 ${y}L12 ${y - 5}L20 ${y}L20 ${y + 3}L12 ${y - 2}L4 ${y + 3}Z`;
}

function bar(y: number): string {
  return `M4 ${y}H20V${y + 3}H4Z`;
}

/** Five-point star centered at (cx, cy) with outer radius r. */
function star(cx: number, cy: number, r: number): string {
  let d = '';
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.42;
    d += `${i === 0 ? 'M' : 'L'}${(cx + Math.cos(a) * rr).toFixed(2)} ${(cy + Math.sin(a) * rr).toFixed(2)}`;
  }
  return d + 'Z';
}

/** Positions of 1..3 marks spread over [lo, hi] (one mark: the middle). */
function spread(n: number, lo: number, hi: number): number[] {
  if (n <= 1) return [(lo + hi) / 2];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(lo + ((hi - lo) * i) / (n - 1));
  return out;
}

/** Shoulder strap outline (the empty one: a recruit). Inner path winds the other way: a hole. */
const STRAP = 'M6 2H18V20L12 23L6 20Z M8 4L8 18.8L12 21L16 18.8L16 4Z';
// Emblems that carry 1..3 small stars underneath fit into y <= 16.
const FLAG = 'M6 2H7.6V16H6Z M7.6 2.5L18 5.5L7.6 9Z';
const SABRES = 'M5 2L7 2L18 14L16 16Z M19 2L17 2L6 16L4 14Z M3 13H8V15H3Z M16 13H21V15H16Z';
const PERNACH = 'M11 8H13V16H11Z M12 1L16.5 4L16.5 7.5L12 10L7.5 7.5L7.5 4Z';
const BUNCHUK = 'M11 1H13V16H11Z M8 3H16L17.5 9L12 12L6.5 9Z';
// Unique ranks: full size.
const QUILL = 'M19 2C11 4 7 10 5.5 20L7.5 20C8.5 15 10.5 12.5 13.5 10.5L10.5 10.5C12.5 7.5 15.5 5 19 2Z M4 20.5H10V22.5H4Z';
const SCALES = 'M11 3H13V20H11Z M4 5H20V7H4Z M7 21H17V23H7Z M2 14L5 7L8 14Z M16 14L19 7L22 14Z M1.5 14H8.5V15.5H1.5Z M15.5 14H22.5V15.5H15.5Z';
const CANNON = 'M3 12L19 4.5L20.5 7.5L4.5 15Z M3.5 17.5A4.5 4.5 0 1 0 12.5 17.5A4.5 4.5 0 1 0 3.5 17.5Z M13 21H21V23H13Z';
const BULAVA = 'M11 10H13V22H11Z M12 1A5 5 0 1 1 11.99 1Z M9 20H15V22H9Z';

/** 1..3 small stars along the bottom (under an emblem). */
function starsBelow(n: number): string[] {
  return spread(n, n === 3 ? 5 : 8, n === 3 ? 19 : 16).map((x) => star(x, 20.5, 2.8));
}

function compose(spec: RankIconSpec): string[] {
  const n = Math.max(0, Math.min(3, spec.grade | 0));
  const k = Math.max(1, n);
  switch (spec.icon) {
    case 'empty':
      return [STRAP];
    case 'stripe':
      return k === 1 ? [bar(10.5)] : k === 2 ? [bar(7), bar(14)] : [bar(4), bar(10.5), bar(17)];
    case 'chevron':
      return k === 1 ? [chevron(14)] : k === 2 ? [chevron(10), chevron(17)] : [chevron(7), chevron(13), chevron(19)];
    case 'chevron_star':
      return [star(12, 4, 3), ...spread(k, k === 1 ? 15 : 11.5, k === 1 ? 15 : 20.5).map(chevron)];
    case 'small_star':
      return spread(k, k === 3 ? 5 : 8, k === 3 ? 19 : 16).map((x) => star(x, 12, 3.6));
    case 'big_star':
      return k === 1 ? [star(12, 12.5, 9)] : k === 2 ? [star(7, 12.5, 6), star(17, 12.5, 6)] : [star(12, 7, 5.5), star(6.5, 17, 5.5), star(17.5, 17, 5.5)];
    case 'flag':
      return [FLAG, ...starsBelow(k)];
    case 'sabres':
      return [SABRES, ...starsBelow(k)];
    case 'pernach':
      return [PERNACH, ...starsBelow(k)];
    case 'bunchuk':
      return [BUNCHUK, ...starsBelow(k)];
    case 'quill':
      return [QUILL];
    case 'scales':
      return [SCALES];
    case 'cannon':
      return [CANNON];
    case 'bulava':
      return [BULAVA, star(4.5, 5, 3.5), star(19.5, 5, 3.5)];
  }
}

/** Paths of an icon, back to front: a dark rounded plate, then the insignia. */
export function rankIconPaths(spec: RankIconSpec): IconPath[] {
  const fill = TIERS[TIER[spec.icon] ?? 0]!;
  return [{ d: 'M3 0H21A3 3 0 0 1 24 3V21A3 3 0 0 1 21 24H3A3 3 0 0 1 0 21V3A3 3 0 0 1 3 0Z', fill: DARK }, ...compose(spec).map((d) => ({ d, fill }))];
}

/** Standalone SVG markup (lobby, admin, kill feed). */
export function rankIconSvg(spec: RankIconSpec, size = 18): string {
  const body = rankIconPaths(spec)
    .map((p) => `<path d="${p.d}" fill="${p.fill}"/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${body}</svg>`;
}
