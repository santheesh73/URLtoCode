// Plays exported animations on a blank page and compares every frame with the original page.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { startFixtures } from './fixtures/server.js';

const FRAME = 1000 / 60;
const root = fileURLToPath(new URL('..', import.meta.url));

/** Runs in the page. Logs what the browser paints for some elements on every frame. */
function watcher() {
  const raf = window.requestAnimationFrame.bind(window);
  window.__watch = (selectors, props) => {
    const log = [];
    const tick = () => {
      const row = selectors.map((s) => { const el = document.querySelector(s); if (!el) return null; const style = getComputedStyle(el); return props.map((p) => style.getPropertyValue(p.replace('@', ''))); });
      if (!row.includes(null) && !window.__blank) log.push([document.timeline.currentTime, row]);
      raf(tick);
    };
    raf(tick);
    window.__log = log;
  };
  const top = (el) => { let y = 0; for (let n = el.closest(':not(svg, svg *)'); n; n = n.offsetParent) y += n.offsetTop; return y; };
  window.__line = (own, { target, y, edge, offset, view }) => {
    if (y !== undefined) return y;
    const el = document.querySelector(target === 'self' ? own : target) ?? document.querySelector(own);
    return Math.min(top(el) + edge * (el.offsetHeight || 0) + offset - view * innerHeight, document.documentElement.scrollHeight - innerHeight);
  };
}

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const jump = (page, y) => page.evaluate((to) => window.scrollTo({ top: to, behavior: 'instant' }), y);

/** Sets the animation off the way its trigger says, and returns a log for each part of it. */
async function play(page, a, elements) {
  const props = a.properties;
  const total = (m) => m.delay + m.duration * (a.iterations === 'infinite' ? 1 : a.iterations) + a.stagger * (elements.length - 1) + 350;
  const watch = () => page.evaluate(([s, p]) => window.__watch(s, p), [elements, props]);
  const logs = {};
  const take = async (name) => { logs[name] = await page.evaluate(() => window.__log.splice(0)); };
  if (a.type === 'load') { await wait(total(a) + 800); await take('forth'); return logs; }
  if (a.type === 'loop') { await wait(400); await watch(); await wait(Math.min(a.duration * (a.alternate ? 2 : 1) * 1.15, 10000)); await take('loop'); return logs; }
  await wait(700);
  if (a.type === 'scroll') {
    const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    const end = a.trigger.to === 'max' ? max : a.trigger.to;
    logs.scroll = [];
    for (let i = -1; i <= 11; i++) {
      const y = a.trigger.from + (end - a.trigger.from) * i / 10;
      await jump(page, Math.max(0, Math.min(max, y)));
      await wait(90);
      logs.scroll.push(await page.evaluate(([s, p]) => p.map((n) => getComputedStyle(document.querySelector(s)).getPropertyValue(n)), [elements[0], props]));
    }
    return logs;
  }
  if (a.type === 'reveal') {
    const line = await page.evaluate(([own, t]) => window.__line(own, t), [elements[0], a.trigger.enter]);
    await jump(page, Math.max(0, line - 40));
    await wait(200);
    await watch();
    await wait(150);
    logs.early = await page.evaluate(() => window.__log.map(([, row]) => row));
    await jump(page, line + 40);
    await wait(total(a));
    await take('forth');
    if (a.back) { await jump(page, Math.max(0, line - 40)); await wait(total(a.back)); await take('back'); }
    return logs;
  }
  const target = a.trigger.target === 'self' ? elements[0] : a.trigger.target;
  await page.mouse.move(0, 0);
  await page.locator(target).first().scrollIntoViewIfNeeded();
  await wait(1500);
  await watch();
  await wait(60);
  await page.locator(target).first().hover({ force: true });
  await wait(total(a));
  await take('forth');
  await page.mouse.move(0, 0);
  if (a.back) { await wait(total(a.back)); await take('back'); }
  return logs;
}

