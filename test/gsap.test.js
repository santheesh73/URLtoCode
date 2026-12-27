import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { assertTargets, copyFixture, openCopy, row } from './helpers.js';

let copy;
before(async () => { copy = await copyFixture('gsap'); });
after(() => copy?.clean());

test('gsap: both builds reach their targets', () => assertTargets(copy));

test('gsap: durations and easing names are recovered', () => {
  for (const size of ['desktop', 'tablet', 'mobile']) {
    for (const [element, duration, ease] of [
      ['h2.r1', 700, 'power2.out'], ['p.r2', 900, 'power4.out'], ['p.r3', 1000, 'sine.inOut'], ['article.card', 700, 'power2.out'],
      ['h2.t1', 600, 'power1.out'], ['div.bell', 1400, 'elastic.out'], ['h2.l1', 500, 'power2.out'],
    ]) {
      const [found] = row(copy.page, element, size);
      assert.ok(found, `${element} has no track at ${size}`);
      assert.ok(Math.abs(found.duration - duration) <= 20, `${size} ${element}: ${found.duration} ms`);
      assert.equal(found.ease, ease, `${size} ${element}`);
    }
    const [cards] = row(copy.page, 'article.card', size);
    if (size === 'desktop') { assert.equal(cards.count, 4); assert.ok(Math.abs(cards.stagger - 120) <= 5); }
    const [spin] = row(copy.page, 'span.dial', size);
    assert.ok(Math.abs(spin.duration - 8000) <= 80);
    assert.equal(row(copy.page, 'span.buoy', size)[0].alternate, true);
  }
});

test('gsap: both builds run without the original', async () => {
  for (const build of ['mirror', 'rebuild']) {
    const c = await openCopy(`${copy.dir}/${build}`, '/gsap/');
    try {
      assert.equal(await c.page.locator('h1').innerText(), 'Measuring the sea, one wave at a time');
      assert.equal(c.foreign.length, 0);
      assert.deepEqual(c.errors, []);
      assert.equal(await c.page.evaluate(() => typeof window.gsap), build === 'mirror' ? 'object' : 'undefined');
      // Scrolling to the reversing headline shows it, and scrolling back hides it again.
      const opacity = () => c.page.locator('.t1').evaluate((el) => Number(getComputedStyle(el).opacity));
      assert.equal(await opacity(), 0);
      await c.page.evaluate(() => window.scrollTo(0, document.querySelector('.t1').getBoundingClientRect().top + scrollY - innerHeight * 0.4));
      await c.page.waitForTimeout(1200);
      assert.equal(await opacity(), 1);
      await c.page.evaluate(() => window.scrollTo(0, 0));
      await c.page.waitForTimeout(1200);
      assert.equal(await opacity(), 0);
    } finally { await c.close(); }
  }
});

test('gsap: the rebuild is readable without scripts and with reduced motion', async () => {
  const c = await openCopy(`${copy.dir}/rebuild`, '/gsap/');
  try {
    const browser = c.page.context().browser();
    for (const options of [{ javaScriptEnabled: false }, { reducedMotion: 'reduce' }]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
      const page = await context.newPage();
      await page.goto(`${c.url}/gsap/`);
      for (const selector of ['h1', '.r1', '.r2', '.r3', '.card', '.l1']) {
        const shown = await page.locator(selector).first().evaluate((el) => getComputedStyle(el).opacity);
        assert.equal(shown, '1', `${selector} with ${JSON.stringify(options)}`);
      }
      await context.close();
    }
  } finally { await c.close(); }
});

test('gsap: only a lasting change of size reloads the rebuild', async () => {
  const c = await openCopy(`${copy.dir}/rebuild`, '/gsap/');
  try {
    await c.page.evaluate(() => { window.same = true; });
    await c.page.setViewportSize({ width: 390, height: 844 });
    await c.page.setViewportSize({ width: 1440, height: 900 });
    await c.page.waitForTimeout(600);
    assert.equal(await c.page.evaluate(() => window.same), true);
    await Promise.all([c.page.waitForEvent('load'), c.page.setViewportSize({ width: 390, height: 844 })]);
    assert.equal(await c.page.evaluate(() => window.same), undefined);
  } finally { await c.close(); }
});
