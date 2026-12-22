import { lerp, lerpAngle, wrapAngle } from '../math';
import type { TankInput, TankState, World } from '../sim/types';
import type { GameConfig } from '../config';
import { applyConfig, setInput, stepTankMotion } from '../sim/world';
import { createInputFrame, quantizeInput, type InputFrame } from './input';
import { applyNetBuffs, applyNetLoadout, applyNetStatus, setNetPose } from './mirror';
import { BuffSlot } from '../sim/buffs';
import type { Snapshot } from './snapshot';

/** Inputs kept for replay (4 s at 30 Hz): more unacked than this and we just take the server state. */
const RING = 128;
/** Corrections larger than this are teleports (respawn, big desync): snap, don't smooth. */
const SNAP_DIST = 4;
/** Visual error decays with this time constant. */
const SMOOTH_TAU_S = 0.1;
/** The visual offset never shrinks faster than this, m/s. */
const MAX_SMOOTH_SPEED = 4;

export interface Pose {
  x: number;
  y: number;
  z: number;
  angle: number;
  turretAngle: number;
  /** Hull pitch / roll (terrain tilt + sway). */
  pitch: number;
  roll: number;
}

function createPose(): Pose {
  return { x: 0, y: 0, z: 0, angle: 0, turretAngle: 0, pitch: 0, roll: 0 };
}

/**
 * Client-side prediction for the local tank. Each client tick the input is
 * applied locally right away (stepTankMotion, the same movement code the
 * server runs) and kept in a ring buffer. On every snapshot the tank is reset
 * to the server's exact state at the acked input and the unacked inputs are
 * replayed (reconciliation). The difference between where the tank was drawn
 * and where the replay put it becomes a visual offset that decays over
 * ~100 ms, so small corrections never show up as jumps.
 */
export class Predictor {
  readonly tank: TankState;
  seq = 0;
  /** Last ack from the server. */
  ackSeq = 0;
  /** Visual error offset (drawn pose = simulated pose + offset). */
  readonly err: Pose = createPose();
  /** Size of the last reconciliation correction, meters (diagnostics). */
  lastCorrection = 0;
  /** Number of snapshots that moved the prediction by more than 1 cm. */
  corrections = 0;

  private readonly ring: InputFrame[] = [];
  /** Hot-reloaded balance waiting for its first snapshot (see ConfigUpdateMessage). */
  private pendingConfig: { config: GameConfig; tick: number } | null = null;
  /** Alpha of the last renderPose call: corrections are measured on the drawn pose. */
  private alpha = 1;

  constructor(
    readonly world: World,
    tankId: number,
  ) {
    const t = world.tanks.find((x) => x.id === tankId);
    if (!t) throw new Error(`Predictor: no tank ${tankId}`);
    this.tank = t;
    for (let i = 0; i < RING; i++) this.ring.push(createInputFrame());
  }

  /**
   * Predicts one tick with `input` (quantized like the wire does) and returns
   * the stored frame (seq assigned) to send to the server.
   */
  step(input: Readonly<TankInput>): InputFrame {
    const f = this.ring[++this.seq % RING]!;
    quantizeInput(input, f);
    f.seq = this.seq;
    setInput(this.tank, f);
    stepTankMotion(this.world, this.tank);
    return f;
  }

  /**
   * Hot reload: `config` takes effect at server tick `tick`. Applied in
   * reconcile() on the first snapshot of that tick or later; until then the
   * predictor keeps the old numbers (the switch shows as one small, smoothed
   * correction, after which prediction matches the server again exactly).
   */
  scheduleConfig(config: GameConfig, tick: number): void {
    this.pendingConfig = { config, tick };
  }

  /** The last `n` frames, oldest first, for a redundant input packet. */
  recent(n: number, out: InputFrame[]): number {
    let c = 0;
    const first = Math.max(this.ackSeq + 1, this.seq - n + 1, 1);
    for (let s = first; s <= this.seq; s++) out[c++] = this.ring[s % RING]!;
    return c;
  }

