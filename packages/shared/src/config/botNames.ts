/**
 * Parts for bot nicknames (progression/botnames.ts glues them into names
 * that look like players' own: "StepVovk_93", "Kozak4ik", "xXHuraganXx",
 * "tank_ivan"). Latin letters only; a part is at most 9 characters so every
 * pattern fits MAX_PLAYER_NAME. Our own lists, edited here like any data.
 */
export const BOT_NAME_PARTS = {
  /** Leading adjectives for "PrefixRoot" names. */
  prefixes: ['Dark', 'Mad', 'Big', 'Lil', 'Pro', 'Mr', 'Super', 'Mega', 'Crazy', 'Silent', 'Red', 'Black', 'Old', 'Real', 'Iron', 'Wild', 'Lucky', 'Angry', 'Sly', 'Fast'],
  /** Generic gamer words. */
  roots: [
    'Wolf', 'Tiger', 'Shadow', 'Storm', 'Steel', 'Rocket', 'Panzer', 'Tank', 'Sniper', 'Hunter', 'Ghost', 'Viper', 'Falcon', 'Raven',
    'Bear', 'Fox', 'Ranger', 'Blitz', 'Thunder', 'Frost', 'Hammer', 'Bullet', 'Spark', 'Track', 'Gunner', 'Turret', 'Armor', 'Nitro', 'Dust',
  ],
  /** Ukrainian motifs in Latin letters (names, folklore, places, food). */
  uaRoots: [
    'Kozak', 'Sich', 'Hetman', 'Bulava', 'Chumak', 'Haidamak', 'Taras', 'Ivan', 'Petro', 'Stepan', 'Mykola', 'Ostap', 'Bohdan', 'Vovk',
    'Sokil', 'Berkut', 'Lelek', 'Hrim', 'Buria', 'Huragan', 'Dnipro', 'Karpaty', 'Polissia', 'Borshch', 'Salo', 'Varenyk', 'Kalyna',
    'Verba', 'Bandura', 'Kobza', 'Step', 'Mavka', 'Molfar', 'Opryshok', 'Kyiv', 'Lviv', 'Poltava', 'Chortyk', 'Kurkul',
  ],
  /** Diminutive / surname endings glued to a Ukrainian root ("Kozak4ik", "Sokilenko"). */
  endings: ['4ik', 'chyk', 'ko', 'enko', 'uk', 'chuk', 'ka', 'ster', 'man', 'yk', 'ych'],
} as const;
