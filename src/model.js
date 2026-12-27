// Turns the recorded tracks of one screen size into a neutral list of animations that generators can write as code.
import { findNode } from './build.js';
import { easingFunction, easings, simplify } from './easing.js';
import { parseHtml } from './rewrite.js';
import { align } from './values.js';

// Tags that say enough without a class.
const LANDMARKS = /^(h1|header|footer|main|nav|form)$/;
const tokens = (text) => (text || '').split(/\s+/).filter(Boolean);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const parentOf = (path) => path.replace(/ (>|>>>) [^>]*$/, '');

/** Like CSS.escape. */
const ident = (text) => text.replace(/[^\w-]|^-?\d|^-$/gu, (c, at) => (c < ' ' || c === '\x7f' ? `\\${c.codePointAt(0).toString(16)} ` : /^-?\d$/.test(c) && at === 0 ? `${c.slice(0, -1)}\\3${c.at(-1)} ` : `\\${c}`));

// ---- selectors ---------------------------------------------------------------------------------------------------

/** Finds short selectors made of the page's own ids, classes and tags. */
function selectors(html, passing) {
  const $ = parseHtml(html);
  const counted = new Map();
  const hits = (selector) => {
    if (!counted.has(selector)) { let found = []; try { found = $(selector).toArray(); } catch { /* a name the parser does not accept */ } counted.set(selector, found); }
    return counted.get(selector);
  };
  const exact = (selector, nodes) => { const found = hits(selector); return found.length === nodes.length && nodes.every((n) => found.includes(n)); };
  const classes = (node) => tokens(node.attribs.class).filter((c) => !passing.has(c)).slice(0, 6);
  const ownNames = (nodes) => {
    const [head] = nodes;
    const shared = classes(head).filter((c) => nodes.every((n) => classes(n).includes(c))).map((c) => `.${ident(c)}`);
    const tag = nodes.every((n) => n.name === head.name) ? ident(head.name) : '';
    return [...(nodes.length === 1 && head.attribs.id ? [`#${ident(head.attribs.id)}`] : []), ...shared, ...(tag ? [tag] : []), ...shared.map((c) => tag + c), ...(shared.length > 1 ? [shared.join('')] : [])];
  };
  const memo = new Map();
  function one(node) {
    if (!memo.has(node)) memo.set(node, many([node]) ?? positional(node));
    return memo.get(node);
  }
  function many(nodes) {
    const names = ownNames(nodes);
    const bare = nodes[0].name;
    const direct = names.find((s) => (s !== bare || LANDMARKS.test(s)) && exact(s, nodes));
    if (direct) return direct;
    for (let up = nodes[0].parent; up?.type === 'tag' && up.name !== 'body' && up.name !== 'html'; up = up.parent) {
      if (!nodes.every((n) => { for (let p = n.parent; p; p = p.parent) if (p === up) return true; return false; })) continue;
      for (const outer of ownNames([up])) for (const inner of names) if (exact(`${outer} ${inner}`, nodes)) return `${outer} ${inner}`;
    }
    return exact(bare, nodes) ? bare : null;
  }
  function positional(node) {
    const up = node.parent;
    if (up?.type !== 'tag') return ident(node.name);
    const twins = up.children.filter((c) => c.name === node.name);
    return `${up.name === 'body' ? 'body' : one(up)} > ${ident(node.name)}${twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : ''}`;
  }
  return (paths) => {
    const nodes = paths.map((p) => findNode($, p));
    if (nodes.some((n) => !n)) return null;
    const each = nodes.map(one);
    return { selector: many(nodes) ?? each.join(', '), each, tag: nodes[0].name, attrId: nodes.length === 1 ? tokens(nodes[0].attribs.id)[0] : undefined, classes: classes(nodes[0]).filter((c) => nodes.every((n) => classes(n).includes(c))), svg: nodes[0].namespace === 'http://www.w3.org/2000/svg' };
  };
}

// ---- values ------------------------------------------------------------------------------------------------------