const numbers = (v) => (v.replace(/^none$/, 'matrix(1, 0, 0, 1, 0, 0)').match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
/** "color-mix(...)" is reported as color(srgb r g b / a) with shares of 1, and transparent black hides its colour. */
const painted = (v) => {
  const n = numbers(v);
  const list = v.startsWith('color(') ? [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1] : /^rgb/.test(v) ? [n[0], n[1], n[2], n[3] ?? 1] : n;
  return /^(color\(|rgb)/.test(v) ? [...list.slice(0, 3).map((c) => c * list[3]), list[3] * 255] : list;
};

/** The columns of one element and property that move, each as a movement with its own clock. */
function movement(log, element, prop) {
  const rows = log.map(([, row]) => painted(row[element][prop]));
  const width = Math.max(...rows.map((r) => r.length));
  const full = rows.map((r) => (r.length === width ? r : Array.from({ length: width }, (_, i) => r[i] ?? r[i - 2] ?? r[0])));
  const range = full[0].map((_, c) => Math.max(...full.map((r) => r[c])) - Math.min(...full.map((r) => r[c])));
  const live = range.map((_, c) => c).filter((c) => range[c] > 1e-3);
  if (!live.length) return null;
  const off = (r, end) => live.some((c) => Math.abs(r[c] - end[c]) > range[c] * 0.003);
  const first = full.findIndex((r) => off(r, full[0]));
  const last = full.findLastIndex((r) => off(r, full.at(-1))) + 1;
  return { rows: full.slice(first - 1, last + 1), times: log.slice(first - 1, last + 1).map(([t], i) => t - log[first][0] + (i ? 0 : log[first][0] - log[first - 1][0] - FRAME)), range, live, late: first < 2 };
}
const at = (m, t, c) => {
  let k = 0;
  while (k < m.times.length - 2 && m.times[k + 1] < t) k++;
  const p = Math.min(1, Math.max(0, (t - m.times[k]) / (m.times[k + 1] - m.times[k] || 1)));
  return m.rows[k][c] + (m.rows[k + 1][c] - m.rows[k][c]) * p;
};
/** Distance of two curves as a share of the range, read at the same real times. A shift of one frame cannot be told from sampling. */
function distance(a, b, shifts, [from, to]) {
  let best = { error: Infinity };
  for (const shift of shifts) {
    let sum = 0;
    for (const c of a.live) for (let i = 0; i <= 40; i++) { const t = from + (to - from) * i / 40; sum += ((at(a, t, c) - at(b, t + shift, c)) / a.range[c]) ** 2; }
    const error = Math.sqrt(sum / (a.live.length * 41));
    if (error < best.error) best = { error, shift };
  }
  return best;
}
const oneFrame = [-1, -0.5, 0, 0.5, 1].map((n) => n * FRAME);

function compare(original, copy, a) {
  const worst = { error: 0, duration: 0 };
  const note = (error, duration = 0) => { worst.error = Math.max(worst.error, error); worst.duration = Math.max(worst.duration, Math.abs(duration)); };
  if (original.scroll) {
    original.scroll.forEach((row, i) => row.forEach((v, p) => {
      const all = original.scroll.map((r) => painted(r[p]));
      painted(v).forEach((n, c) => { const span = Math.max(...all.map((r) => r[c])) - Math.min(...all.map((r) => r[c])); if (span > 1e-3) note(Math.abs(n - painted(copy.scroll[i][p])[c]) / span); });
    }));
    return worst;
  }
  if (original.loop) {
    a.properties.forEach((_, p) => {
      const [x, y] = [original.loop, copy.loop].map((log) => { const m = movement([[log[0][0] - 1, log[0][1]], ...log], 0, p); return m; });
      const period = a.duration * (a.alternate ? 2 : 1);
      // The two pages were opened at different times, so only the shape and the pace can agree.
      const length = Math.min(x.times.at(-1), y.times.at(-1));
      const shifts = Array.from({ length: Math.ceil(period / 4) }, (_, i) => i * 4);
      const looped = { ...y, times: [...y.times, ...y.times.map((t) => t + period)], rows: [...y.rows, ...y.rows] };
      const half = { ...looped, times: looped.times.filter((t, i) => i < y.times.length ? t < period : t > y.times[0] + period), rows: [] };
      half.rows = [...y.rows.filter((r, i) => y.times[i] < period), ...y.rows.filter((r, i) => y.times[i] + period > y.times[0] + period)];
      note(distance(x, half, shifts, [0, Math.min(length, period) * 0.98]).error);
    });
    return worst;
  }
  for (const part of ['forth', 'back']) {
    if (!original[part]) continue;
    const count = original[part][0][1].length;
    for (let e = 0; e < count; e++) {
      if (part && a.type === 'hover' && e) break; // the mouse is over the first element only
      a.properties.forEach((_, p) => {
        const [x, y] = [movement(original[part], e, p), movement(copy[part], e, p)];
        if (!x) return;
        if (!y) { note(1); return; }
        const jumps = (m) => m.live.some((c) => Math.abs(m.rows[1][c] - m.rows[0][c]) > m.range[c] / 2);
        if (a.type === 'load' && jumps(y) && !jumps(x)) note(1); // the finished state flashes up before the start
        const [dx, dy] = [x.times.at(-1), y.times.at(-1)];
        if (x.late && a.type === 'load') {
          // The original was busy loading and never painted its first frames. What it did paint is compared.
          const shifts = Array.from({ length: 81 }, (_, i) => dy - dx - 80 + i * 2);
          note(distance(x, y, shifts, [FRAME, dx]).error);
        } else note(distance(x, y, oneFrame, [0, Math.max(dx, dy)]).error, dx - dy);
      });
    }
  }
  return worst;
}

// Code runs once the page has settled: while a page loads, frames bunch up and scripts that read the clock seem to stutter.
const settled = (code) => `<script>addEventListener('load', () => setTimeout(() => {${code.replace(/<\/script/g, '<\\/script')}\n}, 200))</script>`;
const bundle = async (code, loader) => (await build({ stdin: { contents: code, loader, resolveDir: root }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' })).outputFiles[0].text;

/** The page of the rebuild without styles, scripts and text: only the elements that selectors talk about. */
async function bones(file) {
  const $ = cheerio.load(await readFile(file, 'utf8'));
  $('script, style, link, meta, iframe, template').remove();
  $('*').contents().filter((_, n) => n.type === 'text' || n.type === 'comment').remove();
  $('[style]').removeAttr('style');
  return $('body').html();
}
const PLAIN = '<!DOCTYPE html><style>*{box-sizing:border-box}body{margin:0;padding:1300px 0 2600px}body *{min-height:24px}body :not(svg,svg *,a,span,i){display:block}a,span,i{display:inline-block;width:80px}</style>';

/** The code of an animation out of the file that holds all of them. */
function fromFile({ files }, format, id) {
  const text = Object.values(files);
  const holds = text.some((t) => new RegExp(`^(//|/\\*) ${id}: `, 'm').test(t));
  if (!holds) return { unsupported: 'left out of the file' };
  return { code: format === 'css' && text[1] ? `<style>${text[0]}</style><script>${text[1]}</script>` : text[0] };
}

/**
 * Compares exported animations with the original page, or without one with what the browser makes of the CSS.
 * With `files` every animation is played from the file that holds all of them.
 */
export async function checkExports({ animations, skeleton, url, files }) {
  const browser = await chromium.launch();
  const open = async (url, html, before) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(watcher);
    // Until the exported code runs, the blank page shows the elements as they are.
    if (html) await page.addInitScript(() => { window.__blank = true; });
    if (before) await page.addInitScript(([s, p]) => window.__watch(s, p), before);
    if (html) await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto(url);
    return { page, errors, close: () => context.close() };
  };
  const max = async (page) => page.evaluate(() => document.documentElement.scrollHeight);
  const results = [];
  try {
    const one = async (a) => {
      const { each } = a.target;
      const live = await open(url ?? 'http://blank.test/', url ? null : `${PLAIN}<body>${skeleton}<script>window.__blank = false</script><style>${a.code.css.code}</style>`, a.type === 'load' && [each, a.properties]);
      const height = await max(live.page);
      const original = await play(live.page, a, each);
      for (const [part, log] of Object.entries(original)) assert.ok(log.length > 1, `the original of ${a.id} painted nothing (${part})`);
      await live.close();
      for (const [format, single] of Object.entries(a.code)) {
        if (!url && format === 'css') continue;
        const { code, unsupported } = files ? fromFile(files[format], format, a.id) : single;
        if (!code) { results.push({ id: a.id, format, unsupported }); continue; }
        // A page of the same height, so that "the end of the page" is at the same place.
        const fixed = a.type === 'scroll' ? `<style>body{height:${height}px;padding:0;overflow:clip}html{height:${height}px}</style>` : '';
        let html;
        if (format === 'motion') {
          const title = /export function (\w+)\(/.exec(files ? code.slice(code.indexOf(`\n// ${a.id}: `)) : code)[1];
          assert.ok(!code.includes(`function ${title}Area(`), 'a hover on a parent is not covered by this check');
          // The component takes the place of the element it was made from.
          const script = await bundle(`import { useLayoutEffect as useMove } from 'react';\nimport { createPortal } from 'react-dom';\nimport { createRoot } from 'react-dom/client';\n${code}
const old = ${JSON.stringify(each)}.map((s) => document.querySelector(s));
const parents = old.map((el) => el.parentNode);
function Place() {
  useMove(() => { old.forEach((el, i) => { const n = document.querySelector('[data-new="' + i + '"]'); n.removeAttribute('data-new'); el.replaceWith(n); }); window.__blank = false; }, []);
  return parents.map((parent, index) => createPortal(<${title} id={old[index].id || undefined} data-new={index} ${each.length > 1 ? 'index={index}' : ''} />, parent, index));
}
createRoot(document.createElement('div')).render(<Place />);`, 'jsx');
          html = `${PLAIN}${fixed}<body>${skeleton}${settled(script)}`;
        } else if (format === 'gsap') html = `${PLAIN}${fixed}<body>${skeleton}${settled(`window.__blank = false;${await bundle(code, 'js')}`)}`;
        else html = `${PLAIN}${fixed}<body>${skeleton}<script>window.__blank = false</script>${code.startsWith('<style>') ? code : `<style>${code}</style>`}`;
        const blank = await open('http://blank.test/', html, a.type === 'load' && [each, a.properties]);
        const played = await play(blank.page, a, each);
        await blank.close();
        assert.deepEqual(blank.errors, [], `${a.id} as ${format}`);
        for (const [part, log] of Object.entries(played)) assert.ok(log.length > 1, `${a.id} as ${format} painted nothing (${part})`);
        if (played.early) assert.ok(played.early.every((row) => row.every((v, e) => v.every((x, p) => painted(x).every((n, c) => Math.abs(n - painted(played.early[0][e][p])[c]) < 0.01)))), `${a.id} as ${format} starts before its trigger`);
        results.push({ id: a.id, format, ...compare(original, played, a) });
      }
    };
    const queue = [...animations];
    await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) { const a = queue.shift(); await one(a).catch((error) => { results.push({ id: a.id, format: 'all', failed: error.message }); }); } }));
  } finally { await browser.close(); }
  return results;
}

/** Checks the exported code of a copied fixture against the fixture. */
export async function checkFixture(name, { dir, page }, whole = false) {
  const site = await startFixtures();
  try {
    return await checkExports({
      animations: page.animations.desktop, skeleton: await bones(path.join(dir, 'rebuild', name, 'index.html')), url: `${site.url}/${name}/`, files: whole ? page.exports.desktop : null,
    });
  } finally { site.close(); }
}

export function assertExports(results) {
  const bad = results.filter((r) => !r.unsupported && (r.failed || r.error > 0.06 || r.duration > 50));
  assert.deepEqual(bad, []);
  for (const { id, unsupported } of results.filter((r) => r.unsupported)) assert.ok(results.some((r) => r.id === id && !r.unsupported), `${id} has no code at all: ${unsupported}`);
}
