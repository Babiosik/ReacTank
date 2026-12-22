import {
  BUFF_COUNT,
  boardLines,
  type BuffHudItem,
  type DropSymbol,
  fromParticipant,
  fromScoreRow,
  TEAM_NAMES,
  TEAM_SWITCH_LABELS,
  type BoardSource,
  COMPACT_POINTS,
  type PointStatus,
  type ControlScheme,
  type GameConfig,
  type MatchResult,
  rankDef,
  rankIconSvg,
  rankProgress,
  type RewardMessage,
  type ScoreRow,
} from '@tanks/shared';
import type { QualityChoice } from '../app/Graphics';
import type { QualityLevel } from '../render/quality';

/** Buff emblems for the HUD (viewBox -32..32, same outlines as the box emblems in render/models.ts). */
const BUFF_ICONS: Record<DropSymbol, string> = {
  none: '<circle r="14"/>',
  power: '<path d="M0-30L7.6-10.5 28.5-9.3 12.4 4.0 17.6 24.3 0 13 -17.6 24.3 -12.4 4.0 -28.5-9.3 -7.6-10.5Z"/>',
  shield: '<path d="M-22-25H22V-2Q20 18 0 28Q-20 18-22-2Z"/>',
  speed: '<path d="M-24 4L0-16 24 4V14L0-6-24 14ZM-24 22L0 2 24 22V32L0 12-24 32Z" transform="translate(0 -8)"/>',
  cross: '<path d="M-8-26H8V-8H26V8H8V26H-8V8H-26V-8H-8Z"/>',
};

