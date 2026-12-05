#!/usr/bin/env node
/**
 * `pnpm dev:all`: the game server, the Vite client and the admin panel in one terminal, with
 * prefixed, colored logs. Ctrl+C stops all of them. Works in PowerShell, cmd and
 * POSIX shells, with no extra dependencies.
 *
 * Runs each package's own `dev` script directly (with its node_modules/.bin
 * on PATH, the way pnpm does) instead of nesting pnpm, so it does not matter
 * which pnpm, if any, is on PATH.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tasks = [
  { name: 'server', color: 36, dir: 'apps/server' },
  { name: 'game  ', color: 35, dir: 'apps/game' },
  { name: 'admin ', color: 33, dir: 'apps/admin' },
];

const children = [];
let stopping = false;

function stopAll(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (c.exitCode !== null) continue;
    if (process.platform === 'win32') {
      // Kill the whole tree (shell -> node -> vite/tsx); a plain kill leaves grandchildren running.
      spawn('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try {
        process.kill(-c.pid, 'SIGINT'); // the whole process group (detached below)
      } catch {
        c.kill('SIGINT');
      }
    }
  }
  setTimeout(() => process.exit(code), 800).unref();
}

for (const t of tasks) {
  const cwd = path.join(root, t.dir);
  const script = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts.dev;
  const bins = [path.join(cwd, 'node_modules', '.bin'), path.join(root, 'node_modules', '.bin')];
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const color = process.env.NO_COLOR ? {} : { FORCE_COLOR: '1' };
  const env = { ...process.env, ...color, [pathKey]: [...bins, process.env[pathKey]].join(path.delimiter) };
  const child = spawn(script, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  children.push(child);
  const prefix = `\x1b[${t.color}m[${t.name}]\x1b[0m `;
  process.stdout.write(`${prefix}${t.dir}$ ${script}\n`);
  for (const stream of [child.stdout, child.stderr]) {
    readline.createInterface({ input: stream }).on('line', (line) => process.stdout.write(prefix + line + '\n'));
  }
  child.on('exit', (code) => {
    process.stdout.write(`${prefix}exited with code ${code ?? 'signal'}\n`);
    stopAll(code ?? 0);
  });
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
