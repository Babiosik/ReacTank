import { useMemo, useState } from 'react';
import {
  battleMaps,
  defaultMatchSettings,
  mapTeamCapacity,
  MAPS,
  MAX_BATTLE_NAME,
  MODE_DEFS,
  MODE_IDS,
  MODE_LIMIT_LABELS,
  MAX_POINT_LIMIT,
  MODE_NAMES,
  parseMatchSettings,
  TEAM_JOIN_LABELS,
  type MatchSettings,
} from '@tanks/shared';
import { MapThumb } from './MapThumb';
import { loadLastBattle, saveLastBattle } from '../app/storage';

interface Props {
  online: boolean;
  onCancel: () => void;
  onSubmit: (settings: MatchSettings, offline: boolean, team: number) => void;
}

interface Form {
  name: string;
  mapId: string;
  mode: MatchSettings['mode'];
  useKills: boolean;
  kills: number;
  /** Capture the flag limit (stage 16a); the score limit shown is the mode's own. */
  useCaptures: boolean;
  captures: number;
  /** Control points score limit (stage 16b). */
  usePoints: boolean;
  points: number;
  useTime: boolean;
  minutes: number;
  botsPerTeam: number;
  offline: boolean;
  /** My team (0 blue, 1 red). */
  team: number;
}

function initialForm(online: boolean): Form {
  const d = defaultMatchSettings();
  const base: Form = {
    name: d.name,
    mapId: d.mapId,
    mode: d.mode,
    useKills: true,
    kills: d.killLimit ?? 20,
    useCaptures: true,
    captures: MODE_DEFS.ctf.defaultLimit,
    usePoints: true,
    points: MODE_DEFS.cp.defaultLimit,
    useTime: true,
    minutes: (d.timeLimitMs ?? 600_000) / 60_000,
    botsPerTeam: d.botsPerTeam,
    offline: !online,
    team: 0,
  };
  const last = loadLastBattle() as Partial<Form> | null;
  const merged = last && typeof last === 'object' ? { ...base, ...last } : base;
  if (!online) merged.offline = true;
  if (!MODE_IDS.includes(merged.mode)) merged.mode = base.mode;
  if (!battleMaps(merged.mode).some((m) => m.id === merged.mapId)) merged.mapId = battleMaps(merged.mode)[0]?.id ?? base.mapId;
  if (merged.team !== 0 && merged.team !== 1) merged.team = 0;
  return merged;
}

function toSettings(f: Form): unknown {
  return {
    name: f.name,
    mapId: f.mapId,
    mode: f.mode,
    killLimit: f.mode === 'tdm' && f.useKills ? f.kills : undefined,
    captureLimit: f.mode === 'ctf' && f.useCaptures ? f.captures : undefined,
    pointLimit: f.mode === 'cp' && f.usePoints ? f.points : undefined,
    timeLimitMs: f.useTime ? Math.round(f.minutes * 60_000) : undefined,
    botsPerTeam: f.botsPerTeam,
  };
}

