import { FeedState, type KillFeed } from '@tanks/shared';

interface RowEls {
  row: HTMLElement;
  killer: HTMLElement;
  weapon: HTMLElement;
  victim: HTMLElement;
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
  ) {
    this.el = document.createElement('div');
    this.el.className = 'killfeed';
    for (let i = 0; i < feed.size; i++) {
      const row = document.createElement('div');
      row.className = 'kf-row';
      row.hidden = true;
      const killer = document.createElement('span');
      const weapon = document.createElement('span');
      weapon.className = 'kf-weapon';
      const victim = document.createElement('span');
      row.append(killer, weapon, victim);
      this.el.append(row);
      this.rows.push({ row, killer, weapon, victim });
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
      r.row.className = `kf-row${e.mine ? ' mine' : ''}${e.state === FeedState.Fading ? ' fading' : ''}`;
      r.killer.textContent = e.killer;
      r.killer.className = e.killerAlly ? 'kf-ally' : 'kf-enemy';
      r.killer.hidden = e.killer === '';
      r.weapon.textContent = `[${e.weapon}]`;
      r.victim.textContent = e.victim;
      r.victim.className = e.victimAlly ? 'kf-ally' : 'kf-enemy';
    }
  }

  dispose(): void {
    this.el.remove();
  }
}
