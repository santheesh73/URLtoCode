// Turns recorded clicks into small state machines: which states a menu, a set of tabs or a slider has, and what leads where.
import { parseDeclarations } from './values.js';

const pathOf = (key) => key.slice(0, key.lastIndexOf('|'));
const words = (text) => new Set((text || '').split(/\s+/).filter(Boolean));

/** Clicks that touch the same parts of the page belong together. */
function groups(presses) {
  const out = [];
  const touches = (a, b) => a === b || (/\|html$/.test(a) && b.startsWith(`${pathOf(a)} > `)) || (/\|html$/.test(b) && a.startsWith(`${pathOf(b)} > `));
  for (const p of presses) {
    const keys = Object.keys(p.change);
    const related = out.filter((g) => g.some((q) => q.target === p.target || Object.keys(q.change).some((k) => keys.some((x) => touches(k, x)))));
    for (const g of related) out.splice(out.indexOf(g), 1);
    out.push([...related.flat(), p].sort((a, b) => a.step - b.step));
  }
  return out;
}

/** Writes a state as changes per element. Classes and styles list only what differs between states, so other motion is left alone. */
function describe(states) {
  const keys = Object.keys(states[0]).sort((a, b) => pathOf(a).split(' > ').length - pathOf(b).split(' > ').length);
  const every = Object.fromEntries(keys.map((key) => {
    const values = states.map((s) => s[key]);
    if (key.endsWith('|@class')) return [key, new Set(values.flatMap((v) => [...words(v)]).filter((c) => values.some((v) => !words(v).has(c))))];
    if (!key.endsWith('|@style')) return [key, null];
    const parsed = values.map(parseDeclarations);
    return [key, new Set(parsed.flatMap((p) => [...p.keys()]).filter((n) => parsed.some((p) => p.get(n) !== parsed[0].get(n))))];
  }));
  return states.map((state) => {
    const out = new Map();
    for (const key of keys) {
      const el = pathOf(key);
      const kind = key.slice(el.length + 1);
      if (!out.has(el)) out.set(el, { el, style: {}, class: {} });
      const entry = out.get(el);
      if (kind === '@class') for (const c of every[key]) entry.class[c] = words(state[key]).has(c);
      else if (kind === '@style') { const now = parseDeclarations(state[key]); for (const n of every[key]) entry.style[n] = now.get(n) ?? null; }
      else entry.style[kind[0] === '@' ? kind : `@${kind}`] = state[key];
    }
    return [...out.values()];
  });
}

/** `presses` is [{ step, target, label, change: { key: [was, is] } }], `moves` the movements each press started. */
export function analyseClicks(presses, moves) {
  return groups(presses).map((group) => {
    const now = {};
    for (const p of group) for (const [key, [was]] of Object.entries(p.change)) if (!(key in now)) now[key] = was;
    const states = [];
    const seen = [];
    const index = () => {
      const text = JSON.stringify(now);
      if (!seen.includes(text)) { seen.push(text); states.push({ ...now }); }
      return seen.indexOf(text);
    };
    index();
    const on = group.map((p) => {
      for (const [key, [was]] of Object.entries(p.change)) now[key] = was;
      const from = index();
      for (const [key, [, is]] of Object.entries(p.change)) now[key] = is;
      return { target: p.target, label: p.label, from, to: index(), moves: moves.filter((m) => m.step === p.step).map(({ step, ...m }) => m) };
    });
    return { states: describe(states), on: on.filter((a, i) => on.findIndex((b) => b.target === a.target && b.from === a.from) === i) };
  });
}
