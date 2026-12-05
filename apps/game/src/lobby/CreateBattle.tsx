import { useMemo, useState } from 'react';
import {
  BOT_DIFFICULTIES,
  battleMaps,
  BOT_PROFILES,
  defaultMatchSettings,
  mapTeamCapacity,
  MAPS,
  MAX_BATTLE_NAME,
  MODE_IDS,
  MODE_NAMES,
  parseMatchSettings,
  type MatchSettings,
} from '@tanks/shared';
import { loadLastBattle, saveLastBattle } from '../app/storage';

interface Props {
  online: boolean;
  onCancel: () => void;
  onSubmit: (settings: MatchSettings, offline: boolean) => void;
}

interface Form {
  name: string;
  mapId: string;
  mode: MatchSettings['mode'];
  useKills: boolean;
  kills: number;
  useTime: boolean;
  minutes: number;
  botDifficulty: MatchSettings['botDifficulty'];
  botsPerTeam: number;
  offline: boolean;
}

function initialForm(online: boolean): Form {
  const d = defaultMatchSettings();
  const base: Form = {
    name: d.name,
    mapId: d.mapId,
    mode: d.mode,
    useKills: true,
    kills: d.killLimit ?? 20,
    useTime: true,
    minutes: (d.timeLimitMs ?? 600_000) / 60_000,
    botDifficulty: d.botDifficulty,
    botsPerTeam: d.botsPerTeam,
    offline: !online,
  };
  const last = loadLastBattle() as Partial<Form> | null;
  const merged = last && typeof last === 'object' ? { ...base, ...last } : base;
  if (!online) merged.offline = true;
  if (!MAPS[merged.mapId]?.battle) merged.mapId = base.mapId;
  return merged;
}

function toSettings(f: Form): unknown {
  return {
    name: f.name,
    mapId: f.mapId,
    mode: f.mode,
    killLimit: f.useKills ? f.kills : undefined,
    timeLimitMs: f.useTime ? Math.round(f.minutes * 60_000) : undefined,
    botDifficulty: f.botDifficulty,
    botsPerTeam: f.botsPerTeam,
  };
}

/** "Create battle" form; the same settings run on the server or offline. */
export function CreateBattle({ online, onCancel, onSubmit }: Props) {
  const [f, setF] = useState<Form>(() => initialForm(online));
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const maps = battleMaps();
  const cap = MAPS[f.mapId] ? Math.min(...mapTeamCapacity(MAPS[f.mapId]!)) : 1;
  const parsed = useMemo(() => parseMatchSettings(toSettings(f)), [f]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed.ok) return;
    saveLastBattle(f);
    onSubmit(parsed.settings, f.offline || !online);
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
          <label className="field">
            Режим
            <select value={f.mode} onChange={(e) => set('mode', e.target.value as Form['mode'])}>
              {MODE_IDS.map((m) => (
                <option key={m} value={m}>
                  {MODE_NAMES[m]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="goal">
          <legend>Ціль (досить однієї; якщо обидві — що настане першим)</legend>
          <label className="check">
            <input type="checkbox" checked={f.useKills} onChange={(e) => set('useKills', e.target.checked)} />
            Ліміт вбивств команди
            <input type="number" min={1} max={999} value={f.kills} disabled={!f.useKills} onChange={(e) => set('kills', Number(e.target.value))} />
          </label>
          <label className="check">
            <input type="checkbox" checked={f.useTime} onChange={(e) => set('useTime', e.target.checked)} />
            Ліміт часу, хв
            <input type="number" min={1} max={60} value={f.minutes} disabled={!f.useTime} onChange={(e) => set('minutes', Number(e.target.value))} />
          </label>
        </fieldset>
        <div className="row">
          <label className="field">
            Боти
            <select value={f.botDifficulty} onChange={(e) => set('botDifficulty', e.target.value as Form['botDifficulty'])}>
              {BOT_DIFFICULTIES.map((d) => (
                <option key={d} value={d}>
                  {BOT_PROFILES[d]!.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Місць у команді (вільні займають боти)
            <input type="number" min={1} max={cap} value={f.botsPerTeam} onChange={(e) => set('botsPerTeam', Number(e.target.value))} />
          </label>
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
