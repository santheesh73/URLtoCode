// Writes animations of the motion model as CSS, GSAP or Motion for React.
// Everything from the page (selectors, names, values) is untrusted and leaves this file quoted or checked.
import { easings, linearStops } from './easing.js';
import { transformParts } from './model.js';
import { align } from './values.js';

export const FORMATS = { css: 'CSS', gsap: 'GSAP', motion: 'Motion for React' };

class Unsupported extends Error {
  constructor(message, suggest) { super(message); this.suggest = suggest; }
}
const no = (message, suggest) => { throw new Unsupported(message, suggest); };

// ---- writing -----------------------------------------------------------------------------------------------------

class Raw { constructor(text) { this.text = text; } }
const raw = (text) => new Raw(text);
const quote = (s) => `'${JSON.stringify(s).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'").replace(/</g, '\\x3C').replace(/\u2028|\u2029/g, ' ')}'`;
function js(value) {
  if (value instanceof Raw) return value.text;
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `[${value.map(js).join(', ')}]`;
  if (value && typeof value === 'object') return `{ ${Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => (v instanceof Raw && v.text === k ? k : `${/^[a-z_$][\w$]*$/i.test(k) ? k : quote(k)}: ${js(v)}`)).join(', ')} }`;
  return String(value);
}
const clean = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\*\//g, '* /').replace(/</g, '(').slice(0, 400);
const num = (n) => Number(n.toFixed(4));
const seconds = (ms) => num(ms / 1000);
const camel = (name) => (name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
const pascal = (id) => id.replace(/(^|-)(\w)/g, (_, _d, c) => c.toUpperCase()).replace(/^\d/, 'A$&');
const names = (frame) => Object.keys(frame).filter((k) => k !== 'offset' && k !== 'easing');
const state = (frame) => Object.fromEntries(names(frame).map((n) => [n, frame[n]]));

function lineText(t, first) {
  if ('y' in t) return `the page is scrolled ${t.y} px`;
  const who = t.target === 'self' ? (first ? 'the first element' : 'the element') : t.target;
  const spot = t.edge ? `${num(t.edge * 100)}% down ${who}` : `the top of ${who}`;
  return `${spot}${t.offset ? ` ${t.offset > 0 ? '+' : '-'} ${Math.abs(t.offset)} px` : ''} reaches ${num(t.view * 100)}% of the screen height`;
}
export function describe(a) {
  const { trigger: t, confidence: c } = a;
  const first = a.target.count > 1 && !t.each;
  const when = t.on === 'load' ? 'Runs when the page loads.' : t.on === 'loop' ? 'Runs all the time.' : t.on === 'hover' ? `Runs while the mouse is over ${t.target === 'self' ? 'the element' : t.target}.`
    : t.on === 'scroll' ? `Follows the scroll position from ${t.from} px to ${t.to === 'max' ? 'the end of the page' : `${t.to} px`}.` : `Starts when ${lineText(t.enter, first)}${t.leave ? `, ends when ${lineText(t.leave, first)}` : ''}.${t.once ? '' : ' Goes back when that is undone.'}`;
  const sure = c.level === 'exact' ? [] : [c.level === 'fitted'
    ? `Not exact: measured from the page${c.error === null ? '' : `, ${num(c.error * 100)}% off the recorded movement`}${c.reason ? `, ${c.reason}` : ''}.`
    : `Only approximate: ${c.reason}.`];
  if (t.on === 'scroll' || t.enter?.y !== undefined) sure.push(`Scroll positions were measured on the ${a.size} screen.`);
  if (a.shadow) sure.push('The element is inside a shadow root, so this code has to be there as well.');
  return [`${a.id}: ${when}`, ...sure].map(clean);
}

// ---- easings in scripts ------------------------------------------------------------------------------------------

const HELPERS = {
  bezier: `const bezier = (x1, y1, x2, y2) => (p) => {
  const at = (a, b, t) => ((1 - 3 * b + 3 * a) * t + 3 * b - 6 * a) * t * t + 3 * a * t;
  let [low, high] = [0, 1];
  for (let i = 0; i < 24; i++) { const mid = (low + high) / 2; if (at(x1, x2, mid) < p) low = mid; else high = mid; }
  return p <= 0 ? 0 : p >= 1 ? 1 : at(y1, y2, low);
};`,
  points: `// An easing curve as [percent, value] points.
const points = (list) => (p) => {
  const i = Math.max(1, list.findIndex(([x]) => x >= p * 100));
  const [[x0, y0], [x1, y1]] = [list[i - 1], list[i]];
  return y0 + (y1 - y0) * ((p * 100 - x0) / (x1 - x0 || 1));
};`,
  steps: 'const steps = (n) => (p) => (p >= 1 ? 1 : Math.floor(p * n) / n);',
  line: `const layoutTop = (el) => { let y = 0; for (let n = el.closest(':not(svg, svg *)'); n; n = n.offsetParent) y += n.offsetTop; return y; };
// The scroll position at which a point of an element reaches a height of the screen. Transforms do not count.
const lineOf = (el, { target, y, edge = 0, offset = 0, view = 1, steady }) => {
  const from = (target && document.querySelector(target)) || el;
  // A phone that zooms out for wide content makes innerHeight larger than its screen.
  const tall = steady ? document.scrollingElement.clientHeight : innerHeight;
  return Math.min(y ?? layoutTop(from) + edge * (from.offsetHeight || 0) + offset - view * tall, document.documentElement.scrollHeight - innerHeight);
};`,
};
HELPERS.reveal = `// Adds the class "is-in" to elements when they are reached.
function reveal(selector, { enter, leave, once }) {
  const elements = [...document.querySelectorAll(selector)];
  const check = () => {
    const y = scrollY + 0.5;
    for (const el of elements) {
      const inside = y >= lineOf(el, enter) && !(leave && y >= lineOf(el, leave));
      if (inside || !once) el.classList.toggle('is-in', inside);
    }
  };
  for (const type of ['scroll', 'resize', 'load']) addEventListener(type, check, { passive: true });
  check();
}`;
HELPERS.useReached = `// Tells whether the page is scrolled far enough for an element.
function useReached(ref, { enter, leave, once }) {
  const [reached, setReached] = useState(false);
  useEffect(() => {
    const check = () => {
      const y = scrollY + 0.5;
      const inside = y >= lineOf(ref.current, enter) && !(leave && y >= lineOf(ref.current, leave));
      if (inside || !once) setReached(inside);
    };
    check();
    addEventListener('scroll', check, { passive: true });
    addEventListener('resize', check);
    return () => { removeEventListener('scroll', check); removeEventListener('resize', check); };
  }, []);
  return reached;
}`;

const KEYWORDS = { ease: [0.25, 0.1, 0.25, 1], 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1] };
const numbers = (css) => KEYWORDS[css] ?? /^cubic-bezier\((.*)\)$/.exec(css)?.[1].split(',').map(Number);
/** A trigger line for the helper lineOf(). `self` stands for the element itself. */
const lineArgs = (t, self) => t && ('y' in t ? t : { target: t.target === 'self' ? self : t.target, edge: t.edge || undefined, offset: t.offset || undefined, view: t.view, steady: t.steady });
const pointList = (css) => linearStops(css).map(([x, y]) => [num(x * 100), num(y)]);

