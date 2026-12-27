// Compares each copy with the live original. Uses computed styles and screenshots only, never the recording.
import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { MAX_SHOT, VIEWPORTS, inject, newContext, open, screenshot } from './browser.js';
import { serve } from './serve.js';

const FRAME = 1000 / 60;

/** Limits how many pages run at once. Too many would make the frames, and so the measurement, uneven. */
function limiter(max) {
  let free = max;
  const waiting = [];
  return async (job) => {
    if (free > 0) free--; else await new Promise((r) => { waiting.push(r); });
    try { return await job(); } finally { if (waiting.length) waiting.shift()(); else free++; }
  };
}

/** Loads a page, runs the scroll script and takes a full-page picture. */
async function observe(browser, viewport, url, { script, targets, sample, options, only }) {
  const missing = new Set();
  const context = await newContext(browser, viewport, { ...options, bypassCSP: !only });
  const foreign = new Set();
  try {
    if (only) {
      await context.route((u) => u.origin !== only && /^(https?|wss?):$/.test(u.protocol), (route) => { foreign.add(new URL(route.request().url()).host); return route.abort(); });
    }
    await context.addInitScript(`${inject('sampler')};window.__sampler.start();`);
    const page = await context.newPage();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    if (only) page.on('response', (r) => { if (r.status() === 404 && r.url().startsWith(only)) missing.add(decodeURIComponent(new URL(r.url()).pathname.slice(1))); });
    await open(page, url, options.timeout);
    const positions = script ?? await page.evaluate(() => window.__sampler.positions());
    await page.evaluate((p) => window.__sampler.run(p), positions);
    await page.evaluate(() => window.__sampler.pause());
    const frames = [];
    if (sample) {
      for (const handle of await page.$$('iframe')) {
        const frame = await handle.contentFrame().catch(() => null);
        frames.push(await Promise.race([frame?.evaluate(() => window.__sampler.result()).catch(() => null) ?? null, new Promise((r) => { setTimeout(r, 5000, null); })]));
      }
    }
    const image = await screenshot(page, () => window.__sampler.box());
    const height = await page.evaluate(() => (window.__sampler.box() ?? document.documentElement).scrollHeight);
    const chosen = targets ?? (sample ? await page.evaluate(() => window.__sampler.targets()) : null);
    if (sample) await interact(context, page, viewport, chosen);
    const motion = await page.evaluate(() => window.__sampler.result());
    return { positions, targets: chosen, motion: { ...motion, frames }, image, height, foreign: [...foreign], missing: [...missing] };
  } finally {
    await context.close();
  }
}

/** Points at things and presses buttons, the same ones on the original and on the copies. */
async function interact(context, page, viewport, { hover, click }) {
  const ask = (name, value) => page.evaluate(([n, v]) => window.__sampler[n](v), [name, value]);
  // On the live site a press may look at things but must not send anything or leave the page.
  await context.route('**/*', (route) => {
    const request = route.request();
    return request.method() === 'GET' && !(request.isNavigationRequest() && request.frame() === page.mainFrame()) ? route.fallback() : route.abort();
  });
  context.on('page', (popup) => { if (popup !== page) popup.close().catch(() => {}); });
  const mouse = async (name, act) => { await ask('begin'); await act(); await ask('settled', name); };
  await ask('resume');
  if (viewport === 'desktop') {
    for (const { path: at, label } of hover) {
      await page.mouse.move(1, 1);
      const spot = await ask('aim', at);
      if (!spot) { await ask('missed', `pointing at ${label}`); continue; }
      await mouse(`pointing at ${label}`, () => page.mouse.move(spot.x, spot.y));
      await mouse(`leaving ${label}`, () => page.mouse.move(1, 1));
    }
  }
  for (const { path: at, label } of click) {
    for (const name of [`pressing ${label}`, `pressing ${label} again`]) {
      const spot = await ask('aim', at);
      if (!spot) { await ask('missed', name); continue; }
      await mouse(name, () => (viewport === 'mobile' ? ask('tap', at) : page.mouse.click(spot.x, spot.y)));
    }
  }
}

