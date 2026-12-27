import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertTargets, copyFixture, row } from './helpers.js';

test('a page that scrolls inside a box is copied and compared in full', async () => {
  const copy = await copyFixture('interact/inner.html');
  try {
    assertTargets(copy);
    const [move] = row(copy.page, 'div.row.move');
    assert.equal(move.ease, 'power1.out');
    assert.ok(Math.abs(move.duration - 600) <= 20);
    assert.ok(copy.page.scores.rebuild.desktop.heights[0] > 3000);
  } finally { await copy.clean(); }
});

test('scores measured before a bot check are kept and the rest is reported', async () => {
  // Two visits per size for the copy and one per size for the original. The second look at the original is refused.
  const copy = await copyFixture('tired/?after=9');
  try {
    assert.match(copy.report.problem, /Not everything could be checked.*bot check/);
    for (const size of ['desktop', 'tablet', 'mobile']) assert.equal(copy.page.scores.mirror[size].pixels, 100);
    assert.deepEqual(copy.page.scores.baseline, {});
  } finally { await copy.clean(); }
});
