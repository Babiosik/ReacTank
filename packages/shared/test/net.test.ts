import { describe, expect, it } from 'vitest';
import {
  addTank,
  BOT_PROFILES,
  ByteWriter,
  ClockSync,
  createDefaultConfig,
  createInput,
  createInputPacket,
  createMirrorWorld,
  createRng,
  createSnapshot,
  createWorld,
  decodeEvents,
  decodeInputPacket,
  decodeSnapshot,
  encodeInputPacket,
  EventQueue,
  EventType,
  fireHitscan,
  INPUT_REDUNDANCY,
  INTERP_DELAY_TICKS,
  Match,
  MAPS,
  parseMap,
  PoseHistory,
  Predictor,
  quantizeInput,
  rngNext,
  setInput,
  setupBattle,
  defaultMatchSettings,
  teamSeats,
  SnapshotBuffer,
  STEP_MS,
  stepWorld,
  TEAM_DUMMY,
  TEAM_PLAYERS,
  updateBots,
  type InputFrame,
  type NetEvent,
  type Snapshot,
  type TankInput,
  type TankState,
  type World,
} from '../src';

function battle(mapId: string, seed: number, botDifficulty: 'easy' | 'normal' | 'hard' = 'normal'): Match {
  return new Match({ settings: defaultMatchSettings({ mapId, botDifficulty, killLimit: undefined }), seed });
}

/** Scripted driving: forward, turns, turret, reverse, stops; deterministic per tick. */
function scriptInput(tick: number, out: TankInput, variant = 0): TankInput {
  const phase = Math.floor(tick / 45 + variant) % 8;
  out.throttle = [1, 1, 1, 0, -1, 1, 0.5, 0][phase]!;
  out.steer = [0, 0.6, -1, 0, 0.4, 0, -0.3, 0][phase]!;
  out.turret = [0, 0, 1, -1, 0, 0.5, 0, 0][phase]!;
  out.centerTurret = tick % 97 === 0;
  out.fire = tick % 23 < 3;
  out.aimTurret = phase >= 6;
  out.aimAngle = tick * 0.05 - 2;
  return out;
}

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
    const b = m.join('b', { hullId: 'heavy', weaponId: 'vii' })!;
    expect(b.tank.team).toBe(1); // fewer humans there
    expect(m.bots.bots.length).toBe(botCount - 2);
    expect(m.bots.bots.some((x) => x.tank === a.tank || x.tank === b.tank)).toBe(false);
    // a fresh spawn with the chosen loadout right away
    expect(b.tank.hullId).toBe('heavy');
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
    expect(m.requestLoadout('a', 'medium', 'nope')).toBe(false);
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
    const ref = createWorld(config, parseMap(def.rows, def.cellSize), seed);
    const settings = defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined });
    const setup = setupBattle(ref, settings, BOT_PROFILES.normal!);
    const refP = setup.seats[0][0]!;
    const refB = setup.seats[1][0]!;
    for (const t of [refP, refB]) setup.bots.bots.splice(setup.bots.bots.findIndex((x) => x.tank === t), 1);
    expect(teamSeats(settings, 1)).toBe(5);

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
    const m = battle('sandbox', 5);
    const p = m.join('a')!;
    const config = createDefaultConfig();
    const mirror = createMirrorWorld(config, m.welcome(p));
    const pred = new Predictor(mirror, p.tank.id);
    const snap = createSnapshot();
    const w = new ByteWriter();
    const input = createInput();
    let maxPos = 0;
    let maxAng = 0;
    for (let tick = 0; tick < 450; tick++) {
      const frame = pred.step(scriptInput(tick, input));
      // Zero latency: the server gets the input right away.
      m.receiveInput('a', encodeInputPacket(w, [frame], 1, m.world.tick).slice());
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
        expect([pred.tank.x, pred.tank.y, pred.tank.z, pred.tank.angle]).toEqual([p.tank.x, p.tank.y, p.tank.z, p.tank.angle]);
      }
    }
    expect(maxPos).toBeLessThanOrEqual(0.0026);
    expect(maxAng).toBeLessThan(1e-4);
    // Bots bumping into us (and their shots) cause the only corrections.
    expect(pred.corrections).toBeLessThan(60);
  });
});

/** A one-way link with latency and jitter that keeps order (like a TCP stream). */
class Link {
  private q: { at: number; data: Uint8Array }[] = [];
  private last = 0;
  constructor(
    private readonly latency: number,
    private readonly jitter: number,
    private readonly rng = createRng(17),
  ) {}
  send(now: number, data: Uint8Array): void {
    const at = Math.max(this.last, now + this.latency + (rngNext(this.rng) * 2 - 1) * this.jitter);
    this.last = at;
    this.q.push({ at, data: data.slice() });
  }
  receive(now: number, out: (d: Uint8Array) => void): void {
    while (this.q.length && this.q[0]!.at <= now) out(this.q.shift()!.data);
  }
}

