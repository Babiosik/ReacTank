import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seamScore } from './seam.mjs';

const N = 64;

function image(fn) {
  const d = new Uint8Array(N * N * 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) d.fill(fn(x, y), (y * N + x) * 3, (y * N + x) * 3 + 3);
  return d;
}

test('periodic pattern is seamless', () => {
  const d = image((x, y) => 128 + 60 * Math.sin((2 * Math.PI * x) / N) * Math.cos((4 * Math.PI * y) / N));
  assert.ok(seamScore(d, N, N, 3) < 1.6);
});

test('gradient that does not wrap has a seam', () => {
  const d = image((x) => 40 + x * 2);
  assert.ok(seamScore(d, N, N, 3) > 5);
});

test('lighting step across the edge has a seam', () => {
  const d = image((x, y) => 100 + ((x * 7 + y * 13) % 11) + (x < 4 ? 40 : 0));
  assert.ok(seamScore(d, N, N, 3) > 1.6);
});
