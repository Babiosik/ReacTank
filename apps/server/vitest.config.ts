import { defineConfig } from 'vitest/config';

// Quiet by default (token budget): dot reporter, console output only from failing tests.
export default defineConfig({
  test: { reporters: ['dot'], silent: 'passed-only' },
});
