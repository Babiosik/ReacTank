import { describe, expect, it } from 'vitest';
import {
  addTank,
  ByteWriter,
  createDefaultConfig,
  createInput,
  createInputPacket,
  createMirrorWorld,
  createSnapshot,
  createWorld,
  decodeInputPacket,
  decodeSnapshot,
  encodeInputPacket,
  fireHitscan,
  INPUT_REDUNDANCY,
  loadMap,
  MAPS,
  parseMap,
  PoseHistory,
  Predictor,
  pushTank,
  quantizeInput,
  respawnTank,
  setInput,
  setupBattle,
  defaultMatchSettings,
  teamSeats,
  stepWorld,
  TEAM_DUMMY,
  TEAM_BLUE,
  updateBots,
  type InputFrame,
  type TankState,
  type World,
  resolveBotSkill,
  rollBotSeats,
  setLoadout,
} from '../src';
import { SKILL_RANK } from './bot-helpers';
import { battle, scriptInput } from './net-helpers';

function tankFields(t: TankState) {
  return [t.id, t.x, t.y, t.z, t.vz, t.angle, t.turretAngle, t.speed, t.hp, t.alive, t.reloadMs, t.energy, t.slowMs, t.burnDps, t.hullId, t.weaponId];
}

/** Builds an input packet the way the client does (last INPUT_REDUNDANCY frames). */
function packetFor(w: ByteWriter, history: InputFrame[], viewTick = 0): Uint8Array {
  const n = Math.min(INPUT_REDUNDANCY, history.length);
  return encodeInputPacket(w, history.slice(history.length - n), n, viewTick).slice();
}