/** An easing that a script library has no name for. */
function custom(css, needs) {
  if (css.startsWith('linear(')) { needs.add('points'); return raw(`points(${js(pointList(css))})`); }
  const count = /^steps\((\d+)(?:, (?:jump-)?end)?\)$/.exec(css)?.[1] ?? (css === 'step-end' ? 1 : null);
  if (count) { needs.add('steps'); return raw(`steps(${count})`); }
  return no('This easing has no equivalent in a script.', 'css');
}
const FORMULAS = {
  'sine.in': '(p) => 1 - Math.cos(p * Math.PI / 2)', 'sine.out': '(p) => Math.sin(p * Math.PI / 2)', 'sine.inOut': '(p) => (1 - Math.cos(p * Math.PI)) / 2',
  ...Object.fromEntries([1, 2, 3, 4].flatMap((n) => [
    [`power${n}.in`, `(p) => p ** ${n + 1}`], [`power${n}.out`, `(p) => 1 - (1 - p) ** ${n + 1}`],
    [`power${n}.inOut`, `(p) => (p < 0.5 ? (2 * p) ** ${n + 1} / 2 : 1 - (2 - 2 * p) ** ${n + 1} / 2)`],
  ])),
};
function gsapEase({ name, css }, needs) {
  if (css === 'linear') return 'none';
  if (easings[name] && /^[a-z]+\d?\.\w+$/.test(name)) return name;
  const b = numbers(css);
  if (b) { needs.add('bezier'); return raw(`bezier(${b.join(', ')})`); }
  return custom(css, needs);
}
function motionEase({ name, css }, needs) {
  if (css === 'linear') return 'linear';
  const known = { 'ease-in': 'easeIn', 'ease-out': 'easeOut', 'ease-in-out': 'easeInOut', 'circ.in': 'circIn', 'circ.out': 'circOut', 'circ.inOut': 'circInOut' }[name];
  if (known) return known;
  const b = numbers(css);
  if (b) return b;
  return FORMULAS[name] ? raw(FORMULAS[name]) : custom(css, needs);
}

// ---- values in scripts -------------------------------------------------------------------------------------------

const COLOUR = /^rgba\([^()]*\)$/;
/** Scripts mix the red, green and blue of a transparent colour as well, browsers do not. */
function clearColours(values) {
  const parts = (v) => v.slice(5, -1).split(',').map(Number);
  return values.map((v, i) => {
    if (!COLOUR.test(v) || parts(v)[3] !== 0) return v;
    const near = [values[i + 1], values[i - 1]].find((o) => o && parts(o)[3] > 0);
    return near ? `rgba(${parts(near).slice(0, 3).join(', ')}, 0)` : v;
  });
}
function checkNumbers(name, values) {
  if (!values.every((v) => v === values[0]) && !align(name.replace(/^@/, ''), values)) no(`"${clean(name)}" jumps between values that a script cannot mix.`, 'css');
}
const plain = (v) => (/^-?[\d.]+$/.test(v) ? Number(v) : v);
const px = (v) => (/^-?[\d.]+px$/.test(v) ? parseFloat(v) : v);
const degrees = (v) => parseFloat(v);

const ORDER = ['perspective', 'translate', 'rotate', 'rotateY', 'rotateX', 'skew', 'scale'];
/** The transform as GSAP properties, which are always applied in the same order. */
function gsapTransform(value) {
  const parts = transformParts(value);
  const ranks = parts.map(({ name }) => ORDER.indexOf(name.replace(/^(translate|scale|skew)(3d|X|Y|Z)$/, '$1')));
  if (ranks.some((r, i) => r < 0 || (i && r <= ranks[i - 1]))) no('GSAP applies transforms in a fixed order that differs from this one.', 'css');
  const out = {};
  for (const { name, args } of parts) {
    const axis = name.at(-1);
    if (/^translate/.test(name)) {
      const pair = axis === 'X' || axis === 'Y' ? [[axis.toLowerCase(), args[0]]] : ['x', 'y', 'z'].slice(0, args.length).map((k, i) => [k, args[i]]);
      for (const [k, v] of pair) {
        const mixed = /^calc\((-?[\d.]+)% \+ (-?[\d.]+)px\)$/.exec(v);
        if (mixed) { out[`${k}Percent`] = Number(mixed[1]); out[k] = Number(mixed[2]); } else if (v.endsWith('%')) out[`${k}Percent`] = parseFloat(v); else out[k] = parseFloat(v);
      }
    } else if (name === 'scale') { if (args.length > 1) { out.scaleX = Number(args[0]); out.scaleY = Number(args[1]); } else out.scale = Number(args[0]); } else if (name === 'scaleX' || name === 'scaleY') out[name] = Number(args[0]);
    else if (name === 'scale3d') no('GSAP does not scale along the third axis.', 'css');
    else if (name === 'rotate') out.rotation = degrees(args[0]);
    else if (name === 'rotateX' || name === 'rotateY') out[`rotation${axis}`] = degrees(args[0]);
    else if (name === 'perspective') out.transformPerspective = parseFloat(args[0]);
    else if (name === 'skewX') out.skewX = degrees(args[0]);
    else no('GSAP writes this skew in another way.', 'css');
  }
  return out;
}

