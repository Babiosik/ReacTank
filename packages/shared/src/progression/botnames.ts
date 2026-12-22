import { BOT_NAME_PARTS } from '../config/botNames';
import { MAX_PLAYER_NAME } from '../mode/settings';
import { rngInt, type Rng } from '../rng';

/**
 * Bot nicknames in the style players pick for themselves, glued from the
 * parts in config/botNames.ts. Pure and deterministic: every random choice
 * draws from the given rng (world.rng). Names follow the player name rules
 * (cleanPlayerName keeps them as they are): Latin letters, digits and "_",
 * 3..MAX_PLAYER_NAME characters.
 */

const P = BOT_NAME_PARTS;
const VALID = /^[A-Za-z0-9_]{3,}$/;

function pick(rng: Rng, list: readonly string[]): string {
  return list[rngInt(rng, list.length)]!;
}

/** Two digits ("93", "07"). */
function digits2(rng: Rng): string {
  return String(rngInt(rng, 100)).padStart(2, '0');
}

/** 1..4 digits, short ones more likely ("7", "42", "777", "2012"). */
function digits(rng: Rng): string {
  const len = 1 + Math.min(rngInt(rng, 4), rngInt(rng, 4));
  let s = String(1 + rngInt(rng, 9));
  while (s.length < len) s += String(rngInt(rng, 10));
  return s;
}

function anyRoot(rng: Rng): string {
  return rngInt(rng, 2) ? pick(rng, P.uaRoots) : pick(rng, P.roots);
}

/** Name patterns; one is chosen uniformly. */
const PATTERNS: readonly ((rng: Rng) => string)[] = [
  (r) => pick(r, P.prefixes) + anyRoot(r), // DarkVovk
  (r) => pick(r, P.uaRoots) + pick(r, P.roots) + '_' + digits2(r), // StepWolf_93
  (r) => pick(r, P.uaRoots) + pick(r, P.endings), // Kozak4ik
  (r) => 'xX' + anyRoot(r) + 'Xx', // xXHuraganXx
  (r) => pick(r, P.roots).toLowerCase() + '_' + pick(r, P.uaRoots).toLowerCase(), // tank_ivan
  (r) => anyRoot(r) + digits(r), // Sokil777
  (r) => pick(r, P.uaRoots).toLowerCase() + pick(r, P.endings) + '_' + digits2(r), // taras4ik_07
  (r) => pick(r, P.uaRoots) + '_' + pick(r, P.roots), // Molfar_Ghost
];

/**
 * A fresh nickname not in `taken` (lower-case names: other bots, the humans
 * in the room). Adds nothing to `taken`; the caller does.
 */
export function rollBotName(rng: Rng, taken: ReadonlySet<string>): string {
  for (let i = 0; i < 30; i++) {
    const name = PATTERNS[rngInt(rng, PATTERNS.length)]!(rng);
    if (name.length <= MAX_PLAYER_NAME && VALID.test(name) && !taken.has(name.toLowerCase())) return name;
  }
  // practically never: a numbered fallback that is still unique
  for (let n = 1; ; n++) {
    const name = `Tank_${1000 + rngInt(rng, 9000)}${n > 50 ? n : ''}`.slice(0, MAX_PLAYER_NAME);
    if (!taken.has(name.toLowerCase())) return name;
  }
}
