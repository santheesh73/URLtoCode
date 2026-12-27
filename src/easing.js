// Recovers duration and easing from sampled progress.
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function bezier(x1, y1, x2, y2) {
  const axis = (a, b, s) => ((1 - 3 * b + 3 * a) * s + (3 * b - 6 * a)) * s * s + 3 * a * s;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (axis(x1, x2, mid) < x) lo = mid; else hi = mid;
    }
    return axis(y1, y2, (lo + hi) / 2);
  };
}

const fromIn = (easeIn) => ({
  in: easeIn, out: (p) => 1 - easeIn(1 - p), inOut: (p) => (p < 0.5 ? easeIn(p * 2) / 2 : 1 - easeIn((1 - p) * 2) / 2),
});
const fromOut = (easeOut) => fromIn((p) => 1 - easeOut(1 - p));
const elasticOut = (period) => (p) => (p === 1 ? 1 : 2 ** (-10 * p) * Math.sin((p - period / 4) * (2 * Math.PI / period)) + 1);
const backOut = (q) => { if (!q) return 0; const p = q - 1; return p * p * (2.70158 * p + 1.70158) + 1; };
const bounceOut = (p) => {
  const n = 7.5625;
  const c = 2.75;
  if (p < 1 / c) return n * p * p;
  if (p < 2 / c) return n * (p - 1.5 / c) ** 2 + 0.75;
  if (p < 2.5 / c) return n * (p - 2.25 / c) ** 2 + 0.9375;
  return n * (p - 2.625 / c) ** 2 + 0.984375;
};
const families = {
  power1: fromIn((p) => p ** 2), power2: fromIn((p) => p ** 3), power3: fromIn((p) => p ** 4), power4: fromIn((p) => p ** 5),
  sine: fromIn((p) => (p === 1 ? 1 : 1 - Math.cos(p * Math.PI / 2))),
  expo: fromIn((p) => 2 ** (10 * (p - 1)) * p + p ** 6 * (1 - p)),
  circ: fromIn((p) => 1 - Math.sqrt(1 - p * p)),
  back: fromOut(backOut),
  elastic: { ...fromOut(elasticOut(0.3)), inOut: fromOut(elasticOut(0.45)).inOut },
  bounce: fromOut(bounceOut),
};

const third = 1 / 3;
const EXACT = {
  'power1.in': [third, 0, 2 * third, third], 'power1.out': [third, 2 * third, 2 * third, 1],
  'power2.in': [third, 0, 2 * third, 0], 'power2.out': [third, 1, 2 * third, 1],
};
const round = (n, d = 3) => Number(n.toFixed(d));
const cubic = (b) => `cubic-bezier(${b.map((n) => round(n, 4)).join(', ')})`;

function simplify(points, tolerance) {
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const f = (points[i][0] - points[a][0]) / (points[b][0] - points[a][0]);
      const d = Math.abs(points[i][1] - (points[a][1] + (points[b][1] - points[a][1]) * f));
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tolerance) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return [...keep].sort((x, y) => x - y).map((i) => points[i]);
}

/** Writes any curve as CSS linear(), with as few stops as the tolerance allows. */
export function toLinear(fn, tolerance = 0.0015) {
  const points = Array.from({ length: 401 }, (_, i) => [i / 400, fn(i / 400)]);
  const stops = simplify(points, tolerance).map(([x, y], i, all) => (i === 0 || i === all.length - 1 ? `${round(y, 4)}` : `${round(y, 4)} ${round(x * 100, 2)}%`));
  return `linear(${stops.join(', ')})`;
}

