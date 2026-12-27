// Turns a raw recording into motion tracks: numbers a small runtime can replay.
import { fit, simplify } from './easing.js';
import { analyseClicks } from './clicks.js';
import { align, parseDeclarations } from './values.js';

const GAP = 130;
const IGNORED = new Set(['will-change', 'transition', 'transition-duration', 'transition-property', 'transition-delay', 'transition-timing-function', 'animation-play-state']);
const kebab = (name) => (name.startsWith('--') ? name : name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()).replace(/^css-float$/, 'float'));
const bare = (value) => value?.replace(/\s*!important$/, '');
const tokens = (text) => new Set((text || '').split(/\s+/).filter(Boolean));
const passive = (phase) => phase === 'probe' || phase === 'aim' || phase === 'rest';

/** Names of the inline properties that changed, per element. */
function properties({ events, first, waapi }) {
  const names = [];
  const add = (id, name) => { if (!IGNORED.has(name)) (names[id] ??= new Set()).add(name); };
  const current = first.map((f) => parseDeclarations(f.style));
  for (const [, , , , id, kind, value] of events) {
    if (kind !== 's') continue;
    const next = parseDeclarations(value);
    for (const [k, v] of next) if (current[id].get(k) !== v) add(id, k);
    for (const k of current[id].keys()) if (!next.has(k)) add(id, k);
    current[id] = next;
  }
  for (const { id, keyframes } of waapi) for (const f of keyframes) for (const k of Object.keys(f)) if (k !== 'offset' && k !== 'easing') add(id, kebab(k));
  return names.map((set) => (set ? [...set] : null));
}

function classSeries({ events, first }) {
  const series = new Map();
  const current = first.map((f) => tokens(f.class));
  for (const [t, y, phase, step, id, kind, value] of events) {
    if (kind !== 'c') continue;
    const next = tokens(value);
    const old = current[id];
    current[id] = next;
    for (const name of new Set([...old, ...next])) {
      if (old.has(name) === next.has(name)) continue;
      const key = `${id}|${name}`;
      if (!series.has(key)) series.set(key, { id, name, was: old.has(name), changes: [] });
      series.get(key).changes.push({ t, y, phase, step, on: next.has(name) });
    }
  }
  return [...series.values()];
}

function styleSeries(recording, base, events = recording.events) {
  const { first, waapi } = recording;
  const series = new Map();
  const current = first.map((f) => parseDeclarations(f.style));
  // Libraries write the final value as an inline style once a WAAPI animation ends. That is not a second change.
  const covered = new Map();
  for (const w of waapi) {
    const end = w.cancelled ?? (w.begin ?? w.t) + (w.timing.delay || 0) + (w.timing.iterations === 'Infinity' ? Infinity : (Number(w.timing.duration) || 0) * w.timing.iterations);
    for (const f of w.keyframes) {
      for (const k of Object.keys(f)) {
        if (k === 'offset' || k === 'easing') continue;
        const key = `${w.id}|${kebab(k)}`;
        if (!covered.has(key)) covered.set(key, []);
        covered.get(key).push([w.t - 5, end + 200]);
      }
    }
  }
  for (const [t, y, phase, step, id, kind, text] of events) {
    if (kind[0] === '@') {
      // Attributes and text are series like any other. Their names start with "@".
      const key = `${id}|${kind}`;
      const initial = first[id][kind.slice(1)] ?? null;
      if (!series.has(key)) series.set(key, { id, name: kind, initial, initialRaw: initial, changes: [] });
      series.get(key).changes.push({ t, y, phase, step, v: text, raw: text });
      continue;
    }
    if (kind !== 's') continue;
    const next = parseDeclarations(text);
    const old = current[id];
    current[id] = next;
    for (const name of new Set([...old.keys(), ...next.keys()])) {
      if (IGNORED.has(name) || old.get(name) === next.get(name)) continue;
      const key = `${id}|${name}`;
      const value = (map) => bare(map.get(name)) ?? base?.[id]?.[name] ?? null;
      if (!series.has(key)) series.set(key, { id, name, initial: value(old), initialRaw: bare(old.get(name)) ?? null, changes: [] });
      const s = series.get(key);
      const v = value(next);
      const last = s.changes.at(-1);
      if ((last ? last.v : s.initial) === v) continue;
      const own = covered.get(key)?.some(([a, b]) => t >= a && t <= b);
      s.changes.push({ t, y, phase, step, v, raw: bare(next.get(name)) ?? null, own });
    }
  }
  return [...series.values()].filter((s) => s.changes.length);
}

const isDown = (c) => c.phase === 'down';
const isLoad = (c) => c.phase === 'load' || c.phase === 'idle';

/** Splits changes into runs of frames (3 or more close together) and single changes. */
function split(changes) {
  const groups = [];
  for (const c of changes) {
    const last = groups.at(-1);
    const previous = last?.at(-1);
    if (previous && c.t - previous.t <= GAP && c.phase === previous.phase && (isLoad(c) || c.y === previous.y)) last.push(c); else groups.push([c]);
  }
  return groups.map((g) => ({ run: g.length >= 3, changes: g }));
}

function isLinked(changes) {
  const down = changes.filter(isDown);
  const positions = new Set(down.map((c) => c.y));
  if (positions.size < 4) return false;
  const steps = new Set(down.map((c) => c.step)).size;
  const running = new Set(split(down).filter((g) => g.run).map((g) => g.changes[0].step)).size;
  return running === 0 || running >= 4 || (running <= 2 && positions.size > 12 && steps >= 2);
}

/** On/off changes that undo themselves on the way back. The recorder bisects these to one pixel. */
function toggles(recording) {
  const out = [];
  const seen = new Set();
  const add = (entry, change) => {
    const key = `${change.t}|${change.y}`;
    if (seen.has(key) || out.length >= 40) return;
    seen.add(key);
    out.push({ ...entry, t: change.t, from: Math.max(0, change.y - 70), to: Math.ceil(change.y) + 2 });
  };
  const skip = new Set([...recording.loops, ...recording.timers]);
  for (const { id, name, changes } of classSeries(recording)) {
    if (!skip.has(id) && changes.some((c) => c.phase === 'up')) for (const c of changes.filter(isDown)) add({ id, attr: 'class', name }, c);
  }
  for (const { id, name, changes } of styleSeries(recording)) {
    if (skip.has(id) || isLinked(changes) || !changes.some((c) => c.phase === 'up')) continue;
    for (const g of split(changes.filter(isDown))) if (!g.run) add({ id, attr: 'style', name }, g.changes[0]);
  }
  return out;
}

/** Scroll ranges in which something fired once. A second visit narrows them down. */
function probes(recording) {
  const firstHit = new Map();
  const skip = new Set([...recording.loops, ...recording.timers]);
  const bisected = new Set(recording.toggles.filter((t) => t.at).map((t) => t.t));
  const hit = (id, c) => { if (!skip.has(id) && isDown(c) && !bisected.has(c.t) && !firstHit.has(id)) firstHit.set(id, c.y); };
  for (const { id, changes } of classSeries(recording)) for (const c of changes) hit(id, c);
  for (const s of styleSeries(recording)) if (!isLinked(s.changes)) for (const c of s.changes) hit(s.id, c);
  for (const w of recording.waapi) hit(w.id, w);
  for (const s of styleSeries(recording, [], recording.content)) for (const c of s.changes) hit(s.id, c);
  const items = [...firstHit].map(([id, y]) => ({ path: recording.els[id]?.path, from: Math.max(0, y - 80), to: Math.ceil(y) + 2 })).filter((i) => i.path).sort((a, b) => a.from - b.from);
  const ranges = [];
  for (const { path, from, to } of items) {
    const last = ranges.at(-1);
    if (last && from <= last.to) { last.to = Math.max(last.to, to); last.paths.push(path); } else ranges.push({ from, to, paths: [path] });
  }
  return ranges.slice(0, 60);
}

