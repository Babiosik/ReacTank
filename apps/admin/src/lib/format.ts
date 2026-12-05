/** Display helpers shared by the pages. */

export function clock(ms: number | null): string {
  if (ms === null) return '—';
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m ${seconds % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function num(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return '∞';
  return v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function dateTime(d: Date | null): string {
  if (!d) return '—';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** A config value for diffs and tables (radians are left as they are; units come from field metadata). */
export function value(v: unknown): string {
  if (v === undefined) return '—';
  if (typeof v === 'number') return num(v, 4);
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}