/** Any CSS easing as a function, or null when it is not known. */
export function easingFunction(css) {
  const [, name, inner] = /^([a-z-]+)(?:\((.*)\))?$/.exec(css?.trim() ?? '') ?? [];
  if (name === 'cubic-bezier') return bezier(...inner.split(',').map(Number));
  if (name === 'linear' && inner) { const stops = linearStops(css); return (x) => between(stops, x); }
  if (name === 'steps' || /^step-/.test(name)) {
    const [n, edge = 'end'] = name === 'steps' ? inner.split(',').map((v) => v.trim()) : ['1', name.slice(5)];
    if (/^(end|jump-end)$/.test(edge)) return (x) => (x >= 1 ? 1 : Math.floor(x * n) / n);
    if (/^(start|jump-start)$/.test(edge)) return (x) => Math.min(1, (Math.floor(x * n) + 1) / n);
    return null;
  }
  return easings[css]?.fn ?? null;
}
const between = (stops, x) => {
  const k = Math.max(1, stops.findIndex(([at]) => at >= x));
  const [a, b] = [stops[k - 1], stops[k] ?? stops.at(-1)];
  return a[1] + (b[1] - a[1]) * ((x - a[0]) / (b[0] - a[0] || 1));
};
/** The stops of a CSS linear() as [x, y]. */
export function linearStops(css) {
  const parsed = /^linear\((.*)\)$/.exec(css)[1].split(',').map((s) => s.trim().split(/\s+/));
  const at = parsed.map((p) => { const pct = p.find((v) => v.endsWith('%')); return pct ? parseFloat(pct) / 100 : null; });
  at[0] ??= 0;
  at[at.length - 1] ??= 1;
  for (let i = 1; i < at.length; i++) {
    if (at[i] !== null) continue;
    const next = at.findIndex((v, k) => k > i && v !== null);
    at[i] = at[i - 1] + (at[next] - at[i - 1]) / (next - i + 1);
  }
  return parsed.map((p, i) => [at[i], Number(p.find((v) => !v.endsWith('%')))]);
}

const LIBRARY = [
  { name: 'linear', css: 'linear', fn: (x) => x },
  ...[['ease', 0.25, 0.1, 0.25, 1], ['ease-in', 0.42, 0, 1, 1], ['ease-out', 0, 0, 0.58, 1], ['ease-in-out', 0.42, 0, 0.58, 1]].map(([name, ...b]) => ({ name, css: name, fn: bezier(...b) })),
  ...Object.entries(families).flatMap(([family, forms]) => Object.entries(forms).map(([form, fn]) => {
    const name = `${family}.${form}`;
    return { name, css: EXACT[name] ? cubic(EXACT[name]) : toLinear(fn), fn };
  })),
  ...[[0.4, 0, 0.2, 1], [0.16, 1, 0.3, 1], [0.22, 1, 0.36, 1], [0.25, 1, 0.5, 1], [0.65, 0, 0.35, 1], [0.76, 0, 0.24, 1], [0.87, 0, 0.13, 1],
    [0.34, 1.56, 0.64, 1], [0.25, 0.46, 0.45, 0.94], [0.19, 1, 0.22, 1], [0.77, 0, 0.175, 1], [0.2, 0.8, 0.2, 1]].map((b) => ({ name: cubic(b), css: cubic(b), fn: bezier(...b) })),
].map((e) => ({ ...e, table: Float64Array.from({ length: 1025 }, (_, i) => e.fn(i / 1024)) }));

export const easings = Object.fromEntries(LIBRARY.map(({ name, css, fn }) => [name, { css, fn }]));

const lookup = (table, x) => {
  if (x <= 0) return table[0];
  if (x >= 1) return table[1024];
  const i = x * 1024;
  const k = Math.floor(i);
  return table[k] + (table[k + 1] - table[k]) * (i - k);
};

const rmse = (samples, start, duration, at) => {
  let sum = 0;
  let weights = 0;
  for (const { t, p, w = 1 } of samples) {
    const e = p - at((t - start) / duration);
    sum += w * e * e;
    weights += w;
  }
  return Math.sqrt(sum / weights);
};

/** Shrinking grid search over start and end. `fixed` keeps the duration at a given value. */
function search(samples, at, box, fixed) {
  let { s0, s1, e0, e1 } = box;
  let best = { error: Infinity };
  const steps = 8;
  for (let round_ = 0; round_ < 7; round_++) {
    for (let i = 0; i <= steps; i++) {
      const start = s0 + (s1 - s0) * i / steps;
      for (let j = 0; j <= (fixed ? 0 : steps); j++) {
        const duration = fixed || e0 + (e1 - e0) * j / steps - start;
        if (duration < 10) continue;
        const error = rmse(samples, start, duration, at);
        if (error < best.error) best = { error, start, duration };
      }
    }
    const ds = (s1 - s0) / steps * 1.3;
    const de = (e1 - e0) / steps * 1.3;
    const end = best.start + best.duration;
    s0 = Math.max(box.s0, best.start - ds); s1 = Math.min(box.s1, best.start + ds);
    e0 = Math.max(box.e0, end - de); e1 = Math.min(box.e1, end + de);
  }
  return best;
}

