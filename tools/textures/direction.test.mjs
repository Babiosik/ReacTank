import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directionScore } from './direction.mjs';

const N = 256;

function image(fn) {
  const d = new Uint8Array(N * N * 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) d.fill(fn(x, y), (y * N + x) * 3, (y * N + x) * 3 + 3);
  return d;
}

const tau = 2 * Math.PI;

test('parallel stripes are directional at any angle', () => {
  assert.ok(directionScore(image((x) => (Math.sin((tau * 8 * x) / N) > 0 ? 200 : 60)), N, N, 3) > 0.9);
  assert.ok(directionScore(image((x, y) => 128 + 100 * Math.sin((tau * 6 * (x + y)) / N)), N, N, 3) > 0.9);
});

test('round blotches and swirls are not', () => {
  const blobs = image((x, y) => 128 + 50 * Math.sin((tau * 4 * x) / N) + 50 * Math.sin((tau * 4 * y) / N));
  assert.ok(directionScore(blobs, N, N, 3) < 0.1);
  const swirl = image((x, y) => {
    const dx = (x % 64) - 32, dy = (y % 64) - 32;
    return 128 + 100 * Math.sin(Math.hypot(dx, dy) / 3 + Math.atan2(dy, dx) * 2);
  });
  assert.ok(directionScore(swirl, N, N, 3) < 0.2);
});

test('flat image scores 0', () => {
  assert.equal(directionScore(image(() => 90), N, N, 3), 0);
});
