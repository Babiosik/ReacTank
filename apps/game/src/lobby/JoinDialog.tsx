import { defaultTeam, MAPS, TEAM_JOIN_LABELS, TEAM_NAMES } from '@tanks/shared';
import type { BattleListing } from '../net/LobbyClient';

interface Props {
  battle: BattleListing;
  onCancel: () => void;
  onJoin: (team: number) => void;
}

/**
 * "Join battle": both teams with their humans / bots / seats; the player
 * picks one. The suggested team (fewer humans) is the primary button. Bots
 * hold every seat no human takes, so a full team has no free seat.
 */
export function JoinDialog({ battle, onCancel, onJoin }: Props) {
  const m = battle.metadata;
  const teams = m.teams;
  const suggested = defaultTeam(teams);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="panel modal join">
        <div className="panel-head">
          <h2>{m.name}</h2>
          <small>{MAPS[m.mapId]?.name ?? m.mapId}</small>
        </div>
        <div className="join-teams">
          {[0, 1].map((t) => {
            const team = teams[t]!;
            const full = team.humans >= team.seats;
            return (
              <div key={t} className={`join-team team-card${t}`}>
                <h3 className={`team${t}`}>{TEAM_NAMES[t]}</h3>
                <div className="score">рахунок {m.score[t]}</div>
                <div>Люди: {team.humans}</div>
                <div>Боти: {team.seats - team.humans}</div>
                <div>Місць: {team.seats}</div>
                <button className={`btn team-btn team${t}${t === suggested ? ' primary' : ''}`} disabled={full} onClick={() => onJoin(t)} autoFocus={t === suggested}>
                  {full ? 'Немає місць' : TEAM_JOIN_LABELS[t]}
                </button>
              </div>
            );
          })}
        </div>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onCancel}>
            Скасувати
          </button>
        </div>
      </div>
    </div>
  );
}
