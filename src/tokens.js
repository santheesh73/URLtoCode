// Turns the counted styles of all pages and screen sizes into design tokens.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SIZES = ['desktop', 'tablet', 'mobile'];
const MOST = 32; // per group. A page with more values than that has no system in them, and rare ones only hide the rest
export const LICENCE = 'Check the licence of every font before you use it. Being on a web page does not make it free to use.';

const cut = (n, digits = 2) => Number(n.toFixed(digits));

// ---- colours -----------------------------------------------------------------------------------------------------

/** OKLab, in which equal distances look about equally different. */
export function oklab([r, g, b]) {
  const [x, y, z] = [r, g, b].map((c) => (Math.abs(c) <= 0.04045 ? c / 12.92 : Math.sign(c) * ((Math.abs(c) + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
  const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
  const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const SAME_COLOUR = 0.01; // half of what CSS Color 4 calls a just noticeable difference
const colourDistance = (a, b) => (Math.abs(a[3] - b[3]) > 0.01 ? Infinity : Math.hypot(...oklab(a).map((v, i) => v - oklab(b)[i])));
const chroma = (c) => Math.hypot(...oklab(c).slice(1));

/** "#rrggbb", with alpha where there is some. Colours outside sRGB keep the page's own notation. */
export function writeColour(channels, raw) {
  if (channels.slice(0, 3).some((c) => c < -0.002 || c > 1.002)) return raw;
  const [r, g, b] = channels.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255));
  const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  return channels[3] < 0.999 ? `rgb(${r} ${g} ${b} / ${cut(channels[3], 3)})` : hex;
}

// ---- grouping ----------------------------------------------------------------------------------------------------

/** Gathers the uses of one kind of value over all sizes. The weight is half area, half number of uses, each as a share of its size. */
function gather(uses, keyOf = (u) => u.value) {
  const groups = new Map();
  const totals = {};
  for (const u of uses) { const t = (totals[u.size] ??= { count: 0, area: 0 }); t.count += u.count; t.area += u.area; }
  for (const u of uses) {
    const key = keyOf(u);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { value: key, raws: new Set(), weight: 0, uses: {}, properties: new Map(), example: u.example, best: 0, list: [] });
    const t = totals[u.size];
    const weight = (u.count / t.count + (t.area ? u.area / t.area : u.count / t.count)) / 2;
    g.raws.add(u.value);
    g.weight += weight;
    g.uses[u.size] = (g.uses[u.size] ?? 0) + u.count;
    g.properties.set(u.prop, (g.properties.get(u.prop) ?? 0) + weight);
    g.list.push(u);
    if (weight > g.best) { g.best = weight; g.example = u.example; }
  }
  return [...groups.values()].sort((a, b) => b.weight - a.weight || (a.value < b.value ? -1 : 1));
}

/** Joins values that are nearly the same with the one that is used more. Values the page itself names apart stay apart. */
function merge(groups, distance, limit, unit, variableOf, merged, label) {
  const kept = [];
  for (const g of groups) {
    const own = variableOf(g);
    const near = kept.map((k) => [distance(k, g), k]).filter(([d, k]) => d <= limit && !(own && variableOf(k) && own !== variableOf(k))).sort((a, b) => a[0] - b[0])[0];
    if (!near) { kept.push(g); continue; }
    const [d, into] = near;
    into.weight += g.weight;
    for (const [size, n] of Object.entries(g.uses)) into.uses[size] = (into.uses[size] ?? 0) + n;
    for (const [prop, w] of g.properties) into.properties.set(prop, (into.properties.get(prop) ?? 0) + w);
    into.list.push(...g.list);
    merged.push({ group: label, value: g.value, into: into.value, difference: `${cut(d, 4)}${unit}` });
  }
  return kept.sort((a, b) => b.weight - a.weight);
}

// ---- names -------------------------------------------------------------------------------------------------------

const SAFE = /^--[a-z_][\w-]*$/i;
/** Hands out each name once, the page's own first. */
function namer(variables) {
  const taken = new Set();
  const claim = (name) => !taken.has(name) && Boolean(taken.add(name));
  /** The variable that the page uses for this value, best first. */
  const candidates = (kind, values) => {
    const found = new Map();
    for (const v of variables) if (v.kind === kind && values.has(v.value) && SAFE.test(v.name)) { const f = found.get(v.name) ?? { name: v.name, uses: 0, sizes: new Set() }; f.uses += v.uses; f.sizes.add(v.size); found.set(v.name, f); }
    return [...found.values()].sort((a, b) => b.uses - a.uses || a.name.length - b.name.length || (a.name < b.name ? -1 : 1));
  };
  return {
    candidates,
    name(kind, group, fallback) {
      for (const { name, sizes } of candidates(kind, group.raws)) {
        // Where a variable changes with the screen, its plain name stays with the largest one.
        const main = SIZES.find((s) => variables.some((v) => v.name === name && v.size === s));
        if (sizes.has(main) && claim(name)) return { name, own: true };
        const only = SIZES.find((s) => sizes.has(s));
        if (claim(`${name}-${only}`)) return { name: `${name}-${only}`, own: true };
      }
      for (let i = 1; ; i++) { const name = `--${fallback}${i > 1 ? `-${i}` : ''}`; if (claim(name)) return { name, own: false }; }
    },
  };
}

const STEPS = { below: ['sm', 'xs', '2xs', '3xs', '4xs', '5xs', '6xs'], above: ['lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl', '8xl', '9xl', '10xl', '11xl', '12xl'] };
const step = (i, base) => (i === base ? 'base' : i < base ? STEPS.below[base - i - 1] ?? `min-${base - i}` : STEPS.above[i - base - 1] ?? `max-${i - base}`);
const WEIGHTS = { 100: 'thin', 200: 'extralight', 300: 'light', 400: 'normal', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extrabold', 900: 'black' };
const slug = (text) => text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

// ---- fonts -------------------------------------------------------------------------------------------------------

const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-\w+(-\w+)?|math|emoji|-apple-system|blinkmacsystemfont)$/i;
const splitFamilies = (stack) => (stack.match(/"[^"]*"|'[^']*'|[^,]+/g) ?? []).map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);

/** Every first choice of a font stack, with the place it came from. */
function fontList(families, records) {
  const faces = records.flatMap((r) => r.faces);
  const loaded = records.flatMap((r) => r.loaded);
  const out = new Map();
  for (const { value } of families) {
    const names = splitFamilies(value);
    const isLoaded = (n) => loaded.some((f) => f.family === n);
    for (const name of names.slice(0, Math.max(1, names.findIndex(isLoaded) + 1))) {
      if (out.has(name)) continue;
      const own = faces.filter((f) => f.family === name);
      const files = [...new Set(own.flatMap((f) => [...f.src.matchAll(/url\(\s*["']?([^"')]+)/g)].map(([, u]) => { try { return u.startsWith('data:') ? 'inside the stylesheet' : new URL(u, f.base).href; } catch { return null; } }).filter(Boolean)))];
      const source = own.length ? (isLoaded(name) ? 'file' : 'file, not loaded') : GENERIC.test(name) ? 'generic' : 'system';
      out.set(name, { name, source, files: files.slice(0, 12), weights: [...new Set(own.map((f) => f.weight))] });
    }
  }
  return [...out.values()];
}

// ---- tokens ------------------------------------------------------------------------------------------------------

/** Durations and easings of everything that moves, from the recording. */
function motionUses(pages) {
  const out = [];
  for (const page of pages) {
    for (const [size, { motion }] of Object.entries(page.views)) {
      if (!motion) continue;
      const add = (t, n, id) => {
        if (!(t.duration > 0)) return;
        const example = motion.els[id]?.label ?? 'element';
        const more = { size, count: n, area: n, example };
        out.push({ kind: 'time', value: Math.round(t.duration), prop: 'duration', ...more });
        if (t.easing && t.ease !== 'sampled' && !(t.keyframes?.length > 2)) out.push({ kind: 'easing', value: t.easing.replace(/[\d.]+(?=%)/g, (p) => String(cut(Number(p)))), prop: t.ease && !/^(custom|linear\()/.test(t.ease) ? t.ease : 'easing', ...more });
      };
      for (const t of motion.tracks) { const ids = t.ids ?? [t.id]; add(t, ids.length, ids[0]); if (t.back) add(t.back, ids.length, ids[0]); }
      for (const n of motion.events) add(n, 1, n.id);
      for (const c of motion.clicks ?? []) for (const o of c.on) for (const m of o.moves) add(m, 1, -1);
    }
  }
  return out;
}

/** The tokens of all pages of a run. */
export function designTokens(pages) {
  const records = pages.flatMap((page) => Object.entries(page.views).filter(([, v]) => v.styles).map(([size, v]) => ({ size, ...v.styles })));
  const colours = Object.assign({}, ...records.map((r) => r.colours));
  const channelsOf = (raw) => colours[raw];
  const hex = (raw) => (channelsOf(raw) ? writeColour(channelsOf(raw), raw) : null);
  const variables = records.flatMap((r) => r.variables.map((v) => ({ ...v, size: r.size, value: v.kind === 'colour' ? v.value : v.kind === 'time' ? String(Math.round(parseFloat(v.value) * 1000)) : v.value })))
    .map((v) => (v.kind === 'colour' ? { ...v, value: hex(v.value) } : v)).filter((v) => v.value);
  const names = namer(variables);
  const merged = [];
  const leftOut = {};
  const ofKind = (kind) => records.flatMap((r) => r.uses.filter((u) => u.kind === kind).map((u) => ({ ...u, size: r.size })));
  const variableOf = (kind) => (g) => names.candidates(kind, g.raws)[0]?.name;
  const limit = (label, groups) => { if (groups.length > MOST) leftOut[label] = groups.length - MOST; return groups.slice(0, MOST); };
  const facts = (g) => ({ uses: g.uses, properties: [...g.properties].sort((a, b) => b[1] - a[1]).map(([p]) => p), example: g.example });
  const number = (g) => parseFloat(g.value);
  const between = (a, b) => Math.abs(number(a) - number(b));

  // Colours. A role is where a colour has its largest share, and an accent is a vivid colour on things to click or in small doses.
  const colourUses = ofKind('colour').map((u) => ({ ...u, raw: u.value, value: hex(u.value) })).filter((u) => u.value);
  const channels = new Map(colourUses.map((u) => [u.value, channelsOf(u.raw)]));
  const painted = merge(gather(colourUses), (a, b) => colourDistance(channels.get(a.value), channels.get(b.value)), SAME_COLOUR, ' in OKLab', variableOf('colour'), merged, 'colours');
  const PART = { canvas: 'background', 'background-color': 'surface', 'background-image': 'surface', color: 'text', fill: 'surface', stroke: 'border', 'border-color': 'border' };
  const totals = {};
  const pageArea = {};
  for (const u of colourUses) { totals[PART[u.prop]] = (totals[PART[u.prop]] ?? 0) + u.area; if (u.prop === 'canvas') pageArea[u.size] = (pageArea[u.size] ?? 0) + u.area; }
  const coloursOut = limit('colours', painted).map((g) => {
    const parts = {};
    for (const u of g.list) parts[PART[u.prop]] = (parts[PART[u.prop]] ?? 0) + u.area / (totals[PART[u.prop]] || 1);
    const roles = Object.entries(parts).sort((a, b) => b[1] - a[1]).map(([r]) => r);
    if (roles.includes('background')) roles.sort((a, b) => (b === 'background') - (a === 'background'));
    const vivid = chroma(channels.get(g.value)) > 0.07;
    const filled = g.list.filter((u) => PART[u.prop] === 'surface').reduce((n, u) => n + u.area / (pageArea[u.size] || 1), 0) / SIZES.length;
    if (vivid && !roles.includes('background') && filled < 0.15 && (g.list.some((u) => u.interactive) || roles[0] !== 'text')) roles.unshift('accent');
    return { group: g, roles };
  });
  // The first of each role gets the plain name, so the names are given out in order of use.
  const colourTokens = coloursOut.map(({ group, roles }) => { const { name, own } = names.name('colour', group, `color-${roles[0]}`); return { name, value: group.value, role: roles[0], roles, own, ...facts(group) }; });

  const families = gather(ofKind('family'));
  const familyTokens = limit('fontFamilies', families).map((g) => { const { name, own } = names.name('family', g, `font-${slug(splitFamilies(g.value)[0] ?? '') || 'family'}`); return { name, value: g.value, own, ...facts(g) }; });

  const sizes = limit('fontSizes', merge(gather(ofKind('size')), between, 1, 'px', variableOf('size'), merged, 'fontSizes'));
  // Running text is what covers the most area among the sizes people read at.
  const body = sizes.find((g) => number(g) >= 12 && number(g) <= 22) ?? sizes[0];
  const scale = [...sizes].sort((a, b) => number(a) - number(b));
  const sizeTokens = scale.map((g, i) => { const { name, own } = names.name('size', g, `text-${step(i, scale.indexOf(body))}`); return { name, value: g.value, own, ...facts(g) }; });

  const byValue = (groups) => [...groups].sort((a, b) => number(a) - number(b));
  const simple = (kind, label, groups, fallback) => limit(label, groups).map((g, i, all) => { const { name, own } = names.name(kind, g, fallback(g, i, all)); return { name, value: g.value, own, ...facts(g) }; });
  const weightTokens = simple('weight', 'fontWeights', byValue(gather(ofKind('weight'))), (g) => `font-weight-${WEIGHTS[g.value] ?? g.value}`);
  const lineTokens = simple('line', 'lineHeights', byValue(merge(gather(ofKind('line')), between, 0.02, '', variableOf('line'), merged, 'lineHeights')), (g) => `leading-${g.value.replace('.', '-')}`);
  const often = (label, groups) => { const kept = limit(label, groups); return byValue(kept); };
  const spaceTokens = simple('space', '', often('spacing', merge(gather(ofKind('space')), between, 1, 'px', variableOf('space'), merged, 'spacing')), (g, i) => `space-${i + 1}`);
  const middle = (i, all) => { const base = Math.floor((all.length - 1) / 2); return i === base ? 'md' : step(i, base); };
  const radii = often('radii', merge(gather(ofKind('radius')), (a, b) => (/px$/.test(a.value) && /px$/.test(b.value) ? between(a, b) : Infinity), 1, 'px', variableOf('radius'), merged, 'radii'));
  const pill = (g) => /%$/.test(g.value) ? number(g) >= 50 : number(g) >= 999;
  const corners = radii.filter((g) => !pill(g));
  const radiusTokens = [...corners, ...radii.filter(pill)].map((g) => { const { name, own } = names.name('radius', g, `radius-${pill(g) ? 'full' : middle(corners.indexOf(g), corners)}`); return { name, value: g.value, own, ...facts(g) }; });
  const blur = (g) => Math.max(...[...g.value.matchAll(/(-?[\d.]+)px/g)].map((m) => Number(m[1])));
  const shadowTokens = simple('shadow', '', limit('shadows', gather(ofKind('shadow'))).sort((a, b) => blur(a) - blur(b)), (g, i, all) => `shadow-${middle(i, all)}`);

  const moves = motionUses(pages);
  const times = merge(gather(moves.filter((m) => m.kind === 'time'), (u) => String(u.value)), between, 20, ' ms', variableOf('time'), merged, 'durations');
  const timeTokens = often('durations', times).map((g) => { g.raws = new Set([...g.raws].map(String)); const { name, own } = names.name('time', g, `duration-${g.value}`); return { name, value: `${g.value}ms`, own, ...facts(g) }; });
  const easingTokens = simple('easing', 'easings', gather(moves.filter((m) => m.kind === 'easing')), (g) => { const title = [...g.properties.keys()].find((p) => p !== 'easing'); return title ? `ease-${slug(title.replace(/^ease-?/, '')) || 'default'}` : /^[a-z-]+$/.test(g.value) ? `ease-${g.value.replace(/^ease-?/, '') || 'default'}` : 'ease-custom'; });

  // "max-width: 767px" and "min-width: 768px" are the same border between two layouts.
  const points = new Map();
  for (const { size, breakpoints } of records) {
    for (const { side, at, rules } of breakpoints) {
      const from = side === 'min' ? at : Number.isInteger(at) ? at + 1 : Math.ceil(at);
      const p = points.get(from) ?? { from, queries: new Set(), rules: 0, sizes: new Set() };
      p.queries.add(`${side}-width: ${at}px`);
      p.rules = Math.max(p.rules, rules);
      points.set(from, p);
    }
  }
  const joined = [];
  for (const p of [...points.values()].sort((a, b) => b.rules - a.rules)) {
    const near = joined.find((k) => Math.abs(k.from - p.from) <= 1);
    if (!near) { joined.push(p); continue; }
    for (const q of p.queries) near.queries.add(q);
    merged.push({ group: 'breakpoints', value: `${p.from}px`, into: `${near.from}px`, difference: `${cut(Math.abs(near.from - p.from))}px` });
  }
  joined.sort((a, b) => a.from - b.from);
  const widthName = (from) => (from < 520 ? 'xs' : from < 700 ? 'sm' : from < 900 ? 'md' : from < 1160 ? 'lg' : from < 1400 ? 'xl' : '2xl');
  const breakpointTokens = joined.map((p) => { const { name } = names.name('', { raws: new Set(), value: `${p.from}px` }, `breakpoint-${widthName(p.from)}`); return { name, value: `${p.from}px`, queries: [...p.queries], rules: p.rules }; });

  return {
    pages: pages.map((p) => p.finalUrl),
    colors: colourTokens, fontFamilies: familyTokens, fontSizes: sizeTokens, fontWeights: weightTokens, lineHeights: lineTokens, spacing: spaceTokens, radii: radiusTokens, shadows: shadowTokens,
    breakpoints: breakpointTokens, durations: timeTokens, easings: easingTokens, fonts: fontList(families, records), fontNote: LICENCE, merged, leftOut,
  };
}

// ---- files -------------------------------------------------------------------------------------------------------

const TITLES = { colors: 'Colours', fontFamilies: 'Font families', fontSizes: 'Type scale', fontWeights: 'Font weights', lineHeights: 'Line heights', spacing: 'Spacing', radii: 'Corner radii', shadows: 'Shadows', durations: 'Durations', easings: 'Easings' };

export function tokensCss(tokens) {
  const parts = Object.entries(TITLES).filter(([key]) => tokens[key].length).map(([key, title]) => `  /* ${title} */\n${tokens[key].map((t) => `  ${t.name}: ${t.value};${t.role ? ` /* ${t.role} */` : ''}`).join('\n')}`);
  const widths = tokens.breakpoints.map((b) => `     ${b.name.slice(2)}: ${b.value}`);
  return `/* Design tokens, taken from the computed styles of the page. Edit the names as you like. */\n:root {\n${parts.join('\n\n')}\n}\n${widths.length ? `\n/* Breakpoints. Media queries cannot read variables, so write the width itself.\n${widths.join('\n')} */\n` : ''}`;
}

/** A theme for Tailwind CSS 4. Its utilities come from the first part of each name. */
export function tailwindTheme(tokens) {
  const SPACES = { colors: 'color', fontFamilies: 'font', fontSizes: 'text', fontWeights: 'font-weight', lineHeights: 'leading', spacing: 'spacing', radii: 'radius', shadows: 'shadow', breakpoints: 'breakpoint', easings: 'ease' };
  const seen = new Set();
  const lines = Object.entries(SPACES).flatMap(([key, space]) => tokens[key].map((t) => {
    const rest = t.name.slice(2).replace(new RegExp(`^(${space}|${{ color: 'colou?r', spacing: 'space', leading: 'line-height|lh', radius: 'rounded', ease: 'easing', text: 'font-size|size' }[space] ?? space})-`), '');
    let name = `--${space}-${rest}`;
    for (let i = 2; seen.has(name); i++) name = `--${space}-${rest}-${i}`;
    seen.add(name);
    return `  ${name}: ${t.value};`;
  }));
  const times = tokens.durations.map((t) => `   ${t.value}: duration-[${t.value}]`);
  return `/* Theme for Tailwind CSS 4. Import it after "tailwindcss". */\n@theme {\n${lines.join('\n')}\n}\n${times.length ? `\n/* Tailwind has no names for durations. Write them like this:\n${times.join('\n')} */\n` : ''}`;
}

export const tokenFiles = (tokens) => ({ 'tokens.css': tokensCss(tokens), 'tokens.json': `${JSON.stringify(tokens, null, 1)}\n`, 'tailwind.css': tailwindTheme(tokens) });

export async function writeTokens(tokens, dir) {
  await mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(tokenFiles(tokens))) await writeFile(path.join(dir, name), text);
}