const near = (a, b, tolerance = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) <= tolerance);

/** Progress of each frame from `from` to `to`, or null if the components do not move together. */
function progress(rows, from, to) {
  const span = to.map((v, i) => v - from[i]);
  const size = Math.max(...span.map(Math.abs));
  const live = span.map((s, i) => i).filter((i) => Math.abs(span[i]) > Math.max(1e-3, size * 1e-4));
  if (!live.length) return null;
  const out = [];
  for (const row of rows) {
    const each = live.map((i) => (row[i] - from[i]) / span[i]);
    const p = each.reduce((a, b) => a + b, 0) / each.length;
    if (each.some((v) => Math.abs(v - p) > 0.04)) return null;
    out.push(p);
  }
  return out;
}

function shapeRun({ name, before, changes }) {
  const aligned = align(name, [before, ...changes.map((c) => c.v)]);
  if (!aligned) return null;
  const [previous, ...rows] = aligned.rows;
  const to = rows.at(-1);
  const dist = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  const extent = Math.max(...rows.map((r) => dist(r, to)), 1e-9);
  // A "from" tween jumps to its start value and moves away from there. A "to" tween starts at the old value.
  const jump = dist(previous, rows[0]);
  const next = rows.findIndex((r, i) => i > 0 && !near(r, rows[0]));
  const jumped = jump > extent * 0.1 && jump > 3 * dist(rows[0], rows[Math.max(next, 1)]);
  const describe = (from, lead) => {
    const p = progress(rows, from, to);
    // Two writes within one frame share a time stamp. Only the last one was painted.
    const samples = p?.map((v, i) => ({ t: changes[i].t, p: v })).filter((s, i, all) => all[i + 1]?.t !== s.t);
    if (samples) {
      if (lead) samples.unshift({ t: changes[0].t - 17, p: 0, w: 0.5 });
      const end = changes.at(-1).t;
      for (const extra of [17, 50, 100]) samples.push({ t: end + extra, p: 1, w: 0.5 });
    }
    return { name, jumped, start: changes[0].t, end: changes.at(-1).t, rows, times: changes.map((c) => c.t), from: aligned.write(from), to: aligned.write(to), write: aligned.write, samples };
  };
  const shape = describe(jumped ? rows[0] : previous, !jumped);
  // A slow page can miss the first frames. The value set before then tells where the movement was meant to start.
  if (jumped) shape.whole = describe(previous, false);
  return shape;
}

const sampledFrames = (shape) => {
  const { rows, times, write, from, jumped } = shape;
  const start = jumped ? times[0] : times[0] - 17;
  const duration = times.at(-1) - start;
  const scale = rows[0].map((_, i) => Math.max(1e-6, Math.max(...rows.map((r) => r[i])) - Math.min(...rows.map((r) => r[i]))));
  const keep = new Set([0, rows.length - 1]);
  scale.forEach((s, i) => { for (const [t] of simplify(rows.map((r, k) => [k, r[i] / s]), 0.008)) keep.add(t); });
  const frames = [...keep].sort((a, b) => a - b).map((k) => ({ offset: Number(((times[k] - start) / duration).toFixed(4)), value: write(rows[k]) }));
  if (!jumped) frames.unshift({ offset: 0, value: from });
  return { start, duration: Math.round(duration), frames };
};

/** Fits the runs of one element that began together. Falls back to one property at a time, then to samples. */
function fitRuns(shapes, load, sampled) {
  const solve = (list) => {
    if (sampled || list.some((s) => !s.samples)) return null;
    const samples = list.flatMap((s) => s.samples).sort((a, b) => a.t - b.t);
    let f = fit(samples);
    // While a page loads, long frames shift the clock of a tween that already runs. The steady part after them decides.
    if (load) {
      for (const frames of [2, 4, 7, 11]) {
        const rest = samples.slice(frames * list.length);
        if ((f?.error ?? 1) < 0.002 || rest.length < 12 * list.length) break;
        const later = fit(rest);
        if (later && later.error < (f?.error ?? 1) * 0.6) f = later;
      }
    }
    return f && { start: f.start, duration: f.duration, ease: f.name, easing: f.css, error: f.error, props: Object.fromEntries(list.map((s) => [s.name, [s.from, s.to]])), jumped: list.every((s) => s.jumped) };
  };
  const solved = (list) => {
    const f = solve(list);
    const whole = f && load && list.every((s) => s.whole) ? solve(list.map((s) => s.whole)) : null;
    if (whole && whole.error < 0.006) f.whole = whole;
    return f;
  };
  const together = shapes.length > 1 ? solved(shapes) : null;
  if (together) return [together];
  return shapes.map((s) => {
    const single = solved([s]);
    if (single) return single;
    const { start, duration, frames } = sampledFrames(s);
    return { start, duration, ease: 'sampled', easing: 'linear', error: null, jumped: s.jumped, props: { [s.name]: [frames[0].value, frames.at(-1).value] }, keyframes: frames.map(({ offset, value }) => ({ offset, [s.name]: value })) };
  });
}

/** Finds the period of a loop by comparing the signal with itself. */
export function detectLoop(times, rows) {
  const t0 = times[0];
  const total = times.at(-1) - t0;
  const step = 1000 / 60;
  const n = Math.floor(total / step);
  if (n < 20) return null;
  const width = rows[0].length;
  const grid = [];
  for (let i = 0, k = 0; i <= n; i++) {
    const t = t0 + i * step;
    while (k < times.length - 2 && times[k + 1] < t) k++;
    const f = Math.min(1, Math.max(0, (t - times[k]) / (times[k + 1] - times[k] || 1)));
    // Across a wrap-around (359 to 0) the nearer sample is right, not the middle.
    grid.push(rows[k].map((v, c) => { const d = rows[k + 1][c] - v; return Math.abs(d) > 180 ? (f < 0.5 ? v : rows[k + 1][c]) : v + d * f; }));
  }
  const range = Array.from({ length: width }, (_, c) => Math.max(...grid.map((g) => g[c])) - Math.min(...grid.map((g) => g[c])));
  const live = range.map((r, c) => c).filter((c) => range[c] > 1e-3);
  if (!live.length) return null;

  // Constant rate, with or without a reset: the period follows from the rate.
  const deltas = grid.slice(1).map((g, i) => g[live[0]] - grid[i][live[0]]);
  const sorted = [...deltas].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const steady = live.length === 1 && Math.abs(median) > 1e-4 && deltas.filter((d) => Math.abs(d - median) < Math.abs(median) * 0.35).length > deltas.length * 0.9;
  if (steady) {
    const wrap = deltas.findIndex((d) => Math.sign(d) === -Math.sign(median) && Math.abs(d) > Math.abs(median) * 4);
    const size = wrap >= 0 ? Math.abs(deltas[wrap]) + Math.abs(median) : null;
    return { kind: 'steady', component: live[0], perSecond: slope(times, rows, live[0]) ?? median * 60, size, live };
  }
  const error = (lag) => {
    let sum = 0;
    for (const c of live) for (let i = 0; i + lag <= n; i++) sum += ((grid[i + lag][c] - grid[i][c]) / range[c]) ** 2;
    return Math.sqrt(sum / (live.length * (n + 1 - lag)));
  };
  const errors = [];
  for (let lag = 6; lag <= n * 0.8; lag++) errors.push([lag, error(lag)]);
  const minima = errors.filter(([, e], i) => i > 0 && i < errors.length - 1 && e <= errors[i - 1][1] && e <= errors[i + 1][1]);
  const floor = Math.min(...minima.map(([, e]) => e));
  const hit = minima.find(([, e]) => e < 0.08 && e < floor * 2 + 0.015);
  if (!hit) return { kind: 'unknown', live };
  const [lag] = hit;
  const at = (l) => errors.find(([x]) => x === l)?.[1] ?? hit[1];
  const [a, b, c] = [at(lag - 1), at(lag), at(lag + 1)];
  const shift = a + c - 2 * b > 1e-9 ? (a - c) / (2 * (a + c - 2 * b)) : 0;
  return { kind: 'periodic', period: (lag + shift) * step, live };
}