interface BuffIconEl {
  root: HTMLElement;
  fill: HTMLElement;
  sec: HTMLElement;
  /** What it shows now (id + seconds): DOM is touched only on a change. */
  id: string;
  secShown: number;
  frac: number;
}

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
        `<tr class="${r.me ? 'me' : ''}"><td>${r.rank ? `<span class="rank-icon" title="${esc(r.rank.name)}">${rankIconSvg(r.rank.icon, 16)}</span>` : ''}${esc(r.name)}</td><td class="loadout">${esc(r.loadout)}</td>` +
        `<td class="score">${r.score}</td><td>${r.kd}</td>` +
        `<td>${r.damage}${r.healing ? ` / <span class="heal">${r.healing}</span>` : ''}</td><td>${r.accuracy}</td><td>${r.streak}</td></tr>`,
    )
    .join('');
  return (
    `<table class="board team${team}"><caption>${TEAM_NAMES[team]}</caption>` +
    '<thead><tr><th>Гравець</th><th>Збірка</th><th>Рахунок</th><th>КД</th><th>Шкода</th><th>Влучання</th><th title="Найдовша серія вбивств">Серія</th></tr></thead>' +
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
  private readonly flags: HTMLElement;
  private readonly points: HTMLElement;
  private pointsKey = '';
  /** Arrows toward points being taken (created on first use, one per point). */
  private readonly pointArrows: HTMLElement[] = [];
  private readonly pointArrowKey: string[] = [];
  private readonly hudEl: HTMLElement;
  private readonly flagArrows: HTMLElement[];
  private flagsText = '';
  private readonly arrowKey = ['', ''];
  private readonly board: HTMLElement;
  private readonly results: HTMLElement;
  /** «Нове звання!» window over the results screen (stage 12a). */
  private readonly rankUp: HTMLElement;
  private readonly menu: HTMLElement;
  private readonly vignette: HTMLElement;
  private readonly hitmarker: HTMLElement;
  private readonly streak: HTMLElement;
  private readonly float: HTMLElement;
  /** Active own buffs (stage 12c): fixed icon slots, hidden when unused. */
  private readonly buffIcons: BuffIconEl[] = [];
  private readonly chatHelp: HTMLElement;
  private chatPhrases: readonly { text: string }[] | null = null;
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
  /** `team:nextTeam` the switch button was built for. */
  private teamShown = '';
  /** Results screen "switch team" click (BattleSession forwards it to the mode). */
  onTeamSwitch: ((team: number) => void) | null = null;
  private rewardShown: RewardMessage | null = null;

  constructor(root: HTMLElement, actions: HudActions) {
    root.insertAdjacentHTML(
      'beforeend',
      `<div class="hud">
        <div class="hud-vignette"></div>
        <div class="hud-hitmarker"></div>
        <div class="hud-streak"></div>
        <div class="hud-float"></div>
        <div class="hud-stats"></div>
        <div class="hud-score"></div>
        <div class="hud-flags" hidden></div>
        <div class="hud-points" hidden></div>
        <div class="hud-flag-arrow team0" hidden></div>
        <div class="hud-flag-arrow team1" hidden></div>
        <div class="hud-debug" hidden></div>
        <div class="hud-net" hidden></div>
        <div class="hud-conn" hidden></div>
        <div class="hud-bars">
          <div class="hud-buffs"></div>
          <div class="hud-status"></div>
          <div class="bar hp"><div></div></div>
          <div class="bar reload"><div></div></div>
        </div>
        <div class="hud-help" hidden>
          <div class="hud-help-scheme"></div>
          <div class="hud-help-more"><b>Tab</b> — рахунок · <b>Esc</b> — меню, гараж, вихід у лобі</div>
          <div class="hud-help-more"><b>F3</b> — боти · <b>M</b> — звук · корпус і башта — лише в гаражі</div>
          <div class="hud-help-more hud-help-chat"></div>
          <div class="hud-help-more"><b>F1</b> — сховати / показати цю підказку</div>
        </div>
        <div class="hud-help-hint"><b>F1</b> — керування</div>
        <div class="hud-busy" hidden>Перебудова графіки…</div>
        <div class="hud-overlay hud-board" hidden></div>
        <div class="hud-overlay hud-results" hidden></div>
        <div class="hud-overlay hud-rankup" hidden></div>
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
    this.flags = hud.querySelector('.hud-flags')!;
    this.points = hud.querySelector('.hud-points')!;
    this.hudEl = hud;
    this.flagArrows = [...hud.querySelectorAll<HTMLElement>('.hud-flag-arrow')];
    this.board = hud.querySelector('.hud-board')!;
    this.results = hud.querySelector('.hud-results')!;
    this.rankUp = hud.querySelector('.hud-rankup')!;
    this.menu = hud.querySelector('.hud-menu')!;
    this.garageHost = hud.querySelector('.hud-garage-host')!;
    this.settingsHost = hud.querySelector('.settings-host')!;
    this.vignette = hud.querySelector('.hud-vignette')!;
    this.hitmarker = hud.querySelector('.hud-hitmarker')!;
    this.streak = hud.querySelector('.hud-streak')!;
    this.float = hud.querySelector('.hud-float')!;
    const buffs = hud.querySelector<HTMLElement>('.hud-buffs')!;
    for (let i = 0; i < BUFF_COUNT; i++) {
      buffs.insertAdjacentHTML('beforeend', '<div class="hud-buff" hidden><svg viewBox="-32 -32 64 64"></svg><b></b><i><span></span></i></div>');
      const root = buffs.lastElementChild as HTMLElement;
      this.buffIcons.push({ root, fill: root.querySelector('i > span')!, sec: root.querySelector('b')!, id: '', secShown: -1, frac: -1 });
    }
    this.chatHelp = hud.querySelector('.hud-help-chat')!;
    this.menu.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest('button')?.dataset.act;
      if (act === 'resume') actions.onResume();
      else if (act === 'garage') actions.onGarage();
      else if (act === 'settings') actions.onSettings();
      else if (act === 'exit') actions.onExit();
    });
    this.rankUp.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest('button')?.dataset.act;
      if (!act) return;
      this.rankUp.hidden = true;
      if (act === 'garage') actions.onGarage();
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

  /**
   * Capture the flag status under the score: one entry per flag (team, text:
   * «на базі» / «везе X» / «лежить · 23 с»); empty = hidden. Throttled by the caller.
   */
  setFlags(rows: readonly { team: number; text: string; alert: boolean }[]): void {
    const key = rows.map((r) => `${r.team}${r.alert ? '!' : ''}${r.text}`).join('|');
    if (key === this.flagsText) return;
    this.flagsText = key;
    this.flags.hidden = rows.length === 0;
    this.flags.innerHTML = rows
      .map((r) => `<span class="fl team${r.team}${r.alert ? ' alert' : ''}"><i class="fl-icon"></i>${esc(r.text)}</span>`)
      .join('');
  }

  /**
   * Arrow at the screen edge toward a flag off screen (index = flag team):
   * (x01, y01) on the edge, `angle` = the way it points (radians, screen
   * space). Per frame; the style is written only when it moved visibly.
   */
  /**
   * Control points panel under the score (stage 16b): a letter per point in
   * its owner's color with a bar of the capture progress (the color of the
   * team that pushes it); from COMPACT_POINTS points on, letters only with
   * the progress as a ring. Empty = hidden. Throttled by the caller.
   */
  setPoints(rows: readonly PointStatus[]): void {
    const key = rows.map((r) => `${r.letter}${r.owner}${r.fillTeam}${Math.round(r.fill * 20)}${r.capturing ? '!' : ''}${r.contested ? '?' : ''}`).join('|');
    if (key === this.pointsKey) return;
    this.pointsKey = key;
    this.points.hidden = rows.length === 0;
    const compact = rows.length >= COMPACT_POINTS;
    this.points.classList.toggle('compact', compact);
    const cls = (team: number) => (team === 0 || team === 1 ? `team${team}` : 'neutral');
    this.points.innerHTML = rows
      .map((r) => {
        const pct = Math.round(r.fill * 100);
        const state = `${r.capturing ? ' capturing' : ''}${r.contested ? ' contested' : ''}`;
        return compact
          ? `<span class="pt ${cls(r.owner)}${state}" style="--fill:${pct}%"><b class="${cls(r.fillTeam)}">${r.letter}</b></span>`
          : `<span class="pt ${cls(r.owner)}${state}"><b>${r.letter}</b><i class="pt-bar"><i class="${cls(r.fillTeam)}" style="width:${pct}%"></i></i></span>`;
      })
      .join('');
  }

  /** Arrow at the screen edge toward point `k` while it is being taken (`team` colors it), like setFlagArrow. */
  setPointArrow(k: number, visible: boolean, team = -1, x01 = 0, y01 = 0, angle = 0): void {
    let el = this.pointArrows[k];
    if (!el) {
      if (!visible) return;
      el = document.createElement('div');
      el.className = 'hud-flag-arrow hud-point-arrow';
      el.hidden = true;
      this.hudEl.appendChild(el);
      this.pointArrows[k] = el;
      this.pointArrowKey[k] = '';
    }
    const key = visible ? `${team}:${Math.round(x01 * 400)}:${Math.round(y01 * 400)}:${Math.round(angle * 40)}` : '';
    if (key === this.pointArrowKey[k]) return;
    this.pointArrowKey[k] = key;
    el.hidden = !visible;
    if (visible) {
      el.className = `hud-flag-arrow hud-point-arrow ${team === 0 || team === 1 ? `team${team}` : 'neutral'}`;
      el.style.left = `${(x01 * 100).toFixed(2)}%`;
      el.style.top = `${(y01 * 100).toFixed(2)}%`;
      el.style.transform = `translate(-50%, -50%) rotate(${angle.toFixed(3)}rad)`;
    }
  }

  setFlagArrow(team: number, visible: boolean, x01 = 0, y01 = 0, angle = 0): void {
    const el = this.flagArrows[team];
    if (!el) return;
    const key = visible ? `${Math.round(x01 * 400)}:${Math.round(y01 * 400)}:${Math.round(angle * 40)}` : '';
    if (key === this.arrowKey[team]) return;
    this.arrowKey[team] = key;
    el.hidden = !visible;
    if (visible) {
      el.style.left = `${(x01 * 100).toFixed(2)}%`;
      el.style.top = `${(y01 * 100).toFixed(2)}%`;
      el.style.transform = `translate(-50%, -50%) rotate(${angle.toFixed(3)}rad)`;
    }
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

  /** The hint's team phrase line: keys 1..4 with the config phrases (rebuilt only when the list changes). */
  setQuickPhrases(phrases: readonly { text: string }[]): void {
    if (phrases === this.chatPhrases) return;
    this.chatPhrases = phrases;
    this.chatHelp.innerHTML = 'Фраза команді: ' + phrases.map((p, i) => `<b>${i + 1}</b> ${esc(p.text)}`).join(' · ');
  }

  /** Own active buffs with their running-out timers (every frame; DOM changes only when something changes). */
  setBuffs(items: readonly BuffHudItem[], n: number): void {
    for (let i = 0; i < this.buffIcons.length; i++) {
      const el = this.buffIcons[i]!;
      const it = i < n ? items[i]! : null;
      if (!it) {
        if (!el.root.hidden) el.root.hidden = true;
        el.id = '';
        continue;
      }
      if (el.root.hidden) el.root.hidden = false;
      if (el.id !== it.id) {
        el.id = it.id;
        el.root.style.setProperty('--buff', `#${it.color.toString(16).padStart(6, '0')}`);
        el.root.title = it.name;
        el.root.querySelector('svg')!.innerHTML = BUFF_ICONS[it.symbol];
      }
      if (el.secShown !== it.sec) {
        el.secShown = it.sec;
        el.sec.textContent = String(it.sec);
        el.root.classList.toggle('ending', it.sec <= 3);
      }
      const f = Math.round(it.frac * 200) / 200;
      if (el.frac !== f) {
        el.frac = f;
        el.fill.style.transform = `scaleX(${f})`;
      }
    }
  }

  /** Small «+1» rising over a screen point (drop crystals; green «+N HP» for a medkit) over the own tank. */
  showFloat(text: string, x01: number, y01: number, kind: 'crystal' | 'heal' = 'crystal'): void {
    const el = this.float;
    el.textContent = text;
    el.dataset.kind = kind;
    el.style.left = `${(Math.min(1, Math.max(0, x01)) * 100).toFixed(1)}%`;
    el.style.top = `${(Math.min(1, Math.max(0, y01)) * 100).toFixed(1)}%`;
    el.classList.remove('show');
    void el.offsetWidth; // restart the CSS animation
    el.classList.add('show');
  }

  /** Big centered kill streak callout (own streaks only); fades out by itself (CSS, ~2 s). */
  showStreak(text: string): void {
    const el = this.streak;
    el.textContent = text;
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
  setResults(result: MatchResult | null, leftMs: number, me: { tankId: number; team: number; nextTeam: number }, config: GameConfig): void {
    this.results.hidden = result === null;
    if (!result) {
      this.rankUp.hidden = true;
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
        `<div class="res-reward" hidden></div>` +
        `<div class="res-tables">${table(rows, 0, config)}${table(rows, 1, config)}</div>` +
        `<div class="res-team"><span class="res-team-text"></span><button type="button" class="res-switch"></button></div>` +
        `<div class="res-next"></div></div>`;
      this.rewardShown = null;
      this.teamShown = '';
      this.results.querySelector<HTMLButtonElement>('.res-switch')!.onclick = (e) => {
        const team = Number((e.currentTarget as HTMLElement).dataset.team);
        if (team === 0 || team === 1) this.onTeamSwitch?.(team);
      };
    }
    // Team switch for the next round (mid-round switching does not exist).
    const key = `${me.team}:${me.nextTeam}`;
    if (key !== this.teamShown) {
      this.teamShown = key;
      const moving = me.nextTeam !== me.team && (me.nextTeam === 0 || me.nextTeam === 1);
      const btn = this.results.querySelector<HTMLButtonElement>('.res-switch')!;
      const target = moving ? me.team : 1 - me.team;
      btn.dataset.team = String(target);
      btn.className = `res-switch team${target}`;
      btn.textContent = moving ? `Лишитися: ${TEAM_NAMES[me.team]}` : TEAM_SWITCH_LABELS[target]!;
      this.results.querySelector('.res-team-text')!.textContent = moving ? `Наступний раунд — ${TEAM_NAMES[me.nextTeam]!.toLowerCase()}` : '';
    }
    const next = this.results.querySelector('.res-next');
    const text = `Наступний бій через ${Math.ceil(leftMs / 1000)} с`;
    if (next && next.textContent !== text) next.textContent = text;
  }

  /**
   * Round reward of a signed-in player on the results screen: earned XP /
   * crystals, the rank bar sliding from the old total to the new one, and a
   * banner on a rank-up. Built once per reward message.
   */
  setReward(reward: RewardMessage | null, config: GameConfig): void {
    const box = this.results.querySelector<HTMLElement>('.res-reward');
    if (!box || !reward || this.rewardShown === reward) return;
    this.rewardShown = reward;
    const p = config.progression;
    const before = rankProgress(p, reward.totalXp - reward.xp);
    const after = rankProgress(p, reward.totalXp);
    const up = after.rank > before.rank;
    const bar = (x: typeof after) =>
      x.next ? `${x.into} / ${x.span} XP до «${esc(x.next.name)}»` : 'Найвищий ранг';
    box.hidden = false;
    const boxes = reward.boxCrystals ?? 0;
    const boxLine = boxes > 0 ? `<span class="rw-first">+${boxes} 💎 з ящиків</span>` : '';
    box.innerHTML =
      (reward.xp === 0 && reward.crystals === 0
        ? `<div class="rw-none">Без нагороди: замало участі в бою</div>${boxLine ? `<div class="rw-gain">${boxLine}</div>` : ''}`
        : `<div class="rw-gain"><span class="rw-xp">+${reward.xp} XP</span><span class="rw-cr">+${reward.crystals} 💎</span>` +
          (reward.firstWin ? `<span class="rw-first">×${p.firstWinMultiplier} перша перемога дня</span>` : '') +
          boxLine +
          `</div>`) +
      `<div class="rw-rank"><span class="rank-icon">${rankIconSvg(after.def, 22)}</span><b>${esc(after.def.name)}</b>` +
      `<div class="rw-bar"><div style="transform:scaleX(${up ? 0 : before.fraction})"></div></div><small>${bar(after)}</small></div>` +
      (up ? `<div class="rw-up">Новий ранг: ${esc(after.def.name)}!</div>` : '');
    const fill = box.querySelector<HTMLElement>('.rw-bar > div')!;
    // next frame: the transition slides the bar to the new fraction
    requestAnimationFrame(() => requestAnimationFrame(() => (fill.style.transform = `scaleX(${after.fraction})`)));
    this.showRankUp(reward, config);
  }

  /** Separate «Нове звання!» window: insignia, name, the rank rewards of this round, «До гаража». */
  private showRankUp(reward: RewardMessage, config: GameConfig): void {
    const ups = reward.rankUps ?? [];
    const def = ups.length ? rankDef(config.progression, ups[ups.length - 1]!.rank) : null;
    this.rankUp.hidden = !def;
    if (!def) return;
    const crystals = ups.reduce((a, u) => a + u.crystals, 0);
    this.rankUp.innerHTML =
      `<div class="menu-box rankup-box"><h2>Нове звання!</h2>` +
      `<div class="rankup-icon">${rankIconSvg(def, 96)}</div>` +
      `<div class="rankup-name">${esc(def.name)}</div>` +
      (ups.length > 1 ? `<div class="rankup-more">+${ups.length} звання за раунд</div>` : '') +
      (crystals > 0 ? `<div class="rankup-reward">Нагорода: +${crystals} 💎</div>` : '') +
      `<button type="button" data-act="garage">До гаража</button>` +
      `<button type="button" data-act="close" class="rankup-close">Закрити</button></div>`;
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
