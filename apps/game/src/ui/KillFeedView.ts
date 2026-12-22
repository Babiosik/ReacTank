import { FeedState, type KillFeed } from '@tanks/shared';

interface RowEls {
  row: HTMLElement;
  killerRank: HTMLElement;
  killer: HTMLElement;
  tag: HTMLElement;
  weapon: HTMLElement;
  victimRank: HTMLElement;
  victim: HTMLElement;
}

/** Writes a rank insignia (SVG markup from pure path data) only when it changed. */
function setIcon(el: HTMLElement, svg: string): void {
  if (el.dataset.svg === svg) return;
  el.dataset.svg = svg;
  el.innerHTML = svg;
  el.hidden = svg === '';
}

/**
 * Kill feed in the top-right corner: a fixed pool of rows created once. The
 * DOM is written only when the model's version changes (a kill, a row
 * starting to fade or expiring), never per frame; fading is a CSS transition.
 */
export class KillFeedView {
  private readonly el: HTMLElement;
  private readonly rows: RowEls[] = [];
  private shown = -1;

  constructor(
    root: HTMLElement,
    private readonly feed: KillFeed,
    /** Insignia markup of a rank ('' = none). */
    private readonly iconOf: (rank: number) => string = () => '',
  ) {
    this.el = document.createElement('div');
    this.el.className = 'killfeed';
    for (let i = 0; i < feed.size; i++) {
      const row = document.createElement('div');
      row.className = 'kf-row';
      row.hidden = true;
      const killerRank = document.createElement('span');
      const killer = document.createElement('span');
      const tag = document.createElement('span');
      tag.className = 'kf-tag';
      tag.hidden = true;
      const weapon = document.createElement('span');
      weapon.className = 'kf-weapon';
      const victimRank = document.createElement('span');
      const victim = document.createElement('span');
      killerRank.className = victimRank.className = 'rank-icon';
      killerRank.hidden = victimRank.hidden = true;
      row.append(killerRank, killer, tag, weapon, victimRank, victim);
      this.el.append(row);
      this.rows.push({ row, killerRank, killer, tag, weapon, victimRank, victim });
    }
    root.append(this.el);
  }

  /** Per frame: ages the rows; touches the DOM only on a change. */
  update(now: number): void {
    this.feed.update(now);
    if (this.feed.version === this.shown) return;
    this.shown = this.feed.version;
    const entries = this.feed.entries;
    for (let i = 0; i < this.rows.length; i++) {
      const e = entries[i]!;
      const r = this.rows[i]!;
      r.row.hidden = e.state === FeedState.Empty;
      if (r.row.hidden) continue;
      r.row.className = `kf-row${e.mine ? ' mine' : ''}${e.chat ? ' chat' : ''}${e.state === FeedState.Fading ? ' fading' : ''}`;
      r.killer.textContent = e.killer;
      r.killer.className = `kf-name team${e.killerTeam}`;
      r.killer.hidden = e.killer === '';
      r.tag.textContent = e.tag;
      r.tag.hidden = e.tag === '';
      setIcon(r.killerRank, e.killer === '' ? '' : this.iconOf(e.killerRank));
      setIcon(r.victimRank, this.iconOf(e.victimRank));
      r.weapon.textContent = e.chat ? e.weapon : `[${e.weapon}]`;
      r.victim.textContent = e.victim;
      r.victim.hidden = e.victim === '';
      r.victim.className = `kf-name team${e.victimTeam}`;
    }
  }

  dispose(): void {
    this.el.remove();
  }
}
