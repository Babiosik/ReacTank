import { useEffect, useState } from 'react';
import { MAPS, MODE_NAMES, type GameConfig, type ModeId } from '@tanks/shared';
import { MapThumb } from './MapThumb';
import type { BattleListing, LobbyClient } from '../net/LobbyClient';
import { formatClock } from '../ui/Hud';

interface Props {
  lobby: LobbyClient;
  config: GameConfig;
  disabled: boolean;
  /** «Приєднатися»: the lobby opens the team dialog (JoinDialog) for this room. */
  onPick: (roomId: string) => void;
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
  if (m.captureLimit != null) parts.push(`${m.captureLimit} захоплень`);
  if (m.pointLimit != null) parts.push(`${m.pointLimit} очок`);
  if (m.timeLimitMs !== null) parts.push(`${Math.round(m.timeLimitMs / 60000)} хв`);
  return parts.join(' / ');
}

/**
 * Realtime list of battles on the server. «Приєднатися» only reports the
 * room: the team dialog must not render in here, because `.panel` has a
 * clip-path that clips (and makes unclickable) even a fixed-position modal.
 */
export function BattleList({ lobby, config, disabled, onPick, onCreate }: Props) {
  const [now, setNow] = useState(() => performance.now());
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
                  <td className="map-cell">
                    <MapThumb mapId={m.mapId} className="small" />
                    {MAPS[m.mapId]?.name ?? m.mapId}
                  </td>
                  <td>{MODE_NAMES[m.mode as ModeId] ?? m.mode}</td>
                  <td>{goal(b)}</td>
                  <td className="score">
                    <b className="team0">{m.score[0]}</b> : <b className="team1">{m.score[1]}</b>
                  </td>
                  <td>{timeLeft(b, now)}</td>
                  <td>
                    <span className="team0">{m.teams[0].humans}</span>+<span className="team1">{m.teams[1].humans}</span>/{m.seats} <small>· боти ~{m.botRank} зв.</small>
                  </td>
                  <td>
                    <button className="btn" disabled={disabled || full} onClick={() => onPick(b.roomId)}>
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
