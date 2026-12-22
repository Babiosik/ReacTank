import { describe, expect, it } from 'vitest';
import {
  ByteWriter,
  createDefaultConfig,
  createInput,
  createMirrorWorld,
  createSnapshot,
  decodeSnapshot,
  defaultMatchSettings,
  encodeInputPacket,
  INPUT_REDUNDANCY,
  Match,
  NetIds,
  parseGameConfig,
  peekSnapshotTick,
  Predictor,
  type ConfigUpdateMessage,
  type InputFrame,
  type TankInput,
} from '../src';

/** Scripted driving (forward, turns, reverse) so hull numbers matter every tick. */
function drive(tick: number, out: TankInput): TankInput {
  const phase = Math.floor(tick / 40) % 6;
  out.throttle = [1, 1, 1, -1, 1, 0.5][phase]!;
  out.steer = [0, 0.7, -1, 0.4, 0, -0.5][phase]!;
  out.turret = [0, 1, 0, -1, 0, 0][phase]!;
  out.fire = false;
  return out;
}

type Down = { kind: 'snap'; bytes: Uint8Array } | { kind: 'config'; msg: ConfigUpdateMessage };

/** Ordered one-way pipe with a fixed delay in ticks (a TCP stream at constant latency). */
class Pipe<T> {
  private readonly q: { at: number; v: T }[] = [];
  constructor(private readonly delay: number) {}
  send(now: number, v: T): void {
    this.q.push({ at: now + this.delay, v });
  }
  receive(now: number, out: (v: T) => void): void {
    while (this.q.length && this.q[0]!.at <= now) out(this.q.shift()!.v);
  }
}

describe('balance hot reload through the network layer', () => {
  it('publish -> server applies at a tick boundary -> the predictor matches the server bit for bit again', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined }), seed: 7 });
    const p = m.join('a', { hullId: 'vovkulaka', weaponId: 'kotyhoroshko' })!;
    // Only the own tank: bots bumping into it would cause corrections of their own.
    m.bots.bots.length = 0;
    for (const t of m.world.tanks) {
      if (t === p.tank) continue;
      t.alive = false;
      t.respawnMs = 1e12;
    }
    m.step();
    const welcome = JSON.parse(JSON.stringify(m.welcome(p)));
    const pred = new Predictor(createMirrorWorld(welcome.config, welcome), p.tank.id);
    // Control client that ignores ConfigUpdate: it should keep mispredicting.
    const stale = new Predictor(createMirrorWorld(welcome.config, welcome), p.tank.id);
    const ids = new NetIds(welcome.config);
    const staleIds = new NetIds(welcome.config);

    // The "published" balance: a faster, longer, tougher light hull.
    const draft = createDefaultConfig();
    Object.assign(draft.hulls.vovkulaka!, { maxHp: 180, maxSpeed: 15, accel: 22, turnRate: 2.6, length: 3.9 });
    const parsed = parseGameConfig(JSON.parse(JSON.stringify(draft)));
    expect(parsed.ok).toBe(true);
    const published = parsed.ok ? parsed.config : draft;

    const up = new Pipe<Uint8Array>(3);
    const down = new Pipe<Down>(3);
    const w = new ByteWriter();
    const history: InputFrame[] = [];
    const staleHistory: InputFrame[] = [];
    const input = createInput();
    const snap = createSnapshot();
    const staleSnap = createSnapshot();
    let pending: ConfigUpdateMessage | null = null;
    let applyTick = -1;
    let switchedAtSeq = -1;
    let exactChecks = 0;
    let correctionsAfterSettle = 0;
    let transitionCorrections = 0;
    let staleCorrections = 0;

    const PUBLISH_AT = 150;
    for (let now = 0; now < 600; now++) {
      // server tick
      if (now === PUBLISH_AT) {
        const before = m.world.tick;
        applyTick = m.applyConfig(published, 7);
        expect(applyTick).toBe(before + 1); // the next tick is the first one with the new balance
        expect([p.tank.maxHp, p.tank.hp]).toEqual([180, 180]); // full HP stays full
        down.send(now, { kind: 'config', msg: JSON.parse(JSON.stringify({ version: 7, tick: applyTick, config: published })) });
      }
      up.receive(now, (bytes) => m.receiveInput('a', bytes));
      m.step();
      if (m.snapshotDue()) down.send(now, { kind: 'snap', bytes: m.snapshotFor(p).slice() });

      // client
      down.receive(now, (d) => {
        if (d.kind === 'config') {
          pending = d.msg;
          pred.scheduleConfig(d.msg.config, d.msg.tick);
          return;
        }
        if (pending && peekSnapshotTick(d.bytes) >= pending.tick) {
          ids.config = pending.config;
          pending = null;
          switchedAtSeq = pred.seq;
        }
        expect(decodeSnapshot(d.bytes, ids, snap)).toBe(true);
        pred.reconcile(snap);
        expect(decodeSnapshot(d.bytes, staleIds, staleSnap)).toBe(true);
        stale.reconcile(staleSnap);
        if (switchedAtSeq < 0) return;
        if (snap.own.ackSeq <= switchedAtSeq) {
          // Inputs predicted with the old numbers before the switch: corrected once.
          if (pred.lastCorrection > 0) transitionCorrections++;
        } else {
          // Everything predicted after the switch lands exactly on the server state.
          if (pred.lastCorrection !== 0) correctionsAfterSettle++;
          exactChecks++;
        }
        if (stale.lastCorrection > 0.001) staleCorrections++;
      });
      drive(now, input);
      history.push(pred.step(input));
      staleHistory.push(stale.step(input));
      if (history.length > INPUT_REDUNDANCY) history.shift();
      if (staleHistory.length > INPUT_REDUNDANCY) staleHistory.shift();
      up.send(now, encodeInputPacket(w, history, history.length, m.world.tick).slice());
    }

    expect(switchedAtSeq).toBeGreaterThan(0);
    expect(pred.world.config.hulls.vovkulaka!.maxSpeed).toBe(15);
    expect(pred.tank.halfLength).toBeCloseTo(3.9 / 2, 12);
    expect(transitionCorrections).toBeGreaterThan(0); // the test can see a misprediction...
    expect(exactChecks).toBeGreaterThan(150);
    expect(correctionsAfterSettle).toBe(0); // ...and after the switch there is none
    expect(staleCorrections).toBeGreaterThan(50); // a client that ignores the update keeps drifting
  });
});