/** Splits "translate(0px, 50px) scale(1)" into [{ name, args }]. */
export const transformParts = (value) => [...value.matchAll(/([a-z][\w]*)\(((?:[^()]|\([^()]*\))*)\)/gi)].map(([, name, args]) => ({ name, args: args.split(/,\s*(?![^(]*\))/) }));
const neutral = ({ name, args }) => args.every((a) => parseFloat(a) === (/^scale/.test(name) ? 1 : 0) && !a.startsWith('calc'));

/** Drops transform functions that never do anything, such as translate(0px, 0px). */
function tidyTransforms(values) {
  const lists = values.map(transformParts);
  if (lists.some((l) => l.length !== lists[0].length)) return values;
  const keep = lists[0].map((_, i) => !lists.every((l) => neutral(l[i])));
  if (!keep.some(Boolean)) return values;
  const idle = (i, axis) => lists.every(({ [i]: { name, args } }) => neutral({ name, args: [args[axis] ?? args[0]] }));
  const write = ({ name, args }, i) => {
    if (!/^(translate|scale)$/.test(name) || args.length < 2) return `${name}(${args.join(', ')})`;
    return idle(i, 0) ? `${name}Y(${args[1]})` : idle(i, 1) ? `${name}X(${args[0]})` : `${name}(${args.join(', ')})`;
  };
  return lists.map((l) => l.map((part, i) => (keep[i] ? write(part, i) : '')).filter(Boolean).join(' '));
}

/** Gives each property the same form in every keyframe. */
function tidy(frames) {
  const out = frames.map((f) => ({ ...f }));
  for (const name of new Set(frames.flatMap(Object.keys))) {
    if (name === 'offset' || name === 'easing') continue;
    const at = frames.map((f, i) => i).filter((i) => name in frames[i]);
    const aligned = align(name, at.map((i) => frames[i][name]));
    let values = aligned ? aligned.rows.map(aligned.write) : at.map((i) => String(frames[i][name]));
    if (name === 'transform' && aligned) values = tidyTransforms(values);
    // A property that never changes is not part of the movement.
    if (frames.length > 1 && values.every((v) => v === values[0]) && Object.keys(frames[0]).length > 3) for (const f of out) delete f[name]; else at.forEach((i, k) => { out[i][name] = values[k]; });
  }
  return out;
}

const mirrored = (css) => {
  const known = { ease: '0.25, 0.1, 0.25, 1', 'ease-in': '0.42, 0, 1, 1', 'ease-out': '0, 0, 0.58, 1', 'ease-in-out': '0.42, 0, 0.58, 1' }[css] ?? /^cubic-bezier\((.*)\)$/.exec(css)?.[1];
  if (css === 'linear' || !known) return css === 'linear' ? css : null;
  const [a, b, c, d] = known.split(',').map(Number);
  return `cubic-bezier(${[1 - c, 1 - d, 1 - a, 1 - b].map((n) => Number(n.toFixed(4))).join(', ')})`;
};

/** Writes an easing over several keyframes into the keyframes, for places that only know easings between two of them. */
function bake(frames, easing) {
  const fn = easingFunction(easing);
  const names = Object.keys(frames[0]).filter((k) => k !== 'offset' && k !== 'easing');
  if (!fn || frames.some((f) => names.some((n) => !(n in f)))) return null;
  const parts = names.map((n) => align(n, frames.map((f) => f[n])));
  if (parts.includes(null)) return null;
  const at = (p) => {
    const k = Math.min(frames.length - 1, Math.max(1, frames.findIndex((f) => f.offset >= p)));
    const [a, b] = [frames[k - 1], frames[k]];
    const local = easingFunction(a.easing ?? 'linear')?.((p - a.offset) / (b.offset - a.offset || 1));
    return parts.map(({ rows }) => rows[k - 1].map((v, c) => v + (rows[k][c] - v) * local));
  };
  const steps = Array.from({ length: 121 }, (_, i) => at(fn(i / 120)));
  if (steps.flat(2).some(Number.isNaN)) return null;
  const keep = new Set([0, 120]);
  parts.forEach((_, i) => steps[0][i].forEach((_v, c) => {
    const col = steps.map((s) => s[i][c]);
    const span = Math.max(...col) - Math.min(...col);
    if (span > 1e-6) for (const [k] of simplify(col.map((v, k) => [k, v / span]), 0.004)) keep.add(k);
  }));
  return [...keep].sort((a, b) => a - b).map((k) => ({ offset: Number((k / 120).toFixed(4)), easing: 'linear', ...Object.fromEntries(names.map((n, i) => [n, parts[i].write(steps[k][i])])) }));
}

