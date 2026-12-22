import { useEffect, useRef, useState } from 'react';
import {
  itemState,
  modLabel,
  modState,
  nextMod,
  ownedLoadout,
  ownedModLevel,
  ownedPaint,
  resolveItem,
  PLAYABLE_HULLS,
  rankDef,
  rankIconSvg,
  type GameConfig,
  type ItemKind,
  type PaintConfig,
  type PaintPattern,
  type PlayerProgress,
} from '@tanks/shared';
import type { Loadout } from '../app/storage';
import type { GaragePreview } from '../render/GaragePreview';
import { hullStats, statDelta, weaponStats, weaponTraits, type StatRow } from './stats';

interface Props {
  config: GameConfig;
  preview: GaragePreview;
  initial: Loadout;
  onChange: (l: Loadout) => void;
  note?: string;
  /** Rank, crystals and purchases (a guest: the starter kit). */
  progress: Readonly<PlayerProgress>;
  /** Buys an item; returns an error message or null. Absent: buying is off here (guest / mid-battle). */
  onBuy?: (kind: ItemKind, id: string) => Promise<string | null>;
  /** Why buying is off (shown on buyable cards). */
  buyHint?: string;
  /** Buys the next modification level; error message or null. Absent: off here (guest / mid-battle). */
  onUpgrade?: (kind: ItemKind, id: string, level: number) => Promise<string | null>;
}