function minimise(fn, x0, size) {
  let simplex = [x0, ...x0.map((_, i) => x0.map((v, k) => (k === i ? v + size[i] : v)))].map((x) => ({ x, f: fn(x) }));
  for (let n = 0; n < 500; n++) {
    simplex.sort((a, b) => a.f - b.f);
    const worst = simplex.at(-1);
    const centre = x0.map((_, i) => simplex.slice(0, -1).reduce((s, v) => s + v.x[i], 0) / x0.length);
    const move = (k) => { const x = centre.map((c, i) => c + k * (worst.x[i] - c)); return { x, f: fn(x) }; };
    let next = move(-1);
    if (next.f < simplex[0].f) { const far = move(-2); if (far.f < next.f) next = far; } else if (next.f >= simplex.at(-2).f) next = move(0.5);
    if (next.f < worst.f) simplex[simplex.length - 1] = next;
    else simplex = simplex.map((v, i) => { if (!i) return v; const x = v.x.map((c, k) => (c + simplex[0].x[k]) / 2); return { x, f: fn(x) }; });
  }
  return simplex.sort((a, b) => a.f - b.f)[0];
}

const roundness = (d) => (d % 100 === 0 ? 3 : d % 50 === 0 ? 2 : d % 25 === 0 ? 1 : 0);
export const FIT_LIMIT = 0.012;

/**
 * samples: [{ t, p, w }] with p running from 0 to 1. Returns { start, duration, name, css, error },
 * or null when no curve describes the samples well enough.
 */
export function fit(samples) {
  const moving = samples.filter(({ p }) => p > 0.0005);
  if (samples.length < 4 || !moving.length) return null;
  const firstMove = moving[0].t;
  const lastRest = samples.findLast(({ p, t }) => t < firstMove && Math.abs(p) <= 0.0005)?.t ?? firstMove - 20;
  const settled = samples.findLastIndex(({ p }) => Math.abs(p - 1) > 0.0005);
  const lastMove = samples[Math.min(settled + 1, samples.length - 1)].t;
  const span = Math.max(lastMove - firstMove, 30);
  // Slow starts and ends are too small to see, so the true range can be wider than the visible one.
  const box = { s0: Math.min(lastRest, firstMove - span * 0.35) - 5, s1: firstMove + 5, e0: lastMove - 25, e1: lastMove + span * 0.45 + 10 };

  const candidates = [];
  for (const ease of LIBRARY) {
    const at = (x) => lookup(ease.table, x);
    const free = search(samples, at, box);
    if (free.error > 0.05) continue;
    candidates.push({ ...free, ease, round: 0 });
    for (const grid of [100, 50, 25]) {
      const duration = Math.max(grid, Math.round(free.duration / grid) * grid);
      if (Math.abs(duration - free.duration) > Math.max(12, free.duration * 0.03)) continue;
      const near = { ...box, s0: free.start - 15, s1: free.start + 15 };
      candidates.push({ ...search(samples, at, near, duration), ease, round: roundness(duration) });
    }
  }
  candidates.sort((a, b) => a.error - b.error);
  const best = candidates[0];
  if (best && best.error <= FIT_LIMIT) {
    const close = candidates.filter((c) => c.error <= best.error * 1.35 + 0.0006);
    close.sort((a, b) => b.round - a.round || a.error - b.error);
    const pick = close[0];
    return { start: pick.start, duration: Math.round(pick.duration), name: pick.ease.name, css: pick.ease.css, error: pick.error };
  }

  const seed = best ?? { start: firstMove - 8, duration: span + 16 };
  const cost = ([x1, y1, x2, y2, start, duration]) => {
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1 || Math.abs(y1) > 3 || Math.abs(y2) > 3 || duration < 20 || start < box.s0 || start > box.s1) return 1e3;
    return rmse(samples, start, duration, bezier(x1, y1, x2, y2));
  };
  let free = null;
  for (const curve of [[0.25, 0.1, 0.25, 1], [0.6, 0, 0.4, 1], [0.3, 1.4, 0.6, 1]]) {
    const found = minimise(cost, [...curve, seed.start, seed.duration], [0.15, 0.2, 0.15, 0.2, 10, 20]);
    if (!free || found.f < free.f) free = found;
  }
  if (free.f > FIT_LIMIT) return null;
  const css = cubic(free.x.slice(0, 4).map((n) => round(n, 3)));
  return { start: free.x[4], duration: Math.round(free.x[5]), name: css, css, error: free.f };
}

export { simplify, clamp01 };