function slope(times, rows, c) {
  // Longest stretch without a reset, fitted with a line.
  let best = [0, 0];
  let start = 0;
  const sign = Math.sign(rows[1][c] - rows[0][c]);
  for (let i = 1; i <= rows.length; i++) {
    if (i === rows.length || Math.sign(rows[i][c] - rows[i - 1][c]) === -sign) { if (i - start > best[1] - best[0]) best = [start, i]; start = i; }
  }
  const [a, b] = best;
  if (b - a < 5) return null;
  const xs = times.slice(a, b);
  const ys = rows.slice(a, b).map((r) => r[c]);
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  return xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0) * 1000;
}

const roundTo = (value, grids, limit) => {
  for (const g of grids) { const r = Math.round(value / g) * g; if (r && Math.abs(r - value) <= limit) return r; }
  return Math.round(value);
};

function loopTrack(series, ready) {
  const samples = series.changes.filter((c) => c.phase === 'idle');
  const aligned = samples.length >= 18 && align(series.name, samples.map((c) => c.v));
  if (!aligned) return null;
  const { rows, write } = aligned;
  const times = samples.map((c) => c.t);
  const found = detectLoop(times, rows);
  if (!found) return null;
  const common = { type: 'loop', id: series.id, prop: series.name };
  if (found.kind === 'steady') {
    const c = found.component;
    const rotation = /rotate/.test(write(rows[0])) || Math.abs(found.size - 360) < 8;
    const size = found.size ? (Math.abs(found.size - 360) < 8 ? 360 : found.size) : rotation ? 360 : null;
    if (size) {
      const raw = size / Math.abs(found.perSecond) * 1000;
      const period = roundTo(raw, [1000, 500, 100], raw * 0.012);
      const forward = Math.sign(found.perSecond);
      const low = found.size ? Math.min(...rows.map((r) => r[c])) : 0;
      const base = Math.abs(low) < size * 0.03 ? 0 : low;
      const make = (v) => write(rows[0].map((x, i) => (i === c ? v : x)));
      const ends = forward > 0 ? [base, base + size] : [base + size, base];
      const now = ((rows[0][c] - ends[0]) * forward % size + size) % size;
      const missed = rows.map((r, i) => { const d = ((r[c] - ends[0]) * forward - (now + (times[i] - times[0]) / period * size)) % size; return Math.min(Math.abs(d), size - Math.abs(d)) / size; });
      return { ...common, error: Math.sqrt(missed.reduce((s, d) => s + d * d, 0) / missed.length), frames: [{ offset: 0, value: make(ends[0]) }, { offset: 1, value: make(ends[1]) }], duration: period, easing: 'linear', ease: 'linear', at: times[0] - ready - now / size * period };
    }
  }
  if (found.kind === 'periodic') {
    const c = found.live.reduce((a, b) => (Math.max(...rows.map((r) => r[a])) - Math.min(...rows.map((r) => r[a])) >= Math.max(...rows.map((r) => r[b])) - Math.min(...rows.map((r) => r[b])) ? a : b));
    const values = rows.map((r) => r[c]);
    const min = Math.min(...values);
    const max = Math.max(...values);
    // Each half of a yoyo runs from one extreme to the other.
    const turns = [];
    let side = null;
    for (let i = 0; i < values.length; i++) {
      const now = values[i] < min + (max - min) * 0.02 ? 'min' : values[i] > max - (max - min) * 0.02 ? 'max' : null;
      if (now && now === side) turns.at(-1).push(i); else if (now) { turns.push([i]); side = now; }
    }
    const middle = turns.map((g) => g.reduce((best, i) => (Math.abs(values[i] - (values[g[0]] < (min + max) / 2 ? min : max)) < Math.abs(values[best] - (values[g[0]] < (min + max) / 2 ? min : max)) ? i : best), g[0]));
    if (middle.length >= 3) {
      const halves = [];
      for (let k = turns[0][0] === 0 ? 1 : 0; k + 1 < middle.length; k++) halves.push([middle[k], middle[k + 1]]);
      const half = found.period / 2;
      const whole = halves.filter(([a, b]) => Math.abs(times[b] - times[a] - half) < half * 0.12);
      if (whole.length) {
        const [a, b] = whole[0];
        const from = rows[a];
        const to = rows[b];
        const p = progress(rows.slice(a, b + 1), from, to);
        const f = p && fit(p.map((v, i) => ({ t: times[a + i], p: v })));
        const symmetric = f && /inOut|in-out|linear|^cubic/.test(f.name);
        if (symmetric && Math.abs(f.duration - half) < half * 0.08) {
          const duration = roundTo(half, [100, 50, 10], Math.max(6, half * 0.012));
          const neat = values[a] < values[b] ? [from, to] : [to, from];
          const start = values[a] < values[b] ? times[a] : times[a] - duration;
          // The extreme lies between two frames, so its rounded value is the better estimate.
          const tidy = (row) => row.map((v) => (Math.abs(v - Math.round(v)) < Math.max(0.02, (max - min) * 0.004) ? Math.round(v) : v));
          return { ...common, frames: neat.map((v, offset) => ({ offset, value: write(tidy(v)) })), duration, easing: f.css, ease: f.name, error: f.error, alternate: true, at: start - ready };
        }
      }
    }
    const count = times.findIndex((t) => t - times[0] > found.period);
    const part = rows.slice(0, count > 0 ? count : rows.length);
    const scale = part[0].map((_, i) => Math.max(1e-6, Math.max(...part.map((r) => r[i])) - Math.min(...part.map((r) => r[i]))));
    const keep = new Set([0, part.length - 1]);
    scale.forEach((s, i) => { for (const [k] of simplify(part.map((r, k) => [k, r[i] / s]), 0.01)) keep.add(k); });
    const frames = [...keep].sort((a, b) => a - b).map((k) => ({ offset: Number(Math.min(1, (times[k] - times[0]) / found.period).toFixed(4)), value: write(part[k]) }));
    return { ...common, frames: [...frames.filter((f) => f.offset < 1), { offset: 1, value: frames[0].value }], duration: Math.round(found.period), easing: 'linear', ease: 'sampled', at: times[0] - ready };
  }
  // No repeat was seen, so the loop is longer than the recording. Playing it back and forth avoids a jump.
  const duration = times.at(-1) - times[0];
  const points = simplify(rows.map((r, k) => [k, r[found.live[0]]]), 0.01 * Math.max(1e-3, Math.abs(rows.at(-1)[found.live[0]] - rows[0][found.live[0]])));
  return { ...common, frames: points.map(([k]) => ({ offset: Number(((times[k] - times[0]) / duration).toFixed(4)), value: write(rows[k]) })), duration: Math.round(duration), easing: 'linear', ease: 'sampled', alternate: true, approximate: true, at: times[0] - ready };
}