describe('input packets', () => {
  it('round-trips and quantizes like the client predicts', () => {
    const w = new ByteWriter();
    const frames: InputFrame[] = [
      { seq: 7, throttle: 1, steer: -1, turret: 0.5, centerTurret: true, fire: false, aimTurret: false, aimAngle: 0 },
      { seq: 8, throttle: 0.333, steer: 0, turret: -0.5, centerTurret: false, fire: true, aimTurret: true, aimAngle: 1.25 },
    ];
    const pkt = createInputPacket();
    expect(decodeInputPacket(encodeInputPacket(w, frames, 2, 123.5), pkt)).toBe(true);
    expect(pkt.count).toBe(2);
    expect(pkt.viewTick).toBe(123.5);
    const q = quantizeInput(frames[1]!, createInput());
    expect(pkt.frames[1]!.throttle).toBe(q.throttle);
    expect(pkt.frames[0]).toMatchObject({ seq: 7, throttle: 1, steer: -1, centerTurret: true, fire: false });
    expect(pkt.frames[1]).toMatchObject({ seq: 8, fire: true });
  });

  it('rejects malformed packets and clamps axes', () => {
    const pkt = createInputPacket();
    const bad = (bytes: number[]) => decodeInputPacket(new Uint8Array(bytes), pkt);
    expect(bad([])).toBe(false);
    expect(bad([9, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0])).toBe(false); // wrong kind
    expect(bad([1, 0, 0, 0, 0, 0])).toBe(false); // zero inputs
    expect(bad([1, 0, 0, 0, 0, 9])).toBe(false); // too many
    expect(bad([1, 0, 0, 0, 0, 1, 1, 0, 0])).toBe(false); // truncated
    // two frames with the same seq
    expect(bad([1, 0, 0, 0, 0, 2, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe(false);
    // -128 is out of range for an axis: clamped to -1
    expect(bad([1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0x80, 0x7f, 0, 3, 0, 0])).toBe(true);
    expect(pkt.frames[0]!.throttle).toBe(-1);
    expect(pkt.frames[0]!.steer).toBe(1);
    expect(pkt.frames[0]!.fire && pkt.frames[0]!.centerTurret).toBe(true);
  });
});

describe('match server core', () => {
  it('seats humans in bot seats of the emptier team; bots come back when they leave', () => {
    const m = battle('sandbox', 1);
    const botCount = m.bots.bots.length;
    expect(botCount).toBe(10);
    const a = m.join('a')!;
    expect(a.tank).toBe(m.seats[0][0]);
    const b = m.join('b', { hullId: 'velet', weaponId: 'vii' })!;
    expect(b.tank.team).toBe(1); // fewer humans there
    expect(m.bots.bots.length).toBe(botCount - 2);
    expect(m.bots.bots.some((x) => x.tank === a.tank || x.tank === b.tank)).toBe(false);
    // a fresh spawn with the chosen loadout right away
    expect(b.tank.hullId).toBe('velet');
    expect(b.tank.weaponId).toBe('vii');
    expect(b.tank.hp).toBe(b.tank.maxHp);
    m.leave('b');
    expect(m.bots.bots.length).toBe(botCount - 1);
    expect(m.bots.bots.some((x) => x.tank === b.tank)).toBe(true);
    // preferred team while it has seats: 4 more on team 0, then the 5th goes to team 1
    for (let i = 0; i < 4; i++) expect(m.join(`p${i}`, { team: 0 })!.tank.team).toBe(0);
    expect(m.join('q', { team: 0 })!.tank.team).toBe(1);
    for (let i = 0; i < 4; i++) expect(m.join(`r${i}`)).not.toBeNull();
    expect(m.join('extra')).toBeNull();
  });

  it('ignores bad loadouts, rate-limits input spam and replays nothing twice', () => {
    const m = battle('sandbox', 1);
    const p = m.join('a')!;
    expect(m.requestLoadout('a', 'dummy', 'kotyhoroshko')).toBe(false);
    expect(m.requestLoadout('a', 'kharakternyk', 'nope')).toBe(false);
    expect(m.requestLoadout('a', 42, null)).toBe(false);
    const w = new ByteWriter();
    const frame = { seq: 1, throttle: 1, steer: 0, turret: 0, centerTurret: false, fire: false, aimTurret: false, aimAngle: 0 };
    let accepted = 0;
    for (let i = 0; i < 100; i++) if (m.receiveInput('a', packetFor(w, [{ ...frame, seq: i + 1 }]))) accepted++;
    expect(accepted).toBeLessThan(20);
    expect(p.rejectedPackets).toBeGreaterThan(80);
    // The same seq again is skipped (redundant copy).
    const before = p.qLen;
    m.step();
    m.step();
    m.receiveInput('a', packetFor(w, [{ ...frame, seq: 3 }]));
    expect(p.qLen).toBeLessThanOrEqual(before);
  });
});

describe('determinism through the network layer', () => {
  it('server (Match fed encoded input packets) == local world fed the same inputs, bit for bit', () => {
    const seed = 4242;
    const config = createDefaultConfig();
    // Reference: what the offline client runs.
    const def = MAPS.sandbox!;
    const ref = createWorld(config, loadMap(def), seed);
    const settings = defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, botSkillRank: SKILL_RANK.normal });
    const setup = setupBattle(ref, settings);
    // Match rolls its bots (identity + gear + aggression per team) from world.rng right after the setup
    const slots = [...setup.seats[0], ...setup.seats[1]];
    rollBotSeats(config, slots.map((t) => t.id), 1, ref.rng, undefined, slots.map((t) => t.team)).forEach(({ gear: g, identity }, i) => {
      setLoadout(ref, slots[i]!, g.hullId, g.weaponId, g.hullLevel, g.weaponLevel);
      slots[i]!.hp = slots[i]!.maxHp;
      setup.bots.bots.find((b) => b.tank === slots[i])!.profile = resolveBotSkill(config, settings.botSkillRank!, identity.aggression);
    });
    const refP = setup.seats[0][0]!;
    const refB = setup.seats[1][0]!;
    for (const t of [refP, refB]) setup.bots.bots.splice(setup.bots.bots.findIndex((x) => x.tank === t), 1);
    expect(teamSeats(settings, 1)).toBe(5);
    // Match.join seats a human with respawnTank (a fresh zone point from world.rng).
    respawnTank(ref, refP);
    respawnTank(ref, refB);

    const m = battle('sandbox', seed, 'normal');
    m.join('a');
    m.join('b');

    const w = new ByteWriter();
    const histA: InputFrame[] = [];
    const histB: InputFrame[] = [];
    const ia = createInput();
    const ib = createInput();
    for (let tick = 0; tick < 600; tick++) {
      scriptInput(tick, ia, 0);
      scriptInput(tick, ib, 3);
      const fa = { ...quantizeInput(ia, createInput()), seq: tick + 1 };
      const fb = { ...quantizeInput(ib, createInput()), seq: tick + 1 };
      histA.push(fa);
      histB.push(fb);
      expect(m.receiveInput('a', packetFor(w, histA))).toBe(true);
      expect(m.receiveInput('b', packetFor(w, histB))).toBe(true);
      m.step();

      setInput(refP, fa);
      setInput(refB, fb);
      updateBots(setup.bots, ref);
      stepWorld(ref);
    }
    expect(m.world.tick).toBe(ref.tick);
    expect(m.world.rng.state).toBe(ref.rng.state);
    for (let i = 0; i < ref.tanks.length; i++) expect(tankFields(m.world.tanks[i]!)).toEqual(tankFields(ref.tanks[i]!));
    // Something actually happened in 20 s of 5v5.
    expect(m.score[0] + m.score[1]).toBeGreaterThan(0);
  });

  it('two servers with the same seed and inputs send identical snapshot bytes', () => {
    const run = () => {
      const m = battle('arena', 99);
      m.join('a');
      const w = new ByteWriter();
      const hist: InputFrame[] = [];
      const out: number[] = [];
      for (let tick = 0; tick < 300; tick++) {
        hist.push({ ...scriptInput(tick, createInput()), seq: tick + 1 });
        m.receiveInput('a', packetFor(w, hist));
        m.step();
        if (m.snapshotDue()) {
          const s = m.snapshotFor(m.players.get('a')!);
          let h = 2166136261;
          for (const byte of s) h = Math.imul(h ^ byte, 16777619);
          out.push(h >>> 0);
        }
      }
      return out;
    };
    expect(run()).toEqual(run());
  });

  it('client decodes the snapshot close to the server state, and its prediction matches exactly', () => {
    const m = battle('sandbox', 5, 'easy');
    const p = m.join('a')!;
    const config = createDefaultConfig();
    const mirror = createMirrorWorld(config, m.welcome(p));
    const pred = new Predictor(mirror, p.tank.id);
    const snap = createSnapshot();
    const w = new ByteWriter();
    const input = createInput();
    let maxPos = 0;
    let maxAng = 0;
    let pushedMatches = 0;
    for (let tick = 0; tick < 450; tick++) {
      const frame = pred.step(scriptInput(tick, input));
      // Zero latency: the server gets the input right away.
      m.receiveInput('a', encodeInputPacket(w, [frame], 1, m.world.tick).slice());
      // Someone else's hit pushes us (server only): the predictor learns it from the snapshot.
      if (tick === 200) pushTank(p.tank, 0, 1, 8);
      m.step();
      expect(decodeSnapshot(m.snapshotFor(p), m.ids, snap)).toBe(true);
      expect(snap.own.ackSeq).toBe(frame.seq);
      for (let i = 0; i < snap.tankCount; i++) {
        const n = snap.tanks[i]!;
        const t = m.world.tanks[i]!;
        expect(n.id).toBe(t.id);
        expect(n.alive).toBe(t.alive);
        maxPos = Math.max(maxPos, Math.abs(n.x - t.x), Math.abs(n.y - t.y), Math.abs(n.z - t.z));
        maxAng = Math.max(maxAng, Math.abs(Math.sin((n.angle - t.angle) / 2)) * 2);
      }
      // Without other influences the prediction lands exactly where the server is.
      pred.reconcile(snap);
      if (pred.lastCorrection === 0) {
        const a = pred.tank;
        const b = p.tank;
        expect([a.x, a.y, a.z, a.angle, a.sideSpeed, a.angVel, a.swayPitch, a.swayRoll, a.swayPitchVel, a.tiltPitch, a.grounded]).toEqual([
          b.x, b.y, b.z, b.angle, b.sideSpeed, b.angVel, b.swayPitch, b.swayRoll, b.swayPitchVel, b.tiltPitch, b.grounded,
        ]);
        if (tick > 200 && tick < 215 && b.sideSpeed !== 0) pushedMatches++;
      }
    }
    // Right after the push (still sliding sideways) the prediction is exact again.
    expect(pushedMatches).toBeGreaterThan(0);
    expect(maxPos).toBeLessThanOrEqual(0.0026);
    expect(maxAng).toBeLessThan(1e-4);
    // Bots bumping into us (and their shots) cause the only corrections.
    expect(pred.corrections).toBeLessThan(60);
  });
});

describe('hitscan lag compensation', () => {
  // Open 64 x 32 m field.
  const OPEN = ['################', '#..............#', '#..............#', '#..............#', '#..............#', '#..............#', '#..............#', '################'];

  function scene(): { world: World; shooter: TankState; target: TankState; history: PoseHistory } {
    const world = createWorld(createDefaultConfig(), parseMap(OPEN, 4), 1);
    const shooter = addTank(world, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'vii', spawn: { x: 8, y: 16, angle: 0 } });
    const target = addTank(world, { team: TEAM_DUMMY, hullId: 'vovkulaka', weaponId: 'kotyhoroshko', spawn: { x: 40, y: 16, angle: Math.PI / 2 } });
    const history = new PoseHistory(world.tanks.length);
    history.record(world);
    // The target drives sideways (+y) at full speed for 8 ticks.
    target.speed = world.config.hulls.vovkulaka!.maxSpeed;
    for (let i = 0; i < 8; i++) {
      setInput(target, { ...createInput(), throttle: 1 });
      stepWorld(world);
      history.record(world);
    }
    return { world, shooter, target, history };
  }

  it('hits the target where the shooter saw it (rewound to the view tick)', () => {
    const { world, shooter, target, history } = scene();
    expect(target.y - 16).toBeGreaterThan(1.5);
    // The client drew the target at tick 1 (still near y = 16) and fired straight at it.
    history.viewTickOf = () => 1;
    world.lagComp = history;
    const hp = target.hp;
    fireHitscan(world, shooter, world.config.weapons.vii!);
    expect(target.hp).toBeLessThan(hp);
    // Restored afterwards.
    expect(target.y - 16).toBeGreaterThan(1.5);
  });

  it('misses without compensation, and never rewinds past MAX_REWIND_MS', () => {
    const { world, shooter, target, history } = scene();
    const hp = target.hp;
    fireHitscan(world, shooter, world.config.weapons.vii!);
    expect(target.hp).toBe(hp);
    history.viewTickOf = () => world.tick - 100; // far older than the history: clamped, still a miss
    world.lagComp = history;
    fireHitscan(world, shooter, world.config.weapons.vii!);
    expect(target.hp).toBe(hp);
  });
});

