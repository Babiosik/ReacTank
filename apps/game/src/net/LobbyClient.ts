import { Client, type Room } from '@colyseus/sdk';
import { LOBBY_ROOM, PROTOCOL_VERSION, ROOM_NAME, type BattleMetadata } from '@tanks/shared';

export interface BattleListing {
  roomId: string;
  clients: number;
  maxClients: number;
  metadata: BattleMetadata;
  /** Local clock when this listing arrived (the time-left countdown starts here). */
  receivedAt: number;
}

export type LobbyStatus = 'connecting' | 'online' | 'offline';

interface RoomCache {
  roomId: string;
  name: string;
  clients: number;
  maxClients: number;
  metadata?: BattleMetadata;
}

const RETRY_MS = 3000;

/**
 * Realtime battle list from the Colyseus lobby room. Reconnects while the
 * lobby screen is open; closed when a battle starts (zero network cost in battle).
 */
export class LobbyClient {
  status: LobbyStatus = 'connecting';
  /** Bumps on every change (for React's useSyncExternalStore). */
  version = 0;
  readonly battles = new Map<string, BattleListing>();
  private room: Room | null = null;
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly url: string) {
    void this.connect();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }

  private put(r: RoomCache): void {
    if (r.name !== ROOM_NAME || !r.metadata || r.metadata.protocol !== PROTOCOL_VERSION) {
      this.battles.delete(r.roomId);
      return;
    }
    this.battles.set(r.roomId, { roomId: r.roomId, clients: r.clients, maxClients: r.maxClients, metadata: r.metadata, receivedAt: performance.now() });
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    this.status = 'connecting';
    this.emit();
    try {
      const room = await new Client(this.url).joinOrCreate(LOBBY_ROOM);
      if (this.closed) {
        void room.leave();
        return;
      }
      this.room = room;
      room.onMessage('rooms', (list: RoomCache[]) => {
        this.battles.clear();
        for (const r of list) this.put(r);
        this.emit();
      });
      room.onMessage('+', ([, r]: [string, RoomCache]) => {
        this.put(r);
        this.emit();
      });
      room.onMessage('-', (id: string) => {
        this.battles.delete(id);
        this.emit();
      });
      room.onLeave(() => {
        this.room = null;
        if (this.closed) return;
        this.status = 'offline';
        this.emit();
        this.retry = setTimeout(() => void this.connect(), RETRY_MS);
      });
      this.status = 'online';
      this.emit();
    } catch {
      this.status = 'offline';
      this.battles.clear();
      this.emit();
      this.retry = setTimeout(() => void this.connect(), RETRY_MS);
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.listeners.clear();
    if (this.room) void this.room.leave();
    this.room = null;
  }
}
