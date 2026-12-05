/**
 * Bad-network simulator for manual testing: a proxy between the game client
 * and the server that adds latency, jitter and packet loss.
 *
 *   pnpm netsim -- --latency 75 --jitter 25 --loss 5
 *   then open  http://localhost:5173/?server=ws://localhost:2568
 *
 * Options (or env NETSIM_*): --listen 2568  --target ws://127.0.0.1:2567
 *   --latency  one-way delay in ms (RTT = 2x)      default 75
 *   --jitter   +- random extra delay per message    default 20
 *   --loss     % of input / snapshot messages lost   default 0
 *
 * WebSocket is a TCP stream, so order is kept and only our "unreliable"
 * messages are dropped (inputs and snapshots, the ones a UDP game would send
 * unreliably); handshake, events, garage and pings always get through.
 */
import http from 'node:http';
import { NetMsg } from '@tanks/shared';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  return process.env[`NETSIM_${name.toUpperCase()}`] ?? def;
}

const listen = Number(arg('listen', '2568'));
const target = new URL(arg('target', 'ws://127.0.0.1:2567'));
const latency = Number(arg('latency', '75'));
const jitter = Number(arg('jitter', '20'));
const loss = Number(arg('loss', '0')) / 100;

/** Colyseus frame for sendBytes: [ROOM_DATA_BYTES = 17, type (msgpack fixint), ...payload]. */
const ROOM_DATA_BYTES = 17;
const LOSSY = new Set<number>([NetMsg.Input, NetMsg.Snapshot]);

const stats = { up: 0, down: 0, droppedUp: 0, droppedDown: 0 };

/** One direction of a connection: delayed, ordered delivery with optional loss. */
class Pipe {
  private last = 0;
  constructor(
    private readonly out: () => WebSocket,
    private readonly dir: 'up' | 'down',
  ) {}

  push(data: RawData, isBinary: boolean): void {
    const buf = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
    stats[this.dir]++;
    if (loss > 0 && isBinary && buf[0] === ROOM_DATA_BYTES && LOSSY.has(buf[1]!) && Math.random() < loss) {
      stats[this.dir === 'up' ? 'droppedUp' : 'droppedDown']++;
      return;
    }
    const now = performance.now();
    const at = Math.max(this.last, now + latency + (Math.random() * 2 - 1) * jitter);
    this.last = at;
    setTimeout(() => {
      const ws = this.out();
      if (ws.readyState === WebSocket.OPEN) ws.send(buf, { binary: isBinary });
    }, at - now);
  }
}

const server = http.createServer((req, res) => {
  // Matchmaking HTTP requests: forwarded after the same one-way delay each way.
  setTimeout(() => {
    const up = http.request(
      { host: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } },
      (r) => {
        setTimeout(() => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        }, latency);
      },
    );
    up.on('error', () => {
      res.writeHead(502);
      res.end('netsim: server unreachable');
    });
    req.pipe(up);
  }, latency);
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, (client) => {
    const upstream = new WebSocket(`ws://${target.host}${req.url}`);
    const toServer = new Pipe(() => upstream, 'up');
    const toClient = new Pipe(() => client, 'down');
    const early: [RawData, boolean][] = [];
    client.on('message', (d, bin) => (upstream.readyState === WebSocket.OPEN ? toServer.push(d, bin) : early.push([d, bin])));
    upstream.on('open', () => early.splice(0).forEach(([d, bin]) => toServer.push(d, bin)));
    upstream.on('message', (d, bin) => toClient.push(d, bin));
    const closeBoth = (code?: number) => {
      const c = typeof code === 'number' && code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000;
      setTimeout(() => {
        if (client.readyState === WebSocket.OPEN) client.close(c);
        if (upstream.readyState === WebSocket.OPEN) upstream.close(c);
      }, latency);
    };
    client.on('close', (code) => closeBoth(code));
    upstream.on('close', (code) => closeBoth(code));
    client.on('error', () => closeBoth());
    upstream.on('error', () => closeBoth());
  });
});

server.listen(listen, '0.0.0.0', () => {
  console.log(
    `netsim: ws://0.0.0.0:${listen} -> ${target.href}  latency ${latency} ms one-way (RTT ~${latency * 2}), ` +
      `jitter ±${jitter} ms, loss ${(loss * 100).toFixed(0)}% of inputs/snapshots`,
  );
  console.log(`open http://localhost:5173/?server=ws://localhost:${listen}`);
});

setInterval(() => {
  if (stats.up + stats.down === 0) return;
  console.log(`netsim: ${stats.up} up (${stats.droppedUp} dropped), ${stats.down} down (${stats.droppedDown} dropped) in the last 10 s`);
  stats.up = stats.down = stats.droppedUp = stats.droppedDown = 0;
}, 10000).unref();