/** For each keyframe the properties as GSAP names them. */
function gsapStates(frames) {
  const out = frames.map(() => ({}));
  for (const name of new Set(frames.flatMap(names))) {
    const at = frames.map((f, i) => i).filter((i) => name in frames[i]);
    const values = clearColours(at.map((i) => frames[i][name]));
    if (name !== 'transform') checkNumbers(name, values);
    values.forEach((v, k) => {
      const o = out[at[k]];
      if (name === 'transform') Object.assign(o, gsapTransform(v));
      else if (name[0] === '@') (o.attr ??= {})[name.slice(1)] = plain(v);
      else {
        o[camel(name)] = plain(v);
        // GSAP rounds these to whole pixels otherwise.
        if (/^-?[\d.]+px$/.test(v)) o.autoRound = false;
      }
    });
  }
  return out;
}

/** Keyframes split into movements from one keyframe to the next, separately for properties with other stops. */
function segments(a) {
  const sets = new Map();
  for (const n of new Set(a.keyframes.flatMap(names))) {
    const key = a.keyframes.map((f, i) => (n in f ? i : '')).join();
    sets.set(key, [...(sets.get(key) ?? []), n]);
  }
  return [...sets.values()].map((group) => a.keyframes.filter((f) => group[0] in f).map((f) => ({ offset: f.offset, easing: f.easing, ...Object.fromEntries(group.map((n) => [n, f[n]])) })));
}

// ---- GSAP --------------------------------------------------------------------------------------------------------

const easeOf = (css) => ({ name: css, css });
const lineString = (t) => ('y' in t ? t.y : `${t.edge ? `${num(t.edge * 100)}%` : 'top'}${t.offset ? `${t.offset > 0 ? '+' : '-'}=${Math.abs(t.offset)}` : ''} ${num(t.view * 100)}%`);

/** True when going back is the same movement played in reverse. */
function isReverse(a) {
  const { back } = a;
  if (!back || Math.abs(back.duration - a.duration) > 20 || back.delay || a.delay || a.keyframes.length !== 2 || back.keyframes.length !== 2) return false;
  const flip = { in: 'out', out: 'in', inOut: 'inOut' };
  const [family, form] = a.easing.name.split('.');
  return (a.easing.css === 'linear' && back.easing.css === 'linear') || back.easing.name === `${family}.${flip[form]}`;
}

/** GSAP measures a trigger where its first keyframe has moved it to, the recording measures it at rest. */
function shiftOf(a) {
  const value = a.keyframes[0].transform;
  if (!value) return 0;
  let y = 0;
  for (const { name, args } of transformParts(value)) {
    if (name === 'translateX') continue;
    const by = name === 'translateY' ? args[0] : name === 'translate' ? args[1] ?? '0px' : null;
    if (!/^-?[\d.]+px$/.test(by ?? '')) return null;
    y += parseFloat(by);
  }
  return y;
}

/** True when another animation may have moved the element that starts this one. */
const disturbed = (a, line, all) => line.target !== 'self' || all.some((b) => b !== a && shiftOf(b) !== 0
  && b.paths.some((up) => a.paths.some((own) => own === up || own.startsWith(`${up} > `))));