/** A smoothed scrub keeps moving after the scroll stops. Returns that time in ms, or 0. */
function scrubLag(changes) {
  const tails = split(changes.filter(isDown)).filter((g) => g.run).map((g) => g.changes.at(-1).t - g.changes[0].t).filter((d) => d > 100);
  const steps = new Set(changes.filter(isDown).map((c) => c.step)).size;
  if (tails.length < 3 || tails.length < steps * 0.4) return 0;
  tails.sort((a, b) => a - b);
  return Math.round(tails[tails.length >> 1] / 50) * 50;
}

function scrollTrack(series) {
  const down = series.changes.filter(isDown);
  const before = series.changes.filter((c) => !isDown(c) && c.phase !== 'up' && !passive(c.phase)).at(-1)?.v ?? series.initial;
  const lag = scrubLag(series.changes);
  const byY = new Map();
  for (const c of down) byY.set(c.y, c.v);
  let points = [...byY];
  if (lag) {
    // While smoothing runs, only the value at the end of a step belongs to its scroll position.
    const ends = new Map();
    for (const c of down) ends.set(c.step, [c.y, c.v]);
    points = [...ends.values()];
  }
  points.unshift([Math.max(0, points[0][0] - 10), before]);
  if (points[1][0] === points[0][0]) points.shift();
  const aligned = align(series.name, points.map(([, v]) => v));
  if (!aligned) return null;
  const { rows, write } = aligned;
  const scale = rows[0].map((_, i) => Math.max(1e-6, Math.max(...rows.map((r) => r[i])) - Math.min(...rows.map((r) => r[i]))));
  const keep = new Set([0, rows.length - 1]);
  scale.forEach((s, i) => {
    const byPosition = new Map(points.map(([y], k) => [y, k]));
    for (const [y] of simplify(points.map(([y], k) => [y, rows[k][i] / s]), 0.0015)) keep.add(byPosition.get(y));
  });
  const kept = [...keep].sort((a, b) => a - b);
  return { type: 'scroll', id: series.id, prop: series.name, lag, points: refineCorners(kept.map((k) => [points[k][0], rows[k]])).map(([y, row]) => [Number(y.toFixed(1)), write(row)]) };
}

// Scrubbed motion starts and ends between two recorded positions. Extending the straight part finds the exact corner.
function refineCorners(points) {
  if (points.length < 3) return points;
  const flat = (a, b) => near(a[1], b[1], 1e-4);
  const out = [...points];
  const cross = (hold, a, b) => {
    let c = 0;
    for (let i = 1; i < a[1].length; i++) if (Math.abs(b[1][i] - a[1][i]) > Math.abs(b[1][c] - a[1][c])) c = i;
    const rate = (b[1][c] - a[1][c]) / (b[0] - a[0]);
    return rate ? a[0] + (hold[1][c] - a[1][c]) / rate : null;
  };
  if (!flat(out[0], out[1])) {
    const y = cross(out[0], out[1], out[2]);
    if (y !== null && y > out[0][0] - 12 && y < out[1][0]) out[0] = [Math.max(0, y), out[0][1]];
  }
  const n = out.length;
  if (n >= 3) {
    const y = cross(out[n - 1], out[n - 3], out[n - 2]);
    if (y !== null && y > out[n - 2][0] && y < out[n - 1][0]) out[n - 1] = [y, out[n - 1][1]];
  }
  return out;
}

/** Finds where a list of [time, what] starts to repeat itself: { from, length, every, seen }. */
export function findCycle(list) {
  for (let length = 1; length <= list.length - 2; length++) {
    for (let from = 0; from <= Math.min(list.length - length - 2, list.length / 2); from++) {
      const gaps = [];
      let same = true;
      for (let i = from; i + length < list.length && same; i++) {
        same = list[i][1] === list[i + length][1];
        gaps.push(list[i + length][0] - list[i][0]);
      }
      const every = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      if (same && gaps.every((g) => Math.abs(g - every) < Math.max(80, every * 0.04))) return { from, length, every: roundTo(every, [500, 100, 50], every * 0.004), seen: gaps.length };
    }
  }
  return null;
}

/** Loops that did not repeat within the recording. */
const unfinished = (recording) => {
  const loops = new Set(recording.loops);
  return styleSeries(recording, []).some((s) => loops.has(s.id) && loopTrack(s, 0)?.approximate);
};

const PERCENTS = Array.from({ length: 25 }, (_, i) => i * 0.05);