/** Leaves out points that lie on the line between their neighbours. */
function straighten(points, prop) {
  const aligned = align(prop, points.map(([, v]) => v));
  if (!aligned) return points;
  const keep = new Set([0, points.length - 1]);
  aligned.rows[0].forEach((_, c) => {
    const col = aligned.rows.map((r) => r[c]);
    const span = Math.max(...col) - Math.min(...col);
    if (span > 1e-6) for (const p of simplify(col.map((v, i) => [points[i][0], v / span, i]), 0.002)) keep.add(p[2]);
  });
  return points.filter((_, i) => keep.has(i));
}

/** One movement: keyframes, and an easing for the whole of it when there are only two. */
function movement({ props, keyframes, duration, delay = 0, easing = 'linear', ease, direction = 'normal' }) {
  let frames = keyframes
    ? keyframes.map((f, i) => ({ easing: 'linear', ...f, offset: f.offset ?? i / (keyframes.length - 1) }))
    : [0, 1].map((offset) => ({ offset, easing: 'linear', ...Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v[offset]])) }));
  frames = tidy(frames);
  let baked = false;
  if (/reverse/.test(direction)) {
    const eases = frames.map((f) => mirrored(f.easing));
    const whole = mirrored(easing);
    if (eases.includes(null) || whole === null) return null;
    frames = frames.map((f, i) => ({ ...f, offset: 1 - f.offset, easing: i ? eases[i - 1] : 'linear' })).reverse();
    easing = whole;
  }
  const all = frames.every((f) => Object.keys(f).length === Object.keys(frames[0]).length);
  if (frames.length === 2 && easing === 'linear') easing = frames[0].easing;
  else if (frames[0].easing !== 'linear' || frames.length > 2) {
    if (easing !== 'linear') { frames = bake(frames, easing); if (!frames) return null; baked = true; easing = 'linear'; }
  }
  if (frames.length === 2 && all) for (const f of frames) f.easing = 'linear';
  const name = ease && easings[ease]?.css === easing ? ease : easing;
  const css = easing.startsWith('linear(') ? easing.replace(/[\d.]+(?=%)/g, (n) => String(Number(Number(n).toFixed(2)))) : easing;
  return { keyframes: frames, duration: Math.round(duration), delay: Math.round(delay), easing: { name: name === easing ? css : name, css }, baked };
}

// ---- the list ----------------------------------------------------------------------------------------------------

const REASONS = {
  set: 'This is an instant change. If it starts a transition, the transition has a row of its own.',
  steps: 'This switches at scroll positions and has no duration. If it starts a transition, the transition has a row of its own.',
  content: 'This changes text or markup, which is not an animation.',
  click: 'What a click does depends on the state of the page. Take it from the rebuild.',
  timer: 'This is part of a show that runs on a timer. Take it from the rebuild.',
};

/** An animation without the parts only this program needs. */
export function publicAnimation({ sources, paths, ...a }) {
  return { ...a, iterations: a.iterations === Infinity ? 'infinite' : a.iterations };
}

/**
 * Returns { animations, of, why }. `of` leads from a track or native entry to its animation, `why` to the reason it has none.
 */
