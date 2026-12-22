import type { PaintConfig } from './types';

/**
 * Built-in paints (stage 9c): nature and folklore. Cosmetics only. The first
 * one is free at rank 1 (everyone's default); all open by rank 25 (stage
 * 12a): cheap ones early, "status" ones late (prices up to ~4 500).
 */
export const DEFAULT_PAINTS: Record<string, PaintConfig> = {
  steppe: { id: 'steppe', name: 'Степ', primary: 0x7a7e48, secondary: 0x585c34, accent: 0xb8a860, pattern: 'steppe', patternScale: 0.5, rankRequired: 1, price: 0 },
  chornozem: { id: 'chornozem', name: 'Чорнозем', primary: 0x4a3a2e, secondary: 0x2e241d, accent: 0x6e5a3a, pattern: 'camo', patternScale: 0.45, rankRequired: 3, price: 100 },
  polissia: { id: 'polissia', name: 'Полісся', primary: 0x5a6a3a, secondary: 0x3a4a28, accent: 0x7e6e4a, pattern: 'camo', patternScale: 0.5, rankRequired: 4, price: 150 },
  kalyna: { id: 'kalyna', name: 'Калина', primary: 0x3e5a32, secondary: 0x22361e, accent: 0xb8302a, pattern: 'kalyna', patternScale: 0.35, rankRequired: 6, price: 250 },
  karpaty: { id: 'karpaty', name: 'Карпати', primary: 0x4a6a3e, secondary: 0x2e4a2c, accent: 0xdde4e6, pattern: 'carpathians', patternScale: 0.5, rankRequired: 8, price: 375 },
  kozatska_nich: { id: 'kozatska_nich', name: 'Козацька ніч', primary: 0x1a2440, secondary: 0x2c3858, accent: 0xe0cc80, pattern: 'night', patternScale: 0.3, rankRequired: 11, price: 625 },
  vyshyvanka: { id: 'vyshyvanka', name: 'Вишиванка', primary: 0xe6e0cc, secondary: 0x1c1a1a, accent: 0xb82020, pattern: 'vyshyvanka', patternScale: 0.5, rankRequired: 14, price: 1000 },
  sonyashnyk: { id: 'sonyashnyk', name: 'Соняшник', primary: 0xdcae22, secondary: 0x1e1a14, accent: 0x7a4a1a, pattern: 'sunflower', patternScale: 0.3, rankRequired: 17, price: 1500 },
  dnipro: { id: 'dnipro', name: 'Дніпро', primary: 0x3a6a8a, secondary: 0x22445e, accent: 0xa8c8d8, pattern: 'waves', patternScale: 0.45, rankRequired: 20, price: 2000 },
  mavchyn_lis: { id: 'mavchyn_lis', name: 'Мавчин ліс', primary: 0x2f5a3a, secondary: 0x1e3a26, accent: 0x8ab060, pattern: 'digital', patternScale: 0.5, rankRequired: 22, price: 2500 },
  chumatskyi_shliakh: { id: 'chumatskyi_shliakh', name: 'Чумацький шлях', primary: 0x262240, secondary: 0x3a345a, accent: 0xe8e0c0, pattern: 'digital', patternScale: 0.6, rankRequired: 24, price: 3250 },
  kupala: { id: 'kupala', name: 'Купала', primary: 0xd06a20, secondary: 0x2e1c10, accent: 0xf0d040, pattern: 'stripes', patternScale: 0.5, rankRequired: 25, price: 4500 },
  // stage 11: one paint per extra Stable Diffusion pattern; older stored configs get them via fillConfigDefaults
  dyke_pole: { id: 'dyke_pole', name: 'Дике поле', primary: 0xa89a5e, secondary: 0x6e6a3a, accent: 0x5a4430, pattern: 'steppe_2', patternScale: 0.5, rankRequired: 2, price: 60 },
  polonyna: { id: 'polonyna', name: 'Полонина', primary: 0x6a8a4a, secondary: 0x3e5a32, accent: 0x9aa48a, pattern: 'carpathians_2', patternScale: 0.5, rankRequired: 5, price: 200 },
  ocheret: { id: 'ocheret', name: 'Очерет', primary: 0x9a8a52, secondary: 0x4a5032, accent: 0x2e2a1e, pattern: 'tiger', patternScale: 0.5, rankRequired: 7, price: 300 },
  kovyla: { id: 'kovyla', name: 'Ковила', primary: 0x9a8454, secondary: 0xbcb6a0, accent: 0x5e6040, pattern: 'kovyla', patternScale: 0.5, rankRequired: 9, price: 450 },
  cheremosh: { id: 'cheremosh', name: 'Черемош', primary: 0x3e5e4a, secondary: 0x5a6e7a, accent: 0x22302a, pattern: 'carpathians_3', patternScale: 0.5, rankRequired: 12, price: 750 },
  burevii: { id: 'burevii', name: 'Буревій', primary: 0x5e6670, secondary: 0x2e343c, accent: 0xb0b8c0, pattern: 'burevii', patternScale: 0.5, rankRequired: 15, price: 1200 },
  tavriia: { id: 'tavriia', name: 'Таврія', primary: 0xb88a4a, secondary: 0x7a5a32, accent: 0x5e6a3a, pattern: 'steppe_4', patternScale: 0.5, rankRequired: 18, price: 1700 },
  hoverla: { id: 'hoverla', name: 'Говерла', primary: 0x2e4a32, secondary: 0x4e6a46, accent: 0xd8dcd8, pattern: 'carpathians_4', patternScale: 0.5, rankRequired: 21, price: 2200 },
  hrim: { id: 'hrim', name: 'Грім', primary: 0x4a4c52, secondary: 0x2a2b30, accent: 0xe0b040, pattern: 'hrim', patternScale: 0.5, rankRequired: 23, price: 2875 },
};
