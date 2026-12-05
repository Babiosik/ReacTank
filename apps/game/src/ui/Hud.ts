import {
  boardLines,
  fromParticipant,
  fromScoreRow,
  TEAM_NAMES,
  type BoardSource,
  type ControlScheme,
  type GameConfig,
  type MatchResult,
  type ScoreRow,
} from '@tanks/shared';
import type { QualityChoice } from '../app/Graphics';
import type { QualityLevel } from '../render/quality';

export interface WeaponStatus {
  /** 0..1 fill of the lower bar. */
  fill: number;
  /** Bar mode: reload (yellow), energy (cyan), charge (violet), overheated (red). */
  mode: 'reload' | 'energy' | 'charge' | 'overheated';
}

export interface HudStats {
  fps: number;
  frameMs: number;
  calls: number;
  triangles: number;
  width: number;
  height: number;
  scale: number;
  level: QualityLevel;
  auto: boolean;
}

export const QUALITY_LABELS: Record<QualityChoice, string> = {
  auto: 'Авто',
  low: 'Низька',
  medium: 'Середня',
  high: 'Висока',
  ultra: 'Ультра',
};

export interface HudActions {
  onResume: () => void;
  onGarage: () => void;
  onSettings: () => void;
  onExit: () => void;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function formatClock(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** One team's table; the Tab board and the results screen share it (same columns, same ranking). */
function table(rows: readonly BoardSource[], team: number, config: GameConfig): string {
  const body = boardLines(rows, team, config)
    .map(
      (r) =>
        `<tr class="${r.me ? 'me' : ''}${r.bot ? ' bot' : ''}"><td>${esc(r.name)}</td><td class="loadout">${esc(r.loadout)}</td>` +
        `<td class="score">${r.score}</td><td>${r.kd}</td>` +
        `<td>${r.damage}${r.healing ? ` / <span class="heal">${r.healing}</span>` : ''}</td><td>${r.accuracy}</td></tr>`,
    )
    .join('');
  return (
    `<table class="board team${team}"><caption>${TEAM_NAMES[team]}</caption>` +
    '<thead><tr><th>Гравець</th><th>Збірка</th><th>Рахунок</th><th>КД</th><th>Шкода</th><th>Влучання</th></tr></thead>' +
    `<tbody>${body}</tbody></table>`
  );
}

/**
 * Battle overlay in plain DOM (no framework in the game loop). Text updates
 * are throttled by the callers; the scoreboard / results tables are rebuilt
 * only when shown or at most 4x/s.
 */
export class Hud {
  private readonly el: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly reloadFill: HTMLElement;
  private readonly hpFill: HTMLElement;
  private readonly busy: HTMLElement;
  private readonly status: HTMLElement;
  private readonly debug: HTMLElement;
  private readonly net: HTMLElement;
  private readonly conn: HTMLElement;
  private readonly help: HTMLElement;
  private readonly score: HTMLElement;
  private readonly board: HTMLElement;
  private readonly results: HTMLElement;
  private readonly menu: HTMLElement;
  private readonly vignette: HTMLElement;
  private readonly hitmarker: HTMLElement;
  private vignetteK = 0;
  /** React garage panel mounts here (mid-battle garage). */
  readonly garageHost: HTMLElement;
  /** React settings panel mounts here (Esc → Налаштування). */
  readonly settingsHost: HTMLElement;
  private helpScheme: ControlScheme | null = null;
  private helpTimer: ReturnType<typeof setTimeout> | undefined;
  private lastStatsUpdate = 0;
  private lastDebugUpdate = 0;
  private lastMode = '';
  private scoreText = '';
  private resultsShown: MatchResult | null = null;

  constructor(root: HTMLElement, actions: HudActions) {
    root.insertAdjacentHTML(
      'beforeend',
      `<div class="hud">
        <div class="hud-vignette"></div>
        <div class="hud-hitmarker"></div>
        <div class="hud-stats"></div>
        <div class="hud-score"></div>
        <div class="hud-debug" hidden></div>
        <div class="hud-net" hidden></div>
        <div class="hud-conn" hidden></div>
        <div class="hud-bars">
          <div class="hud-status"></div>
          <div class="bar hp"><div></div></div>
          <div class="bar reload"><div></div></div>
        </div>
        <div class="hud-help" hidden>
          <div class="hud-help-scheme"></div>
          <div class="hud-help-more"><b>Tab</b> — рахунок · <b>Esc</b> — меню, гараж, вихід у лобі</div>
          <div class="hud-help-more"><b>1–8</b> — башта · <b>H</b> — корпус (після респавну) · <b>F3</b> — боти · <b>M</b> — звук</div>
          <div class="hud-help-more"><b>F1</b> — сховати / показати цю підказку</div>
        </div>
        <div class="hud-help-hint"><b>F1</b> — керування</div>
        <div class="hud-busy" hidden>Перебудова графіки…</div>
        <div class="hud-overlay hud-board" hidden></div>
        <div class="hud-overlay hud-results" hidden></div>
        <div class="hud-overlay hud-menu" hidden>
          <div class="menu-box">
            <h2>Меню</h2>
            <button data-act="resume">Продовжити</button>
            <button data-act="garage">Гараж</button>
            <button data-act="settings">Налаштування</button>
            <button data-act="exit" class="danger">Вийти в лобі</button>
          </div>
        </div>
        <div class="hud-garage-host" hidden></div>
        <div class="settings-host" hidden></div>
      </div>`,
    );
    const hud = (this.el = root.querySelector<HTMLElement>('.hud:last-of-type')!);
    this.stats = hud.querySelector('.hud-stats')!;
    this.hpFill = hud.querySelector('.bar.hp > div')!;
    this.reloadFill = hud.querySelector('.bar.reload > div')!;
    this.busy = hud.querySelector('.hud-busy')!;
    this.status = hud.querySelector('.hud-status')!;
    this.debug = hud.querySelector('.hud-debug')!;
    this.net = hud.querySelector('.hud-net')!;
    this.conn = hud.querySelector('.hud-conn')!;
    this.help = hud.querySelector('.hud-help')!;
    this.score = hud.querySelector('.hud-score')!;
    this.board = hud.querySelector('.hud-board')!;
    this.results = hud.querySelector('.hud-results')!;
    this.menu = hud.querySelector('.hud-menu')!;
    this.garageHost = hud.querySelector('.hud-garage-host')!;
    this.settingsHost = hud.querySelector('.settings-host')!;
    this.vignette = hud.querySelector('.hud-vignette')!;
    this.hitmarker = hud.querySelector('.hud-hitmarker')!;
    this.menu.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest('button')?.dataset.act;
      if (act === 'resume') actions.onResume();
      else if (act === 'garage') actions.onGarage();
      else if (act === 'settings') actions.onSettings();
      else if (act === 'exit') actions.onExit();
    });
  }