/** "Create battle" form; the same settings run on the server or offline. */
export function CreateBattle({ online, onCancel, onSubmit }: Props) {
  const [f, setF] = useState<Form>(() => initialForm(online));
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const maps = battleMaps(f.mode);
  const cap = MAPS[f.mapId] ? Math.min(...mapTeamCapacity(MAPS[f.mapId]!)) : 1;
  const parsed = useMemo(() => parseMatchSettings(toSettings(f)), [f]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed.ok) return;
    saveLastBattle(f);
    onSubmit(parsed.settings, f.offline || !online, f.team);
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form className="panel modal create" onSubmit={submit}>
        <div className="panel-head">
          <h2>Створити бій</h2>
        </div>
        <label className="field">
          Назва
          <input value={f.name} maxLength={MAX_BATTLE_NAME} onChange={(e) => set('name', e.target.value)} autoFocus />
        </label>
        <label className="field">
          Режим
          <select
            value={f.mode}
            onChange={(e) => {
              // only the maps that have this mode's objects (capture the flag: both flag bases; control points: 3+ points)
              const mode = e.target.value as Form['mode'];
              setF((x) => {
                const list = battleMaps(mode);
                const mapId = list.some((m) => m.id === x.mapId) ? x.mapId : (list[0]?.id ?? x.mapId);
                const c = MAPS[mapId] ? Math.min(...mapTeamCapacity(MAPS[mapId]!)) : x.botsPerTeam;
                return { ...x, mode, mapId, botsPerTeam: Math.min(x.botsPerTeam, c) };
              });
            }}
          >
            {MODE_IDS.map((m) => (
              <option key={m} value={m} disabled={battleMaps(m).length === 0}>
                {MODE_NAMES[m]}
                {battleMaps(m).length === 0 ? ' (немає мап)' : ''}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <label className="field">
            Мапа
            <select
              value={f.mapId}
              onChange={(e) => {
                const mapId = e.target.value;
                const c = Math.min(...mapTeamCapacity(MAPS[mapId]!));
                setF((x) => ({ ...x, mapId, botsPerTeam: Math.min(x.botsPerTeam, c) }));
              }}
            >
              {maps.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="map-preview">
          <MapThumb mapId={f.mapId} />
          {MAPS[f.mapId]?.description && <small>{MAPS[f.mapId]!.description}</small>}
        </div>
        <fieldset className="goal">
          <legend>Ціль (досить однієї; якщо обидві — що настане першим)</legend>
          {f.mode === 'cp' ? (
            <label className="check">
              <input type="checkbox" checked={f.usePoints} onChange={(e) => set('usePoints', e.target.checked)} />
              {MODE_LIMIT_LABELS.cp} команди
              <input type="number" min={1} max={MAX_POINT_LIMIT} step={50} value={f.points} disabled={!f.usePoints} onChange={(e) => set('points', Number(e.target.value))} />
            </label>
          ) : f.mode === 'ctf' ? (
            <label className="check">
              <input type="checkbox" checked={f.useCaptures} onChange={(e) => set('useCaptures', e.target.checked)} />
              {MODE_LIMIT_LABELS.ctf} прапора
              <input type="number" min={1} max={99} value={f.captures} disabled={!f.useCaptures} onChange={(e) => set('captures', Number(e.target.value))} />
            </label>
          ) : (
            <label className="check">
              <input type="checkbox" checked={f.useKills} onChange={(e) => set('useKills', e.target.checked)} />
              {MODE_LIMIT_LABELS.tdm} команди
              <input type="number" min={1} max={999} value={f.kills} disabled={!f.useKills} onChange={(e) => set('kills', Number(e.target.value))} />
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={f.useTime} onChange={(e) => set('useTime', e.target.checked)} />
            Ліміт часу, хв
            <input type="number" min={1} max={60} value={f.minutes} disabled={!f.useTime} onChange={(e) => set('minutes', Number(e.target.value))} />
          </label>
        </fieldset>
        <div className="row">
          <label className="field">
            Місць у команді (вільні займають боти)
            <input type="number" min={1} max={cap} value={f.botsPerTeam} onChange={(e) => set('botsPerTeam', Number(e.target.value))} />
          </label>
        </div>
        <div className="team-pick">
          <span>Моя команда</span>
          {[0, 1].map((t) => (
            <button key={t} type="button" className={`btn team-btn team${t}${f.team === t ? ' on' : ''}`} onClick={() => set('team', t)}>
              {TEAM_JOIN_LABELS[t]}
            </button>
          ))}
        </div>
        <label className="check toggle">
          <input type="checkbox" checked={f.offline || !online} disabled={!online} onChange={(e) => set('offline', e.target.checked)} />
          Офлайн (лише ти і боти, без сервера){!online && ' — сервер недоступний'}
        </label>
        {!parsed.ok && <div className="notice error">{parsed.error}</div>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onCancel}>
            Скасувати
          </button>
          <button type="submit" className="btn primary" disabled={!parsed.ok}>
            {f.offline || !online ? 'Почати офлайн' : 'Створити'}
          </button>
        </div>
      </form>
    </div>
  );
}
