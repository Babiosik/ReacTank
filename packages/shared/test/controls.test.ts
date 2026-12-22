import { describe, expect, it } from 'vitest';
import {
  addTank,
  CONTROL_SCHEMES,
  createDefaultConfig,
  createInput,
  createInputPacket,
  createWorld,
  decodeInputPacket,
  encodeInputPacket,
  createInputFrame,
  ByteWriter,
  DEFAULT_SCHEME,
  MOUSE_MAX_LEAD,
  MOUSE_RAD_PER_PX,
  MouseAim,
  parseMap,
  quantizeInput,
  sampleScheme,
  SCHEMES,
  setInput,
  stepWorld,
  TICK_RATE,
  wrapAngle,
  type ControlSchemeId,
  type SchemeExtras,
  type TankInput,
} from '../src';

const NO_EXTRAS: SchemeExtras = { centerPressed: false, mouseFire: false, aimAngle: null };

function press(scheme: ControlSchemeId, codes: string[], extras: Partial<SchemeExtras> = {}): TankInput {
  const down = new Set(codes);
  return sampleScheme(SCHEMES[scheme], (c) => down.has(c), { ...NO_EXTRAS, ...extras }, createInput());
}

type Expect = Partial<TankInput>;
/** Per scheme: key → the input it alone produces. */
const TABLE: Record<ControlSchemeId, [string, Expect][]> = {
  tanki: [
    ['KeyW', { throttle: 1 }],
    ['KeyS', { throttle: -1 }],
    ['KeyA', { steer: -1 }],
    ['KeyD', { steer: 1 }],
    ['Comma', { turret: -1 }],
    ['Period', { turret: 1 }],
    ['Space', { fire: true }],
  ],
  'wasd-arrows': [
    ['KeyW', { throttle: 1 }],
    ['KeyS', { throttle: -1 }],
    ['KeyA', { steer: -1 }],
    ['KeyD', { steer: 1 }],
    ['ArrowLeft', { turret: -1 }],
    ['ArrowRight', { turret: 1 }],
    ['Space', { fire: true }],
  ],
  'arrows-zxc': [
    ['ArrowUp', { throttle: 1 }],
    ['ArrowDown', { throttle: -1 }],
    ['ArrowLeft', { steer: -1 }],
    ['ArrowRight', { steer: 1 }],
    ['KeyZ', { turret: -1 }],
    ['KeyX', { turret: 1 }],
    ['Space', { fire: true }],
  ],
  mouse: [
    ['KeyW', { throttle: 1 }],
    ['KeyS', { throttle: -1 }],
    ['KeyA', { steer: -1 }],
    ['KeyD', { steer: 1 }],
    ['Space', { fire: true }],
  ],
};

const IDLE: TankInput = createInput();

describe('control schemes', () => {
  it('defaults new players to WASD + arrows', () => {
    expect(DEFAULT_SCHEME).toBe('wasd-arrows');
  });

  for (const id of CONTROL_SCHEMES) {
    it(`${id}: every key gives the right TankInput`, () => {
      for (const [code, want] of TABLE[id]) expect(press(id, [code]), `${id} ${code}`).toEqual({ ...IDLE, ...want });
      expect(press(id, [])).toEqual(IDLE);
      // keys of the other schemes do nothing here
      const own = new Set(TABLE[id].map(([c]) => c));
      const foreign = ['KeyZ', 'KeyX', 'Comma', 'Period', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyW', 'KeyA'].filter(
        (c) => !own.has(c) && !SCHEMES[id].center.includes(c),
      );
      for (const c of foreign) expect(press(id, [c]), `${id} ${c}`).toEqual(IDLE);
    });
  }

  it('center keys start centering (edge from the input layer), only on keyboard aim', () => {
    for (const id of ['tanki', 'wasd-arrows', 'arrows-zxc'] as const) {
      expect(SCHEMES[id].center.length).toBeGreaterThan(0);
      expect(press(id, SCHEMES[id].center as string[], { centerPressed: true }).centerTurret).toBe(true);
    }
  });

  it('opposite keys cancel', () => {
    expect(press('wasd-arrows', ['KeyW', 'KeyS', 'ArrowLeft', 'ArrowRight'])).toEqual(IDLE);
  });

  it('mouse scheme: absolute aim while captured, left button fires', () => {
    expect(press('mouse', [], { aimAngle: 1.5, mouseFire: true })).toEqual({ ...IDLE, aimTurret: true, aimAngle: 1.5, fire: true });
    // not captured: no aim, no mouse fire
    expect(press('mouse', [], { aimAngle: null, mouseFire: false })).toEqual(IDLE);
    // keyboard schemes ignore the mouse entirely
    expect(press('wasd-arrows', [], { aimAngle: 1.5, mouseFire: true })).toEqual(IDLE);
  });
});

