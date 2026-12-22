// Playwright for the dev scripts, borrowed from the admin e2e setup (the only package that depends on it).
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/admin/package.json', import.meta.url));
/** @type {import('@playwright/test')} */
const pw = require('@playwright/test');

export const chromium = pw.chromium;

/** Base URL of a running game dev server (`pnpm dev`): first CLI arg or http://localhost:5173. */
export function gameUrl() {
  return (process.argv.find((a) => a.startsWith('http')) ?? 'http://localhost:5173').replace(/\/$/, '');
}

/** Chromium with the real GPU where possible (headless WebGL otherwise falls back to a software rasterizer). */
export function launch() {
  return chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=default'] });
}