function gsapOf(a, others) {
  const needs = new Set(['gsap']);
  const { trigger: t, target } = a;
  const stagger = a.stagger ? seconds(a.stagger) : undefined;
  const multi = a.keyframes.length > 2 || a.keyframes.some((f) => names(f).length !== a.properties.length);
  const lines = [];
  const all = quote(target.selector);
  // GSAP would show the finished state for one frame before the start.
  const lazy = t.on === 'load' ? false : undefined;
  const timeline = (el, vars, indent = '') => {
    const out = [`${indent}gsap.timeline(${Object.values(vars).some((v) => v !== undefined) ? js(vars) : ''})`];
    for (const frames of segments(a)) {
      const states = gsapStates(frames);
      const length = t.on === 'scroll' ? t.px : a.duration;
      const size = (ms) => (t.on === 'scroll' ? num(ms) : seconds(ms));
      frames.slice(1).forEach((f, i) => {
        const vars_ = { ...states[i + 1], duration: size((f.offset - frames[i].offset) * length), ease: gsapEase(frames.length === 2 && f.offset === 1 && !frames[i].offset && a.keyframes.length === 2 ? a.easing : easeOf(frames[i].easing), needs), lazy: i ? undefined : lazy };
        out.push(`${indent}  .${i ? `to(${el}, ` : `fromTo(${el}, ${js(states[0])}, `}${js(vars_)}, ${size(frames[i].offset * length)})`);
      });
    }
    return `${out.join('\n')};`;
  };
  const repeat = a.iterations === Infinity ? -1 : a.iterations > 1 ? a.iterations - 1 : undefined;
  if (repeat !== undefined && !Number.isInteger(repeat)) no('GSAP repeats an animation only a whole number of times.', 'css');
  const states = gsapStates(a.keyframes);
  const [from, to] = [states[0], states.at(-1)];
  const time = (m) => ({ duration: seconds(m.duration), ease: gsapEase(m.easing, needs), delay: m.delay ? seconds(m.delay) : undefined, stagger });
  const loops = { repeat, yoyo: a.alternate || undefined };
  const scroller = a.scroller ?? undefined;
  const back = a.back && { ...gsapStates(a.back.keyframes).at(-1), ...time(a.back), overwrite: 'auto' };
  if (a.back && a.back.keyframes.length > 2) no('The way back has several keyframes.', 'motion');

  if (t.on === 'scroll') {
    needs.add('ScrollTrigger');
    lines.push(timeline(all, { scrollTrigger: { scroller, start: t.from, end: t.to, scrub: t.lag ? seconds(t.lag) : true } }));
  } else if (t.on === 'hover') {
    if (multi) no('This hover has several keyframes.', 'motion');
    const self = t.target === 'self';
    lines.push(`gsap.set(${all}, ${js(from)});`);
    lines.push(`gsap.utils.toArray(${self ? all : quote(t.target)}).forEach((el${self && stagger ? ', i' : ''}) => {`);
    const who = self ? 'el' : all;
    const own = (vars) => ({ ...vars, stagger: self ? undefined : stagger, ...(self && stagger ? { delay: raw(`${seconds(a.delay)} + i * ${stagger}`) } : {}) });
    lines.push(`  el.addEventListener('pointerenter', () => gsap.to(${who}, ${js(own({ ...to, ...time(a), ...loops, overwrite: 'auto' }))}));`);
    if (back) lines.push(`  el.addEventListener('pointerleave', () => gsap.to(${who}, ${js({ ...back, stagger: self ? undefined : stagger })}));`);
    lines.push('});');
  } else {
    const each = t.each || (multi && target.count > 1);
    const el = each ? 'el' : all;
    const place = (line) => (line.target === 'self' ? (t.each ? raw('el') : target.each[0]) : line.target);
    const reveal = t.on === 'reveal' ? { trigger: 'y' in t.enter ? undefined : place(t.enter), scroller, start: lineString(t.enter) } : null;
    if (reveal) needs.add('ScrollTrigger');
    if (t.leave) {
      if ('y' in t.leave || t.leave.target !== t.enter.target) { if (reveal.trigger && !('y' in t.leave)) reveal.endTrigger = place(t.leave); }
      reveal.end = lineString(t.leave);
    } else if (reveal && !t.once) reveal.end = 'max';
    if (reveal && t.once) reveal.once = true;
    const mirrored = reveal && !t.once && isReverse(a) && !multi;
    const shift = !reveal || 'y' in t.enter ? 0 : disturbed(a, t.enter, others) ? null : shiftOf(a);
    if (shift !== 0) {
      if (shift !== null && (t.once || mirrored) && !multi && !stagger) {
        reveal.start = lineString({ ...t.enter, offset: num(t.enter.offset - shift) });
        if (t.leave?.target === 'self') reveal.end = lineString({ ...t.leave, offset: num(t.leave.offset - shift) });
      } else {
        if (scroller) no('GSAP cannot tell where this element rests inside the scrolling box.', 'motion');
        needs.add('line');
        const at = (line) => raw(`() => lineOf(${js(t.each ? raw('el') : raw(`document.querySelector(${quote(target.each[0])})`))}, ${js(lineArgs(line))})`);
        reveal.start = at(t.enter);
        if (t.leave) reveal.end = at(t.leave);
      }
    }
    if (mirrored) reveal.toggleActions = t.leave ? 'play reverse play reverse' : 'play none none reverse';
    const delay = (m) => (each && stagger ? raw(`${seconds(m.delay)} + i * ${stagger}`) : m.delay ? seconds(m.delay) : undefined);
    const body = [];
    if (reveal && !t.once && !mirrored) {
      if (multi) no('This movement has several keyframes and goes back in another way.', 'motion');
      body.push(`gsap.set(${el}, ${js(from)});`);
      const go = (vars, m) => `() => gsap.to(${el}, ${js({ ...vars, delay: delay(m), stagger: each ? undefined : stagger })})`;
      const forth = go({ ...to, ...time(a), ...loops, overwrite: 'auto' }, a);
      const home = go(back, a.back);
      body.push(`ScrollTrigger.create(${js({ ...reveal, onEnter: raw(forth), onLeaveBack: raw(home), ...(t.leave ? { onLeave: raw(home), onEnterBack: raw(forth) } : {}) })});`);
    } else if (multi) body.push(timeline(el, { delay: delay(a), ...loops, scrollTrigger: reveal ?? undefined }));
    else body.push(`gsap.fromTo(${el}, ${js(from)}, ${js({ ...to, ...time(a), delay: delay(a), stagger: each ? undefined : stagger, ...loops, lazy, scrollTrigger: reveal ?? undefined })});`);
    if (each) lines.push(`gsap.utils.toArray(${all}).forEach((el${stagger ? ', i' : ''}) => {`, ...body.map((l) => l.replace(/^/gm, '  ')), '});');
    else lines.push(...body);
  }
  return { needs, js: [...describe(a).map((l) => `// ${l}`), ...lines].join('\n') };
}

// ---- CSS ---------------------------------------------------------------------------------------------------------

const GEOMETRY = new Set(['r', 'cx', 'cy', 'rx', 'ry', 'x', 'y', 'width', 'height']);
const PAINT = /^(fill|stroke|opacity|fill-opacity|stroke-opacity|stroke-width|stroke-dashoffset|stroke-dasharray)$/;
function declarations(values) {
  return Object.entries(values).map(([name, value]) => {
    let [n, v] = [name, value];
    if (name[0] === '@') {
      n = name.slice(1);
      if (GEOMETRY.has(n) && /^-?[\d.]+$/.test(v)) v += 'px';
      else if (!PAINT.test(n)) no(`CSS cannot animate the attribute "${clean(n)}".`, 'gsap');
    }
    if (/[;{}<>\\]|\/\*|\*\//.test(n + v)) no('A value of the page holds characters that are not safe in CSS.', 'gsap');
    return `${n}: ${v}`;
  });
}
const still = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, k === 'transform' && transformParts(v).every(({ name, args }) => args.every((x) => !x.startsWith('calc') && parseFloat(x) === (/^scale/.test(name) ? 1 : 0))) ? 'none' : v]));
const ms = (n) => `${Math.round(n)}ms`;
const switches = (a) => a.type === 'hover' || (a.type === 'reveal' && !a.trigger.once);
const block = (selector, lines) => `${selector} {\n${lines.map((l) => `  ${l};`).join('\n')}\n}`;