  /**
   * Applies a snapshot: other tanks become obstacles at their server poses,
   * the own tank is rewound to the server state and unacked inputs replayed.
   */
  reconcile(snap: Snapshot): void {
    const world = this.world;
    const tank = this.tank;
    const pending = this.pendingConfig;
    if (pending && snap.tick >= pending.tick) {
      // The server simulated this snapshot's tick with the new balance: switch
      // before rewinding, so the replay runs on exactly the server's numbers.
      applyConfig(world, pending.config);
      this.pendingConfig = null;
    }
    let ownNet = null;
    for (let i = 0; i < snap.tankCount; i++) {
      const n = snap.tanks[i]!;
      if (n.id === tank.id) {
        ownNet = n;
        continue;
      }
      const t = world.tanks[i]?.id === n.id ? world.tanks[i]! : world.tanks.find((x) => x.id === n.id);
      if (!t) continue;
      applyNetStatus(world, t, n);
      setNetPose(t, n.x, n.y, n.z, n.angle, n.turretAngle, n.pitch, n.roll);
    }
    const own = snap.own;
    if (own.tankId !== tank.id) return;
    if (own.ackSeq > this.seq) this.seq = own.ackSeq;
    this.ackSeq = Math.max(this.ackSeq, own.ackSeq);

    // Where the tank is drawn right now (minus the offset), to keep the drawn pose continuous.
    const before = this.simPose(this.alpha, this.tmpA);
    const wasAlive = tank.alive;

    if (ownNet) {
      applyNetLoadout(world, tank, ownNet.hullId, ownNet.weaponId, ownNet.hullLevel, ownNet.weaponLevel);
      tank.hp = ownNet.hp;
      applyNetBuffs(world, tank, ownNet);
    }
    tank.x = own.x;
    tank.y = own.y;
    tank.z = own.z;
    tank.vz = own.vz;
    tank.angle = own.angle;
    tank.turretAngle = own.turretAngle;
    tank.speed = own.speed;
    tank.slowFactor = own.slowFactor;
    tank.slowMs = own.slowMs;
    tank.centering = own.centering;
    tank.alive = own.alive;
    tank.grounded = own.grounded;
    tank.sideSpeed = own.sideSpeed;
    tank.angVel = own.angVel;
    tank.tiltPitch = own.tiltPitch;
    tank.tiltRoll = own.tiltRoll;
    tank.swayPitch = own.swayPitch;
    tank.swayRoll = own.swayRoll;
    tank.swayPitchVel = own.swayPitchVel;
    tank.swayRollVel = own.swayRollVel;
    // exact speed buff: the replay must speed up / time out exactly like the server
    tank.buffMs[BuffSlot.Speed] = own.speedBuffMs;
    tank.buffMul[BuffSlot.Speed] = own.speedBuffMul;
    tank.buffType[BuffSlot.Speed] = own.speedBuffType;

    let replayed = 0;
    if (this.seq - own.ackSeq < RING) {
      for (let s = own.ackSeq + 1; s <= this.seq; s++) {
        const f = this.ring[s % RING]!;
        if (f.seq !== s) break;
        setInput(tank, f);
        stepTankMotion(world, tank);
        replayed++;
      }
    }
    if (replayed === 0) holdPose(tank);

    const after = this.simPose(this.alpha, this.tmpB);
    const dx = before.x - after.x;
    const dy = before.y - after.y;
    const dz = before.z - after.z;
    const d = Math.hypot(dx, dy, dz);
    this.lastCorrection = d;
    if (d > 0.01) this.corrections++;
    if (d > SNAP_DIST || wasAlive !== tank.alive) {
      this.err.x = this.err.y = this.err.z = this.err.angle = this.err.turretAngle = this.err.pitch = this.err.roll = 0;
    } else {
      // A push from someone else's hit arrives here: smoothed like any correction.
      this.err.pitch += before.pitch - after.pitch;
      this.err.roll += before.roll - after.roll;
      this.err.x += dx;
      this.err.y += dy;
      this.err.z += dz;
      this.err.angle = wrapAngle(this.err.angle + wrapAngle(before.angle - after.angle));
      this.err.turretAngle = wrapAngle(this.err.turretAngle + wrapAngle(before.turretAngle - after.turretAngle));
    }
  }

  /** Decays the visual offset; call once per rendered frame. */
  smooth(dtSec: number): void {
    const k = Math.exp(-dtSec / SMOOTH_TAU_S);
    const e = this.err;
    // Big corrections (a push from someone else's hit is not predicted) are
    // eased out no faster than MAX_SMOOTH_SPEED, so they never look like a jerk.
    const len = Math.hypot(e.x, e.y, e.z);
    const keep = len > 0 ? Math.max(k, 1 - (MAX_SMOOTH_SPEED * dtSec) / len) : k;
    e.x *= keep;
    e.y *= keep;
    e.z *= keep;
    e.angle *= k;
    e.turretAngle *= k;
    e.pitch *= k;
    e.roll *= k;
    if (Math.abs(e.x) + Math.abs(e.y) + Math.abs(e.z) < 1e-4) e.x = e.y = e.z = 0;
  }

  private readonly tmpA: Pose = createPose();
  private readonly tmpB: Pose = createPose();

  private simPose(alpha: number, out: Pose): Pose {
    const t = this.tank;
    out.x = lerp(t.prevX, t.x, alpha);
    out.y = lerp(t.prevY, t.y, alpha);
    out.z = lerp(t.prevZ, t.z, alpha);
    out.angle = lerpAngle(t.prevAngle, t.angle, alpha);
    out.turretAngle = lerpAngle(t.prevTurretAngle, t.turretAngle, alpha);
    out.pitch = lerp(t.prevPitch, t.tiltPitch + t.swayPitch, alpha);
    out.roll = lerp(t.prevRoll, t.tiltRoll + t.swayRoll, alpha);
    return out;
  }

  /**
   * Drawn pose: interpolated between the last two predicted ticks (`alpha` =
   * fraction of the current tick), plus the decaying offset.
   */
  renderPose(alpha: number, out: Pose): Pose {
    this.alpha = alpha;
    this.simPose(alpha, out);
    out.x += this.err.x;
    out.y += this.err.y;
    out.z += this.err.z;
    out.angle += this.err.angle;
    out.turretAngle += this.err.turretAngle;
    out.pitch += this.err.pitch;
    out.roll += this.err.roll;
    return out;
  }
}

/** prev = current for the own predicted tank (keeps its sway state, unlike setNetPose). */
function holdPose(t: TankState): void {
  t.prevX = t.x;
  t.prevY = t.y;
  t.prevZ = t.z;
  t.prevAngle = t.angle;
  t.prevTurretAngle = t.turretAngle;
  t.prevPitch = t.tiltPitch + t.swayPitch;
  t.prevRoll = t.tiltRoll + t.swayRoll;
}
