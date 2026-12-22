import { describe, expect, it } from 'vitest';
import {
  addTank,
  createDefaultConfig,
  createWorld,
  damageTank,
  EventType,
  FeedState,
  healsAllies,
  healTargetOf,
  KILL_FEED_FADE_MS,
  KILL_FEED_MS,
  KillFeed,
  needsHealMarker,
  parseMap,
  pushKill,
  SELF_KILL_LABEL,
  showAllyBar,
  showName,
  NEUTRAL_TEAM_COLOR,
  TEAM_COLORS,
  TEAM_DUMMY,
  teamRgb,
  type GameEvent,
} from '../src';

const OPEN = ['##########', '#........#', '#........#', '#........#', '#........#', '##########'];

function setup() {
  const world = createWorld(createDefaultConfig(), parseMap(OPEN, 4));
  const me = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'mavka', spawn: { x: 6, y: 6, angle: 0 } });
  const ally = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 10, y: 6, angle: 0 } });
  const enemy = addTank(world, { team: 1, hullId: 'kharakternyk', weaponId: 'vii', spawn: { x: 30, y: 6, angle: 0 } });
  return { world, me, ally, enemy };
}

const names: Record<number, string> = {};
const nameOf = (id: number) => names[id] ?? `#${id}`;

function killEvent(tankId: number, sourceId: number, weaponId: string): GameEvent {
  return { type: EventType.Kill, x: 0, y: 0, z: 0, x2: 0, y2: 0, z2: 0, tankId, sourceId, value: 0, weaponId };
}

