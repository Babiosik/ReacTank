import type { PlayerProgress } from '../progression';
import type { ParticipantStats } from '../mode/stats';
import type { TankState } from '../sim/types';
import { setInput } from '../sim/world';
import { copyInputFrame, createInputFrame, type InputFrame, type InputPacket } from './input';

/** Inputs buffered per player (jitter buffer); older ones are dropped beyond this. */
const QUEUE_CAP = 8;
/** A backlog above this for BACKLOG_TICKS in a row gets trimmed by one input (keeps latency low). */
const BACKLOG_MAX = 2;
const BACKLOG_TICKS = 15;
/** Input packet rate limit: token bucket, refilled per tick. */
const TOKENS_PER_TICK = 40 / 30;
const TOKEN_BURST = 12;
/** Window for the upload loss estimate, ticks. */
const LOSS_WINDOW = 30;

/** A human in the room: their tank, input jitter buffer and link stats. */
export class NetPlayer {
  connected = true;
  /** Offline player: input comes from setLocalInput, not packets. */
  local = false;
  /** World tick of the last accepted quick chat phrase (server rate limit). */
  lastChatTick = -1e9;
  /** Last input seq applied to the tank (acked in snapshots). */
  ackSeq = 0;
  /** Highest seq ever queued; older / repeated seqs are ignored. */
  lastQueuedSeq = 0;
  /** viewTick of the input being applied (lag compensation); -1 = unknown. */
  viewTick = -1;

  readonly queue: InputFrame[] = [];
  readonly queueView = new Float64Array(QUEUE_CAP);
  qHead = 0;
  qLen = 0;
  backlogTicks = 0;
  tokens = TOKEN_BURST;

  // link stats
  uploadLoss = 0;
  packetsInWindow = 0;
  newestAtWindowStart = 0;
  lossPrimed = false;
  starvedTicks = 0;
  droppedInputs = 0;
  rejectedPackets = 0;

  /** Last garage choice (carried into the next round). */
  hullId = '';
  weaponId = '';
  /** Paint the player drives with (owned, validated). */
  paintId = '';
  /** Team for the next round (chosen on the results screen), -1 = stay. */
  nextTeam = -1;
  /** Key of the team memory (rejoin in the same round), '' = none. */
  rejoinKey = '';
  /**
   * Account progress (rank, purchases): only owned hulls / turrets may be
   * picked. null = unrestricted (offline sandbox, tests); guests get GUEST_PROGRESS.
   */
  progress: PlayerProgress | null = null;

  constructor(
    readonly id: string,
    public tank: TankState,
    readonly name: string,
    readonly stats: ParticipantStats,
  ) {
    for (let i = 0; i < QUEUE_CAP; i++) this.queue.push(createInputFrame());
  }

  /** Forget buffered inputs (new connection: the client restarts its seq at 1). */
  resetInputs(): void {
    this.qHead = 0;
    this.qLen = 0;
    this.ackSeq = 0;
    this.lastQueuedSeq = 0;
    this.newestAtWindowStart = 0;
    this.lossPrimed = false;
    this.packetsInWindow = 0;
    this.viewTick = -1;
  }

  /** Spends one rate-limit token; false = over the limit (the packet is rejected). */
  takeToken(): boolean {
    if (this.tokens < 1) {
      this.rejectedPackets++;
      return false;
    }
    this.tokens -= 1;
    return true;
  }

  /**
   * Queues the frames of a decoded packet into the jitter buffer. Seqs at or
   * below the last queued one (redundant copies) are skipped; a full buffer
   * drops its oldest input.
   */
  queuePacket(pkt: InputPacket): void {
    if (!this.lossPrimed) {
      // First packet on this connection: the loss window starts here, not at seq 0.
      this.lossPrimed = true;
      this.newestAtWindowStart = Math.max(this.lastQueuedSeq, pkt.frames[pkt.count - 1]!.seq - 1);
    }
    this.packetsInWindow++;
    for (let i = 0; i < pkt.count; i++) {
      const f = pkt.frames[i]!;
      if (f.seq <= this.lastQueuedSeq) continue;
      if (this.qLen === QUEUE_CAP) {
        this.qHead = (this.qHead + 1) % QUEUE_CAP;
        this.qLen--;
        this.droppedInputs++;
      }
      const slot = (this.qHead + this.qLen) % QUEUE_CAP;
      copyInputFrame(f, this.queue[slot]!);
      this.queueView[slot] = pkt.viewTick;
      this.qLen++;
      this.lastQueuedSeq = f.seq;
    }
  }

  /** One input per tick per player, in seq order; an empty buffer repeats the last input. */
  consumeInput(): void {
    this.tokens = Math.min(TOKEN_BURST, this.tokens + TOKENS_PER_TICK);
    const tank = this.tank;
    if (!this.connected) return;
    if (this.qLen === 0) {
      this.starvedTicks++;
      tank.input.centerTurret = false;
      return;
    }
    this.backlogTicks = this.qLen > BACKLOG_MAX ? this.backlogTicks + 1 : 0;
    if (this.backlogTicks > BACKLOG_TICKS) {
      this.backlogTicks = 0;
      this.qHead = (this.qHead + 1) % QUEUE_CAP;
      this.qLen--;
      this.droppedInputs++;
    }
    const f = this.queue[this.qHead]!;
    this.viewTick = this.queueView[this.qHead]!;
    this.qHead = (this.qHead + 1) % QUEUE_CAP;
    this.qLen--;
    setInput(tank, f);
    this.ackSeq = f.seq;
  }

  /** Upload loss estimate, refreshed every LOSS_WINDOW ticks. */
  updateLoss(tick: number): void {
    if (tick % LOSS_WINDOW !== 0) return;
    const expected = this.lastQueuedSeq - this.newestAtWindowStart;
    if (expected >= LOSS_WINDOW / 2) {
      this.uploadLoss = Math.max(0, Math.min(100, (1 - this.packetsInWindow / expected) * 100));
    }
    this.newestAtWindowStart = this.lastQueuedSeq;
    this.packetsInWindow = 0;
  }
}