describe('server performance', () => {
  it('2 players + 8 bots on the sandbox: ms per tick and snapshot size', () => {
    const m = battle('sandbox', 2024, 'hard');
    const a = m.join('a', { weaponId: 'perun' })!;
    const b = m.join('b', { weaponId: 'didky' })!;
    expect(m.bots.bots.length).toBe(8);
    const w = new ByteWriter();
    const ha: InputFrame[] = [];
    const hb: InputFrame[] = [];
    const TICKS = 1800; // 60 s
    let snapBytes = 0;
    let snapMax = 0;
    let snaps = 0;
    let eventBytes = 0;
    let maxProjectiles = 0;
    const t0 = performance.now();
    let worst = 0;
    for (let tick = 0; tick < TICKS; tick++) {
      const s = performance.now();
      ha.push({ ...scriptInput(tick, createInput(), 1), seq: tick + 1 });
      hb.push({ ...scriptInput(tick, createInput(), 5), seq: tick + 1 });
      m.receiveInput('a', packetFor(w, ha));
      m.receiveInput('b', packetFor(w, hb));
      m.step();
      if (m.snapshotDue()) {
        for (const p of [a, b]) {
          const n = m.snapshotFor(p).length;
          snapBytes += n;
          snapMax = Math.max(snapMax, n);
          snaps++;
        }
        eventBytes += m.takeEvents()?.length ?? 0;
      }
      maxProjectiles = Math.max(maxProjectiles, m.world.projectiles.filter((x) => x.active).length);
      worst = Math.max(worst, performance.now() - s);
    }
    const msPerTick = (performance.now() - t0) / TICKS;
    const avg = snapBytes / snaps;
    console.log(
      `server: ${msPerTick.toFixed(3)} ms/tick avg (worst ${worst.toFixed(2)} ms), snapshot ${avg.toFixed(0)} B avg / ${snapMax} B max ` +
        `(${m.world.tanks.length} tanks, up to ${maxProjectiles} shells), ` +
        `downstream ≈ ${(((avg * 15 + (eventBytes / TICKS) * 30) * 8) / 1000).toFixed(1)} kbit/s per client`,
    );
    expect(snapMax).toBeLessThan(2048);
    expect(avg).toBeLessThan(1024);
    expect(msPerTick).toBeLessThan(5);
  });
});