export function comparePixels(a, b) {
  const [x, y] = [PNG.sync.read(a), PNG.sync.read(b)];
  const width = Math.max(x.width, y.width);
  const height = Math.max(x.height, y.height);
  const both = Math.min(x.height, y.height);
  const diff = new PNG({ width, height });
  let wrong = width * (height - both);
  if (x.width === y.width) {
    const part = (img) => img.data.subarray(0, width * both * 4);
    wrong += pixelmatch(part(x), part(y), diff.data.subarray(0, width * both * 4), width, both, { threshold: 0.1 });
  } else wrong = width * height;
  for (let i = width * both * 4; i < diff.data.length; i += 4) diff.data.set([255, 0, 0, 255], i);
  return { score: 1 - wrong / (width * height), wrong, total: width * height, heights: [x.height, y.height], diff: PNG.sync.write(diff) };
}

// ---- motion comparison ---------------------------------------------------------------------------------------------

/** Splits a computed value into its text and its numbers. Equal text means the numbers can be compared. */
function numbers(value) {
  const list = [];
  let text = value.replace(/rgb\(([^)]+)\)/g, 'rgba($1, 1)').replace(/matrix\(([^)]+)\)/g, (_, inner) => {
    const [a, b, c, d, e, f] = inner.split(',').map(Number);
    return `matrix3d(${[a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1].join(', ')})`;
  });
  if (text === 'none') return { text, list };
  text = text.replace(/(?<![\w-])-?\d*\.?\d+(?:e[-+]?\d+)?/g, (n) => { list.push(Number(n)); return '#'; });
  return { text, list };
}
const IDENTITY = numbers('matrix(1, 0, 0, 1, 0, 0)');

function parse(prop, value) {
  if (value === undefined) return null;
  if (prop === 'transform' && value === 'none') return IDENTITY;
  // blur(0px) and inset(0px) paint the same as none.
  if (prop === 'filter' && /^((blur\(0px\)|(brightness|contrast|saturate|opacity)\(1\)|(grayscale|invert|sepia)\(0\)|hue-rotate\(0deg\))\s*)+$/.test(value)) return numbers('none');
  if (prop === 'clipPath' && /^inset\((0(px|%)?\s*)+\)$/.test(value)) return numbers('none');
  return numbers(value);
}
const TOLERANCE = { opacity: () => 0.015, transform: (i) => (i >= 12 && i <= 14 ? 1 : 0.012), filter: () => 0.3, clipPath: () => 0.6, color: (i) => (i % 4 === 3 ? 0.015 : 2.5), backgroundColor: (i) => (i % 4 === 3 ? 0.015 : 2.5), position: () => 0, display: () => 0, visibility: () => 0, text: () => 0 };

function sameValue(prop, a, b) {
  if (a === b) return true;
  if (prop === 'text') return false;
  const [x, y] = [parse(prop, a), parse(prop, b)];
  if (!x || !y || x.text !== y.text || x.list.length !== y.list.length) return false;
  return x.list.every((v, i) => Math.abs(v - y.list[i]) <= TOLERANCE[prop](i));
}

const valueAt = (s, t) => {
  let v = s.v[0];
  for (let i = 0; i < s.t.length && s.t[i] <= t + 1; i++) v = s.v[i];
  return v;
};

/** Stretches of 3 or more changes in a row. */
function movements(prop, s, { from, to }) {
  const out = [];
  let current = [];
  const flush = () => { if (current.length >= 3) out.push(current); current = []; };
  for (let i = 1; i < s.t.length; i++) {
    if (s.t[i] < from - 1 || s.t[i] > to + 1) continue;
    if (current.length && s.t[i] - s.t[current.at(-1)] > 150) flush();
    current.push(i);
  }
  flush();
  return out.map((indexes) => {
    const all = [indexes[0] - 1, ...indexes];
    const parsed = all.map((i) => parse(prop, s.v[i]));
    if (parsed.some((p) => p.text !== parsed[0].text || p.list.length !== parsed[0].list.length)) return null;
    let rows = parsed.map((p) => p.list);
    let times = all.map((i) => s.t[i]);
    times[0] = times[1] - FRAME;
    // Libraries round differently, so a long tail of invisible changes (under 0.3% of the way) says nothing about timing.
    const range = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c])) - Math.min(...rows.map((r) => r[c])));
    // A wobble that stays inside the tolerance of the resting checks cannot be seen.
    if (range.every((r, c) => r <= TOLERANCE[prop](c))) return null;
    const still = (r, end) => r.every((v, c) => Math.abs(v - end[c]) <= range[c] * 0.003 + 1e-9);
    let first = 0;
    let last = rows.length - 1;
    while (last > 2 && still(rows[last - 1], rows.at(-1))) last--;
    while (first < last - 2 && still(rows[first + 1], rows[0])) first++;
    rows = rows.slice(first, last + 1);
    times = times.slice(first, last + 1);
    // Only changes are logged. A value that waited, for example for a delay, stood until one frame before the next one.
    times[0] = Math.max(times[0], times[1] - FRAME);
    const [start] = times;
    return { start, duration: times.at(-1) - start, times: times.map((t) => t - start), rows, range, from: s.v[all[0]], to: s.v[all.at(-1)] };
  }).filter(Boolean);
}

