import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// One .env at the repo root serves the game server and the admin panel.
try {
  process.loadEnvFile(path.join(root, '.env'));
} catch {
  // no root .env: defaults / the real environment apply
}

const config: NextConfig = {
  // e2e runs its own `next dev` next to the usual one (Next allows one dev server per dist dir).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // Dev pages opened via 127.0.0.1 (e2e, LAN checks) still hydrate.
  allowedDevOrigins: ['127.0.0.1'],
  // The sim, configs and Zod schemas come straight from the workspace (TS sources).
  transpilePackages: ['@tanks/shared'],
  outputFileTracingRoot: root,
  // Types are checked by `pnpm typecheck` (TypeScript 7 has no JS API for Next's build-time check).
  typescript: { ignoreBuildErrors: true },
  // The repo keeps agent notes in CLAUDE.md; don't let `next dev` write AGENTS.md files.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
