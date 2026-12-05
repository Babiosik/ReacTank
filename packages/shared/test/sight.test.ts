import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  canSee,
  createBotSystem,
  createDefaultConfig,
  createInput,
  createRayHit,
  createWorld,
  EventType,
  orderMoveTo,
  parseMap,
  setInput,
  sightPoint,
  STEP_MS,
  stepWorld,
  TEAM_BOTS,
  TEAM_DUMMY,
  TEAM_PLAYERS,
  terrainLineClear,
  TICK_RATE,
  updateBots,
  type GameConfig,
  type TankState,
  type World,
} from '../src';

// 16x12 cells of 4 m, a wall block in columns 5-6, rows 4-7 (x 20..28, y 16..32).
const COVER = [
  '################',
  '#..............#',
  '#..............#',
  '#..............#',
  '#....##........#',
  '#....##........#',
  '#....##........#',
  '#....##........#',
  '#..............#',
  '#..............#',
  '#..............#',
  '################',
];

const hit = createRayHit();
const P = new Float32Array(3);

/** The player's hull center is visible from the bot's muzzle. */
function centerVisible(w: World, bot: TankState, t: TankState): boolean {
  sightPoint(t, 0, P);
  return terrainLineClear(w.map, bot.x, bot.y, bot.z + bot.muzzleHeight, P[0]!, P[1]!, P[2]!, hit);
}

/**
 * The player hides behind the block, drives north out of cover, back into
 * cover, and out again. Returns, for every bot trigger pull, how long ago the
 * current sighting began, i.e. the player's center came into view (ms; -1 =
 * the player was not visible).
 */
function peekScenario(profileId: string, cfg: GameConfig = createDefaultConfig()) {
  const w = createWorld(cfg, parseMap(COVER, 4), 11);
  const sys = createBotSystem(w);
  const bot = addTank(w, { team: TEAM_BOTS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 52, y: 24, angle: Math.PI } });
  const brain = addBot(sys, bot, cfg.botProfiles[profileId]!);
  orderMoveTo(brain, 52, 24); // holds its spot until it has something to fight
  const player = addTank(w, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 17, y: 26, angle: -Math.PI / 2 } });
  player.maxHp = player.hp = 1e9; // survive the whole script

  // Throttle script (ticks): hide 1 s, drive out, sit in view 2 s, back into cover, hide 2 s, out again.
  const script = (i: number) => (i < 30 ? 0 : i < 90 ? 1 : i < 150 ? 0 : i < 210 ? -1 : i < 270 ? 0 : i < 330 ? 1 : 0);
  let visibleSince = -1;
  const pulls: number[] = [];
  let sawSince = -1;
  for (let i = 0; i < 420; i++) {
    setInput(player, { ...createInput(), throttle: script(i) });
    updateBots(sys, w); // decides the bot's input for this tick
    // (the player's input was set before; stepWorld applies both)
    // A sighting starts when the center shows and lasts while the hull stays visible
    // (center or two other sight points: the bot moving can hide the center for a moment).
    if (visibleSince < 0 && centerVisible(w, bot, player)) visibleSince = i;
    else if (visibleSince >= 0 && !canSee(w, bot, player)) visibleSince = -1;
    if (bot.input.fire) pulls.push(visibleSince < 0 ? -1 : (i - visibleSince) * STEP_MS);
    if (brain.targetVisible && sawSince < 0) sawSince = i;
    stepWorld(w);
  }
  return { pulls, brain, player };
}