function analyse(recording, before = null, sampled = false) {
  const votes = { before, now: new Map() };
  const { els, vh } = recording;
  // While wide content makes a phone zoom out, innerHeight grows. Some scripts measure by it, others by the true screen.
  const screen = recording.scroller ? vh : recording.screen ?? vh;
  const ready = recording.ready ?? 0;
  const base = els.map((e) => e?.base ?? {});
  const alive = (id) => Boolean(els[id]);
  const loops = new Set(recording.loops);
  const timers = new Set(recording.timers);
  const triggers = recording.triggers || {};
  const init = new Map();
  const tracks = [];
  const notes = [];
  // What scripts set up at once when the page is ready was never seen in its old state.
  const setup = Math.min(ready + 40, ...recording.events.filter((e) => e[0] >= ready).slice(0, 1).map((e) => e[0]));
  const start = (id) => { if (!init.has(id)) init.set(id, { style: {}, class: {} }); return init.get(id); };

  // ---- triggers -------------------------------------------------------------------------------------------------
  const bisected = (t) => recording.toggles.find((x) => x.t === t)?.at ?? null;
  const usedProbe = new Set();
  function range(id, change) {
    const exact = bisected(change.t);
    if (exact) return [exact - 1, exact];
    const probe = triggers[els[id].path];
    if (probe && !usedProbe.has(`${id}|${change.step}`) && change.y >= probe.lo - 1 && change.y - probe.hi < 90) return [probe.lo, probe.hi];
    return [Math.max(0, change.y - 25), change.y];
  }
  /** Expresses a scroll position as "this point of the element reaches this height of the screen". */
  function threshold(id, [lo, hi], t) {
    const el = els[id];
    const seen = (recording.entries ?? []).filter((e) => alive(e.id) && e.t <= t + 5 && e.t > t - 60 && !els[e.id].place.fixed).sort((a, b) => (b.id === id) - (a.id === id));
    for (const e of seen) {
      for (const edge of e.edges) {
        const offset = Math.round(e.offset * 10) / 10;
        // Where the line was at that moment. The page may have grown since.
        const y = e.top + edge * e.h + offset - e.view * e.vh;
        if (y >= hi - 125 && y <= hi + 3) return { target: e.id, edge: Number(edge.toFixed(4)), view: Number(e.view.toFixed(4)), offset };
      }
    }
    const middle = (lo + hi) / 2;
    if (el.place.fixed) return { y: Math.round(hi) };
    const choices = [];
    const consider = (target, place, edge, view, offset, cost) => {
      for (const tall of new Set([screen, vh])) {
        const y = place.top + edge * place.h + offset - view * tall;
        if (y >= lo - 1.5 && y <= hi + 1.5) choices.push({ target, edge, view, offset, ...(tall !== vh ? { steady: true } : {}), cost: cost + (tall === screen ? 0 : 1) + Math.abs(y - middle) / (hi - lo + 1) });
      }
    };
    for (const v of PERCENTS) consider(id, el.place, 0, v, 0, 0);
    for (const e of [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75, 1]) consider(id, el.place, e, 1, 0, 1);
    for (const px of [50, 100, 120, 150, 200]) consider(id, el.place, 0, 1, px, 1);
    consider(id, el.place, 1, 0, 0, 1);
    el.parents.forEach((p, i) => { if (!p.fixed) for (const v of PERCENTS) consider(p.path, p, 0, v, 0, 2 + i); });
    // A page tends to use one rule for most of its reveals, so a rule that explains several of them is the better guess.
    const rule = (c) => (c.edge === 1 && c.view === 0 ? 'left' : `${c.edge}|${c.view.toFixed(2)}|${c.offset}|${c.steady ?? ''}`);
    for (const key of new Set(choices.map(rule))) votes.now.set(key, (votes.now.get(key) || 0) + 1);
    for (const c of choices) c.cost -= Math.min(5, (votes.before?.get(rule(c)) ?? 1) - 1) * 0.7;
    choices.sort((a, b) => a.cost - b.cost);
    if (choices.length) { const { cost, ...best } = choices[0]; return { ...best, view: Number(best.view.toFixed(4)) }; }
    const view = (el.place.top - middle) / vh;
    return view > -0.2 && view < 1.4 ? { target: id, edge: 0, view: Number(view.toFixed(4)), offset: 0 } : { y: Math.round(middle) };
  }

  // ---- styles: loops, scroll-linked values, frame-by-frame runs, single changes ----------------------------------
  const runs = []; // { id, phase, step, y, shape }
  const singles = []; // { id, name, v, before, change }
  const allSeries = styleSeries(recording, base);
  const hoverSpread = new Map();
  for (const s of allSeries) for (const c of s.changes) if (c.phase === 'hover-in') hoverSpread.set(s.id, (hoverSpread.get(s.id) || new Set()).add(c.step));

  for (const s of allSeries) {
    if (!alive(s.id)) continue;
    if (loops.has(s.id)) {
      const loop = loopTrack(s, ready);
      if (loop) {
        // The loop was measured after loading. Step back whole periods to the moment it began.
        const period = loop.duration * (loop.alternate ? 2 : 1);
        const began = s.changes[0].t - ready;
        while (loop.at > began + 20) loop.at -= period;
        loop.at = Math.round(loop.at);
        tracks.push(loop);
        if (loop.approximate) notes.push(`${els[s.id].label}: the ${s.name} loop is longer than the recording, so its replay is approximate.`);
        continue;
      }
      if (s.changes.filter((c) => c.phase === 'idle').length >= 18) { notes.push(`${els[s.id].label}: a loop on ${s.name} could not be described.`); continue; }
    }
    const changes = s.changes.filter((c) => !passive(c.phase));
    const linked = !timers.has(s.id) && isLinked(changes);
    if (linked) {
      const track = scrollTrack(s);
      if (track) tracks.push(track);
    }
    let previous = { v: s.initial, raw: s.initialRaw };
    const value = new Map();
    for (const c of s.changes) { value.set(c, previous); previous = c; }
    const relevant = changes.filter((c) => !c.own && !(linked && (isDown(c) || c.phase === 'up')) && !(timers.has(s.id) && !isLoad(c)));
    let fromStart = true;
    for (const { run, changes: g } of split(relevant)) {
      const [c] = g;
      const shape = run ? shapeRun({ name: s.name, before: value.get(c).v, changes: g }) : null;
      if (shape) {
        if (fromStart) start(s.id).style[s.name] = shape.jumped && isLoad(c) ? shape.from : value.get(c).v;
        fromStart = false;
        runs.push({ id: s.id, phase: c.phase, step: c.step, y: c.y, t: c.t, shape });
      } else if (isLoad(c) && fromStart && g[0].t <= ready + 40) {
        // Set by a script before the page was visible: part of the starting state.
        start(s.id).style[s.name] = g.at(-1).raw;
      } else {
        for (const change of run ? [g.at(-1)] : g) {
          if (fromStart) start(s.id).style[s.name] = value.get(g[0]).raw;
          fromStart = false;
          singles.push({ id: s.id, name: s.name, v: change.raw, before: value.get(change).raw, change });
        }
      }
    }
    // A starting state is only worth storing when something later changes it.
    if (fromStart && init.has(s.id) && !waapiTouches(s.id, s.name)) delete init.get(s.id).style[s.name];
  }
  function waapiTouches(id, name) { return recording.waapi.some((w) => w.id === id && w.keyframes.some((f) => Object.keys(f).some((k) => kebab(k) === name))); }

  // ---- movements: fitted runs and logged WAAPI animations --------------------------------------------------------
  const moves = [];
  const grouped = new Map();
  for (const r of runs) {
    const key = `${r.id}|${r.phase}|${r.step}`;
    if (!grouped.has(key)) grouped.set(key, []);
    const bucket = grouped.get(key).find((b) => Math.abs(b[0].t - r.t) <= 40);
    if (bucket) bucket.push(r); else grouped.get(key).push([r]);
  }
  for (const buckets of grouped.values()) {
    for (const bucket of buckets) {
      const { id, phase, step, y } = bucket[0];
      for (const m of fitRuns(bucket.map((r) => r.shape), isLoad(bucket[0]), sampled)) moves.push({ id, phase, step, y, t: Math.min(...bucket.map((r) => r.t)), ...m });
    }
  }
  const logged = new Map();
  for (const w of recording.waapi) {
    if (!alive(w.id) || passive(w.phase) || w.keyframes.length === 0 || (timers.has(w.id) && !isLoad(w))) continue;
    if (w.cancelled !== null && w.cancelled - w.t < 20) continue;
    const { duration, iterations } = w.timing;
    if (!Number(duration)) continue;
    const key = [w.id, w.phase, w.step, Math.round(w.t), JSON.stringify(w.timing), JSON.stringify(w.keyframes.map((f) => [f.offset, f.easing]))].join('|');
    const frames = w.keyframes.map((f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k === 'offset' || k === 'easing' ? k : kebab(k), v])));
    if (logged.has(key)) { logged.get(key).keyframes.forEach((f, i) => Object.assign(f, frames[i])); continue; }
    logged.set(key, { ...w, keyframes: frames, iterations });
  }
  for (const w of logged.values()) {
    const names = [...new Set(w.keyframes.flatMap((f) => Object.keys(f)))].filter((k) => k !== 'offset' && k !== 'easing');
    const inline = parseDeclarations(w.style);
    const props = Object.fromEntries(names.map((n) => [n, [w.keyframes.find((f) => n in f)?.[n] ?? inline.get(n) ?? base[w.id][n], w.keyframes.findLast((f) => n in f)[n]]]));
    const simple = w.keyframes.length === 2 && w.keyframes[0].easing === 'linear';
    const timing = w.timing;
    if (timing.iterations === 'Infinity') {
      tracks.push({ type: 'loop', id: w.id, prop: names.join(', '), waapi: true, keyframes: w.keyframes, duration: timing.duration, easing: timing.easing, ease: timing.easing, alternate: /alternate/.test(timing.direction), at: (w.begin ?? w.t) + timing.delay - ready });
      continue;
    }
    if (isLoad(w)) for (const n of names) start(w.id).style[n] ??= props[n][0];
    else for (const n of names) if (!(n in start(w.id).style)) start(w.id).style[n] = inline.get(n) ?? base[w.id][n];
    moves.push({
      id: w.id, phase: w.phase, step: w.step, y: w.y, t: w.t, start: (w.begin ?? w.t) + timing.delay, duration: timing.duration, easing: timing.easing, exact: true,
      ease: timing.easing.startsWith('linear(') ? 'linear() from page' : timing.easing, error: 0, props, keyframes: simple ? undefined : w.keyframes,
      iterations: timing.iterations, direction: timing.direction, jumped: false,
    });
  }
  moves.sort((a, b) => a.start - b.start);

  // ---- from movements to tracks ----------------------------------------------------------------------------------
  const spec = ({ props, keyframes, duration, easing, ease, error, exact, iterations, direction, whole }) => ({
    props, keyframes, duration, easing, ease, error, exact, ...(iterations > 1 ? { iterations, direction } : {}), ...(whole ? { whole } : {}),
  });
  const label = (m) => Object.keys(m.props).sort().join();
  const load = moves.filter(isLoad);
  const down = moves.filter(isDown);
  const up = moves.filter((m) => m.phase === 'up');
  const undoes = (a, b) => label(a) === label(b) && Object.keys(a.props).every((n) => { const x = align(n, [a.props[n][0], b.props[n][1]]); return x ? near(x.rows[0], x.rows[1], 0.02) : a.props[n][0] === b.props[n][1]; });

  const views = [];
  const taken = new Set();
  for (const m of down) {
    if (taken.has(m)) continue;
    taken.add(m);
    const track = { type: 'tween', id: m.id, ...spec(m), m };
    const leave = down.find((n) => !taken.has(n) && n.id === m.id && n.step > m.step && undoes(m, n));
    if (leave) { taken.add(leave); track.leave = leave; }
    const back = leave ?? up.find((n) => n.id === m.id && undoes(m, n));
    if (back) track.back = spec(back);
    views.push(track);
  }
  // Movements in the same stop of the scroll share a clock. Late starters were waiting for a delay, not a trigger.
  const stops = new Map();
  for (const v of views) {
    const key = `${v.m.step}|${v.m.y}`;
    if (stops.has(key)) stops.get(key).push(v); else stops.set(key, [v]);
  }
  for (const list of stops.values()) {
    const [leader] = list;
    const at = threshold(leader.id, range(leader.id, leader.m), leader.m.start);
    for (const v of list) {
      const wait = v.m.start - leader.m.start;
      const own = wait > 40 ? null : v === leader ? at : threshold(v.id, range(v.id, v.m), v.m.start);
      v.delay = wait > 40 ? Math.round(wait) : 0;
      v.trigger = { on: 'view', enter: own ?? at };
      if (v.leave) v.trigger.leave = threshold(v.id, range(v.id, v.leave));
      if (!v.back) v.trigger.once = true;
      usedProbe.add(`${v.id}|${v.m.step + 1}`);
    }
  }
  const tweens = [
    ...load.map((m) => ({ type: 'tween', id: m.id, ...spec(m), m, delay: Math.max(0, Math.round(m.start - ready)), trigger: { on: 'load' } })),
    ...views,
  ];

  // ---- hover -----------------------------------------------------------------------------------------------------
  const wait = (m, t) => { const d = Math.round((t - (recording.inputs?.[`${m.phase}|${m.step}`] ?? t)) / 10) * 10; return d > 30 ? d : 0; };
  const wild = (id) => (hoverSpread.get(id)?.size ?? 0) > 5;
  for (const m of moves.filter((x) => x.phase === 'hover-in')) {
    if (wild(m.id)) continue;
    const target = recording.hovers[m.step];
    if (!alive(target)) continue;
    const out = moves.find((x) => x.phase === 'hover-out' && x.step === m.step && x.id === m.id && label(x) === label(m));
    tweens.push({ type: 'tween', id: m.id, ...spec(m), m, delay: wait(m, m.start), trigger: { on: 'hover', target }, back: out && { ...spec(out), delay: wait(out, out.start) } });
  }

  // ---- stagger ---------------------------------------------------------------------------------------------------
  const same = (a, b) => !timers.has(a.id) && a.trigger.on === b.trigger.on && a.trigger.on !== 'hover' && a.id !== b.id && !a.back === !b.back && !a.keyframes && !b.keyframes && a.ease === b.ease && Math.abs(a.duration - b.duration) <= 25 && a.m.step === b.m.step && a.m.y === b.m.y && JSON.stringify(a.props) === JSON.stringify(b.props);
  const done = new Set();
  for (const t of tweens) {
    if (done.has(t)) continue;
    const family = [t, ...tweens.filter((o) => o !== t && !done.has(o) && same(t, o))].sort((a, b) => a.m.start - b.m.start);
    const gaps = family.slice(1).map((o, i) => o.m.start - family[i].m.start);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const { id, m, leave, ...rest } = t;
    if (family.length >= 2 && mean >= 15 && gaps.every((g) => Math.abs(g - mean) <= 20)) {
      family.forEach((o) => done.add(o));
      const [head] = family;
      tracks.push({ ...rest, delay: head.delay, trigger: head.trigger, ids: family.map((o) => o.id), stagger: roundTo(mean, [10, 5], 3) });
    } else {
      done.add(t);
      tracks.push({ ...rest, ids: [id] });
    }
  }

  // ---- single changes --------------------------------------------------------------------------------------------
  const sets = new Map();
  const leads = new Map();
  const collect = (id, change, put) => {
    const key = `${id}|${change.t}|${change.phase}`;
    if (!sets.has(key)) sets.set(key, { id, change, style: {}, class: {}, was: { style: {}, class: {} } });
    put(sets.get(key));
  };
  for (const { id, name, v, before, change } of singles) collect(id, change, (s) => { s.style[name] = v; s.was.style[name] = before; });
  for (const { id, name, was, changes } of classSeries(recording)) {
    if (!alive(id)) continue;
    let state = was;
    let stored = false;
    for (const c of changes) {
      if (passive(c.phase) || (timers.has(id) && !isLoad(c))) continue;
      if (isLoad(c) && (c.t < ready || c.t <= setup) && !stored) { state = c.on; continue; }
      if (!stored) { start(id).class[name] = state; stored = true; }
      collect(id, c, (s) => { s.class[name] = c.on; s.was.class[name] = !c.on; });
    }
  }
  const list = [...sets.values()].sort((a, b) => a.change.t - b.change.t);
  const steps = new Map();
  const pairUp = (s) => list.find((o) => o.id === s.id && (o.change.phase === 'up' || (isDown(o.change) && o.change.t > s.change.t)) && Object.entries(s.was.class).every(([k, v]) => o.class[k] === v) && Object.entries(s.was.style).every(([k, v]) => o.style[k] === v));
  const used = new Set();
  const causes = []; // what a scroll position switched, because CSS transitions follow from it
  for (const s of list) {
    if (used.has(s)) continue;
    const { id, change } = s;
    const what = { style: s.style, class: s.class };
    if (isLoad(change)) tracks.push({ type: 'set', ids: [id], ...what, delay: Math.max(0, Math.round(change.t - ready)), trigger: { on: 'load' } });
    else if (change.phase === 'hover-in') {
      const target = recording.hovers[change.step];
      const out = list.find((o) => o.id === id && o.change.phase === 'hover-out' && o.change.step === change.step);
      if (alive(target) && !wild(id)) tracks.push({ type: 'set', ids: [id], ...what, delay: wait(change, change.t), trigger: { on: 'hover', target }, back: out && { style: out.style, class: out.class } });
    } else if (isDown(change)) {
      const undo = pairUp(s);
      const lead = leads.get(`${id}|${change.phase}|${change.step}`);
      if (lead && !undo) {
        // The element changed just before. This is the end of the same effect, such as cleaning up.
        tracks.push({ type: 'set', ids: [id], ...what, delay: Math.round(change.t - lead.from), trigger: lead.trigger });
        continue;
      }
      const enter = threshold(id, range(id, change), change.t);
      const byView = enter.view > 0.05 && Object.keys(s.class).length > 0;
      if (undo && !byView) {
        if (!steps.has(id)) steps.set(id, []);
        const y = Math.round(bisected(change.t) ?? range(id, change)[1]);
        steps.get(id).push([y, what, s.was]);
        causes.push({ id, t: change.t, trigger: { on: 'view', enter: { y } } });
      } else {
        const trigger = { on: 'view', enter, once: !undo };
        if (undo && isDown(undo.change)) { trigger.leave = threshold(id, range(id, undo.change)); used.add(undo); }
        causes.push({ id, t: change.t, trigger });
        if (trigger.once) leads.set(`${id}|${change.phase}|${change.step}`, { from: change.t, trigger });
        tracks.push({ type: 'set', ids: [id], ...what, delay: 0, trigger, back: undo && { style: s.was.style, class: s.was.class } });
      }
    }
  }
  for (const [id, points] of steps) {
    points.sort((a, b) => a[0] - b[0]);
    // Every point carries the full state, so the runtime can jump to any scroll position.
    const zero = { style: {}, class: {} };
    for (const [, , was] of points) { for (const k of ['style', 'class']) for (const [n, v] of Object.entries(was[k])) if (!(n in zero[k])) zero[k][n] = v; }
    const full = [[0, zero]];
    for (const [y, change] of points) full.push([y, { style: { ...full.at(-1)[1].style, ...change.style }, class: { ...full.at(-1)[1].class, ...change.class } }]);
    tracks.push({ type: 'steps', id, points: full });
  }

  // ---- CSS transitions and keyframes ---------------------------------------------------------------------------------
  const native = [];
  const events = new Map(); // one entry for all properties that share an element, a moment and a clock
  for (const n of recording.native) {
    if (!alive(n.id) || !n.frames?.length || passive(n.phase)) continue;
    const key = [n.id, n.phase, n.step, n.type, n.duration, n.delay, n.easing, Math.round(n.t), n.type === 'animation' ? n.name : ''].join('|');
    const frames = n.frames.map((f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k === 'offset' || k === 'easing' ? k : kebab(k), v])));
    if (events.has(key)) events.get(key).keyframes.forEach((f, i) => Object.assign(f, frames[i])); else events.set(key, { ...n, keyframes: frames });
  }
  const natives = [...events.values()];
  const nameOf = (n) => [n.id, n.type, ...Object.keys(n.keyframes[0]).sort()].join('|');
  const facts = (n) => ({ keyframes: n.keyframes, duration: n.duration, delay: n.delay, easing: n.easing });
  const above = (a, b) => a === b || els[b].path.startsWith(`${els[a].path} > `) || els[b].path.startsWith(`${els[a].path} >>> `);
  const shown = (n) => timers.has(n.id) || [...timers].some((t) => alive(t) && above(t, n.id));
  for (const n of natives) {
    if (n.phase === 'up' || n.phase === 'hover-out' || native.some((o) => nameOf(o) === nameOf(n) && o.phase === n.phase && (n.phase !== 'hover-in' || o.trigger.target === recording.hovers[n.step]))) continue;
    const track = { phase: n.phase, id: n.id, type: n.type, name: n.name, iterations: n.iterations, direction: n.direction, ...facts(n) };
    const twin = (test) => natives.find((o) => o !== n && nameOf(o) === nameOf(n) && test(o));
    if (shown(n) && n.iterations !== 'Infinity') native.push({ ...track, trigger: { on: 'timer' } });
    else if (n.phase === 'hover-in') {
      const target = recording.hovers[n.step];
      if (!alive(target) || new Set(natives.filter((o) => o.id === n.id && o.phase === n.phase).map((o) => o.step)).size > 5) continue;
      const out = twin((o) => o.phase === 'hover-out' && o.step === n.step);
      native.push({ ...track, trigger: { on: 'hover', target }, back: out && facts(out) });
    } else if (isLoad(n)) {
      // The event of an animation comes after its delay, the event of a transition before it.
      const at = Math.max(0, Math.round(n.t - (n.type === 'animation' ? n.delay : 0) - ready));
      native.push({ ...track, at, trigger: { on: twin((o) => isLoad(o) && o.t > n.t) && n.iterations !== 'Infinity' ? 'timer' : 'load' } });
    } else {
      const near_ = causes.filter((c) => Math.abs(n.t - c.t) <= 50);
      const cause = near_.find((c) => c.id === n.id) ?? near_.find((c) => above(c.id, n.id)) ?? near_[0];
      const out = twin((o) => o.t > n.t && (o.phase === 'up' || o.phase === 'down'));
      const trigger = { ...(cause?.trigger ?? { on: 'view', enter: threshold(n.id, range(n.id, n), n.t) }) };
      if (trigger.once === undefined) trigger.once = !out;
      native.push({ ...track, trigger, back: trigger.once ? undefined : out && facts(out) });
    }
  }

  // ---- text and other content --------------------------------------------------------------------------------------
  const boxes = [];
  for (const s of styleSeries(recording, base, recording.content)) {
    if (!alive(s.id)) continue;
    const early = s.changes.filter(isLoad);
    const put = (list, before, origin, trigger, back) => {
      if (s.name === '@html') boxes.push(els[s.id].path + ' > ');
      if (trigger.on !== 'hover') start(s.id).style[s.name] ??= before;
      tracks.push({ type: 'content', ids: [s.id], prop: s.name, frames: list.map((c) => [Math.max(0, Math.round(c.t - origin)), c.v]), delay: 0, trigger, back });
    };
    // One late change is data arriving. Replaying it would only show "loading" for no reason.
    if (early.length >= 3 || early.filter((c) => c.phase === 'idle').length >= 2) put(early, s.initial, ready, { on: 'load' });
    if (timers.has(s.id)) continue;
    const groups = new Map();
    for (const c of s.changes) if (isDown(c) || c.phase.startsWith('hover')) groups.set(`${c.phase}|${c.step}`, [...(groups.get(`${c.phase}|${c.step}`) ?? []), c]);
    for (const list of groups.values()) {
      const [c] = list;
      const previous = s.changes[s.changes.indexOf(c) - 1]?.v ?? s.initial;
      if (isDown(c)) put(list, previous, c.t, { on: 'view', enter: threshold(s.id, range(s.id, c), c.t), once: true });
      else if (c.phase === 'hover-in' && alive(recording.hovers[c.step])) put(list, previous, c.t, { on: 'hover', target: recording.hovers[c.step] }, { style: { [s.name]: previous } });
    }
  }
  // Markup that is replaced as a whole takes everything inside it along.
  const inside = (id) => boxes.some((b) => els[id].path.startsWith(b));
  for (const t of [...tracks]) {
    if (t.id !== undefined) { if (inside(t.id)) tracks.splice(tracks.indexOf(t), 1); continue; }
    t.ids = t.ids.filter((id) => !inside(id));
    if (!t.ids.length) tracks.splice(tracks.indexOf(t), 1);
  }
  for (const id of [...init.keys()]) if (alive(id) && inside(id)) init.delete(id);

  // ---- slideshows and other timers ---------------------------------------------------------------------------------
  const open = [];
  const own = tracks.filter((t) => t.trigger?.on === 'load' && timers.has(t.ids[0]));
  const rows = own.filter((t) => t.type === 'content').map((t) => ({ t, items: t.frames }));
  for (const id of new Set(own.map((t) => t.ids[0]))) {
    const list = own.filter((t) => t.ids[0] === id && t.type !== 'content').sort((a, b) => a.delay - b.delay);
    if (list.length) rows.push({ list, items: list.map((t) => [t.delay, JSON.stringify([t.style, t.class, t.props])]) });
  }
  for (const r of rows) r.cycle = findCycle(r.items);
  // Parts of one show share its round. The part that repeated most often tells how long it is.
  const show = rows.map((r) => r.cycle).filter(Boolean).sort((a, b) => b.seen - a.seen)[0];
  for (const r of rows) {
    const { cycle, items } = r;
    if (!show || cycle === show || cycle?.seen >= cycle?.length * 2) continue;
    const round = items.filter(([at]) => at < items[0][0] + show.every * 0.97);
    const again = items.slice(round.length).every(([at, what], i) => what === round[i % round.length][1] && Math.abs(at - round[i % round.length][0] - show.every * (1 + Math.floor(i / round.length))) < show.every * 0.05);
    if (round.length > 1 && again) { r.cycle = { from: 0, length: round.length, every: show.every }; continue; }
    const times = cycle ? Math.max(1, Math.round(show.every / cycle.every)) : 0;
    if (times && Math.abs(cycle.every * times - show.every) < show.every * 0.03) { cycle.every = show.every / times; continue; }
  }
  for (const { t, list, items, cycle } of rows) {
    if (!cycle) { for (const o of list ?? [t]) open.push({ t: o, first: o.frames?.[0][0] ?? o.delay, last: o.frames?.at(-1)[0] ?? o.delay + (o.duration ?? 0) }); continue; }
    const { from, length, every } = cycle;
    if (list) list.forEach((o, i) => { if (i >= from + length) tracks.splice(tracks.indexOf(o), 1); else if (i >= from) o.every = every; });
    else {
      if (from) tracks.push({ ...t, frames: items.slice(0, from) });
      Object.assign(t, { frames: items.slice(from, from + length), every });
    }
  }
  const beats = [...new Set(open.flatMap(({ t, first }) => (t.frames ? t.frames.map(([at]) => at) : [first])))].sort((a, b) => a - b);
  const pauses = beats.slice(1).map((b, i) => b - beats[i]).filter((g) => g > 100).sort((a, b) => a - b);
  const pause = pauses[pauses.length >> 1];
  const last = Math.max(...open.map((o) => o.last));
  if (pause && recording.end - ready - last < pause * 1.5) {
    // The round was not seen in full. It starts over from the first state after the last one seen.
    const every = Math.round(last - beats[0] + 2 * pause);
    for (const { t } of open) Object.assign(t, { every, approximate: true });
    for (const id of new Set(open.map((o) => o.t.ids[0]))) {
      const { style, class: classes } = start(id);
      tracks.push({ type: 'set', ids: [id], style: { ...style }, class: { ...classes }, delay: Math.round(last + pause), every, approximate: true, trigger: { on: 'load' } });
      notes.push(`${els[id].label}: changes on a timer and did not repeat within the recording, so its replay is approximate.`);
    }
  }

  if (!before && votes.now.size) return analyse(recording, votes.now, sampled);
  return {
    init: [...init].filter(([id, s]) => alive(id) && (Object.keys(s.style).length || Object.keys(s.class).length)).map(([id, s]) => ({ id, ...s })),
    tracks, notes: [...new Set(notes)], native: summariseNative(recording), els, scroller: recording.scroller, max: recording.max, events: native,
    pressed: moves.filter((m) => m.phase === 'click').map((m) => ({ step: m.step, el: els[m.id].path, delay: wait(m, m.start), ...spec(m) })),
  };
}

