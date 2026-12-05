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
  hpColor,
  KILL_FEED_FADE_MS,
  KILL_FEED_MS,
  KillFeed,
  needsHealMarker,
  parseMap,
  pushKill,
  SELF_KILL_LABEL,
  showAllyBar,
  showName,
  type GameEvent,
} from '../src';

const OPEN = ['##########', '#........#', '#........#', '#........#', '#........#', '##########'];

function setup() {
  const world = createWorld(createDefaultConfig(), parseMap(OPEN, 4));
  const me = addTank(world, { team: 0, hullId: 'medium', weaponId: 'mavka', spawn: { x: 6, y: 6, angle: 0 } });
  const ally = addTank(world, { team: 0, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 10, y: 6, angle: 0 } });
  const enemy = addTank(world, { team: 1, hullId: 'medium', weaponId: 'vii', spawn: { x: 30, y: 6, angle: 0 } });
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

  it('color goes green → yellow → red', () => {
    const c = { r: 0, g: 0, b: 0 };
    hpColor(1, c);
    expect(c.g).toBeGreaterThan(c.r); // green
    hpColor(0.5, c);
    expect(c.r).toBeCloseTo(1);
    expect(c.g).toBeGreaterThan(0.8); // yellow
    hpColor(0.05, c);
    expect(c.r).toBeGreaterThan(0.9);
    expect(c.g).toBeLessThan(0.3); // red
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
  it('a Kill event adds a row with names, turret and team colors; mine is highlighted', () => {
    const { world, me, ally, enemy } = setup();
    names[me.id] = 'Я';
    names[enemy.id] = 'Бот 3';
    names[ally.id] = 'Друг';
    const feed = new KillFeed();
    pushKill(feed, world, killEvent(ally.id, enemy.id, 'vii'), nameOf, me.id, me.team, 0);
    const e = feed.entries[0]!;
    expect(e.state).toBe(FeedState.Shown);
    expect([e.killer, e.weapon, e.victim]).toEqual(['Бот 3', world.config.weapons.vii!.name, 'Друг']);
    expect(e.killerAlly).toBe(false);
    expect(e.victimAlly).toBe(true);
    expect(e.mine).toBe(false);

    pushKill(feed, world, killEvent(enemy.id, me.id, 'mavka'), nameOf, me.id, me.team, 100);
    expect(feed.entries[0]!.mine).toBe(true); // newest first
    expect(feed.entries[0]!.killerAlly).toBe(true);
    expect(feed.entries[1]!.victim).toBe('Друг');
  });

  it('afterburn kills are credited to the killer turret', () => {
    const { world, me, enemy } = setup();
    const feed = new KillFeed();
    pushKill(feed, world, killEvent(enemy.id, me.id, 'burn'), nameOf, me.id, me.team, 0);
    expect(feed.entries[0]!.weapon).toBe(world.config.weapons.mavka!.name);
  });

  it('self-destruct / fall: victim only, no killer', () => {
    const { world, me, ally } = setup();
    const feed = new KillFeed();
    pushKill(feed, world, killEvent(ally.id, -1, ''), nameOf, me.id, me.team, 0);
    pushKill(feed, world, killEvent(me.id, me.id, 'mavka'), nameOf, me.id, me.team, 0);
    for (const e of feed.entries.slice(0, 2)) {
      expect(e.killer).toBe('');
      expect(e.weapon).toBe(SELF_KILL_LABEL);
    }
    expect(feed.entries[0]!.mine).toBe(true);
  });

  it('keeps at most 5 rows, the oldest is pushed out', () => {
    const feed = new KillFeed();
    for (let i = 0; i < 7; i++) feed.push(i, 'k', false, `v${i}`, true, 'w', false);
    expect(feed.entries.length).toBe(5);
    expect(feed.count).toBe(5);
    expect(feed.entries.map((e) => e.victim)).toEqual(['v6', 'v5', 'v4', 'v3', 'v2']);
  });

  it('rows fade and disappear by time; version bumps only on change', () => {
    const feed = new KillFeed();
    feed.push(0, 'k', false, 'v', true, 'w', false);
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