/**
 * Root mean square distance between two movements, as a share of the range. Both are read at the same real times.
 * Screens update every 16.7 ms, so an offset of up to one frame cannot be told apart from sampling and is allowed.
 */
function shapeError(a, b, fromEnd = false) {
  if (a.rows[0].length !== b.rows[0].length) return 1;
  const live = a.range.map((r, c) => c).filter((c) => a.range[c] > 1e-3);
  if (!live.length) return 1;
  const at = (m, t, c) => {
    let k = 0;
    while (k < m.times.length - 2 && m.times[k + 1] < t) k++;
    const p = Math.min(1, Math.max(0, (t - m.times[k]) / (m.times[k + 1] - m.times[k] || 1)));
    return m.rows[k][c] + (m.rows[k + 1][c] - m.rows[k][c]) * p;
  };
  const span = fromEnd ? Math.min(a.duration, b.duration) : Math.max(a.duration, b.duration);
  const [s0, s1] = fromEnd ? [a.duration - span, b.duration - span] : [0, 0];
  let best = Infinity;
  for (const shift of [-1, -0.5, 0, 0.5, 1]) {
    let sum = 0;
    for (const c of live) for (let i = 0; i <= 24; i++) sum += ((at(a, s0 + span * i / 24, c) - at(b, s1 + span * i / 24 + shift * FRAME, c)) / a.range[c]) ** 2;
    best = Math.min(best, Math.sqrt(sum / (live.length * 25)));
  }
  return best;
}

function loopFacts(prop, s) {
  const parsed = s.v.map((v) => parse(prop, v)).filter((p) => p.list.length);
  const n = parsed.at(-1)?.list.length ?? 0;
  const rows = parsed.map((p) => p.list).filter((l) => l.length === n);
  const facts = [];
  for (let c = 0; c < n; c++) {
    const col = rows.map((r) => r[c]);
    const low = Math.min(...col);
    const high = Math.max(...col);
    let travel = 0;
    for (let i = 1; i < col.length; i++) travel += Math.abs(col[i] - col[i - 1]);
    if (high - low > 0.01) facts.push({ c, low, high, speed: travel / (s.t.at(-1) - s.t[0]) * 1000 });
  }
  return facts;
}

/** Values that stood still for a while, each with how long it usually did. Nothing is known about the time of the screenshot. */
function stays(s, { marks, gap }) {
  const all = new Map();
  s.v.forEach((v, i) => {
    const [from, to] = [s.t[i], s.t[i + 1]];
    if (!i || to === undefined || to > marks.at(-1).to || to - from < 250 || (gap && from < (gap[1] ?? Infinity) + 100 && to > gap[0])) return;
    all.set(v, [...(all.get(v) ?? []), to - from]);
  });
  // A value seen once may be a hiccup of the machine. What repeats is the show.
  const seen = [...all].map(([v, list]) => ({ v, ms: list.sort((a, b) => a - b)[list.length >> 1], often: list.length > 1 }));
  return { seen, sure: seen.filter((x) => x.often) };
}

