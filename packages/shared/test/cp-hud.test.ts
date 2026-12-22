import { describe, expect, it } from 'vitest';
import {
  addTank,
  cpCallout,
  cpFeedRow,
  cpSound,
  createDefaultConfig,
  createWorld,
  defaultSpawnChoice,
  enablePoints,
  EventType,
  loadMap,
  pointStatuses,
  RESERVED_KEYS,
  SCHEMES,
  CONTROL_SCHEMES,
  schemeCodes,
  SFX,
  shownSpawnChoice,
  SPAWN_AUTO,
  SPAWN_BASE,
  SPAWN_PICK_KEYS,
  spawnOptions,
  stepSpawnChoice,
  POINT_TEAM_SHIFT,
  type EventTypeId,
} from '../src';
import { cpMap } from './cp-helpers';

const ev = (type: EventTypeId, k: number, team: number) => ({ type, value: k | (team << POINT_TEAM_SHIFT) });
const letters = ['A', 'B', 'C'];

describe('control points HUD (hud/cp.ts)', () => {
  it('feed rows, callouts and sounds by the viewer team', () => {
    expect(cpFeedRow(ev(EventType.PointCapture, 1, 0), letters)).toEqual({ team: 0, text: 'Сині захопили точку B' });
    expect(cpFeedRow(ev(EventType.PointNeutralize, 2, 1), letters)).toEqual({ team: 1, text: 'Точку C нейтралізовано' });
    expect(cpFeedRow({ type: EventType.Kill, value: 0 }, letters)).toBeNull();
    expect(cpCallout(ev(EventType.PointCapture, 0, 0), 0, letters)).toBe('Точку A захоплено!');
    expect(cpCallout(ev(EventType.PointCapture, 0, 1), 0, letters)).toBe('Ворог захопив точку A');
    expect(cpCallout(ev(EventType.PointNeutralize, 0, 1), 0, letters)).toBe('Точку A втрачено!');
    expect(cpCallout(ev(EventType.PointNeutralize, 0, 0), 0, letters)).toBe('');
    expect(cpSound(ev(EventType.PointCapture, 0, 0), 0)).toBe(SFX.pointCapture);
    expect(cpSound(ev(EventType.PointCapture, 0, 1), 0)).toBe(SFX.pointLost);
    expect(cpSound(ev(EventType.PointNeutralize, 0, 0), 0)).toBe(SFX.pointNeutral);
  });

  it('point panel: owner, progress of the leading team, capturing / contested', () => {
    const world = createWorld(createDefaultConfig(), loadMap(cpMap()), 1);
    expect(pointStatuses(world.points)).toEqual([]);
    enablePoints(world);
    const [a, b, c] = world.points.points;
    a!.owner = 0;
    a!.progress = 1;
    b!.owner = 0;
    b!.progress = 0.4;
    b!.inside[1] = 2;
    c!.progress = -0.25;
    c!.inside[0] = 1;
    c!.inside[1] = 1;
    const rows = pointStatuses(world.points);
    expect(rows[0]).toMatchObject({ letter: 'A', owner: 0, fill: 1, fillTeam: 0, capturing: false, contested: false });
    expect(rows[1]).toMatchObject({ owner: 0, fill: 0.4, fillTeam: 0, capturing: true });
    expect(rows[2]).toMatchObject({ owner: -1, fill: 0.25, fillTeam: 1, capturing: false, contested: true });
  });
});

describe('respawn place picker (hud/spawnpick.ts)', () => {
  it('the base and own points; attacked ones not pickable; default = nearest free; Q / E cycle', () => {
    const world = createWorld(createDefaultConfig(), loadMap(cpMap()), 1);
    addTank(world, { team: 0, hullId: 'chumak', weaponId: 'perun', spawn: world.map.zones[0][0]! });
    enablePoints(world);
    const [a, b, c] = world.points.points;
    expect(spawnOptions(world, 0).map((o) => o.choice)).toEqual([SPAWN_BASE]);
    for (const p of [a!, c!]) {
      p.owner = 0;
      p.progress = 1;
    }
    b!.owner = 1;
    c!.attacked = true;
    const opts = spawnOptions(world, 0);
    expect(opts.map((o) => [o.choice, o.letter, o.available])).toEqual([[SPAWN_BASE, '', true], [0, 'A', true], [2, 'C', false]]);
    // died next to C: C is attacked, so A
    expect(defaultSpawnChoice(opts, c!.x, c!.y)).toBe(0);
    expect(shownSpawnChoice(opts, SPAWN_AUTO, c!.x, c!.y)).toBe(0);
    expect(shownSpawnChoice(opts, SPAWN_BASE, c!.x, c!.y)).toBe(SPAWN_BASE);
    // a pick that became unavailable shows the default
    expect(shownSpawnChoice(opts, 2, c!.x, c!.y)).toBe(0);
    expect(stepSpawnChoice(opts, 0, 1)).toBe(SPAWN_BASE);
    expect(stepSpawnChoice(opts, SPAWN_BASE, 1)).toBe(0);
    expect(stepSpawnChoice(opts, SPAWN_BASE, -1)).toBe(0);
    c!.attacked = false;
    expect(defaultSpawnChoice(spawnOptions(world, 0), c!.x, c!.y)).toBe(2);
  });

  it('Q / E are reserved: no control scheme uses them', () => {
    expect(SPAWN_PICK_KEYS).toEqual(['KeyQ', 'KeyE']);
    expect(RESERVED_KEYS).toEqual(expect.arrayContaining(['KeyQ', 'KeyE']));
    for (const id of CONTROL_SCHEMES) for (const k of SPAWN_PICK_KEYS) expect(schemeCodes(SCHEMES[id])).not.toContain(k);
  });
});
