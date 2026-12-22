/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // React only for the lobby / garage UI; the game loop is plain Three.js.
  plugins: [react()],
  // 0.0.0.0: the friend opens http://<your-ip>:5173 over the LAN / Tailscale.
  server: { port: 5173, host: true },
  preview: { port: 4173, host: true },
  build: {
    target: 'es2020',
    // postprocessing + CSM are split into a lazy chunk loaded only for high/ultra.
    chunkSizeWarningLimit: 900,
  },
  // Quiet by default (token budget): dot reporter, console output only from failing tests.
  test: { reporters: ['dot'], silent: 'passed-only' },
});