  dispose(): void {
    clearTimeout(this.helpTimer);
    this.el.remove();
  }

  /** The hint lists the active scheme's keys (rebuilt only when the scheme changes). */
  setScheme(scheme: ControlScheme): void {
    if (scheme === this.helpScheme) return;
    this.helpScheme = scheme;
    this.help.querySelector('.hud-help-scheme')!.innerHTML =
      `<div class="hud-help-title">${esc(scheme.name)}</div>` + scheme.help.map(([k, what]) => `<div><b>${esc(k)}</b> — ${esc(what)}</div>`).join('');
  }

  /** FPS / render stats box on or off (settings). */
  setStatsVisible(visible: boolean): void {
    this.stats.hidden = !visible;
  }

  /** Shows the controls hint; it hides itself after `ms` (0 = stays until F1). */
  showHelp(ms = 0): void {
    clearTimeout(this.helpTimer);
    this.help.hidden = false;
    if (ms > 0) this.helpTimer = setTimeout(() => (this.help.hidden = true), ms);
  }

  /** F1. */
  toggleHelp(): void {
    if (this.help.hidden) this.showHelp();
    else {
      clearTimeout(this.helpTimer);
      this.help.hidden = true;
    }
  }

  setBusy(busy: boolean): void {
    this.busy.hidden = !busy;
  }

  /** Network line (ping, loss, players); null hides it. Throttled by the caller. */
  setNet(text: string | null): void {
    this.net.hidden = text === null;
    if (text !== null && this.net.textContent !== text) this.net.textContent = text;
  }

  /** Big centered connection message; null hides it. */
  setBanner(text: string | null): void {
    this.conn.hidden = text === null;
    if (text !== null && this.conn.textContent !== text) this.conn.textContent = text;
  }

  setDebugVisible(visible: boolean): void {
    this.debug.hidden = !visible;
    this.lastDebugUpdate = 0;
  }

  /** Bot debug text; `build` is only called (at most 4x/s) while the panel is visible. */
  updateDebug(nowMs: number, build: () => string): void {
    if (this.debug.hidden || nowMs - this.lastDebugUpdate < 250) return;
    this.lastDebugUpdate = nowMs;
    this.debug.textContent = build();
  }