describe('mouse aim tracker', () => {
  it('turns by sensitivity and never leads the turret by more than MOUSE_MAX_LEAD', () => {
    const aim = new MouseAim();
    aim.reset(0);
    aim.move(100, 1, 0);
    expect(aim.angle).toBeCloseTo(100 * MOUSE_RAD_PER_PX);
    aim.move(100, 2, 0);
    expect(aim.angle).toBeCloseTo(300 * MOUSE_RAD_PER_PX);
    aim.move(1e6, 1, 0);
    expect(aim.angle).toBeCloseTo(MOUSE_MAX_LEAD);
    aim.move(-1e6, 1, 3);
    expect(wrapAngle(aim.angle - 3)).toBeCloseTo(-MOUSE_MAX_LEAD);
  });
});

describe('absolute turret aim in the sim', () => {
  const SMALL = ['######', '#....#', '#....#', '#....#', '#....#', '######'];
  const rate = createDefaultConfig().weapons.kotyhoroshko!.turretTurnRate;

  function tankAt(angle: number) {
    const world = createWorld(createDefaultConfig(), parseMap(SMALL, 4));
    const tank = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 12, y: 12, angle } });
    return { world, tank };
  }

  it('turns the shortest way, limited by turretTurnRate', () => {
    const { world, tank } = tankAt(0);
    // target just past -π: shortest way is clockwise (negative), not 340° around
    setInput(tank, { ...createInput(), aimTurret: true, aimAngle: wrapAngle(-Math.PI + 0.3) });
    stepWorld(world);
    expect(tank.turretAngle).toBeLessThan(0);
    expect(Math.abs(tank.turretAngle)).toBeCloseTo(rate / TICK_RATE, 5);
    // a small target is reached and held exactly
    setInput(tank, { ...createInput(), aimTurret: true, aimAngle: 0.01 });
    for (let i = 0; i < TICK_RATE; i++) stepWorld(world);
    expect(tank.turretAngle).toBeCloseTo(0.01, 9);
  });

  it('is relative to the hull: steering turns the turret with it, no drift back afterwards', () => {
    const { world, tank } = tankAt(0.5);
    setInput(tank, { ...createInput(), aimTurret: true, aimAngle: 0.3 });
    for (let i = 0; i < TICK_RATE; i++) stepWorld(world);
    expect(tank.turretAngle).toBeCloseTo(0.3, 9);
    setInput(tank, { ...createInput(), aimTurret: true, aimAngle: 0.3, steer: 1 });
    for (let i = 0; i < TICK_RATE; i++) {
      stepWorld(world);
      expect(tank.turretAngle).toBeCloseTo(0.3, 9);
    }
    expect(tank.angle).not.toBeCloseTo(0.5, 1);
    setInput(tank, { ...createInput(), aimTurret: true, aimAngle: 0.3 });
    // Turn inertia: the hull coasts a few ticks after the steer is released.
    for (let i = 0; i < 6; i++) stepWorld(world);
    const heading = tank.angle;
    for (let i = 0; i < TICK_RATE; i++) stepWorld(world);
    expect(tank.turretAngle).toBeCloseTo(0.3, 9);
    expect(tank.angle).toBe(heading);
  });

  it('overrides the rate axis and stops auto-centering', () => {
    const { world, tank } = tankAt(0);
    setInput(tank, { ...createInput(), centerTurret: true, turret: 1, aimTurret: true, aimAngle: -0.2 });
    for (let i = 0; i < TICK_RATE; i++) stepWorld(world);
    expect(tank.turretAngle).toBeCloseTo(-0.2, 9);
    expect(tank.centering).toBe(false);
  });

  it('is deterministic through the wire: predicted (quantized) == server (decoded)', () => {
    const client = tankAt(0);
    const server = tankAt(0);
    const w = new ByteWriter();
    const pkt = createInputPacket();
    const frame = createInputFrame();
    for (let i = 0; i < 200; i++) {
      const raw: TankInput = { ...createInput(), throttle: 1, steer: i % 40 < 20 ? 1 : -0.5, aimTurret: true, aimAngle: Math.sin(i * 0.05) * 4 };
      setInput(client.tank, quantizeInput(raw, createInput()));
      Object.assign(frame, raw, { seq: i + 1 });
      expect(decodeInputPacket(encodeInputPacket(w, [frame], 1, i), pkt)).toBe(true);
      setInput(server.tank, pkt.frames[0]!);
      stepWorld(client.world);
      stepWorld(server.world);
    }
    expect(client.tank.turretAngle).toBe(server.tank.turretAngle);
    expect(client.tank.x).toBe(server.tank.x);
    expect(client.tank.angle).toBe(server.tank.angle);
  });
});