/** CSS transitions and keyframes run by themselves in the copy. They are listed so the report is complete. */
function summariseNative({ native, els }) {
  const seen = new Map();
  for (const n of native) {
    if (!els[n.id] || passive(n.phase)) continue;
    const key = [els[n.id].label, n.type, n.duration, n.easing, n.delay].join('|');
    if (seen.has(key)) { const s = seen.get(key); s.names.add(n.name); s.elements.add(n.id); } else seen.set(key, { label: els[n.id].label, type: n.type, names: new Set([n.name]), elements: new Set([n.id]), duration: n.duration, delay: n.delay, easing: n.easing, phase: n.phase, iterations: n.iterations });
  }
  return [...seen.values()].map((s) => ({ ...s, names: [...s.names], elements: s.elements.size }));
}

/** Elements that change by themselves. */
const busy = ({ loops, timers, els }) => [...loops, ...timers].map((id) => els[id]?.path).filter(Boolean);

/** Adds `motion` to every view that was recorded, and to the frames in it. */
function analyseViews(views) {
  for (const view of Object.values(views)) {
    for (const frame of view.snapshot.frames) if (frame?.recording) frame.motion = analyse(frame.recording);
    if (!view.recording) continue;
    const { clicks } = view.recording;
    view.motion = analyse(view.recording);
    view.motion.clicks = clicks ? analyseClicks(clicks.presses, analyse(clicks.recording).pressed) : [];
  }
  // Hover is recorded on the desktop. A tablet can have a mouse too, so it gets the same effects.
  const [from, to] = [views.desktop.motion, views.tablet.motion];
  if (!from || !to) return;
  const same = (id) => {
    const at = to.els.findIndex((e) => e?.path === from.els[id].path);
    return at < 0 ? to.els.push(from.els[id]) - 1 : at;
  };
  const hover = (t) => ({ on: 'hover', target: same(t.trigger.target) });
  for (const t of from.tracks) if (t.trigger?.on === 'hover') to.tracks.push({ ...t, ids: t.ids.map(same), trigger: hover(t) });
  for (const n of from.events) if (n.trigger.on === 'hover') to.events.push({ ...n, id: same(n.id), trigger: hover(n) });
}

export const motion = { analyse, properties, toggles, probes, unfinished, busy, analyseViews };
