import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { assertTargets, copyFixture, openCopy, row } from './helpers.js';
import { assertExports, checkFixture } from './playback.js';

let copy;
before(async () => { copy = await copyFixture('interact'); });
after(() => copy?.clean());

// Its film, slideshow and typed text stand at another point in every visit, also when the original is compared with itself.
test('interact: both builds match, hover, clicks and timers included', () => assertTargets(copy, [['mirror', 99.5, 100], ['rebuild', 99.5, 95]]));

test('interact: menu, tabs, filters, slider and dialog work without the original scripts', async () => {
  const c = await openCopy(`${copy.dir}/rebuild`, '/interact/');
  try {
    const { page } = c;
    const shown = (selector) => page.locator(selector).isVisible();
    await page.click('#menu-button');
    assert.equal(await page.getAttribute('#menu-button', 'aria-expanded'), 'true');
    await page.locator('#menu').waitFor({ state: 'visible' });
    await page.click('#menu-button');
    await page.locator('#menu').waitFor({ state: 'hidden' });
    // Holiday directly after Weekday, a jump the recording did not make.
    await page.click('text=Holiday');
    assert.deepEqual([await shown('#t1'), await shown('#t2'), await shown('#t3')], [false, false, true]);
    await page.click('text=Weekday');
    assert.deepEqual([await shown('#t1'), await shown('#t2'), await shown('#t3')], [true, false, false]);
    await page.click('text=Tape');
    assert.equal(await page.locator('.list li:visible').count(), 1);
    await page.click('text=All');
    assert.equal(await page.locator('.list li:visible').count(), 3);
    await page.click('#next');
    await page.click('#next');
    assert.equal(await page.textContent('#page'), 'Page 3');
    await page.click('#prev');
    assert.equal(await page.textContent('#page'), 'Page 2');
    await page.click('#open');
    assert.ok(await shown('text=You are here.'));
    await page.click('#close');
    assert.equal(await page.locator('.map').count(), 0);
    await page.click('#more');
    await page.waitForFunction(() => document.querySelector('#detail').offsetHeight === 80);
    assert.deepEqual(c.errors, []);
    assert.equal(c.foreign.length, 0);
  } finally { await c.close(); }
});

test('interact: slides, typed text, counter, drawings and the frame move by themselves', async () => {
  const slides = ['p.slide', 'p.slide.on'].flatMap((name) => row(copy.page, name)).filter((r) => r.kind === 'set');
  assert.ok(slides.length && slides.every((r) => r.trigger === 'every 4500 ms'), JSON.stringify(slides));
  assert.equal(row(copy.page, 'rect#bar').find((r) => r.kind === 'tween').ease, 'power2.out');
  const c = await openCopy(`${copy.dir}/rebuild`, '/interact/');
  try {
    const { page } = c;
    const words = new Set();
    for (let i = 0; i < 70; i++) { words.add(await page.textContent('#typed')); await page.waitForTimeout(100); }
    for (const w of ['jazz', 'news', 'tide']) assert.ok(words.has(w), `${w} was not typed`);
    const differs = async (read) => { const a = await read(); await page.waitForTimeout(400); assert.notEqual(await read(), a); };
    await differs(() => page.getAttribute('#pulse', 'r'));
    await differs(() => page.evaluate(() => document.querySelector('#wave').toDataURL()));
    await differs(() => page.frames()[1].evaluate(() => getComputedStyle(document.querySelector('#level')).transform));
    await page.locator('#count').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('#count').textContent === '480');
  } finally { await c.close(); }
});

test('interact: each build shows phones the page that phones get', async () => {
  for (const build of ['mirror', 'rebuild']) {
    const c = await openCopy(`${copy.dir}/${build}`, '/interact/', { width: 390, height: 844 }, true);
    try {
      await c.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Pocket edition');
      assert.equal(new URL(c.page.url()).pathname, '/interact/');
      await c.page.click('#menu-button');
      await c.page.locator('#menu').waitFor({ state: 'visible' });
      assert.equal(c.foreign.length, 0);
    } finally { await c.close(); }
  }
});

test('interact: exported animations move like the original on a blank page', async () => assertExports(await checkFixture('interact', copy)));
