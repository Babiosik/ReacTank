import type { ProgressionConfig } from './types';

/**
 * Built-in economy (stage 12a, fitted with simulateEconomy, see
 * docs/progression.md). Typical player: 15 score / min, 6 min rounds, half
 * won, 1.5 h a day -> ~2 800 XP / ~370 round crystals per hour. 32 cossack
 * ranks on a ~x^2.35 curve (the owner's ladder): all hulls / turrets by rank
 * 12 (~16 h), everything incl. M3 and paints by rank 25 (~97 h), the hetman
 * after ~175 h; buying everything takes ~185 h. Each promotion pays
 * `crystals` (~8.5 x rank^1.5): ~20% of all crystals, rounds ~70%, boxes
 * (stage 12b) ~10%. `grade` (I..III) is part of the name and the number of
 * marks on the insignia.
 */
export const DEFAULT_PROGRESSION: ProgressionConfig = {
  xpPerScore: 2.5,
  winXp: 75,
  drawXp: 30,
  baseCrystals: 5,
  crystalsPerScore: 0.2,
  winCrystals: 22,
  drawCrystals: 8,
  minScore: 5,
  firstWinMultiplier: 2,
  dayTimeZone: 'Europe/Kyiv',
  botGear: { rankSpread: 2, modDropChance: 0.25 },
  ranks: [
    { name: 'Новобранець', xp: 0, icon: 'empty', grade: 0, crystals: 0 },
    { name: 'Джура I', xp: 200, icon: 'stripe', grade: 1, crystals: 25 },
    { name: 'Джура II', xp: 800, icon: 'stripe', grade: 2, crystals: 45 },
    { name: 'Джура III', xp: 2100, icon: 'stripe', grade: 3, crystals: 70 },
    { name: 'Козак I', xp: 4100, icon: 'chevron', grade: 1, crystals: 95 },
    { name: 'Козак II', xp: 6900, icon: 'chevron', grade: 2, crystals: 125 },
    { name: 'Козак III', xp: 11000, icon: 'chevron', grade: 3, crystals: 155 },
    { name: 'Чотовий I', xp: 15000, icon: 'chevron_star', grade: 1, crystals: 190 },
    { name: 'Чотовий II', xp: 21000, icon: 'chevron_star', grade: 2, crystals: 230 },
    { name: 'Чотовий III', xp: 27000, icon: 'chevron_star', grade: 3, crystals: 270 },
    { name: 'Бунчужний I', xp: 35000, icon: 'small_star', grade: 1, crystals: 310 },
    { name: 'Бунчужний II', xp: 44000, icon: 'small_star', grade: 2, crystals: 355 },
    { name: 'Бунчужний III', xp: 54000, icon: 'small_star', grade: 3, crystals: 400 },
    { name: 'Хорунжий I', xp: 65000, icon: 'flag', grade: 1, crystals: 445 },
    { name: 'Хорунжий II', xp: 77000, icon: 'flag', grade: 2, crystals: 495 },
    { name: 'Хорунжий III', xp: 91000, icon: 'flag', grade: 3, crystals: 545 },
    { name: 'Сотник I', xp: 106000, icon: 'big_star', grade: 1, crystals: 595 },
    { name: 'Сотник II', xp: 122000, icon: 'big_star', grade: 2, crystals: 650 },
    { name: 'Сотник III', xp: 139000, icon: 'big_star', grade: 3, crystals: 705 },
    { name: 'Осавул I', xp: 158000, icon: 'sabres', grade: 1, crystals: 760 },
    { name: 'Осавул II', xp: 179000, icon: 'sabres', grade: 2, crystals: 820 },
    { name: 'Осавул III', xp: 200000, icon: 'sabres', grade: 3, crystals: 875 },
    { name: 'Полковник I', xp: 223000, icon: 'pernach', grade: 1, crystals: 940 },
    { name: 'Полковник II', xp: 248000, icon: 'pernach', grade: 2, crystals: 1000 },
    { name: 'Полковник III', xp: 274000, icon: 'pernach', grade: 3, crystals: 1060 },
    { name: 'Писар', xp: 302000, icon: 'quill', grade: 0, crystals: 1125 },
    { name: 'Суддя', xp: 331000, icon: 'scales', grade: 0, crystals: 1195 },
    { name: 'Обозний', xp: 361000, icon: 'cannon', grade: 0, crystals: 1260 },
    { name: 'Кошовий I', xp: 394000, icon: 'bunchuk', grade: 1, crystals: 1325 },
    { name: 'Кошовий II', xp: 427000, icon: 'bunchuk', grade: 2, crystals: 1395 },
    { name: 'Кошовий III', xp: 463000, icon: 'bunchuk', grade: 3, crystals: 1465 },
    { name: 'Гетьман', xp: 500000, icon: 'bulava', grade: 0, crystals: 1540 },
  ],
};
