// Bundles the server (with @tanks/shared and every dependency) into one file for a VPS:
//   node dist/server.mjs        (PORT / HOST env vars)
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  // Optional native speedups some dependencies try to load; they fall back to JS without them.
  external: ['bufferutil', 'utf-8-validate', 'msgpackr-extract', 'uWebSockets.js', '@colyseus/redis-driver', '@colyseus/redis-presence'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});