/** `group` holds animations of the same elements. They share one rule, because "animation" can be set only once. */
function cssOf(group) {
  const [head] = group;
  const { selector, each, count } = head.target;
  const inner = group.find((a) => a.scroller && /^(reveal|scroll)$/.test(a.type));
  if (inner) no('The page scrolls inside a box, which this code does not follow.', 'gsap');
  const on = (suffix, list = each.length === 1 || selector.includes(',') ? each : [selector]) => list.map((s) => s + suffix).join(', ');
  const out = [];
  const needs = new Set();
  const calls = [];
  const running = group.filter((a) => !switches(a));
  const reveals = new Map(group.filter((a) => a.type === 'reveal').map((a) => [JSON.stringify(a.trigger), a]));
  if (reveals.size > 1) no('Two animations of this element start at different scroll positions.', 'gsap');

  if (running.length) {
    const rest = {};
    const shorthand = [];
    const timelines = running.some((a) => a.type === 'scroll');
    for (const a of running) {
      const two = a.keyframes.length === 2;
      out.push(`@keyframes ${a.id} {\n${a.keyframes.map((f, i) => `  ${num(f.offset * 100)}% { ${[...declarations(state(f)), ...(!two && i < a.keyframes.length - 1 && f.easing !== 'linear' ? [`animation-timing-function: ${f.easing}`] : [])].join('; ')} }`).join('\n')}\n}`);
      const finite = a.iterations !== Infinity && a.type !== 'scroll';
      if (finite) Object.assign(rest, state(a.alternate && a.iterations % 2 === 0 ? a.keyframes[0] : a.keyframes.at(-1)));
      shorthand.push([a.id, a.type === 'scroll' ? '1ms' : ms(a.duration), a.easing.css, ...(a.delay ? [ms(a.delay)] : []), ...(a.iterations === 1 ? [] : [a.iterations === Infinity ? 'infinite' : a.iterations]),
        ...(a.alternate ? ['alternate'] : []), a.type === 'scroll' ? 'both' : 'backwards', ...(a.type === 'reveal' ? ['paused'] : [])].join(' '));
    }
    const lines = [...declarations(still(rest)), `animation: ${shorthand.join(', ')}`];
    if (timelines) {
      lines.push(`animation-timeline: ${running.map((a) => (a.type === 'scroll' ? 'scroll(root)' : 'auto')).join(', ')}`);
      lines.push(`animation-range: ${running.map((a) => (a.type === 'scroll' ? `${a.trigger.from}px ${a.trigger.to === 'max' ? '100%' : `${a.trigger.to}px`}` : 'normal')).join(', ')}`);
      if (running.some((a) => a.trigger.lag)) no('The movement follows the scroll position with a delay, which CSS cannot do.', 'gsap');
    }
    out.push(block(on(''), lines));
    if (count > 1 && running.some((a) => a.stagger)) each.slice(1).forEach((s, i) => out.push(`${s} { animation-delay: ${running.map((a) => ms(a.delay + (i + 1) * a.stagger)).join(', ')}; }`));
    if (running.some((a) => a.type === 'reveal')) out.push(block(on('.is-in'), ['animation-play-state: running']));
  }
  for (const a of group.filter(switches)) {
    if (a.keyframes.length !== 2 || a.iterations !== 1 || (a.back && a.back.keyframes.length !== 2)) no('A movement with several keyframes that can be undone needs a script.', 'gsap');
    if (!a.back) no('The change stays after the mouse has left, which needs a script.', 'gsap');
    if (group.filter(switches).length > 1 && group.filter(switches).some((b) => b !== a && b.type !== a.type)) no('Two effects on this element need the same "transition" property.', 'gsap');
    out.push(null);
  }
  const moving = group.filter(switches);
  if (moving.length) {
    out.splice(0, out.length, ...out.filter(Boolean));
    const list = (part, base) => moving.flatMap((a) => { const m = part(a); return Object.keys(state(a.keyframes[0])).map((n) => `${n.replace(/^@/, '')} ${ms(m.duration)} ${m.easing.css}${m.delay ? ` ${ms(m.delay)}` : ''}`); }).join(', ') || base;
    const values = (i) => declarations(Object.assign({}, ...moving.map((a) => state(a.keyframes[i]))));
    const { trigger } = moving[0];
    const active = trigger.on === 'reveal' ? (s) => `${s}.is-in` : trigger.target === 'self' ? (s) => `${s}:hover` : (s) => `:root:has(${trigger.target}:hover) ${s}`;
    if (moving.some((a) => a.trigger.target !== trigger.target)) no('Two effects on this element need the same "transition" property.', 'gsap');
    out.push(block(on(''), [...values(0), `transition: ${list((a) => a.back)}`]));
    out.push(block(on('').split(', ').map(active).join(', '), [...values(1), `transition: ${list((a) => a)}`]));
    if (moving.some((a) => a.stagger)) each.slice(1).forEach((s, i) => out.push(`${active(s)} { transition-delay: ${moving.flatMap((a) => Object.keys(state(a.keyframes[0])).map(() => ms(a.delay + (i + 1) * a.stagger))).join(', ')}; }`));
  }
  for (const [a] of [[...reveals.values()]].filter((r) => r.length)) {
    needs.add('line').add('reveal');
    const { enter, leave, once, each: own } = a.trigger;
    const line = (t) => lineArgs(t, own || count === 1 ? undefined : each[0]);
    calls.push(`reveal(${quote(selector)}, ${js({ enter: line(enter), leave: line(leave), once })});`);
  }
  const notes = group.flatMap(describe);
  if (running.some((a) => a.type === 'scroll')) notes.push('Scroll timelines are new. A browser without them shows the first state.');
  return { needs, css: `${notes.map((l) => `/* ${l} */`).join('\n')}\n${out.join('\n')}`, js: calls.join('\n') };
}

