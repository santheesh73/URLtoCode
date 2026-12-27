import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { rm } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { configFrom, startServer } from '../src/server.js';
import { startFixtures } from './fixtures/server.js';
import { temp } from './helpers.js';

let site;
let app;
let out;
let base;
const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const raw = (path, headers) => new Promise((resolve, reject) => { http.get(base + path, { headers }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject); });

before(async () => {
  site = await startFixtures();
  out = await temp();
  app = await startServer({ ...configFrom({}), port: 0, out, blockPrivate: false, maxQueue: 2 });
  base = `http://127.0.0.1:${app.port}`;
});
after(async () => { await app.close(); site.close(); await rm(out, { recursive: true, force: true }); });

test('defaults are safe', () => {
  const config = configFrom({});
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.blockPrivate, true);
});

test('foreign hosts, foreign origins and other content types are refused', async () => {
  assert.equal(await raw('/', { host: 'evil.test' }), 421);
  assert.equal(await raw('/healthz', { host: 'evil.test' }), 200);
  assert.equal((await post('/api/runs', { url: 'https://a.test' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await post('/api/runs', '{"url":"https://a.test"}', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post('/api/runs', '{oops')).status, 400);
  assert.equal((await post('/api/runs', { url: 'file:///etc/passwd' })).status, 400);
  assert.equal((await post('/api/runs', { url: 'https://a.test', pages: 999 })).status, 400);
  for (const path of ['/api/runs/../../etc', '/api/runs/20260101000000-00000000/shots/0/..%2f..%2freport.json', '/%2e%2e/package.json']) assert.equal((await fetch(base + path)).status, 404, path);
});

test('a run goes from the form to a report and an isolated copy', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base);
    await page.getByText('No runs yet').waitFor();
    await page.getByLabel('Page address').fill('ftp://x');
    await page.keyboard.press('Enter');
    await page.getByRole('alert').filter({ hasText: 'Only http and https' }).waitFor();
    await page.getByLabel('Page address').fill(`${site.url}/broken`);
    await page.keyboard.press('Enter');
    await page.getByText('The page was not copied').waitFor();
    await page.getByText('HTTP 404').waitFor();

    await page.getByLabel('Page address').fill(`${site.url}/motion/`);
    await page.getByLabel('Record motion on desktop only').check();
    await page.getByRole('button', { name: 'Copy page' }).click();
    await page.getByRole('log').getByText('Opening').waitFor();
    await page.getByRole('heading', { name: 'Scores' }).waitFor({ timeout: 240000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    const slider = page.getByRole('slider');
    await slider.focus();
    await page.keyboard.press('Home');
    assert.equal(await slider.inputValue(), '0');
    await page.getByLabel('View').selectOption('diff');
    assert.equal(await slider.isVisible(), false);
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Open mirror' }).click()]);
    await popup.waitForURL((u) => u.pathname === '/motion/');
    assert.notEqual(new URL(popup.url()).origin, base);
    assert.deepEqual(errors, []);

    const { runs } = await (await fetch(`${base}/api/runs`)).json();
    const done = runs.find((r) => r.status === 'done');
    for (const what of ['mirror', 'rebuild', 'all']) {
      const zip = Buffer.from(await (await fetch(`${base}/api/runs/${done.id}/download/${what}`)).arrayBuffer());
      assert.equal(zip.subarray(0, 2).toString(), 'PK', what);
    }
  } finally { await browser.close(); }
});

test('with a password, nothing but the health check answers without it', async () => {
  const locked = await startServer({ ...configFrom({ TWINFRAME_PASSWORD: 'dovetail' }), port: 0, out });
  try {
    const at = `http://127.0.0.1:${locked.port}`;
    const as = (password) => ({ headers: { authorization: `Basic ${Buffer.from(`me:${password}`).toString('base64')}` } });
    assert.equal((await fetch(at)).status, 401);
    assert.equal((await fetch(`${at}/api/runs`, as('mitre'))).status, 401);
    assert.equal((await fetch(`${at}/api/runs`, as('dovetail'))).status, 200);
    assert.equal((await fetch(`${at}/healthz`)).status, 200);
  } finally { await locked.close(); }
});

test('jobs beyond the limit are refused', async () => {
  // One job runs, two wait, and the next is refused.
  const answers = [];
  for (let i = 0; i < 4; i++) answers.push((await post('/api/runs', { url: `${site.url}/broken` })).status);
  assert.deepEqual(answers, [201, 201, 201, 429]);
});

test('the server stops cleanly on SIGTERM', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], { env: { ...process.env, PORT: '0', TWINFRAME_OUT: out }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => { child.stdout.once('data', r); });
  child.kill('SIGTERM');
  assert.equal(await new Promise((r) => { child.once('exit', r); }), 0);
});
