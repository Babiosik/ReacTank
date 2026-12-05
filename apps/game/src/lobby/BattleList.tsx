import { useEffect, useState } from 'react';
import { MAPS, MODE_NAMES, TEAM_NAMES, type GameConfig, type ModeId } from '@tanks/shared';
import type { BattleListing, LobbyClient } from '../net/LobbyClient';
import { formatClock } from '../ui/Hud';

interface Props {
  lobby: LobbyClient;
  config: GameConfig;
  disabled: boolean;
  onJoin: (roomId: string, team?: number) => void;
  onCreate: () => void;
}

function timeLeft(b: BattleListing, now: number): string {
  const m = b.metadata;
  if (m.phase === 1) return 'результати';
  if (m.timeLeftMs === null) return '—';
  return formatClock(Math.max(0, m.timeLeftMs - (now - b.receivedAt)));
}

function goal(b: BattleListing): string {
  const m = b.metadata;
  const parts: string[] = [];
  if (m.killLimit !== null) parts.push(`${m.killLimit} вбивств`);
  if (m.timeLimitMs !== null) parts.push(`${Math.round(m.timeLimitMs / 60000)} хв`);
  return parts.join(' / ');
}

/** Realtime list of battles on the server; join with an optional team preference. */
export function BattleList({ lobby, config, disabled, onJoin, onCreate }: Props) {
  const [now, setNow] = useState(() => performance.now());
  const [team, setTeam] = useState<number | undefined>(undefined);
  useEffect(() => {
    const t = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const battles = [...lobby.battles.values()].sort((a, b) => b.metadata.humans - a.metadata.humans || a.metadata.name.localeCompare(b.metadata.name));

  return (
    <div className="panel battles">
      <div className="panel-head">
        <h2>Бої</h2>
        <span className={`server-status ${lobby.status}`}>
          {lobby.status === 'online' ? 'сервер на звʼязку' : lobby.status === 'connecting' ? 'підключення…' : 'сервер недоступний — лише офлайн'}
        </span>
        <label className="field inline">
          Команда
          <select value={team ?? ''} onChange={(e) => setTeam(e.target.value === '' ? undefined : Number(e.target.value))}>
            <option value="">Авто (де менше людей)</option>
            <option value="0">{TEAM_NAMES[0]}</option>
            <option value="1">{TEAM_NAMES[1]}</option>
          </select>
        </label>
        <button className="btn primary" disabled={disabled} onClick={onCreate}>
          Створити бій
        </button>
      </div>
      {battles.length === 0 ? (
        <div className="empty">
          {lobby.status === 'online' ? 'Поки жодного бою. Створи свій — друг побачить його тут.' : 'Список боїв недоступний без сервера. Офлайн-бій можна створити кнопкою вище.'}
        </div>
      ) : (
        <table className="list">
          <thead>
            <tr>
              <th>Назва</th>
              <th>Мапа</th>
              <th>Режим</th>
              <th>Ціль</th>
              <th>Рахунок</th>
              <th>Лишилось</th>
              <th>Гравці</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {battles.map((b) => {
              const m = b.metadata;
              const full = m.humans >= m.seats;
              return (
                <tr key={b.roomId}>
                  <td className="name">{m.name}</td>
                  <td>{MAPS[m.mapId]?.name ?? m.mapId}</td>
                  <td>{MODE_NAMES[m.mode as ModeId] ?? m.mode}</td>
                  <td>{goal(b)}</td>
                  <td className="score">
                    <b className="team0">{m.score[0]}</b> : <b className="team1">{m.score[1]}</b>
                  </td>
                  <td>{timeLeft(b, now)}</td>
                  <td>
                    {m.humans}/{m.seats} <small>· боти {config.botProfiles[m.botDifficulty]?.name.toLowerCase() ?? m.botDifficulty}</small>
                  </td>
                  <td>
                    <button className="btn" disabled={disabled || full} onClick={() => onJoin(b.roomId, team)}>
                      {full ? 'Повний' : 'Приєднатися'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