describe('reconciliation under latency', () => {
  it('150 ms RTT with jitter: the drawn own tank never jumps and ends where the server has it', () => {
    const m = battle('sandbox', 11);
    const p = m.join('a', { hullId: 'light', weaponId: 'kotyhoroshko' })!;
    m.step();
    const config = createDefaultConfig();
    const pred = new Predictor(createMirrorWorld(config, m.welcome(p)), p.tank.id);
    const up = new Link(75, 25, createRng(1));
    const down = new Link(75, 25, createRng(2));
    const clock = new ClockSync();
    const snap = createSnapshot();
    const w = new ByteWriter();
    const send: InputFrame[] = [];
    const input = createInput();
    const pose = { x: 0, y: 0, z: 0, angle: 0, turretAngle: 0 };

    const DRIVE_MS = 15000;
    const END_MS = DRIVE_MS + 2500;
    const FRAME_MS = 1000 / 60;
    const SERVER_PHASE = 7;
    let serverNext = SERVER_PHASE;
    let frameNext = 0;
    let acc = 0;
    let clientTick = 0;
    let lastPose: { x: number; y: number } | null = null;
    let maxExcess = 0;
    let maxCorrection = 0;
    let teleports = 0;
    /** Largest per-frame displacement caused by networking (reconcile + smoothing), not by driving. */
    let maxNetJump = 0;
    const maxSpeed = config.hulls.light!.maxSpeed;

    for (let now = 0; now <= END_MS; now += 0.5) {
      // server: deliver inputs, tick at 30 Hz
      if (now >= serverNext) {
        serverNext += STEP_MS;
        up.receive(now, (d) => m.receiveInput('a', d));
        m.step();
        if (m.snapshotDue()) down.send(now, m.snapshotFor(p));
      }
      // client: frames at 60 Hz, fixed 30 Hz ticks inside
      if (now >= frameNext) {
        frameNext += FRAME_MS;
        down.receive(now, (d) => {
          expect(decodeSnapshot(d, m.ids, snap)).toBe(true);
          clock.observe(snap.tick, now);
          const wasAlive = pred.tank.alive;
          const before = { ...pred.renderPose(acc / STEP_MS, pose) };
          pred.reconcile(snap);
          const after = pred.renderPose(acc / STEP_MS, pose);
          const jump = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
          if (wasAlive !== pred.tank.alive || pred.lastCorrection > 4) {
            // Death / respawn teleports are meant to snap.
            teleports++;
            lastPose = null;
          } else if (now > 1000) {
            maxCorrection = Math.max(maxCorrection, pred.lastCorrection);
            maxNetJump = Math.max(maxNetJump, jump);
          }
        });
        acc += FRAME_MS;
        while (acc >= STEP_MS) {
          acc -= STEP_MS;
          if (now < DRIVE_MS) scriptInput(clientTick, input);
          else Object.assign(input, createInput());
          input.fire = false;
          send.push(pred.step(input));
          if (send.length > INPUT_REDUNDANCY) send.shift();
          up.send(now, encodeInputPacket(w, send, send.length, clock.serverTick(now) - INTERP_DELAY_TICKS));
          clientTick++;
        }
        const ex = pred.err.x;
        const ey = pred.err.y;
        pred.smooth(FRAME_MS / 1000);
        maxNetJump = Math.max(maxNetJump, Math.hypot(pred.err.x - ex, pred.err.y - ey));
        pred.renderPose(acc / STEP_MS, pose);
        if (lastPose) {
          const moved = Math.hypot(pose.x - lastPose.x, pose.y - lastPose.y);
          maxExcess = Math.max(maxExcess, moved - (maxSpeed * FRAME_MS) / 1000);
        }
        lastPose = { x: pose.x, y: pose.y };
      }
    }
    const dist = Math.hypot(pred.tank.x - p.tank.x, pred.tank.y - p.tank.y);
    console.log(
      `reconcile @150ms±25ms: max correction ${(maxCorrection * 100).toFixed(1)} cm, ` +
        `max per-frame jump from networking ${(maxNetJump * 100).toFixed(1)} cm, ` +
        `max frame step beyond top speed ${(Math.max(0, maxExcess) * 100).toFixed(1)} cm (wall / cliff pushes, same offline), ` +
        `corrections ${pred.corrections}, deaths/respawns ${teleports}, server starved ${p.starvedTicks} ticks, final gap ${(dist * 100).toFixed(2)} cm`,
    );
    expect(maxNetJump).toBeLessThan(0.1); // N = 10 cm per frame
    expect(dist).toBeLessThan(0.01);
    expect(Math.hypot(pred.err.x, pred.err.y)).toBeLessThan(0.01);
  });
});

