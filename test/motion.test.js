import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { recreate } from '../src/pipeline.js';
import { assertTargets, copyFixture, openCopy, temp } from './helpers.js';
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

test('the mouse leaves only after a library has stored the result of its animation', async () => {
  // Like a spring library: when it is interrupted before it has tidied up, the way back is a different movement.
  const site = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<!doctype html><title>Late</title><button style="margin:100px;width:200px;height:80px">Hover</button><script>
    const el = document.querySelector('button');
    let open = false;
    const go = (from, to) => {
      const a = el.animate([{ transform: from }, { transform: to }], { duration: open ? 900 : 400, fill: 'both' });
      open = true;
      a.finished.then(() => setTimeout(() => { el.style.transform = to; a.cancel(); open = false; }, 60));
    };
    el.addEventListener('mouseenter', () => go('scale(1)', 'scale(1.2)'));
    el.addEventListener('mouseleave', () => go('scale(1.2)', 'scale(1)'));</script>`); }).listen(0, '127.0.0.1');
  await new Promise((done) => { site.once('listening', done); });
  const out = await temp();
  try {
    const { report } = await recreate(`http://127.0.0.1:${site.address().port}/`, { out, mode: 'rebuild', fast: true, verify: false });
    const [hover] = report.pages[0].animations.desktop.filter((a) => a.type === 'hover');
    assert.equal(hover.duration, 400);
    assert.equal(hover.back.duration, 400);
  } finally { site.close(); await rm(out, { recursive: true, force: true }); }
});
