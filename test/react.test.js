import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { launch } from '../src/browser.js';
import { buildRebuild } from '../src/build.js';
import { capturePage } from '../src/capture.js';
import { motion } from '../src/motion.js';
import { DEFAULTS, recreate } from '../src/pipeline.js';
import { mapDeclarations, buildReact } from '../src/react.js';
import { percent } from '../src/report.js';
import { Store } from '../src/store.js';
import { designTokens } from '../src/tokens.js';
import { verify } from '../src/verify.js';
import { startFixtures } from './fixtures/server.js';
import { openCopy, temp } from './helpers.js';

const run = promisify(execFile);
const SIZES = ['desktop', 'tablet', 'mobile'];
let root;
let site;
let modules = null;
before(async () => { root = await temp(); site = await startFixtures(); });
after(async () => { site?.close(); await rm(root, { recursive: true, force: true }); });

/** Installs once from the registry. Every project pins the same versions, so the others share it. */
async function build(project) {
  if (modules) await symlink(modules, path.join(project, 'node_modules'));
  else { await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: project }); modules = path.join(project, 'node_modules'); }
  const { stdout, stderr } = await run('npm', ['run', 'build'], { cwd: project });
  assert.doesNotMatch(stdout + stderr, /error|warn/i);
}

/** Copies a fixture, builds its React project, and lets the verifier judge it next to the plain rebuild. */
async function judge(name) {
  const dir = path.join(root, name);
  const options = { ...DEFAULTS, baseline: false };
  const session = await launch(options);
  try {
    const store = new Store();
    const page = await capturePage(session.browser, `${site.url}/${name}/`, store, { analyse: motion, options, log: () => {} });
    store.assign(page.origin);
    motion.analyseViews(page.views);
    await buildRebuild(store, [page], path.join(dir, 'rebuild'));
    const facts = await buildReact(store, [page], path.join(dir, 'react'), designTokens([page]));
    await build(path.join(dir, 'react'));
    await cp(path.join(dir, 'react/dist'), path.join(dir, 'react-dist'), { recursive: true });
    const { results: [result], failures } = await verify(session, { store, pages: [page], builds: ['rebuild', 'react-dist'], dir, options, log: () => {} });
    assert.deepEqual(failures, []);
    console.log(`\n${name}: ${JSON.stringify(facts)}`);
    for (const b of ['rebuild', 'react-dist']) console.log(`${b.padEnd(12)}${SIZES.map((s) => `${percent(result[b][s].pixels.score).toFixed(2)} / ${percent(result[b][s].motion.score).toFixed(2)}`).join('   ')}`);
    return { dir, result, facts };
  } finally { await session.close(); }
}

const done = {};
for (const name of ['gsap', 'plain', 'motion', 'interact']) {
  test(`react: ${name} installs, builds and scores like the plain rebuild`, async () => {
    const { result, facts } = done[name] = await judge(name);
    assert.ok(facts.components > 1);
    for (const size of SIZES) {
      const [plain, react] = ['rebuild', 'react-dist'].map((b) => result[b][size]);
      const why = `${size}: ${JSON.stringify(react.motion.mismatches, null, 1).slice(0, 4000)}`;
      assert.ok(react.motion.summary.rest[1] > 0 && react.motion.summary.movement[1] > 0, 'nothing was measured');
      // The yardstick has to be good itself, or being close to it means nothing.
      assert.ok(percent(plain.pixels.score) >= 99.5 && percent(plain.motion.score) >= 95, `the rebuild itself, ${size}: pixels ${plain.pixels.score}, ${JSON.stringify(plain.motion.mismatches, null, 1).slice(0, 4000)}`);
      assert.ok(percent(react.pixels.score) >= percent(plain.pixels.score) - 0.5, `${size}: pixels ${react.pixels.score} against ${plain.pixels.score}`);
      assert.ok(percent(react.motion.score) >= percent(plain.motion.score) - 3, why);
    }
    assert.deepEqual(result.foreign['react-dist'], []);
    assert.deepEqual(result.missing['react-dist'], []);
  });
}