  /** Team score, own team marked, the goal line (time left / kill limit) and my own score. Throttled by the caller. */
  setScore(score: readonly [number, number], myTeam: number, goal: string, myScore: number | null): void {
    const key = `${score[0]}:${score[1]}:${myTeam}:${goal}:${myScore}`;
    if (key === this.scoreText) return;
    this.scoreText = key;
    this.score.innerHTML =
      `<div class="sc-row"><span class="sc-team team0${myTeam === 0 ? ' mine' : ''}">${TEAM_NAMES[0]}</span>` +
      `<b class="team0">${score[0]}</b><span class="sc-sep">:</span><b class="team1">${score[1]}</b>` +
      `<span class="sc-team team1${myTeam === 1 ? ' mine' : ''}">${TEAM_NAMES[1]}</span></div>` +
      (goal ? `<div class="sc-goal">${esc(goal)}</div>` : '') +
      (myScore !== null ? `<div class="sc-mine">Мій рахунок: <b>${myScore}</b></div>` : '');
  }

  /** Low-HP red screen edges, 0..1 (quantized so the style changes rarely). */
  setVignette(k: number): void {
    const q = Math.round(k * 20) / 20;
    if (q === this.vignetteK) return;
    this.vignetteK = q;
    this.vignette.style.opacity = String(q);
    this.vignette.classList.toggle('pulse', q >= 0.5);
  }

  /** Confirmed hit / kill marker at a screen point (0..1 of the viewport). */
  showHitMarker(kind: 'hit' | 'kill', x01: number, y01: number): void {
    const el = this.hitmarker;
    el.style.left = `${(x01 * 100).toFixed(1)}%`;
    el.style.top = `${(y01 * 100).toFixed(1)}%`;
    el.dataset.kind = kind;
    el.classList.remove('show');
    void el.offsetWidth; // restart the CSS animation
    el.classList.add('show');
  }

  get menuOpen(): boolean {
    return !this.menu.hidden;
  }

  setMenu(open: boolean): void {
    this.menu.hidden = !open;
  }

  setGarageOpen(open: boolean): void {
    this.garageHost.hidden = !open;
  }

  setSettingsOpen(open: boolean): void {
    this.settingsHost.hidden = !open;
  }

  /** Tab table; null hides it. */
  setScoreboard(rows: readonly ScoreRow[] | null, myTankId: number, config: GameConfig): void {
    this.board.hidden = rows === null;
    if (!rows) return;
    const r = rows.map((x) => fromScoreRow(x, myTankId));
    this.board.innerHTML = `<div class="board-box">${table(r, 0, config)}${table(r, 1, config)}</div>`;
  }

  /** Results screen; null hides it. The table is built once per result, the countdown updates. */
  setResults(result: MatchResult | null, leftMs: number, me: { tankId: number; team: number }, config: GameConfig): void {
    this.results.hidden = result === null;
    if (!result) {
      this.resultsShown = null;
      return;
    }
    if (this.resultsShown !== result) {
      this.resultsShown = result;
      const title =
        result.winner < 0 ? 'Нічия' : result.winner === me.team ? `Перемога! ${TEAM_NAMES[result.winner]} виграли` : `Поразка. ${TEAM_NAMES[result.winner]} виграли`;
      const rows = result.participants
        .filter((p) => p.leftTick < 0 || !p.bot)
        .map((p) => fromParticipant(p, p.tankId === me.tankId && !p.bot && p.leftTick < 0));
      this.results.innerHTML =
        `<div class="board-box results-box"><h2 class="${result.winner < 0 ? '' : `team${result.winner}`}">${esc(title)}</h2>` +
        `<div class="res-score"><b class="team0">${result.score[0]}</b> : <b class="team1">${result.score[1]}</b>` +
        ` · ${formatClock(result.durationMs)}</div>` +
        `<div class="res-tables">${table(rows, 0, config)}${table(rows, 1, config)}</div>` +
        `<div class="res-next"></div></div>`;
    }
    const next = this.results.querySelector('.res-next');
    const text = `Наступний бій через ${Math.ceil(leftMs / 1000)} с`;
    if (next && next.textContent !== text) next.textContent = text;
  }

  update(nowMs: number, s: HudStats, hp01: number, weapon: WeaponStatus, statusText: string): void {
    this.hpFill.style.transform = `scaleX(${hp01})`;
    this.reloadFill.style.transform = `scaleX(${Math.max(0, Math.min(1, weapon.fill))})`;
    if (weapon.mode !== this.lastMode) {
      this.lastMode = weapon.mode;
      this.reloadFill.dataset.mode = weapon.mode;
    }
    if (this.status.textContent !== statusText) this.status.textContent = statusText;
    if (this.stats.hidden || nowMs - this.lastStatsUpdate < 250) return;
    this.lastStatsUpdate = nowMs;
    this.stats.textContent =
      `FPS ${s.fps.toFixed(0)}  (${s.frameMs.toFixed(1)} мс)\n` +
      `draw calls ${s.calls}  ·  трикутників ${s.triangles}\n` +
      `рендер ${s.width}×${s.height}  ·  масштаб ${(s.scale * 100).toFixed(0)}%\n` +
      `пресет ${QUALITY_LABELS[s.level]}${s.auto ? ' (авто)' : ''}`;
  }
}
