import { describe, expect, it } from 'vitest';
import {
  ByteWriter,
  ClockSync,
  createDefaultConfig,
  createInput,
  createMirrorWorld,
  createRng,
  createSnapshot,
  createWorld,
  decodeEvents,
  decodeSnapshot,
  encodeInputPacket,
  EventQueue,
  EventType,
  INPUT_REDUNDANCY,
  INTERP_DELAY_TICKS,
  MAPS,
  parseMap,
  loadMap,
  Predictor,
  rngNext,
  SnapshotBuffer,
  STEP_MS,
  type InputFrame,
  type NetEvent,
  type Snapshot,
} from '../src';
import { battle, scriptInput } from './net-helpers';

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
    const m = battle('sandbox', 13);
    const p = m.join('a', { hullId: 'vovkulaka', weaponId: 'kotyhoroshko' })!;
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
    const pose = { x: 0, y: 0, z: 0, angle: 0, turretAngle: 0, pitch: 0, roll: 0 };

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
    const maxSpeed = config.hulls.vovkulaka!.maxSpeed;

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
    const world = createWorld(createDefaultConfig(), loadMap(MAPS.arena!));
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
