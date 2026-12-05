/**
 * Headless test client: creates a battle (or joins `--room <id>`), sits in it
 * for `--seconds` (default 60) and logs balance hot reloads it receives.
 * Handy for checking the admin overview and publishing mid-match:
 *   pnpm --filter @tanks/server exec tsx scripts/bot-client.ts --seconds 120
 */
import { Client } from '@colyseus/sdk';
import { type ConfigUpdateMessage, DEFAULT_PORT, defaultMatchSettings, NetMsg, PROTOCOL_VERSION, ROOM_NAME, type WelcomeMessage } from '@tanks/shared';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const url = arg('url') ?? `ws://localhost:${DEFAULT_PORT}`;
const seconds = Number(arg('seconds') ?? 60);
const roomId = arg('room');

const client = new Client(url);
const opts = { protocol: PROTOCOL_VERSION, name: 'HeadlessBot', hullId: 'medium', weaponId: 'kotyhoroshko' };
const room = roomId
  ? await client.joinById(roomId, opts)
  : await client.create(ROOM_NAME, { ...opts, settings: defaultMatchSettings({ name: 'Headless test', botDifficulty: 'easy' }) });
for (const t of [NetMsg.Snapshot, NetMsg.Events, NetMsg.Scoreboard, NetMsg.RoundEnd, NetMsg.Pong]) room.onMessage(t, () => {});
room.onMessage(NetMsg.Welcome, (w: WelcomeMessage) => console.log(`welcome: room ${room.roomId}, tank #${w.tankId}, balance v${w.configVersion}`));
room.onMessage(NetMsg.Config, (m: ConfigUpdateMessage) =>
  console.log(`balance v${m.version} from tick ${m.tick}: kotyhoroshko reload ${m.config.weapons.kotyhoroshko?.reloadMs} ms, medium HP ${m.config.hulls.medium?.maxHp}`),
);
setTimeout(() => void room.leave().then(() => process.exit(0)), seconds * 1000);