describe('bot line of sight', () => {
  it('a corner of the hull peeking out of cover is not "seen"; the center (or two points) is', () => {
    const w = createWorld(createDefaultConfig(), parseMap(COVER, 4), 1);
    const bot = addTank(w, { team: TEAM_BOTS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 52, y: 24, angle: Math.PI } });
    const p = addTank(w, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 17, y: 14.2, angle: -Math.PI / 2 } });
    // Center hidden, the front of the hull out in the open.
    expect(centerVisible(w, bot, p)).toBe(false);
    expect(canSee(w, bot, p)).toBe(false);
    p.y = 12; // now the hull is out
    expect(canSee(w, bot, p)).toBe(true);
  });

  it('normal bot: never shoots before reactionMs has passed since the player\'s center came into view', () => {
    const { pulls } = peekScenario('normal');
    const reaction = createDefaultConfig().botProfiles.normal!.reactionMs;
    console.log(`normal: ${pulls.length} trigger ticks, earliest ${Math.min(...pulls).toFixed(0)} ms after the center showed (reaction ${reaction} ms)`);
    expect(pulls.length).toBeGreaterThan(0);
    // Includes the second peek: re-acquiring the same target waits for the reaction again,
    // and the bot never fires at a target it can't see (no pre-fire on normal).
    for (const ms of pulls) expect(ms).toBeGreaterThanOrEqual(reaction);
  });

  it('easy bot: same rules', () => {
    const { pulls } = peekScenario('easy');
    const reaction = createDefaultConfig().botProfiles.easy!.reactionMs;
    expect(pulls.length).toBeGreaterThan(0);
    for (const ms of pulls) expect(ms).toBeGreaterThanOrEqual(reaction);
  });

  it('hard bot with prefire off follows the same rules', () => {
    const cfg = createDefaultConfig();
    cfg.botProfiles.hard!.prefire = false;
    const { pulls } = peekScenario('hard', cfg);
    expect(pulls.length).toBeGreaterThan(0);
    for (const ms of pulls) expect(ms).toBeGreaterThanOrEqual(cfg.botProfiles.hard!.reactionMs);
  });

  /** The target just ducked behind the block; the spot where it vanished is in the bot's view. */
  function prefireSetup(profileId: string) {
    const cfg = createDefaultConfig();
    const w = createWorld(cfg, parseMap(COVER, 4), 3);
    const sys = createBotSystem(w);
    const bot = addTank(w, { team: TEAM_BOTS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 52, y: 24, angle: Math.PI } });
    const brain = addBot(sys, bot, cfg.botProfiles[profileId]!);
    const player = addTank(w, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 17, y: 18, angle: -Math.PI / 2 } });
    expect(canSee(w, bot, player)).toBe(false);
    brain.target = player;
    brain.lastSeenX = 17;
    brain.lastSeenY = 11;
    brain.lastSeenMs = 100;
    bot.turretAngle = Math.atan2(11 - 24, 17 - 52) - bot.angle; // already aimed there
    let fired = 0;
    for (let i = 0; i < 20; i++) {
      updateBots(sys, w);
      if (bot.input.fire) fired++;
      stepWorld(w);
    }
    return fired;
  }

  it('hard bot pre-fires the corner where the target vanished (profile.prefire)', () => {
    expect(prefireSetup('hard')).toBeGreaterThan(0);
  });

  it('normal and easy bots never fire at a target they cannot see', () => {
    expect(prefireSetup('normal')).toBe(0);
    expect(prefireSetup('easy')).toBe(0);
  });
});

// ------------------------------------------------- horizontal auto-aim vs bots

const OPEN = ['################', ...Array<string>(6).fill('#..............#'), '################'];

/** Hit ratio of a bot holding its spot against a tank strafing back and forth ~44 m away. */
function hitRatio(profileId: string, weaponId: string, cfg: GameConfig): number {
  let shots = 0;
  let hits = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const w = createWorld(JSON.parse(JSON.stringify(cfg)) as GameConfig, parseMap(OPEN, 4), seed);
    const sys = createBotSystem(w);
    const t = addTank(w, { team: TEAM_BOTS, hullId: 'medium', weaponId, spawn: { x: 8, y: 16, angle: 0 } });
    orderMoveTo(addBot(sys, t, w.config.botProfiles[profileId]!), 8, 16);
    const d = addTank(w, { team: TEAM_DUMMY, hullId: 'light', weaponId: 'kotyhoroshko', spawn: { x: 52, y: 16, angle: Math.PI / 2 } });
    d.maxHp = d.hp = 1e9;
    for (let i = 0; i < 25 * TICK_RATE; i++) {
      setInput(d, { ...createInput(), throttle: Math.floor(i / 45) % 2 ? 1 : -1 });
      updateBots(sys, w);
      stepWorld(w);
      for (let k = 0; k < w.eventCount; k++) {
        const e = w.events[k]!;
        if (e.sourceId !== t.id) continue;
        if (e.type === EventType.Fire) shots++;
        else if (e.type === EventType.Hit && e.tankId === d.id) hits++;
      }
    }
  }
  return hits / Math.max(1, shots);
}

describe('horizontal auto-aim does not turn easy bots into snipers', () => {
  it('easy Kotyhoroshko hits about as often as before auto-aim (old profile, no autoAimYaw)', () => {
    const now = createDefaultConfig();
    const before = createDefaultConfig();
    for (const wc of Object.values(before.weapons)) delete wc.autoAimYaw;
    before.botProfiles.easy!.aimErrorRad = (6 * Math.PI) / 180;
    const a = hitRatio('easy', 'kotyhoroshko', now);
    const b = hitRatio('easy', 'kotyhoroshko', before);
    const normal = hitRatio('normal', 'kotyhoroshko', now);
    console.log(`easy kotyhoroshko: ${(a * 100).toFixed(0)}% now vs ${(b * 100).toFixed(0)}% before; normal ${(normal * 100).toFixed(0)}%`);
    expect(a).toBeLessThanOrEqual(b + 0.03);
    expect(a).toBeLessThan(normal);
  });
});
