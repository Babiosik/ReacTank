import { useEffect, useState, useSyncExternalStore } from 'react';
import { MAX_PLAYER_NAME } from '@tanks/shared';
import { account } from '../app/account';
import { loadLoadout, loadName } from '../app/storage';
import { LobbyClient } from '../net/LobbyClient';
import { fetchServerConfig } from '../net/serverConfig';
import { AccountBox } from './AccountBox';
import { BattleList } from './BattleList';
import { CreateBattle } from './CreateBattle';
import { Garage } from './Garage';
import { SettingsPanel } from './SettingsMenu';
import type { LobbyProps, StartRequest } from './mount';

type Tab = 'battles' | 'garage';

/** Lobby screen: battles list / create, garage, nickname, settings. */
/** How often the open lobby re-reads the server's balance (admin publishes show up without a reload). */
const CONFIG_REFRESH_MS = 15_000;

export function LobbyApp({ serverUrl, config: builtIn, preview, message, onStart }: LobbyProps) {
  const [config, setConfig] = useState(builtIn);
  useEffect(() => {
    let version = -1;
    const pull = () =>
      void fetchServerConfig(serverUrl).then((r) => {
        if (r && r.version !== version) {
          version = r.version;
          setConfig(r.config);
        }
      });
    pull();
    const timer = setInterval(pull, CONFIG_REFRESH_MS);
    return () => clearInterval(timer);
  }, [serverUrl]);
  const [tab, setTab] = useState<Tab>('battles');
  const [name, setName] = useState(loadName);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(message ?? null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [lobby] = useState(() => new LobbyClient(serverUrl));
  useSyncExternalStore(
    (fn) => lobby.subscribe(fn),
    () => lobby.version,
  );
  useEffect(() => () => lobby.close(), [lobby]);
  // Signed-in session: the account's name and garage replace the local ones.
  const accountVersion = useSyncExternalStore(
    (fn) => account.subscribe(fn),
    () => account.version,
  );
  useEffect(() => void account.restore(serverUrl), [serverUrl]);
  useEffect(() => {
    if (account.user) setName(account.user.name);
  }, [accountVersion]);

  const start = async (req: StartRequest, label: string) => {
    if (!name.trim()) {
      setError('Введи нік, щоб інші бачили тебе в таблиці.');
      return;
    }
    setBusy(label);
    setError(null);
    try {
      await onStart(req);
    } catch (err) {
      console.error(err);
      setError(`Не вдалося: ${(err as Error)?.message ?? err}`);
      setBusy(null);
    }
  };

  const loadout = loadLoadout(Object.keys(config.weapons));
  return (
    <div className="ui lobby">
      <header className="lobby-head">
        <div className="logo">
          Лоуполі <span>Танки</span>
        </div>
        <nav className="tabs">
          <button className={tab === 'battles' ? 'active' : ''} onClick={() => setTab('battles')}>
            Бої
          </button>
          <button className={tab === 'garage' ? 'active' : ''} onClick={() => setTab('garage')}>
            Гараж
          </button>
        </nav>
        <label className="field inline">
          Нік
          <input
            value={name}
            maxLength={MAX_PLAYER_NAME}
            placeholder="Твій нік"
            onChange={(e) => {
              setName(e.target.value);
              account.save({ name: e.target.value });
            }}
          />
        </label>
        <AccountBox serverUrl={serverUrl} online={lobby.status === 'online'} />
        <button className="btn" onClick={() => setSettingsOpen(true)}>
          Налаштування
        </button>
      </header>

      {error && (
        <div className="notice error" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      <main className="lobby-main">
        {tab === 'battles' ? (
          <BattleList lobby={lobby} config={config} disabled={busy !== null} onJoin={(roomId, team) => start({ roomId, team }, 'Приєднання…')} onCreate={() => setCreating(true)} />
        ) : (
          <div className="panel">
            <Garage
              key={accountVersion}
              config={config}
              preview={preview}
              initial={loadout}
              onChange={(garage) => account.save({ garage })}
              note={account.user ? 'Збірка зберігається в акаунті і застосовується при вході в бій.' : 'Збірка зберігається на цьому комп’ютері і застосовується при вході в бій.'}
            />
          </div>
        )}
      </main>

      {creating && (
        <CreateBattle
          online={lobby.status === 'online'}
          onCancel={() => setCreating(false)}
          onSubmit={(settings, offline) => {
            setCreating(false);
            void start(offline ? { offline: settings } : { create: settings }, offline ? 'Запуск…' : 'Створення бою…');
          }}
        />
      )}
      {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
      {busy && <div className="busy-overlay">{busy}</div>}
    </div>
  );
}
