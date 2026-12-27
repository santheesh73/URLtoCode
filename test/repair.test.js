import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { launch } from '../src/browser.js';
import { buildMirror, buildRebuild } from '../src/build.js';
import { capturePage } from '../src/capture.js';
import { motion } from '../src/motion.js';
import { DEFAULTS } from '../src/pipeline.js';
import { attempt, motionChange, repair, total } from '../src/repair.js';
import { Store } from '../src/store.js';
import { verify } from '../src/verify.js';
import { startFixtures } from './fixtures/server.js';
import { temp } from './helpers.js';

const options = { ...DEFAULTS, fast: true, baseline: true };
const log = process.env.DEBUG ? console.log : () => {};
let site;
let session;
before(async () => { site = await startFixtures(); session = await launch(); });
after(async () => { await session?.close(); site?.close(); });

/** Captures a fixture, lets `damage` spoil it, then builds and measures the spoiled copy. */
async function spoiled(name, builds, damage) {
  const store = new Store();
  const page = await capturePage(session.browser, `${site.url}/${name}/`, store, { analyse: motion, options, log });
  await damage.store?.(store);
  store.assign(page.origin);
  motion.analyseViews(page.views);
  damage.motion?.(page.views.desktop.motion);
  const dir = await temp();
  await mkdir(dir, { recursive: true });
  if (builds.includes('mirror')) await buildMirror(store, [page], `${dir}/mirror`);
  if (builds.includes('rebuild')) await buildRebuild(store, [page], `${dir}/rebuild`);
  const { results, originals } = await verify(session, { store, pages: [page], builds, dir, options, log });
  return { store, pages: [page], builds, dir, options, log, checks: results, originals };
}
const trackOf = (m, name) => m.tracks.find((t) => t.type === 'tween' && t.trigger.on === 'view' && m.els[t.ids[0]].label.endsWith(name));

test('repair finds and restores a wrong duration, a wrong trigger and a wrong end state', async () => {
  const was = {};
  const state = await spoiled('gsap', ['rebuild'], {
    motion(m) {
      for (const name of ['.r1', '.r2', '.t1']) was[name] = structuredClone(trackOf(m, name));
      trackOf(m, '.r1').duration = 1900;
      trackOf(m, '.r2').trigger.enter.view = 0.3;
      trackOf(m, '.t1').props.opacity[1] = '0.4';
    },
  });
  try {
    const low = state.checks[0].rebuild.desktop.motion.score;
    assert.ok(low < 1, 'the damage was not noticed');
    const { log: entries, before: from, after: to } = await repair(session, state);
    const text = JSON.stringify(entries, null, 1);
    const kept = entries.filter((e) => e.kept);
    assert.deepEqual(kept.map((e) => [e.element.split('.').at(-1), e.cause]).sort(), [['r1', 'wrong curve or duration'], ['r2', 'wrong trigger'], ['t1', 'wrong start or end state']], text);
    assert.ok(kept.every((e) => e.after > e.before) && to > from, text);
    const m = state.pages[0].views.desktop.motion;
    assert.ok(Math.abs(trackOf(m, '.r1').duration - was['.r1'].duration) <= 20);
    assert.equal(trackOf(m, '.r1').ease, was['.r1'].ease);
    assert.ok(Math.abs(trackOf(m, '.r2').trigger.enter.view - was['.r2'].trigger.enter.view) <= 0.01, JSON.stringify(trackOf(m, '.r2').trigger));
    assert.equal(trackOf(m, '.t1').props.opacity[1], was['.t1'].props.opacity[1]);
    assert.equal(state.checks[0].rebuild.desktop.motion.mismatches.length, 0, JSON.stringify(state.checks[0].rebuild.desktop.motion.mismatches, null, 1));

    // The copy is right again. A change that makes it worse has to leave no trace.
    const file = `${state.dir}/rebuild/_twin/gsap/index/motion.desktop.js`;
    const text0 = await readFile(file, 'utf8');
    const score = total(state.checks, state.builds);
    const old = state.pages[0].views.desktop.motion;
    const result = await attempt(session, { ...state, noise: { pixels: 0.001, motion: 0, elements: new Map() } }, {
      builds: ['rebuild'], target: { page: 0, size: 'desktop', paths: [old.els[trackOf(old, '.r1').ids[0]].path] },
      apply: motionChange(state.pages[0], 'desktop', (x) => { trackOf(x, '.r1').props.opacity[1] = '0.2'; }),
    });
    assert.equal(result.kept, false);
    assert.ok(result.after < result.before && result.reason, JSON.stringify(result));
    assert.equal(state.pages[0].views.desktop.motion, old);
    assert.equal(await readFile(file, 'utf8'), text0);
    assert.equal(total(state.checks, state.builds), score);

    // When fitting a curve goes wrong again and again, the recorded frames themselves are used.
    const real = motion.analyse;
    motion.analyse = (recording, before, sampled) => { const x = real(recording, before, sampled); if (!sampled) trackOf(x, '.r1').duration = 1900; return x; };
    try {
      trackOf(old, '.r1').duration = 1900;
      await buildRebuild(state.store, state.pages, `${state.dir}/rebuild`);
      const { results } = await verify(session, { ...state, options: { ...options, baseline: false } });
      const again = await repair(session, { ...state, checks: results });
      const fallback = again.log.find((e) => e.kept);
      assert.equal(fallback?.action, 'replaced the curve by the recorded frames', JSON.stringify(again.log, null, 1));
      assert.equal(results[0].rebuild.desktop.motion.mismatches.length, 0, JSON.stringify(results[0].rebuild.desktop.motion.mismatches, null, 1));
    } finally { motion.analyse = real; }
  } finally { await rm(state.dir, { recursive: true, force: true }); }
});

test('repair fetches a missing file again and leaves both builds complete', async () => {
  const state = await spoiled('plain', ['mirror', 'rebuild'], { store: (store) => store.remove(`${site.url}/img/photo?w=320&tone=2`) });
  try {
    assert.ok(state.checks[0].rebuild.desktop.pixels.score < 0.999, 'the damage was not noticed');
    const { log: entries, rounds } = await repair(session, state);
    assert.deepEqual(entries.map((e) => [e.cause, e.kept]), [['missing file', true]], JSON.stringify(entries, null, 1));
    assert.equal(rounds, 1);
    for (const build of ['mirror', 'rebuild']) {
      assert.ok(state.checks[0][build].desktop.pixels.score >= 0.999);
      assert.deepEqual(state.checks[0].missing[build], []);
    }
  } finally { await rm(state.dir, { recursive: true, force: true }); }
});