test('react: repeated elements become one component with data, and motion comes from Motion', async () => {
  const src = path.join(done.gsap.dir, 'react/src');
  const files = await readdir(path.join(src, 'components'));
  assert.ok(files.includes('Footer.jsx'), files.join());
  const all = (await Promise.all(files.map((f) => readFile(path.join(src, 'components', f), 'utf8')))).join('\n');
  assert.match(all, /const cards = \[[\s\S]*cards\.map\(/);
  assert.match(await readFile(path.join(src, 'motion.jsx'), 'utf8'), /from 'motion\/react'/);
  assert.ok(done.gsap.facts.animations > done.gsap.facts.runtime);
});

test('react: forms stay switched off and search engines stay away', async () => {
  const c = await openCopy(path.join(done.plain.dir, 'react-dist'), '/plain/');
  try {
    assert.equal(await c.page.getAttribute('meta[name=robots]', 'content'), 'noindex, nofollow');
    assert.match(await c.page.getAttribute('meta[http-equiv=Content-Security-Policy]', 'content'), /form-action 'none'/);
    const secret = c.page.locator('input[type=password]').first();
    await secret.click({ force: true });
    await c.page.keyboard.type('hunter2');
    assert.equal(await secret.inputValue(), '');
    const before = c.page.url();
    await c.page.evaluate(() => document.querySelector('form').requestSubmit());
    await c.page.waitForTimeout(300);
    assert.equal(c.page.url(), before);
    assert.deepEqual(c.errors, []);
    assert.equal(c.foreign.length, 0);
  } finally { await c.close(); }
});

test('react: text of the page cannot become code', async () => {
  const { createServer } = await import('node:http');
  const evil = '{globalThis.hit=1}${globalThis.hit=1}`</script><script>globalThis.hit=1</script>\'"\\u2028*/';
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const html = `<!doctype html><title>Evil</title><style>p{color:#123456}</style><main>
<section id="constructor"><h2>${esc(evil)}</h2><p title="${esc(evil)}" onclick="globalThis.hit=1" data-x="${esc(evil)}">a {b} &lt;i&gt; <b>c</b> d</p><a href="javascript:globalThis.hit=1">link</a></section>
<section><h2>import App</h2><ul>${[1, 2, 3].map((n) => `<li class="x" title="${esc(evil)}${n}">${esc(evil)}${n}</li>`).join(' ')}</ul></section></main>`;
  const server = createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(html); }).listen(0, '127.0.0.1');
  await new Promise((r) => { server.once('listening', r); });
  try {
    const dir = path.join(root, 'evil');
    const { report } = await recreate(`http://127.0.0.1:${server.address().port}/`, { mode: 'rebuild', verify: false, fast: true, react: true, dir });
    assert.ok(report.react.components > 1);
    await build(path.join(dir, 'react'));
    const c = await openCopy(path.join(dir, 'react/dist'), '/');
    try {
      assert.equal(await c.page.evaluate(() => globalThis.hit), undefined);
      assert.equal(await c.page.textContent('h2'), evil);
      assert.equal(await c.page.getAttribute('p', 'title'), evil);
      assert.equal(await c.page.textContent('p'), 'a {b} <i> c d');
      assert.equal(await c.page.textContent('li:nth-of-type(3)'), `${evil}3`);
      assert.equal(await c.page.getAttribute('p', 'onclick'), null);
      await c.page.click('a');
      assert.equal(await c.page.evaluate(() => globalThis.hit), undefined);
      assert.deepEqual(c.errors, []);
    } finally { await c.close(); }
  } finally { server.close(); }
});

test('react: only whole values are exchanged for tokens', () => {
  const seen = [];
  const css = 'a{color:red;background:url("x;}y") /* ; */ no-repeat}@media (min-width:1px){.b\\;c{--v:{};margin:0 1px !important}}';
  assert.equal(mapDeclarations(css, (name, value, rules) => { seen.push([name, value, rules.length]); return value; }), css);
  assert.deepEqual(seen.filter(([n]) => n !== '--v').map(([n, , d]) => [n, d]), [['color', 1], ['background', 1], ['margin', 2]]);
});