// ---- Motion for React --------------------------------------------------------------------------------------------

/** The transform as Motion's own properties where their fixed order gives the same picture, else as a whole. */
function motionTransforms(values) {
  const lists = values.map(transformParts);
  const shape = lists[0].map((p) => p.name);
  const rank = (n) => (/^translate/.test(n) ? 0 : 1);
  const free = shape.length === 1 || (shape.every((n, i) => /^(translate[XY]?|scale|rotate)$/.test(n) && (!i || rank(n) >= rank(shape[i - 1]))) && new Set(shape.map((n) => n.replace(/[XY]$/, ''))).size === shape.length
    && lists.every((l) => l.every(({ name, args }) => name !== 'scale' || args.length === 1)));
  const known = /^(translate[XYZ]?|scale[XY]?|rotate[XYZ]?|skew[XY])$/;
  if (!free || shape.some((n) => !known.test(n)) || lists.flat().some(({ args }) => args.some((v) => v.startsWith('calc')))) return values.map((transform) => ({ transform }));
  return lists.map((l) => Object.assign({}, ...l.map(({ name, args }) => {
    const axis = name.at(-1);
    if (/^translate/.test(name)) return /[XYZ]$/.test(name) ? { [axis.toLowerCase()]: px(args[0]) } : { x: px(args[0]), y: px(args[1]) };
    if (name === 'scale') return args.length > 1 ? { scaleX: Number(args[0]), scaleY: Number(args[1]) } : { scale: Number(args[0]) };
    return { [name]: name.startsWith('scale') ? Number(args[0]) : degrees(args[0]) };
  })));
}

