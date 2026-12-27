import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { assertTargets, copyFixture, openCopy } from './helpers.js';
import { assertExports, checkFixture } from './playback.js';

let copy;
before(async () => { copy = await copyFixture('motion'); });
after(() => copy?.clean());

test('motion: both builds reach their targets', () => assertTargets(copy));

test('motion: hover is replayed in the rebuild', async () => {
  const hover = copy.page.motion.desktop.find((r) => r.trigger.startsWith('hover'));
  assert.ok(hover, 'no hover track');
  const c = await openCopy(`${copy.dir}/rebuild`, '/motion/');
  try {
    const target = c.page.locator(hover.element).first();
    const style = () => target.evaluate((el) => getComputedStyle(el).transform);
    await target.scrollIntoViewIfNeeded();
    await c.page.waitForTimeout(1500);
    const rest = await style();
    await target.hover();
    await c.page.waitForTimeout(1200);
    assert.notEqual(await style(), rest);
    await c.page.mouse.move(1, 1);
    await c.page.waitForTimeout(1200);
    assert.equal((await style()).replace('matrix(1, 0, 0, 1, 0, 0)', 'none'), rest.replace('matrix(1, 0, 0, 1, 0, 0)', 'none'));
    assert.equal(c.foreign.length, 0);
    assert.deepEqual(c.errors, []);
  } finally { await c.close(); }
});

test('motion: exported animations move like the original on a blank page', async () => assertExports(await checkFixture('motion', copy)));

test('motion: they still do when all are taken together', async () => assertExports(await checkFixture('motion', copy, true)));
