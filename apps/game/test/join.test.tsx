// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig, PROTOCOL_VERSION, type BattleMetadata } from '@tanks/shared';
import type { LobbyProps, StartRequest } from '../src/lobby/mount';

/** Lobby flow «Приєднатися → team → battle» without a server: the lobby list and the account are stand-ins. */
const ROOM = 'room-1';

const meta: BattleMetadata = {
  protocol: PROTOCOL_VERSION,
  name: 'Friday fight',
  mapId: 'sandbox',
  mode: 'tdm',
  killLimit: 20,
  timeLimitMs: null,
  botRank: 1,
  botsPerTeam: 5,
  score: [0, 0],
  phase: 0,
  timeLeftMs: null,
  updatedAt: 0,
  humans: 1,
  seats: 10,
  teams: [
    { humans: 0, seats: 5 },
    { humans: 1, seats: 5 },
  ],
};

vi.mock('../src/net/LobbyClient', () => ({
  LobbyClient: class {
    status = 'online';
    version = 1;
    battles = new Map([[ROOM, { roomId: ROOM, clients: 1, maxClients: 10, metadata: meta, receivedAt: 0 }]]);
    subscribe() {
      return () => {};
    }
    close() {}
  },
}));
vi.mock('../src/net/serverConfig', () => ({ fetchServerConfig: () => Promise.resolve(null), fetchServerMaps: () => Promise.resolve(null) }));
vi.mock('../src/app/account', () => ({
  account: {
    user: null,
    token: '',
    version: 0,
    subscribe: () => () => {},
    restore: () => Promise.resolve(),
    save: () => {},
    ownership: () => ({}),
  },
}));
vi.mock('../src/app/storage', async (orig) => ({
  ...(await orig<typeof import('../src/app/storage')>()),
  loadName: () => 'Tester',
}));

const { LobbyApp } = await import('../src/lobby/LobbyApp');

let host: HTMLElement;
let root: Root;
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function renderLobby(onStart: (req: StartRequest) => Promise<void>): Promise<void> {
  const props = { serverUrl: 'ws://test', config: createDefaultConfig(), preview: {}, gfx: {}, onStart } as unknown as LobbyProps;
  await act(async () => root.render(<LobbyApp {...props} />));
}

describe('lobby: join a listed battle', () => {
  it('«Приєднатися» opens the team dialog outside every clipping panel, the picked team goes to onStart', async () => {
    const onStart = vi.fn((_req: StartRequest) => new Promise<void>(() => {}));
    await renderLobby(onStart);

    await act(async () => button('Приєднатися')!.click());
    const dialog = host.querySelector('.modal.join');
    expect(dialog).not.toBeNull();
    // `.panel` has a clip-path: a modal inside one is clipped away and its buttons get no clicks (the 10a bug).
    const back = dialog!.closest('.modal-back')!;
    expect(back.parentElement!.closest('.panel')).toBeNull();
    expect(button('За синіх')!.className).toContain('primary'); // suggested: fewer humans

    await act(async () => button('За червоних')!.click());
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0]![0]).toEqual({ roomId: ROOM, team: 1 });
    expect(host.querySelector('.modal.join')).toBeNull();
    expect(host.querySelector('.busy-overlay')?.textContent).toBe('Приєднання…');
  });

  it('a failed join shows why and keeps the lobby usable', async () => {
    const onStart = vi.fn((_req: StartRequest) => Promise.reject(new Error('The battle is full')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderLobby(onStart);
    await act(async () => button('Приєднатися')!.click());
    await act(async () => button('За синіх')!.click());
    expect(onStart.mock.calls[0]![0]).toEqual({ roomId: ROOM, team: 0 });
    expect(host.querySelector('.notice.error')?.textContent).toContain('The battle is full');
    expect(host.querySelector('.busy-overlay')).toBeNull();
    expect(button('Приєднатися')!.disabled).toBe(false);
  });
});