export function compareMotion(original, copy) {
  const mismatches = [];
  let passed = 0;
  let total = 0;
  const check = (ok, entry) => { total++; if (ok) passed++; else mismatches.push(entry()); };
  const summary = { rest: [0, 0], movement: [0, 0], loop: [0, 0] };
  const count = (kind, ok, entry) => { summary[kind][1]++; if (ok) summary[kind][0]++; check(ok, () => ({ ...entry(), kind })); };

  for (const path_ of new Set([...Object.keys(original.elements), ...Object.keys(copy.elements)])) {
    const [a, b] = [original.elements[path_], copy.elements[path_]];
    const { label } = a ?? b;
    if (!a || !b) {
      const moved = Object.values((a ?? b).series).some((s) => s.v.length > 1);
      if (moved) count('rest', false, () => ({ element: label, path: path_, prop: 'element', where: 'whole run', original: a ? 'present' : 'absent', copy: b ? 'present' : 'absent' }));
      continue;
    }
    for (const prop of Object.keys(a.series)) {
      const [x, y] = [a.series[prop], b.series[prop]];
      const base = { element: label, path: path_, prop };
      if (x.loop || y.loop) {
        const [f, g] = [loopFacts(prop, x), loopFacts(prop, y)];
        const ok = x.loop === y.loop && f.length === g.length && f.every((p, i) => {
          const size = p.high - p.low;
          return p.c === g[i].c && Math.abs(p.low - g[i].low) <= size * 0.05 + 0.02 && Math.abs(p.high - g[i].high) <= size * 0.05 + 0.02 && Math.abs(p.speed - g[i].speed) <= p.speed * 0.1;
        });
        const show = (facts, on) => (!on ? 'no loop' : facts.map((p) => `${p.low.toFixed(2)} to ${p.high.toFixed(2)}, ${p.speed.toFixed(2)} per second`).join('; '));
        count('loop', ok, () => ({ ...base, where: 'loop', original: show(f, x.loop), copy: show(g, y.loop) }));
        continue;
      }
      if (x.timed || y.timed) {
        // A slideshow stands at another slide in every visit. What counts is that it shows the same things for as long.
        const [f, g] = [stays(x, original), stays(y, copy)];
        const covers = (p, q) => p.every(({ v, ms }) => q.some((w) => sameValue(prop, v, w.v) && Math.abs(ms - w.ms) <= Math.max(100, ms * 0.1)));
        const ok = x.timed === y.timed && covers(f.sure, g.seen) && covers(g.sure, f.seen);
        const show = ({ seen }, on) => (on ? seen.slice(0, 6).map(({ v, ms }) => `${v} for ${Math.round(ms)} ms`).join(', ') : 'does not change by itself');
        count('loop', ok, () => ({ ...base, where: 'on a timer', original: show(f, x.timed), copy: show(g, y.timed) }));
        continue;
      }
      if (x.v.length < 2 && y.v.length < 2) {
        // Nothing moved. Agreement is not counted, because it would only inflate the score.
        if (!sameValue(prop, x.v[0], y.v[0])) count('rest', false, () => ({ ...base, where: 'whole run', original: x.v[0], copy: y.v[0] }));
        continue;
      }
      original.marks.forEach((mark, i) => {
        const other = copy.marks[i];
        if (!other) return;
        const [p, q] = [valueAt(x, mark.to), valueAt(y, other.to)];
        const active = (s, m) => s.t.some((t, k) => k > 0 && t >= m.from - 1 && t <= m.to + 1);
        const ok = sameValue(prop, p, q);
        if (!ok || active(x, mark) || active(y, other)) count('rest', ok, () => ({ ...base, where: mark.name, original: p, copy: q }));
        // Whether scripts are faster than the first frame differs from one visit to the next. Outside the screen nobody sees it.
        if (mark.name === 'load' && a.away && b.away) return;
        const [m, n] = [movements(prop, x, mark), movements(prop, y, other)];
        for (let k = 0; k < Math.max(m.length, n.length); k++) {
          const tell = (v) => (v ? `${Math.round(v.duration)} ms, ${v.from} to ${v.to}` : 'no movement');
          if (!m[k] || !n[k]) { count('movement', false, () => ({ ...base, where: mark.name, original: tell(m[k]), copy: tell(n[k]), only: m[k] ? 'original' : 'copy' })); continue; }
          const slack = Math.max(50, m[k].duration * 0.1);
          // While a page loads, the first frames of a movement may never be painted. Then only the part both runs painted can be compared.
          const clipped = mark.name === 'load' && !sameValue(prop, m[k].from, n[k].from);
          const time = clipped || Math.abs(m[k].duration - n[k].duration) <= slack;
          const shape = shapeError(m[k], n[k], clipped);
          count('movement', time && shape <= 0.06, () => ({ ...base, where: mark.name, original: tell(m[k]), copy: `${tell(n[k])} (shape differs by ${(shape * 100).toFixed(1)}%)` }));
        }
      });
    }
  }
  for (const at of new Set([...original.busy ?? [], ...copy.busy ?? []])) {
    const [p, q] = [original, copy].map((s) => (s.busy.includes(at) ? 'is rebuilt by a timer' : 'stands still'));
    count('loop', p === q, () => ({ element: (original.elements[at] ?? copy.elements[at])?.label ?? at, path: at, prop: 'content', where: 'on a timer', original: p, copy: q }));
  }
  original.marks.forEach((mark, i) => {
    if (copy.marks[i] && Boolean(mark.missed) !== Boolean(copy.marks[i].missed)) count('rest', false, () => ({ element: mark.name, path: '', prop: 'reachable', where: mark.name, original: mark.missed ? 'no' : 'yes', copy: mark.missed ? 'yes' : 'no' }));
  });
  original.frames?.forEach((frame, i) => {
    if (!frame) return;
    if (!copy.frames?.[i]) { count('rest', false, () => ({ element: `iframe ${i + 1}`, path: '', prop: 'element', where: 'whole run', original: 'readable', copy: 'absent' })); return; }
    const inner = compareMotion(frame, copy.frames[i]);
    for (const kind of Object.keys(summary)) for (const k of [0, 1]) summary[kind][k] += inner.summary[kind][k];
    passed += inner.passed;
    total += inner.total;
    mismatches.push(...inner.mismatches.map((m) => ({ ...m, element: `iframe ${i + 1}: ${m.element}`, frame: i })));
  });
  const areas = Object.fromEntries(mismatches.filter((m) => m.path && m.frame === undefined).map((m) => [m.path, (original.elements[m.path] ?? copy.elements[m.path])?.area ?? 0]));
  return { score: total ? passed / total : null, passed, total, summary, mismatches, areas, sampled: original.sampled, elements: original.total };
}