/** For each keyframe the properties as Motion names them. Colours are mixed by the browser, because Motion mixes them in its own way. */
function motionStates(frames, style) {
  const out = frames.map(() => ({}));
  for (const name of names(frames[0])) {
    const values = frames.map((f) => f[name]);
    if (name === 'transform') { motionTransforms(values).forEach((v, i) => Object.assign(out[i], v)); continue; }
    checkNumbers(name, values);
    if (values.some((v) => /rgba?\(|#[\da-f]{3}|hsl/i.test(v))) {
      if (values.length > 2 || !values.every((v) => COLOUR.test(v)) || name[0] === '@' || name.startsWith('--')) no('Motion mixes colours in its own way, so this would look different.', 'gsap');
      const mix = `--${name}-mix`;
      style[camel(name)] = `color-mix(in srgb, ${values[1]} calc(var(${mix}) * 100%), ${values[0]})`;
      out.forEach((o, i) => { o[mix] = i; });
      continue;
    }
    if (name === '@transform' || name === '@x' || name === '@y') no(`Motion does not animate the attribute "${name.slice(1)}" as it is.`, 'gsap');
    values.forEach((v, i) => { out[i][camel(name.replace(/^@/, ''))] = plain(v); });
  }
  return out;
}

function motionOf(group) {
  const [head] = group;
  if (group.some((a) => a.scroller && /^(reveal|scroll)$/.test(a.type))) no('The page scrolls inside a box, which this code does not follow.', 'gsap');
  const { target } = head;
  const needs = new Set(['motion']);
  const style = {};
  const name = pascal(head.id);
  const many = target.count > 1;
  const initial = {};
  const shown = {};
  const base = {}; // transitions by property
  const back = {};
  const hooks = [];
  const props = [];
  let hover = null;
  const time = (m, frames, stagger, more = {}) => ({
    duration: seconds(m.duration), ease: frames.length > 2 ? frames.slice(0, -1).map((f) => motionEase(easeOf(f.easing), needs)) : motionEase(m.easing, needs),
    ...(frames.length > 2 ? { times: frames.map((f) => f.offset) } : {}), ...(m.delay || (many && stagger) ? { delay: many && stagger ? raw(`${m.delay ? `${seconds(m.delay)} + ` : ''}index * ${seconds(stagger)}`) : seconds(m.delay) } : {}), ...more,
  });
  const entrance = group.find((a) => a.type === 'reveal' || a.type === 'load');

  for (const a of group) {
    if (a.type === 'scroll') {
      if (a.trigger.lag) no('The movement follows the scroll position with a delay that Motion shapes in another way.', 'gsap');
      const full = a.trigger.from === 0 && a.trigger.to === 'max';
      const source = full ? 'scrollYProgress' : 'scrollY';
      needs.add('useScroll').add('useTransform');
      if (!hooks.some((h) => h.includes(source))) hooks.push(`const { ${source} } = useScroll();`);
      const values = motionStates(a.keyframes, {});
      for (const key of Object.keys(values[0])) {
        if (key.startsWith('--') || a.properties.some((p) => p[0] === '@')) no('Motion cannot tie this property to the scroll position without changing it.', 'gsap');
        hooks.push(`const ${key} = useTransform(${source}, ${js(a.keyframes.map((f) => (full ? f.offset : Math.round(a.trigger.from + f.offset * a.trigger.px))))}, ${js(values.map((v) => v[key]))});`);
        style[key] = raw(key);
      }
      continue;
    }
    if (!Number.isInteger(a.iterations) && a.iterations !== Infinity) no('Motion repeats an animation only a whole number of times.', 'css');
    const repeat = a.iterations === 1 ? {} : { repeat: a.iterations === Infinity ? raw('Infinity') : a.iterations - 1, ...(a.alternate ? { repeatType: 'reverse' } : {}) };
    for (const frames of segments(a)) {
      const states = motionStates(frames, style);
      const goal = (i) => (frames.length > 2 ? states.map((s) => s[i]) : states[1][i]);
      if (a.type === 'hover') {
        if (!a.back) no('The change stays after the mouse has left.', 'gsap');
        if (a.trigger.target !== 'self' && !a.trigger.around) no('The mouse has to be over another element, which this component does not contain.', 'gsap');
        hover ??= { trigger: a.trigger, to: {}, transition: {} };
        for (const key of Object.keys(states[0])) { initial[key] ??= states[0][key]; hover.to[key] = goal(key); hover.transition[key] = time(a, frames, a.stagger, repeat); base[key] ??= time(a.back, a.back.keyframes.length > 2 ? no('The way back has several keyframes.', 'gsap') : [0, 1], 0); }
      } else {
        for (const key of Object.keys(states[0])) {
          if (key in shown) no('Two animations of this element change the same property.', 'gsap');
          initial[key] = states[0][key];
          shown[key] = goal(key);
          base[key] = time(a, frames, a.stagger, repeat);
          if (a.back) { if (a.back.keyframes.length > 2) no('The way back has several keyframes.', 'gsap'); back[key] = time(a.back, [0, 1], a.stagger); }
        }
      }
    }
  }
  /** One transition for all properties when they share it. */
  const join = (list) => { const each = Object.values(list); return each.every((v) => js(v) === js(each[0])) ? each[0] : list; };
  if (Object.keys(initial).length) props.push(`initial={${js(initial)}}`);
  if (Object.keys(shown).length) {
    const reveal = entrance?.type === 'reveal' ? entrance.trigger : null;
    if (reveal && group.some((a) => a.type === 'loop')) no('A loop and a reveal on one element need two elements in Motion.', 'gsap');
    const whole = hover ? base : join(base);
    if (!reveal) props.push(`animate={${js(shown)}}`, `transition={${js(whole)}}`);
    else {
      const { enter, leave } = reveal;
      const flat = entrance.keyframes.every((f) => !f.transform || transformParts(f.transform).every((p) => p.name === 'translateX'));
      const simple = enter.target === 'self' && !enter.offset && !enter.steady && flat && (!many || reveal.each) && (!leave || (leave.target === 'self' && leave.edge === 1 && !leave.view && !leave.offset)) && !Object.keys(back).length;
      if (simple) props.push(`whileInView={${js(shown)}}`, `viewport={${js({ once: reveal.once, ...(enter.edge ? { amount: enter.edge } : {}), ...(enter.view === 1 ? {} : { margin: `0px 0px -${num((1 - enter.view) * 100)}% 0px` }) })}}`, `transition={${js(whole)}}`);
      else {
        needs.add('line').add('useReached').add('useRef').add('useState').add('useEffect');
        const line = (t) => lineArgs(t, many && !reveal.each ? target.each[0] : undefined);
        const hidden = Object.fromEntries(Object.keys(shown).map((k) => [k, initial[k]]));
        const [there, home] = [js(whole), js(join(back))];
        hooks.push('const ref = useRef(null);', `const reached = useReached(ref, ${js({ enter: line(enter), leave: line(leave), once: reveal.once })});`);
        props.push('ref={ref}', `animate={reached ? ${js(shown)} : ${js(hidden)}}`, `transition={${Object.keys(back).length && home !== there ? `reached ? ${there} : ${home}` : there}}`);
      }
    }
  } else if (hover) props.push(`transition={${js(join(base))}}`);
  const tagOf = (tag) => (/^[a-z][a-z0-9]*$/i.test(tag) ? `motion.${tag}` : no('Custom elements need motion.create().', 'gsap'));
  const nameProps = ({ attrId, classes }) => [...(attrId ? [`id={${quote(attrId)}}`] : []), ...(classes?.length ? [`className={${quote(classes.join(' '))}}`] : [])];
  const outer = hover && hover.trigger.target !== 'self';
  if (hover) {
    const goal = js({ ...hover.to, transition: join(hover.transition) });
    if (!outer) props.push(`whileHover={${goal}}`);
    else if (Object.keys(shown).length) no('The hover of a parent and another animation need two elements in Motion.', 'gsap');
    else { props.shift(); props.push(`variants={{ rest: ${js(initial)}, hover: ${goal} }}`); }
  }
  // The style comes last and keeps what the element is given, because it would be lost otherwise.
  const last = Object.keys(style).length ? [`style={${js(style).replace('{ ', '{ ...props.style, ')}}`] : [];
  const element = (tag, list, after = []) => `    <${tagOf(tag)}\n${[...list, '{...props}', ...after].map((p) => `      ${p}`).join('\n')}\n    />`;
  const text = [...group.flatMap(describe), ...(many ? [`Use it ${target.count} times, with index 0 to ${target.count - 1}${target.each.every((s) => s[0] === '#') ? ` and the ids ${target.each.map((s) => s.slice(1)).join(', ')}` : ''}.`] : [])].map((l) => `// ${clean(l)}`);
  const fn = (title, args, body, hooks_ = []) => `export function ${title}(${args}) {\n${hooks_.map((h) => `  ${h}\n`).join('')}  return (\n${body}\n  );\n}`;
  const code = [text.join('\n') + '\n' + fn(name, many ? '{ index = 0, ...props }' : 'props', element(target.tag, [...nameProps(target), ...props], last), hooks)];
  if (outer) code.push(`// ${name} has to be inside this element.\n${fn(`${name}Area`, 'props', element(hover.trigger.tag, [...nameProps(hover.trigger), 'initial="rest"', 'animate="rest"', 'whileHover="hover"']))}`);
  return { needs, js: code.join('\n'), name, outer: Boolean(outer) };
}

// ---- files -------------------------------------------------------------------------------------------------------

const attempt = (fn, ...args) => {
  try { return fn(...args); } catch (error) { if (error instanceof Unsupported) return { unsupported: error.message, suggest: error.suggest }; throw error; }
};
const helpers = (needs) => Object.keys(HELPERS).filter((k) => needs.has(k)).map((k) => HELPERS[k]);
const joined = (parts) => new Set(parts.flatMap((p) => [...p.needs]));

function gsapFile(parts) {
  const needs = joined(parts);
  const head = ["import gsap from 'gsap';", ...(needs.has('ScrollTrigger') ? ["import { ScrollTrigger } from 'gsap/ScrollTrigger';", '', 'gsap.registerPlugin(ScrollTrigger);'] : [])];
  // GSAP measures the triggers again when the page loads, but not for code that runs later than that.
  const measure = parts.length > 1 && needs.has('ScrollTrigger') ? ['// The animations above can move each other.\nScrollTrigger.refresh();'] : [];
  return `${[head.join('\n'), ...helpers(needs), ...parts.map((p) => p.js), ...measure].join('\n\n')}\n`;
}
function motionFile(parts) {
  const needs = joined(parts);
  const react = ['useEffect', 'useRef', 'useState'].filter((n) => needs.has(n));
  const head = [...(react.length ? [`import { ${react.join(', ')} } from 'react';`] : []), `import { ${['motion', 'useScroll', 'useTransform'].filter((n) => needs.has(n)).join(', ')} } from 'motion/react';`];
  return `${[head.join('\n'), ...helpers(needs), ...parts.map((p) => p.js)].join('\n\n')}\n`;
}
const cssFiles = (parts) => {
  const calls = parts.filter((p) => p.js);
  return { css: `${parts.map((p) => p.css).join('\n\n')}\n`, js: calls.length ? `${[...helpers(joined(calls)), calls.map((p) => p.js).join('\n')].join('\n\n')}\n` : null };
};

/** The code of one animation among `all` of the page: { code } or { unsupported, suggest }. */
export function animationCode(a, format, all = [a]) {
  const write = (f) => (f === 'gsap' ? attempt(gsapOf, a, all) : attempt(f === 'css' ? cssOf : motionOf, [a]));
  const part = write(format);
  if (part.unsupported) {
    // Only name a format that can do it.
    const others = [part.suggest, 'gsap', 'css', 'motion'].filter((f, i, all) => f !== format && all.indexOf(f) === i);
    const able = others.find((f) => !write(f).unsupported);
    return { unsupported: part.unsupported, suggest: able ?? null };
  }
  if (format === 'gsap') return { code: gsapFile([part]) };
  if (format === 'motion') return { code: motionFile([part]) };
  const { css, js: script } = cssFiles([part]);
  return { code: script ? `<style>\n${css}</style>\n<script>\n${script}</script>\n` : css };
}

/** Animations of one screen size, those of the same elements together. `left` gets what the format cannot do. */
function group(animations, format, left) {
  const write = format === 'css' ? cssOf : motionOf;
  const groups = [];
  for (const a of animations) {
    const part = attempt(write, [a]);
    if (part.unsupported) { left.push({ a, ...animationCode(a, format, animations) }); continue; }
    const mates = groups.find((g) => g.paths === a.paths.join());
    const both = mates && attempt(write, [...mates.list, a]);
    if (both && !both.unsupported) { mates.list.push(a); mates.part = both; continue; }
    // In CSS a second rule for the same element would silently switch the first one off.
    const clash = format === 'css' && groups.find((g) => g.list.some((b) => switches(a) === switches(b) && b.paths.some((p) => a.paths.includes(p))));
    if (clash) left.push({ a, unsupported: `It shares an element with ${clash.list[0].id}, and CSS can only hold one of them.`, suggest: 'gsap' });
    else groups.push({ paths: a.paths.join(), list: [a], part });
  }
  return groups;
}
/** The components of Motion for React, with the animations each one plays. */
export const motionComponents = (animations) => group(animations, 'motion', []);
export { motionFile, raw, js, pascal, camel, clean };

/** All animations of one screen size: { files: { name: text }, left: [{ id, reason, suggest }] }. */
export function exportAll(animations, format) {
  const left = [];
  const parts = [];
  const leave = (a, { unsupported, suggest }) => left.push({ id: a.id, reason: unsupported, suggest });
  if (format === 'gsap') for (const a of animations) { const part = attempt(gsapOf, a, animations); if (part.unsupported) leave(a, part); else parts.push(part); }
  else {
    const rest = [];
    parts.push(...group(animations, format, rest).map((g) => g.part));
    for (const { a, ...why } of rest) leave(a, why);
  }
  const missing = left.map((l) => clean(`Left out: ${l.id}. ${l.reason}${l.suggest ? ` Use ${FORMATS[l.suggest]} instead.` : ''}`));
  const files = {};
  if (parts.length || missing.length) {
    if (format === 'css') {
      const { css, js: script } = cssFiles(parts);
      files['motion.css'] = missing.map((m) => `/* ${m} */\n`).join('') + css;
      if (script) files['motion-css.js'] = script;
    } else files[format === 'gsap' ? 'motion-gsap.js' : 'motion.jsx'] = missing.map((m) => `// ${m}\n`).join('') + (parts.length ? (format === 'gsap' ? gsapFile : motionFile)(parts) : '');
  }
  return { files, left };
}
