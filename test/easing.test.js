import assert from 'node:assert/strict';
import { test } from 'node:test';
import gsap from 'gsap';
import { bezier, easings, fit } from '../src/easing.js';

// Deterministic noise, so a failure can be reproduced.
const noise = (seed) => { let s = seed; return () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; }; };

function sample(fn, duration, { start = 104.3, jitter = 0, seed = 7 } = {}) {
  const random = noise(seed);
  const out = [];
  for (let t = 83.3; t < start + duration + 60; t += 16.667) {
    const x = Math.min(1, Math.max(0, (t + random() * jitter - start) / duration));
    out.push({ t, p: Math.round(fn(x) * 1e4) / 1e4 });
  }
  return out;
}

test('the library matches the real GSAP curves', () => {
  for (const [name, { fn }] of Object.entries(easings)) {
    if (!/\.(in|out|inOut)$/.test(name)) continue;
    const real = gsap.parseEase(name);
    for (let x = 0; x <= 1; x += 0.05) assert.ok(Math.abs(real(x) - fn(x)) < 1e-6, `${name} at ${x}`);
  }
});

test('exact cubic-bezier forms equal their power curves', () => {
  for (const name of ['power1.in', 'power1.out', 'power2.in', 'power2.out']) {
    const numbers = /\((.*)\)/.exec(easings[name].css)[1].split(',').map(Number);
    const curve = bezier(...numbers);
    for (let x = 0; x <= 1; x += 0.05) assert.ok(Math.abs(curve(x) - easings[name].fn(x)) < 2e-4, name);
  }
});

for (const [name, duration] of [['power1.out', 500], ['power2.out', 700], ['power3.out', 800], ['power4.out', 1000], ['power2.inOut', 600], ['sine.inOut', 900],
  ['expo.out', 1200], ['circ.out', 700], ['back.out', 600], ['elastic.out', 1200], ['bounce.out', 900], ['power2.in', 400], ['linear', 500], ['ease', 300]]) {
  test(`recovers ${name} over ${duration} ms, with timer jitter`, () => {
    for (const jitter of [0, 3]) {
      const result = fit(sample(easings[name].fn, duration, { jitter }));
      assert.equal(result.name, name);
      assert.ok(Math.abs(result.duration - duration) <= 20, `duration ${result.duration}`);
      assert.ok(Math.abs(result.start - 104.3) < 12, `start ${result.start}`);
    }
  });
}

test('falls back to a free cubic-bezier', () => {
  const result = fit(sample(bezier(0.9, 0.1, 0.9, 0.2), 640));
  assert.match(result.name, /^cubic-bezier/);
  assert.ok(result.error < 0.012);
});

test('refuses to name a curve that nothing fits', () => {
  assert.equal(fit(sample((x) => x + 0.25 * Math.sin(x * 25) * (x < 1 ? 1 : 0), 700)), null);
});
