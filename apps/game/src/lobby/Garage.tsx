import { useEffect, useRef, useState } from 'react';
import { PLAYABLE_HULLS, type GameConfig } from '@tanks/shared';
import type { Loadout } from '../app/storage';
import type { GaragePreview } from '../render/GaragePreview';
import { hullStats, weaponStats, weaponTraits, type StatRow } from './stats';

interface Props {
  config: GameConfig;
  preview: GaragePreview;
  initial: Loadout;
  onChange: (l: Loadout) => void;
  note?: string;
}

function Stats({ rows }: { rows: StatRow[] }) {
  return (
    <div className="stats">
      {rows.map((r) => (
        <div className="stat" key={r.label}>
          <span className="stat-label">{r.label}</span>
          <span className="stat-value">{r.value}</span>
          <div className="stat-bar">
            <div style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, r.bar))})` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Hull + turret picker with the rotating 3D preview (drawn by GaragePreview
 * into the `.garage-preview` box) and key stats from the config.
 */
export function Garage({ config, preview, initial, onChange, note }: Props) {
  const [loadout, setLoadout] = useState<Loadout>(initial);
  const box = useRef<HTMLDivElement>(null);
  const hulls = PLAYABLE_HULLS.map((id) => config.hulls[id]!);
  const weapons = Object.values(config.weapons);
  const hull = config.hulls[loadout.hullId]!;
  const weapon = config.weapons[loadout.weaponId]!;

  useEffect(() => {
    const el = box.current!;
    preview.attach(el);
    return () => preview.detach(el);
  }, [preview]);

  useEffect(() => {
    preview.setLoadout(loadout.hullId, loadout.weaponId);
  }, [preview, loadout]);

  const pick = (l: Loadout) => {
    setLoadout(l);
    onChange(l);
  };

  return (
    <div className="garage">
      <div className="garage-col">
        <h3>Корпус</h3>
        <div className="pick-list">
          {hulls.map((h) => (
            <button key={h.id} className={`pick${h.id === loadout.hullId ? ' active' : ''}`} onClick={() => pick({ ...loadout, hullId: h.id })}>
              {h.name}
            </button>
          ))}
        </div>
        <Stats rows={hullStats(hull, hulls)} />
      </div>
      <div className="garage-center">
        <div className="garage-preview" ref={box} />
        <div className="garage-name">
          {hull.name} · {weapon.name}
        </div>
        {note && <div className="garage-note">{note}</div>}
      </div>
      <div className="garage-col">
        <h3>Башта</h3>
        <div className="pick-list grid">
          {weapons.map((w, i) => (
            <button
              key={w.id}
              className={`pick${w.id === loadout.weaponId ? ' active' : ''}`}
              onClick={() => pick({ ...loadout, weaponId: w.id })}
              title={`Клавіша ${i + 1} у бою`}
            >
              {w.name}
            </button>
          ))}
        </div>
        <div className="weapon-title">{weapon.name}</div>
        {weapon.description && <div className="weapon-desc">{weapon.description}</div>}
        <Stats rows={weaponStats(weapon, weapons)} />
        <ul className="traits">
          {weaponTraits(weapon).map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
