import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { unzipSync } from 'fflate';
import { assertTargets, copyFixture, openCopy } from './helpers.js';
import { assertExports, checkFixture } from './playback.js';

let copy;
before(async () => { copy = await copyFixture('plain'); });
after(() => copy?.clean());

test('plain: both builds reach their targets', () => assertTargets(copy));

test('plain: data, shadow root, canvas and inserted rules survive offline', async () => {
  for (const build of ['mirror', 'rebuild']) {
    const c = await openCopy(`${copy.dir}/${build}`, '/plain/');
    try {
      // The quote sits in a closed shadow root, which only the browser's own tree shows.
      const cdp = await c.page.context().newCDPSession(c.page);
      const text = JSON.stringify(await cdp.send('DOM.getDocument', { depth: -1, pierce: true }));
      for (const part of ['Measure twice, copy once.', 'Joints cut this week: 49', 'loaded from CDN modules']) assert.ok(text.includes(part), `${build} lacks "${part}"`);
      assert.equal(c.foreign.length, 0);
      assert.deepEqual(c.errors, []);
      const missing = [];
      for (const r of c.own) if ((await r.response())?.status() !== 200) missing.push(r.url());
      assert.deepEqual(missing, []);
      const csp = await c.page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /form-action 'none'/);
      assert.match(await c.page.locator('meta[name="robots"]').getAttribute('content'), /noindex/);
      assert.match(await c.page.locator('meta[name="generator"]').getAttribute('content'), /\/plain\//);
    } finally { await c.close(); }
  }
});

test('plain: secret fields cannot be typed into and forms cannot be sent', async () => {
  for (const build of ['mirror', 'rebuild']) {
    const c = await openCopy(`${copy.dir}/${build}`, '/plain/');
    try {
      const { page } = c;
      const before = c.own.length;
      for (const selector of ['input[name="password"]', 'input[name="card-number"]']) {
        const field = page.locator(selector);
        await field.click();
        await page.keyboard.type('secret 1234');
        assert.equal(await field.inputValue(), '', `${build} ${selector} by keyboard`);
        await page.keyboard.insertText('pasted');
        assert.equal(await field.inputValue(), '', `${build} ${selector} by text insertion`);
        await field.evaluate((el) => { el.readOnly = false; el.value = 'autofilled'; el.dispatchEvent(new Event('input', { bubbles: true })); });
        assert.equal(await field.inputValue(), '', `${build} ${selector} by autofill`);
        // A field that starts as a password stays one after a "show password" button.
        await field.evaluate((el) => { el.readOnly = false; el.type = 'text'; el.blur(); });
        await field.click();
        await page.keyboard.type('x');
        assert.equal(await field.inputValue(), '', `${build} ${selector} after a type change`);
      }
      const url = page.url();
      await page.locator('form button').click();
      await page.evaluate(() => { const f = document.querySelector('form'); f.submit(); f.requestSubmit(); });
      await page.locator('input[type="email"]').press('Enter');
      await page.waitForTimeout(300);
      assert.equal(page.url(), url);
      assert.deepEqual(c.own.slice(before).map((r) => `${r.method()} ${r.url()}`), []);
      assert.equal(c.foreign.length, 0);
    } finally { await c.close(); }
  }
});

test('plain: the rebuild has no original scripts or handlers', async () => {
  const html = await readFile(`${copy.dir}/rebuild/plain/index.html`, 'utf8');
  for (const [, src] of html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) assert.match(src, /^(\.\.?\/)*_twin\//);
  assert.doesNotMatch(html, /<[a-z][^>]*\son[a-z]+\s*=/i);
});

test('plain: the zip holds both builds and the report', async () => {
  const names = Object.keys(unzipSync(await readFile(copy.zip)));
  for (const end of ['mirror/plain/index.html', 'rebuild/plain/index.html', 'mirror/serve.mjs', 'rebuild/serve.mjs', 'report.html', 'report.json']) assert.ok(names.some((n) => n.endsWith(end)), end);
  assert.ok((await readdir(`${copy.dir}/shots/0`)).length >= 21);
});

test('plain: exported animations move like the original on a blank page', async () => assertExports(await checkFixture('plain', copy)));
