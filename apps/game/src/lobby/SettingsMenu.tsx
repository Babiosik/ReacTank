import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CONTROL_SCHEMES, QUALITY_CHOICES, SCHEMES, type PlayerSettings, type SettingsPatch } from '@tanks/shared';
import { account } from '../app/account';
import { settings } from '../app/settings';
import { QUALITY_LABELS } from '../ui/Hud';

type Section = 'graphics' | 'audio' | 'ui' | 'controls';

const SECTIONS: [Section, string][] = [
  ['graphics', 'Графіка'],
  ['audio', 'Звук'],
  ['ui', 'Інтерфейс'],
  ['controls', 'Керування'],
];

const VOLUMES: [keyof PlayerSettings['audio'] & ('master' | 'sfx' | 'engine' | 'ui'), string][] = [
  ['master', 'Загальна'],
  ['sfx', 'Ефекти'],
  ['engine', 'Двигун'],
  ['ui', 'Інтерфейс'],
];

const subscribe = (fn: () => void) => settings.subscribe(fn);
const snapshot = () => settings.current;
const update = (patch: SettingsPatch) => settings.update(patch);

function Slider(props: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; disabled?: boolean; onChange: (v: number) => void }) {
  return (
    <label className="set-row">
      <span>{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <b className="set-val">{props.format(props.value)}</b>
    </label>
  );
}

function Toggle(props: { label: ReactNode; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check toggle">
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/**
 * Settings menu (stage 6c): the same panel in the lobby and over the battle
 * (Esc → Налаштування). Every change goes straight to the settings store,
 * which saves it (local storage + account) and the game reacts to it.
 */
export function SettingsPanel({ onClose, inBattle }: { onClose: () => void; inBattle?: boolean }) {
  const s = useSyncExternalStore(subscribe, snapshot);
  const signedIn = useSyncExternalStore(
    (fn) => account.subscribe(fn),
    () => account.user !== null,
  );
  const [tab, setTab] = useState<Section>('graphics');
  // In the lobby Esc closes the panel (in battle the session handles Esc).
  useEffect(() => {
    if (inBattle) return;
    const onKey = (e: KeyboardEvent) => e.code === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inBattle, onClose]);

  return (
    <div className="modal-back settings-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="panel modal settings">
        <div className="panel-head">
          <h2>Налаштування</h2>
          <button className="btn ghost" onClick={onClose}>
            Закрити (Esc)
          </button>
        </div>
        <nav className="tabs">
          {SECTIONS.map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </nav>

        <div className="set-body">
          {tab === 'graphics' && (
            <>
              <label className="set-row">
                <span>Якість</span>
                <select value={s.graphics.quality} onChange={(e) => update({ graphics: { quality: e.target.value as PlayerSettings['graphics']['quality'] } })}>
                  {QUALITY_CHOICES.map((q) => (
                    <option key={q} value={q}>
                      {QUALITY_LABELS[q]}
                    </option>
                  ))}
                </select>
              </label>
              <Slider
                label="Масштаб рендеру"
                value={s.graphics.renderScale}
                min={0.5}
                max={1}
                step={0.05}
                format={pct}
                disabled={s.graphics.quality === 'auto'}
                onChange={(v) => update({ graphics: { renderScale: v } })}
              />
              {s.graphics.quality === 'auto' && <p className="muted small">В авто-режимі масштаб підбирається сам за FPS.</p>}
              <Toggle label="Показувати FPS і статистику рендеру" value={s.graphics.showFps} onChange={(v) => update({ graphics: { showFps: v } })} />
            </>
          )}

          {tab === 'audio' && (
            <>
              {VOLUMES.map(([k, label]) => (
                <Slider key={k} label={label} value={s.audio[k]} min={0} max={1} step={0.05} format={pct} onChange={(v) => update({ audio: { [k]: v } })} />
              ))}
              <Toggle
                label={
                  <>
                    Без звуку <small className="muted">(M)</small>
                  </>
                }
                value={s.audio.muted}
                onChange={(v) => update({ audio: { muted: v } })}
              />
              <Toggle label="Звук швидких фраз команди" value={s.audio.quickChatSound} onChange={(v) => update({ audio: { quickChatSound: v } })} />
            </>
          )}

          {tab === 'ui' && (
            <>
              <Toggle label="Тряска камери (вибухи, влучання)" value={s.ui.shake} onChange={(v) => update({ ui: { shake: v } })} />
              <Toggle label="Червона віньєтка при низькому HP" value={s.ui.vignette} onChange={(v) => update({ ui: { vignette: v } })} />
              <Toggle label="Імена над ворогами" value={s.ui.enemyNames} onChange={(v) => update({ ui: { enemyNames: v } })} />
              <label className="set-row">
                <span>Смужки HP союзників</span>
                <select value={s.ui.allyBars} onChange={(e) => update({ ui: { allyBars: e.target.value === 'damaged' ? 'damaged' : 'always' } })}>
                  <option value="always">Завжди</option>
                  <option value="damaged">Лише поранені</option>
                </select>
              </label>
            </>
          )}

          {tab === 'controls' && (
            <>
              <div className="schemes">
                {CONTROL_SCHEMES.map((id) => {
                  const sc = SCHEMES[id];
                  return (
                    <label key={id} className={`scheme${s.controls.scheme === id ? ' active' : ''}`}>
                      <input type="radio" name="scheme" checked={s.controls.scheme === id} onChange={() => update({ controls: { scheme: id } })} />
                      <span className="scheme-name">{sc.name}</span>
                      <span className="scheme-keys">
                        {sc.help.map(([k, what]) => (
                          <span key={k}>
                            <b>{k}</b> {what}
                          </span>
                        ))}
                      </span>
                    </label>
                  );
                })}
              </div>
              <Slider
                label="Чутливість миші"
                value={s.controls.mouseSensitivity}
                min={0.2}
                max={3}
                step={0.1}
                format={(v) => `×${v.toFixed(1)}`}
                disabled={s.controls.scheme !== 'mouse'}
                onChange={(v) => update({ controls: { mouseSensitivity: v } })}
              />
              <p className="muted small">Завжди: Tab рахунок, F1 підказка, Esc меню{s.controls.scheme === 'mouse' ? ' (і звільнити курсор)' : ''}, M звук. Корпус і башта — лише в гаражі (Esc → Гараж).</p>
              <p className="muted small">
                Швидкі фрази команді: клавіші <b>1–4</b> (одразу, без меню). Не частіше ніж раз на 2 с.
              </p>
            </>
          )}
        </div>
        <p className="muted small set-foot">{signedIn ? 'Зберігається в акаунті.' : 'Зберігається на цьому комп’ютері (увійди, щоб зберігати в акаунті).'}</p>
      </div>
    </div>
  );
}