export function motionModel({ motion, snapshot }, size) {
  const { els } = motion;
  // Classes that come and go tell a state, not an element.
  const passing = new Set(motion.tracks.flatMap((t) => [t, t.back, ...(t.points ?? []).map(([, s]) => s)]).flatMap((s) => Object.keys(s?.class ?? {})));
  const find = selectors(snapshot.doctype + snapshot.html, passing);
  const pathOf = (id) => (typeof id === 'string' ? id : els[id].path);
  const list = [];
  const why = new Map();
  const point = (t, own) => (t && ('y' in t ? { y: t.y } : { target: pathOf(t.target) === own ? 'self' : pathOf(t.target), edge: t.edge, offset: t.offset, view: t.view, ...(t.steady ? { steady: true } : {}) }));

  const add = (source, ids, type, spec, more = {}) => {
    const move = movement(spec);
    if (!move) { why.set(source, 'Its easing cannot be written over several keyframes.'); return; }
    const { baked, ...rest } = move;
    const level = spec.approximate || spec.ease === 'sampled' ? 'approximate' : baked || !spec.exact ? 'fitted' : 'exact';
    const reason = spec.approximate ? 'the loop is longer than the recording' : spec.ease === 'sampled' ? 'no easing curve fits, so these are recorded frames' : baked ? 'the easing was written into keyframes' : null;
    list.push({
      sources: [source], paths: ids.map(pathOf), type, trigger: { on: type }, ...rest, iterations: spec.iterations ?? 1, alternate: Boolean(spec.alternate), stagger: 0, back: null,
      confidence: { level, error: level === 'exact' ? 0 : baked ? 0.004 : spec.error ?? null, reason }, ...more,
    });
  };
  const backOf = (back) => { const b = back?.keyframes || back?.props ? movement(back) : null; return b && { keyframes: b.keyframes, duration: b.duration, delay: b.delay, easing: b.easing }; };

  for (const t of motion.tracks) {
    const ids = t.ids ?? [t.id];
    const [own] = ids.map(pathOf);
    if (REASONS[t.type]) why.set(t, REASONS[t.type]);
    else if (t.every) why.set(t, REASONS.timer);
    else if (t.type === 'scroll') {
      const [first, last] = [t.points[0][0], t.points.at(-1)[0]];
      const span = last - first || 1;
      add(t, ids, 'scroll', { keyframes: straighten(t.points, t.prop).map(([y, v]) => ({ offset: Number(((y - first) / span).toFixed(4)), [t.prop]: v })), duration: 0, error: 0.0015 }, { trigger: { on: 'scroll', from: Math.round(first), to: last >= motion.max - 2 ? 'max' : Math.round(last), px: Math.round(span), lag: t.lag } });
    } else if (t.type === 'loop') {
      const keyframes = t.waapi ? t.keyframes : t.frames.map(({ offset, value }) => ({ offset, [t.prop]: value }));
      add(t, ids, 'loop', { ...t, keyframes, exact: t.waapi, delay: Math.max(0, t.at) }, { iterations: Infinity });
    } else {
      // Where the first frames were missed, the values the page had set before them are the better start.
      const whole = t.whole && { ...t, ...t.whole, delay: t.delay };
      const { on } = t.trigger;
      const spec = { ...(whole || t), direction: 'normal' };
      const more = { iterations: t.iterations ?? 1, alternate: /alternate/.test(t.direction ?? ''), stagger: t.stagger ?? 0, back: backOf(t.back) };
      if (on === 'hover') more.trigger = { on, target: pathOf(t.trigger.target) };
      if (on === 'view') more.trigger = { on: 'reveal', enter: point(t.trigger.enter, own), leave: point(t.trigger.leave, own), once: Boolean(t.trigger.once) };
      add(t, ids, on === 'view' ? 'reveal' : on, spec, more);
    }
  }
  for (const n of motion.events) {
    const { on } = n.trigger;
    if (on === 'timer') { why.set(n, REASONS.timer); continue; }
    const more = { iterations: n.iterations === 'Infinity' ? Infinity : Number(n.iterations), alternate: /alternate/.test(n.direction), back: backOf(n.back) };
    if (on === 'hover') more.trigger = { on, target: pathOf(n.trigger.target) };
    if (on === 'view') more.trigger = { on: 'reveal', enter: point(n.trigger.enter, pathOf(n.id)), leave: point(n.trigger.leave, pathOf(n.id)), once: Boolean(n.trigger.once) };
    const type = more.iterations === Infinity ? 'loop' : on === 'view' ? 'reveal' : on;
    // Between two keyframes a CSS animation keeps its easing in the first of them, a transition in its timing.
    add(n, [n.id], type, { ...n, easing: n.type === 'animation' ? 'linear' : n.easing, delay: n.delay + (n.at ?? 0), exact: true }, type === 'loop' ? { iterations: Infinity, alternate: more.alternate } : more);
  }

  // Siblings that do the same become one animation. Their delays have to be evenly spaced.
  const alike = (a, b) => a.type === b.type && a.paths.length === 1 && b.paths.length === 1 && a.paths[0] !== b.paths[0] && parentOf(a.paths[0]) === parentOf(b.paths[0])
    && Math.abs(a.duration - b.duration) <= 25 && a.easing.name === b.easing.name && same(a.keyframes, b.keyframes) && a.iterations === b.iterations && a.alternate === b.alternate
    && same(a.back && { ...a.back, delay: 0, duration: 0 }, b.back && { ...b.back, delay: 0, duration: 0 })
    && (a.type === 'hover' ? a.trigger.target === a.paths[0] && b.trigger.target === b.paths[0] : a.type === 'reveal' ? same(a.trigger, b.trigger) && a.trigger.enter.target === 'self' : a.type !== 'scroll');
  const animations = [];
  for (const a of list) {
    if (animations.some((o) => o.sources.includes(a.sources[0]))) continue;
    const place = (p) => Number(/\((\d+)\)$/.exec(p.paths[0])?.[1] ?? 0);
    const family = [a, ...list.filter((b) => alike(a, b) && !animations.some((o) => o.sources.includes(b.sources[0])))].sort((x, y) => place(x) - place(y));
    const gaps = family.slice(1).map((b, i) => b.delay - family[i].delay);
    const mean = gaps.reduce((x, y) => x + y, 0) / (gaps.length || 1);
    if (family.length > 1 && mean >= 0 && gaps.every((g) => Math.abs(g - mean) <= 20)) {
      animations.push({ ...family[0], sources: family.flatMap((b) => b.sources), paths: family.flatMap((b) => b.paths), stagger: Math.round(mean), trigger: { ...family[0].trigger, ...(a.type === 'reveal' ? { each: true } : {}) } });
    } else animations.push(a);
  }

  const used = new Set();
  const of = new Map();
  for (const a of animations) {
    const target = find(a.paths);
    if (!target) { for (const s of a.sources) why.set(s, 'The element is not on the page any more.'); a.gone = true; continue; }
    const text = (target.selector.includes(',') ? target.each[0] : target.selector).replace(/:nth-of-type\((\d+)\)/g, '-$1').normalize('NFKD').replace(/[^a-z0-9]+/gi, '-').replace(/^[-\d]+|-+$/g, '').toLowerCase().slice(-40).replace(/^-+/, '') || 'element';
    let id = `${text}-${a.type}`;
    for (let i = 2; used.has(id); i++) id = `${text}-${a.type}-${i}`;
    used.add(id);
    const at = (p) => (p === undefined || p === 'self' ? p : find([p])?.selector);
    const line = (t) => t && ('y' in t ? t : { ...t, target: at(t.target) });
    const { trigger } = a;
    if (trigger.on === 'hover') a.trigger = { on: 'hover', target: a.paths.includes(trigger.target) ? 'self' : at(trigger.target), around: a.paths[0].startsWith(`${trigger.target} > `), tag: find([trigger.target])?.tag, attrId: find([trigger.target])?.attrId, classes: find([trigger.target])?.classes };
    // The change is undone without a movement.
    if (trigger.on === 'reveal' && !trigger.once && !a.back) a.back = { keyframes: [...a.keyframes].reverse().map((f) => ({ ...f, offset: 1 - f.offset, easing: 'linear' })), duration: 0, delay: 0, easing: { name: 'linear', css: 'linear' } };
    if (trigger.on === 'reveal') a.trigger = { ...trigger, enter: line(trigger.enter), leave: line(trigger.leave) };
    a.properties = [...new Set(a.keyframes.flatMap(Object.keys))].filter((k) => k !== 'offset' && k !== 'easing');
    a.target = { ...target, count: a.paths.length };
    a.id = id;
    a.scroller = motion.scroller ? find([motion.scroller])?.selector ?? null : null;
    if (a.paths.some((p) => p.includes(' >>> '))) a.shadow = true;
    a.size = size;
    for (const s of a.sources) of.set(s, id);
  }
  return { animations: animations.filter((a) => !a.gone), of, why };
}
