import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The shared package must stay pure and deterministic so the same code runs
 * on the client and on the authoritative server: no wall-clock time, no
 * unseeded randomness, no DOM / three.js / Node APIs.
 */
const SRC = fileURLToPath(new URL('../src', import.meta.url));

const FORBIDDEN: [RegExp, string][] = [
  [/\bMath\.random\b/, 'Math.random (use world.rng)'],
  [/\bDate\.now\b/, 'Date.now'],
  [/\bnew Date\b/, 'new Date'],
  [/\bperformance\.now\b/, 'performance.now'],
  [/\b(window|document|requestAnimationFrame)\b/, 'DOM globals'],
  [/from\s+['"]three['"]/, 'three.js'],
  [/from\s+['"]node:/, 'Node APIs'],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** Drops comments so docs may mention the forbidden names. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

describe('purity', () => {
  it('packages/shared/src uses no wall clock, unseeded randomness, DOM or Node APIs', () => {
    const files = walk(SRC);
    expect(files.length).toBeGreaterThan(10);
    const problems: string[] = [];
    for (const f of files) {
      const code = stripComments(readFileSync(f, 'utf8'));
      for (const [re, what] of FORBIDDEN) if (re.test(code)) problems.push(`${relative(SRC, f)}: ${what}`);
    }
    expect(problems).toEqual([]);
  });
});