/** With `originals` from an earlier call only the copies are loaded, and compared with what was seen of the original then. */
export async function verify({ browser, guard }, { store, pages, builds, dir, options, log, originals = [] }) {
  const servers = {};
  for (const build of builds) {
    servers[build] = await serve(path.join(dir, build));
    guard?.allow('127.0.0.1', servers[build].port);
  }
  try {
    const results = [];
    const failures = [];
    const slot = limiter(Math.max(2, availableParallelism() + 1));
    for (const [index, page] of pages.entries()) {
      const shots = path.join(dir, 'shots', String(index));
      await mkdir(shots, { recursive: true });
      const file = store.pathOf(page.finalUrl);
      const address = (build) => `${servers[build].url}/${file.split('/').map(encodeURIComponent).join('/').replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`;
      const result = { baseline: options.baseline ? {} : null, ...Object.fromEntries(builds.map((b) => [b, {}])), foreign: {}, missing: {} };
      const before = originals[index];
      const seenNow = (originals[index] = { ...before });
      await Promise.all(Object.keys(VIEWPORTS).map(async (viewport) => {
        const sample = viewport === 'desktop' || !options.fast;
        const common = { sample, options };
        if (!before) log(`verifying ${viewport}: original`);
        else if (!before[viewport]) return;
        // A site may turn visitors away half-way. What was measured until then is kept.
        const original = before?.[viewport] ?? await slot(() => observe(browser, viewport, page.finalUrl, common)).catch((error) => { failures.push(`${viewport}: ${error.message.split('\n')[0]}`); return null; });
        if (!original) return;
        seenNow[viewport] = original;
        Object.assign(common, { script: { ...original.positions, start: original.motion.age, end: original.motion.end }, targets: original.targets });
        await writeFile(path.join(shots, `${viewport}-original.png`), original.image);
        const judge = async (name, seen) => {
          const { diff, ...pixels } = comparePixels(original.image, seen.image);
          await writeFile(path.join(shots, `${viewport}-${name}.png`), seen.image);
          await writeFile(path.join(shots, `${viewport}-${name}-diff.png`), diff);
          return { pixels, cut: original.height > MAX_SHOT, motion: sample ? compareMotion(original.motion, seen.motion) : null };
        };
        const jobs = builds.map((build) => slot(async () => {
          log(`verifying ${viewport}: ${build}`);
          const seen = await observe(browser, viewport, address(build), { ...common, only: servers[build].url });
          result[build][viewport] = await judge(build, seen);
          result.missing[build] = [...new Set([...(result.missing[build] ?? []), ...seen.missing])];
          result.foreign[build] = [...new Set([...(result.foreign[build] ?? []), ...seen.foreign])];
        }));
        if (options.baseline && !before) {
          jobs.push(slot(async () => {
            log(`verifying ${viewport}: original against itself`);
            const again = await observe(browser, viewport, page.finalUrl, common).catch((error) => { failures.push(`${viewport}, original against itself: ${error.message.split('\n')[0]}`); return null; });
            if (again) result.baseline[viewport] = await judge('baseline', again);
          }));
        }
        await Promise.all(jobs);
      }));
      if (!Object.keys(result[builds[0]]).length) throw new Error(failures[0]);
      results.push(result);
    }
    return { results, failures, originals };
  } finally {
    await Promise.all(Object.values(servers).map((s) => s.close()));
  }
}