/** A rank insignia as inline SVG (markup built from pure path data, no user input). */
export function RankIcon({ config, rank, size = 18 }: { config: GameConfig; rank: number; size?: number }) {
  const d = rankDef(config.progression, rank);
  if (!d) return null;
  return <span className="rank-icon" title={d.name} dangerouslySetInnerHTML={{ __html: rankIconSvg(d, size) }} />;
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

const PATTERN_NAMES: Record<PaintPattern, string> = {
  none: 'без візерунка',
  camo: 'камуфляж',
  digital: 'цифровий камуфляж',
  stripes: 'смуги',
  vyshyvanka: 'орнамент-вишиванка',
  waves: 'хвилі',
  zigzag: 'гори (зигзаг)',
  steppe: 'камуфляж «Степ»',
  carpathians: 'камуфляж «Карпати»',
  steppe_2: 'камуфляж «Степ» II',
  steppe_3: 'камуфляж «Степ» III',
  steppe_4: 'камуфляж «Степ» IV',
  carpathians_2: 'камуфляж «Карпати» II',
  carpathians_3: 'камуфляж «Карпати» III',
  carpathians_4: 'камуфляж «Карпати» IV',
  tiger: 'тигрові смуги',
  tiger_2: 'тигрові смуги II',
  tiger_3: 'тигрові смуги III',
  kalyna: 'грона калини',
  night: 'зоряна ніч',
  sunflower: 'соняшники',
  kovyla: 'кетяги ковили',
  burevii: 'завихрення',
  hrim: 'грозові хмари',
};

/** The paint's three colors as small swatches. */
function Swatches({ paint, size = 12 }: { paint: PaintConfig; size?: number }) {
  return (
    <span className="swatches">
      {[paint.primary, paint.secondary, paint.accent].map((c, i) => (
        <span key={i} className="swatch" style={{ background: hex(c), width: size, height: size }} />
      ))}
    </span>
  );
}

function Stats({ rows, base }: { rows: StatRow[]; base: StatRow[] | null }) {
  return (
    <div className="stats">
      {rows.map((r) => {
        const delta = base ? statDelta(r, base) : null;
        return (
          <div className="stat" key={r.label}>
            <span className="stat-label">{r.label}</span>
            <span className="stat-value">
              {r.value}
              {delta && <span className={`stat-delta ${delta.good ? 'good' : 'bad'}`}>{delta.text}</span>}
            </span>
            <div className="stat-bar">
              <div style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, r.bar))})` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Garage: Turrets / Hulls / Paints tabs with item cards (locked by rank / buy for N /
 * bought / equipped), the rotating 3D preview (GaragePreview draws into the
 * `.garage-preview` box) and a details column. Hovering a card compares its
 * stats with the equipped item; clicking an owned card equips it, clicking
 * any other card previews it with its buy button.
 */
export function Garage({ config, preview, initial, onChange, note, progress, onBuy, buyHint, onUpgrade }: Props) {
  const [loadout, setLoadout] = useState<Loadout>(() => ({
    ...ownedLoadout(config, progress, initial.hullId, initial.weaponId),
    paintId: ownedPaint(config, progress, initial.paintId),
  }));
  const [tab, setTab] = useState<ItemKind>('weapon');
  const [focus, setFocus] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const hulls = PLAYABLE_HULLS.map((id) => config.hulls[id]!);
  const weapons = Object.values(config.weapons);
  const paints = Object.values(config.paints);
  const paintId = loadout.paintId ?? ownedPaint(config, progress, undefined);
  const equipped = tab === 'hull' ? loadout.hullId : tab === 'weapon' ? loadout.weaponId : paintId;
  const shownId = hover ?? focus ?? equipped;
  // the preview shows the clicked (tried-on) item over the equipped loadout
  const previewHull = tab === 'hull' && focus ? focus : loadout.hullId;
  const previewWeapon = tab === 'weapon' && focus ? focus : loadout.weaponId;
  const previewPaint = tab === 'paint' && focus ? focus : paintId;

  useEffect(() => {
    const el = box.current!;
    preview.attach(el);
    return () => preview.detach(el);
  }, [preview]);

  const levelOf = (kind: ItemKind, id: string) => ownedModLevel(config, progress, kind, id);
  const previewHullLevel = levelOf('hull', previewHull);
  const previewWeaponLevel = levelOf('weapon', previewWeapon);
  useEffect(() => {
    preview.setLoadout(previewHull, previewWeapon, previewHullLevel, previewWeaponLevel);
  }, [preview, previewHull, previewWeapon, previewHullLevel, previewWeaponLevel]);
  const paintDef = config.paints[previewPaint]!;
  useEffect(() => {
    preview.setPaint(paintDef);
  }, [preview, paintDef]);

  // the stored choice had an item this account doesn't own: save the owned one
  useEffect(() => {
    if (loadout.hullId !== initial.hullId || loadout.weaponId !== initial.weaponId || loadout.paintId !== initial.paintId) onChange(loadout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const equip = (id: string) => {
    const l = tab === 'hull' ? { ...loadout, hullId: id } : tab === 'weapon' ? { ...loadout, weaponId: id } : { ...loadout, paintId: id };
    setLoadout(l);
    setFocus(null);
    onChange(l);
  };

  const click = (id: string) => {
    setError(null);
    if (itemState(config, progress, tab, id) === 'owned') equip(id);
    else setFocus(id);
  };

  const buy = async (id: string) => {
    if (!onBuy) return;
    setBusy(true);
    setError(null);
    const err = await onBuy(tab, id);
    setBusy(false);
    if (err) setError(err);
    // equipping right after a purchase: the parent re-renders with the new progress (owned now)
    else equip(id);
  };

  const upgrade = async (id: string, level: number) => {
    if (!onUpgrade) return;
    setBusy(true);
    setError(null);
    const err = await onUpgrade(tab, id, level);
    setBusy(false);
    if (err) setError(err);
  };

  const items: readonly { id: string; name: string; rankRequired: number; price: number; mods?: readonly unknown[] }[] =
    tab === 'hull' ? hulls : tab === 'weapon' ? weapons : paints;
  /** Stats of an item at a modification level (default: the level the player owns). Paints have none. */
  const statsOf = (id: string, level = levelOf(tab, id)) =>
    tab === 'hull' ? hullStats(resolveItem(config.hulls[id]!, level), hulls) : tab === 'weapon' ? weaponStats(resolveItem(config.weapons[id]!, level), weapons) : [];
  const shown = tab === 'hull' ? config.hulls[shownId]! : tab === 'weapon' ? config.weapons[shownId]! : config.paints[shownId]!;
  const shownMods = 'mods' in shown ? shown.mods : [];
  const shownState = itemState(config, progress, tab, shownId);
  const shownLevel = levelOf(tab, shownId);
  const mod = modState(config, progress, tab, shownId);
  const next = nextMod(config, tab, shownId, shownLevel);

  return (
    <div className="garage">
      <div className="garage-col garage-items">
        <nav className="tabs garage-tabs">
          <button className={tab === 'weapon' ? 'active' : ''} onClick={() => (setTab('weapon'), setFocus(null))}>
            Башти
          </button>
          <button className={tab === 'hull' ? 'active' : ''} onClick={() => (setTab('hull'), setFocus(null))}>
            Корпуси
          </button>
          <button className={tab === 'paint' ? 'active' : ''} onClick={() => (setTab('paint'), setFocus(null))}>
            Фарби
          </button>
        </nav>
        <div className="cards">
          {items.map((it, i) => {
            const st = itemState(config, progress, tab, it.id);
            const on = it.id === equipped;
            return (
              <button
                key={it.id}
                className={`card ${st}${on ? ' equipped' : ''}${it.id === focus ? ' focus' : ''}`}
                onClick={() => click(it.id)}
                onMouseEnter={() => setHover(it.id)}
                onMouseLeave={() => setHover(null)}
                title={tab === 'weapon' ? `Клавіша ${i + 1} у бою` : tab === 'hull' ? 'H у бою — наступний корпус' : undefined}
              >
                <span className="card-name">
                  {tab === 'paint' && <Swatches paint={config.paints[it.id]!} />}
                  {it.name}
                  {st === 'owned' && !!it.mods?.length && <span className={`mod-badge m${levelOf(tab, it.id)}`}>{modLabel(levelOf(tab, it.id))}</span>}
                </span>
                <span className="card-state">
                  {on ? (
                    'Обрано'
                  ) : st === 'owned' ? (
                    'Куплено'
                  ) : st === 'buy' ? (
                    <>💎 {it.price}</>
                  ) : (
                    <>
                      🔒 <RankIcon config={config} rank={it.rankRequired} size={14} /> {rankDef(config.progression, it.rankRequired)?.name}
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="garage-center">
        <div className="garage-preview" ref={box} />
        <div className="garage-name">
          {config.hulls[previewHull]!.name} {modLabel(previewHullLevel)} · {config.weapons[previewWeapon]!.name} {modLabel(previewWeaponLevel)} · {paintDef.name}
        </div>
        {note && <div className="garage-note">{note}</div>}
      </div>
      <div className="garage-col garage-details">
        <div className="weapon-title">
          {shown.name}
          {shownState === 'owned' && shownMods.length > 0 && <span className={`mod-badge m${shownLevel}`}>{modLabel(shownLevel)}</span>}
        </div>
        {'description' in shown && shown.description && <div className="weapon-desc">{shown.description}</div>}
        {'pattern' in shown ? (
          <div className="paint-info">
            <Swatches paint={shown} size={22} />
            <div className="muted">Візерунок: {PATTERN_NAMES[shown.pattern]}</div>
            <div className="muted small">Лише вигляд: характеристики танка не змінюються. Інші гравці бачать твою фарбу.</div>
          </div>
        ) : (
          <Stats rows={statsOf(shownId)} base={shownId !== equipped ? statsOf(equipped) : null} />
        )}
        {tab === 'weapon' && (
          <ul className="traits">
            {weaponTraits(config.weapons[shownId]!).map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        )}
        <div className="item-action">
          {shownState === 'owned' ? (
            shownId === equipped ? (
              <span className="muted">Встановлено</span>
            ) : (
              <button className="btn primary" onClick={() => equip(shownId)}>
                Обрати
              </button>
            )
          ) : shownState === 'buy' ? (
            onBuy ? (
              <button className="btn primary" disabled={busy || progress.crystals < shown.price} onClick={() => void buy(shownId)}>
                {busy ? 'Купівля…' : `Купити за 💎 ${shown.price}`}
              </button>
            ) : (
              <span className="muted">{buyHint ?? 'Купівля недоступна'}</span>
            )
          ) : (
            <span className="muted">
              Відкривається з рангу <RankIcon config={config} rank={shown.rankRequired} size={14} /> {rankDef(config.progression, shown.rankRequired)?.name}
            </span>
          )}
          {shownState === 'buy' && onBuy && progress.crystals < shown.price && (
            <div className="muted small">Бракує 💎 {shown.price - progress.crystals}</div>
          )}
          {error && <div className="notice error">{error}</div>}
        </div>
        {mod !== 'unowned' && shownMods.length > 0 && (
          <div className="mod-panel">
            {mod === 'max' || !next ? (
              <div className="muted">Максимальна модифікація {modLabel(shownLevel)}</div>
            ) : (
              <>
                <div className="mod-title">
                  {modLabel(shownLevel)} → {next.label}
                </div>
                <Stats rows={statsOf(shownId, next.level)} base={statsOf(shownId, shownLevel)} />
                {mod === 'locked' ? (
                  <span className="muted">
                    {next.label} відкривається з рангу <RankIcon config={config} rank={next.rankRequired} size={14} /> {rankDef(config.progression, next.rankRequired)?.name}
                  </span>
                ) : onUpgrade ? (
                  <>
                    <button className="btn primary" disabled={busy || progress.crystals < next.price} onClick={() => void upgrade(shownId, next.level)}>
                      {busy ? 'Покращення…' : `Покращити до ${next.label} за 💎 ${next.price}`}
                    </button>
                    {progress.crystals < next.price && <div className="muted small">Бракує 💎 {next.price - progress.crystals}</div>}
                  </>
                ) : (
                  <span className="muted">{buyHint ?? 'Покращення недоступне'}</span>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