describe('ally HP bars', () => {
  it('only over allies: not over enemies, not over the own tank', () => {
    const { me, ally, enemy } = setup();
    expect(showAllyBar(ally, me, 'always')).toBe(true);
    expect(showAllyBar(enemy, me, 'always')).toBe(false);
    expect(showAllyBar(me, me, 'always')).toBe(false);
    ally.alive = false;
    expect(showAllyBar(ally, me, 'always')).toBe(false);
  });

  it('"only after damage" hides full-HP allies', () => {
    const { world, me, ally, enemy } = setup();
    expect(showAllyBar(ally, me, 'damaged')).toBe(false);
    damageTank(world, ally, 10, enemy.id, 'vii');
    expect(showAllyBar(ally, me, 'damaged')).toBe(true);
    expect(showAllyBar(enemy, me, 'damaged')).toBe(false);
  });

  it('names and bar fills are the team color (TEAM_COLORS) for allies and enemies, whoever looks', () => {
    const { world, me, ally, enemy } = setup();
    const hex = (t: { team: number }) => {
      const c = teamRgb(t.team, { r: 0, g: 0, b: 0 });
      return '#' + [c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    };
    // blue viewer: blue ally bar + name, red enemy name
    expect(hex(ally)).toBe(TEAM_COLORS[0]);
    expect(hex(enemy)).toBe(TEAM_COLORS[1]);
    // red viewer: its red ally is red, the blue tanks (now enemies) stay blue
    const redAlly = addTank(world, { team: 1, hullId: 'kharakternyk', weaponId: 'vii', spawn: { x: 26, y: 6, angle: 0 } });
    expect(showAllyBar(redAlly, enemy, 'always')).toBe(true);
    expect(hex(redAlly)).toBe(TEAM_COLORS[1]);
    expect(hex(me)).toBe(TEAM_COLORS[0]);
    // HP does not change the color (the bar length shows it)
    damageTank(world, ally, ally.hp - 1, enemy.id, 'vii');
    expect(hex(ally)).toBe(TEAM_COLORS[0]);
    // practice dummies: neutral
    expect(hex({ team: TEAM_DUMMY })).toBe(NEUTRAL_TEAM_COLOR);
  });

  it('names: everyone else within range, far ones hidden', () => {
    const { me, ally, enemy } = setup();
    expect(showName(enemy, me, 20 * 20)).toBe(true);
    expect(showName(ally, me, 20 * 20)).toBe(true);
    expect(showName(me, me, 0)).toBe(false);
    expect(showName(enemy, me, 500 * 500)).toBe(false);
  });
});

describe('healing markers (by onHit data)', () => {
  it('heal weapons are found by data', () => {
    const cfg = createDefaultConfig();
    const healers = Object.values(cfg.weapons).filter(healsAllies).map((w) => w.id);
    expect(healers).toEqual(Object.values(cfg.weapons).filter((w) => w.onHit.some((e) => 'heal' in e)).map((w) => w.id));
    expect(healers.length).toBeGreaterThan(0);
  });

  it('"needs healing" mark only for a heal weapon and only on wounded allies', () => {
    const { world, me, ally, enemy } = setup();
    const heal = world.config.weapons.mavka!;
    const noHeal = world.config.weapons.kotyhoroshko!;
    expect(needsHealMarker(ally, me, heal)).toBe(false); // full HP
    damageTank(world, ally, 10, enemy.id, 'vii');
    expect(needsHealMarker(ally, me, heal)).toBe(true);
    expect(needsHealMarker(ally, me, noHeal)).toBe(false);
    damageTank(world, enemy, 10, me.id, 'mavka');
    expect(needsHealMarker(enemy, me, heal)).toBe(false);
  });

  it('the healed ally is the locked target of a firing heal weapon', () => {
    const { world, me, ally, enemy } = setup();
    const w = world.config.weapons.mavka!;
    me.firing = true;
    me.beamTargetId = ally.id;
    expect(healTargetOf(me, w, world.tanks)).toBe(ally.id);
    me.beamTargetId = enemy.id;
    expect(healTargetOf(me, w, world.tanks)).toBe(-1);
    me.beamTargetId = ally.id;
    expect(healTargetOf(me, world.config.weapons.kotyhoroshko!, world.tanks)).toBe(-1);
    me.firing = false;
    expect(healTargetOf(me, w, world.tanks)).toBe(-1);
  });
});

describe('kill feed', () => {
  it('a Kill event adds a row with names, turret and blue / red teams; mine is highlighted', () => {
    const { world, me, ally, enemy } = setup();
    names[me.id] = 'Я';
    names[enemy.id] = 'Бот 3';
    names[ally.id] = 'Друг';
    const feed = new KillFeed();
    pushKill(feed, world, killEvent(ally.id, enemy.id, 'vii'), nameOf, me.id, 0);
    const e = feed.entries[0]!;
    expect(e.state).toBe(FeedState.Shown);
    expect([e.killer, e.weapon, e.victim]).toEqual(['Бот 3', world.config.weapons.vii!.name, 'Друг']);
    expect(e.killerTeam).toBe(enemy.team);
    expect(e.victimTeam).toBe(me.team);
    expect(e.mine).toBe(false);

    pushKill(feed, world, killEvent(enemy.id, me.id, 'mavka'), nameOf, me.id, 100);
    expect(feed.entries[0]!.mine).toBe(true); // newest first
    expect(feed.entries[0]!.killerTeam).toBe(me.team);
    expect(feed.entries[1]!.victim).toBe('Друг');
  });

  it('afterburn kills are credited to the killer turret', () => {
    const { world, me, enemy } = setup();
    const feed = new KillFeed();
    pushKill(feed, world, killEvent(enemy.id, me.id, 'burn'), nameOf, me.id, 0);
    expect(feed.entries[0]!.weapon).toBe(world.config.weapons.mavka!.name);
  });

  it('self-destruct / fall: victim only, no killer', () => {
    const { world, me, ally } = setup();
    const feed = new KillFeed();
    pushKill(feed, world, killEvent(ally.id, -1, ''), nameOf, me.id, 0);
    pushKill(feed, world, killEvent(me.id, me.id, 'mavka'), nameOf, me.id, 0);
    for (const e of feed.entries.slice(0, 2)) {
      expect(e.killer).toBe('');
      expect(e.weapon).toBe(SELF_KILL_LABEL);
    }
    expect(feed.entries[0]!.mine).toBe(true);
  });

  it('keeps at most 5 rows, the oldest is pushed out', () => {
    const feed = new KillFeed();
    for (let i = 0; i < 7; i++) feed.push(i, 'k', 1, `v${i}`, 0, 'w', false);
    expect(feed.entries.length).toBe(5);
    expect(feed.count).toBe(5);
    expect(feed.entries.map((e) => e.victim)).toEqual(['v6', 'v5', 'v4', 'v3', 'v2']);
  });

  it('rows fade and disappear by time; version bumps only on change', () => {
    const feed = new KillFeed();
    feed.push(0, 'k', 1, 'v', 0, 'w', false);
    const v0 = feed.version;
    expect(feed.update(1000)).toBe(false);
    expect(feed.version).toBe(v0);
    expect(feed.update(KILL_FEED_MS - KILL_FEED_FADE_MS + 1)).toBe(true);
    expect(feed.entries[0]!.state).toBe(FeedState.Fading);
    expect(feed.update(KILL_FEED_MS)).toBe(true);
    expect(feed.count).toBe(0);
    expect(feed.version).toBe(v0 + 2);
  });
});