describe('client interpolation', () => {
  it('draws remote tanks between snapshots and holds at the newest', () => {
    const m = battle('arena', 3);
    const p = m.join('a')!;
    const view = createMirrorWorld(createDefaultConfig(), m.welcome(p));
    const buf = new SnapshotBuffer();
    const snap = createSnapshot();
    const snaps: Snapshot[] = [];
    for (let i = 0; i < 60; i++) {
      m.step();
      if (m.snapshotDue()) {
        decodeSnapshot(m.snapshotFor(p), m.ids, snap);
        buf.push(snap);
        snaps.push(structuredClone(snap));
      }
    }
    const a = snaps[snaps.length - 3]!;
    const b = snaps[snaps.length - 2]!;
    const mover = a.tanks.findIndex((t, i) => t.id !== p.tank.id && t.alive && Math.abs(t.x - b.tanks[i]!.x) > 0.01);
    expect(mover).toBeGreaterThanOrEqual(0);
    buf.sample((a.tick + b.tick) / 2, view, p.tank.id);
    expect(view.tanks[mover]!.x).toBeCloseTo((a.tanks[mover]!.x + b.tanks[mover]!.x) / 2, 5);
    // out-of-order / duplicate snapshots are ignored
    expect(buf.push(a)).toBe(false);
    buf.sample(1e9, view, p.tank.id);
    expect(view.tanks[mover]!.x).toBeCloseTo(snaps[snaps.length - 1]!.tanks[mover]!.x, 5);
  });

  it('keeps the flight direction of interpolated shells (for tracers)', () => {
    const m = battle('arena', 3);
    const p = m.join('a')!;
    const view = createMirrorWorld(createDefaultConfig(), m.welcome(p));
    const buf = new SnapshotBuffer();
    const snap = createSnapshot();
    const snaps: Snapshot[] = [];
    for (let i = 0; i < 600; i++) {
      m.step();
      if (m.snapshotDue()) {
        decodeSnapshot(m.snapshotFor(p), m.ids, snap);
        buf.push(snap);
        snaps.push(structuredClone(snap));
      }
    }
    // Find two consecutive snapshots sharing a shell and check the drawn one points from a to b.
    let checked = 0;
    for (let s = 1; s < snaps.length && checked < 5; s++) {
      const a = snaps[s - 1]!;
      const b = snaps[s]!;
      for (const pb of b.projectiles.slice(0, b.projectileCount)) {
        const pa = a.projectiles.slice(0, a.projectileCount).find((q) => q.slot === pb.slot && q.gen === pb.gen);
        if (!pa || Math.hypot(pb.x - pa.x, pb.y - pa.y) < 0.5) continue;
        const local = new SnapshotBuffer();
        local.push(a);
        local.push(b);
        local.sample((a.tick + b.tick) / 2, view, p.tank.id);
        const drawn = view.projectiles[pb.slot]!;
        const h = Math.hypot(drawn.vx, drawn.vy);
        expect(drawn.active).toBe(true);
        expect(drawn.vx / h).toBeCloseTo((pb.x - pa.x) / Math.hypot(pb.x - pa.x, pb.y - pa.y), 3);
        expect(drawn.vy / h).toBeCloseTo((pb.y - pa.y) / Math.hypot(pb.x - pa.x, pb.y - pa.y), 3);
        checked++;
        break;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('releases events only when the view reaches their tick', () => {
    const q = new EventQueue();
    const world = createWorld(createDefaultConfig(), parseMap(MAPS.arena!.rows, 4));
    const mk = (tick: number): NetEvent => ({ tick, type: EventType.Hit, x: 1, y: 2, z: 3, x2: 0, y2: 0, z2: 0, tankId: 1, sourceId: 2, value: 5, weaponId: 'kotyhoroshko' });
    q.push(mk(10));
    q.push(mk(12));
    expect(q.release(9.5, world)).toBe(0);
    expect(q.release(10.2, world)).toBe(1);
    expect(world.events[0]!.value).toBe(5);
    expect(q.release(20, world, () => false)).toBe(0);
    expect(q.size).toBe(0);
  });

  it('events survive the wire', () => {
    const m = battle('arena', 8);
    const out: NetEvent[] = [];
    let total = 0;
    for (let i = 0; i < 600; i++) {
      m.step();
      if (!m.snapshotDue()) continue;
      const bytes = m.takeEvents();
      if (!bytes) continue;
      const n = decodeEvents(bytes, m.ids, out);
      expect(n).toBeGreaterThan(0);
      total += n;
    }
    expect(total).toBeGreaterThan(10);
  });
});

describe('hitscan lag compensation', () => {
  // Open 64 x 32 m field.
  const OPEN = ['################', '#..............#', '#..............#', '#..............#', '#..............#', '#..............#', '#..............#', '################'];

  function scene(): { world: World; shooter: TankState; target: TankState; history: PoseHistory } {
    const world = createWorld(createDefaultConfig(), parseMap(OPEN, 4), 1);
    const shooter = addTank(world, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'vii', spawn: { x: 8, y: 16, angle: 0 } });
    const target = addTank(world, { team: TEAM_DUMMY, hullId: 'light', weaponId: 'kotyhoroshko', spawn: { x: 40, y: 16, angle: Math.PI / 2 } });
    const history = new PoseHistory(world.tanks.length);
    history.record(world);
    // The target drives sideways (+y) at full speed for 8 ticks.
    target.speed = world.config.hulls.light!.maxSpeed;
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
