// Turns CSS values into number vectors that can be compared and interpolated, and back.
const fmt = (n) => String(Math.abs(n) < 5e-5 ? 0 : Number(n.toFixed(4)));

const FOUR_SIDES = {
  inset: ['top', 'right', 'bottom', 'left'],
  margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
};

export function parseDeclarations(text) {
  const out = new Map();
  let depth = 0;
  let quote = '';
  let start = 0;
  const push = (end) => {
    const part = text.slice(start, end);
    const i = part.indexOf(':');
    start = end + 1;
    if (i <= 0) return;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    // The browser folds four sides into one shorthand as soon as all are set, which would look like a change.
    const sides = FOUR_SIDES[name];
    const v = sides && !/[(!]/.test(value) ? value.split(/\s+/) : null;
    if (v) sides.forEach((side, k) => out.set(side, [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]][k]));
    else out.set(name, value);
  };
  for (let i = 0; i < (text?.length ?? 0); i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ';' && !depth) push(i);
  }
  if (text) push(text.length);
  return out;
}

export const joinDeclarations = (map) => [...map].map(([k, v]) => `${k}: ${v};`).join(' ');

function splitArgs(text) {
  const out = [];
  let depth = 0;
  let current = '';
  for (const c of text) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && !depth) { out.push(current.trim()); current = ''; } else current += c;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}
function functions(text) {
  const out = [];
  const pattern = /([a-z][\w-]*)\(/gi;
  let match;
  while ((match = pattern.exec(text))) {
    let depth = 1;
    let i = pattern.lastIndex;
    while (i < text.length && depth) { if (text[i] === '(') depth++; if (text[i] === ')') depth--; i++; }
    out.push({ name: match[1], args: splitArgs(text.slice(pattern.lastIndex, i - 1)) });
    pattern.lastIndex = i;
  }
  return out;
}

// A length is kept as [percent, pixels], because calc(-50% + 12px) needs both.
function length(text = '0') {
  let percent = 0;
  let px = 0;
  if (/^calc\(/.test(text)) {
    for (const [, sign, n, unit] of text.replace(/^calc\(/, '').matchAll(/([-+]\s)?\s*(-?[\d.]+(?:e-?\d+)?)(%|px)/g)) {
      const value = Number(n) * (sign?.startsWith('-') ? -1 : 1);
      if (unit === '%') percent += value; else px += value;
    }
    return [percent, px];
  }
  const m = /^(-?[\d.]+(?:e-?\d+)?)(%|px)?$/.exec(text);
  if (!m) return null;
  return m[2] === '%' ? [Number(m[1]), 0] : [0, Number(m[1])];
}
const degrees = (text) => {
  const m = /^(-?[\d.]+(?:e-?\d+)?)(deg|rad|turn|grad)?$/.exec(text);
  return m ? Number(m[1]) * ({ rad: 180 / Math.PI, turn: 360, grad: 0.9 }[m[2]] ?? 1) : null;
};

const IDENTITY = { translate: [0, 0, 0, 0, 0], scale: [1, 1, 1], rotate: [0], rotateX: [0], rotateY: [0], skewX: [0], skewY: [0], skew: [0, 0] };

function transformList(value) {
  const list = [];
  for (const { name, args } of functions(value)) {
    let entry;
    if (/^translate/.test(name)) {
      const axis = name.slice(9);
      const [x, y, z] = axis === 'X' ? [args[0]] : axis === 'Y' ? ['0', args[0]] : axis === 'Z' ? ['0', '0', args[0]] : args;
      const parts = [length(x), length(y), length(z)];
      if (parts.includes(null)) return null;
      entry = ['translate', [...parts[0], ...parts[1], parts[2][1]]];
    } else if (/^scale/.test(name)) {
      const axis = name.slice(5);
      const n = args.map(Number);
      entry = ['scale', axis === 'X' ? [n[0], 1, 1] : axis === 'Y' ? [1, n[0], 1] : axis === 'Z' ? [1, 1, n[0]] : [n[0], n[1] ?? n[0], n[2] ?? 1]];
    } else if (/^(rotate[XYZ]?|skew[XY]?)$/.test(name)) {
      const n = args.map(degrees);
      entry = [name === 'rotateZ' ? 'rotate' : name, name === 'skew' ? [n[0], n[1] ?? 0] : [n[0]]];
    } else {
      entry = [name, args.map((a) => parseFloat(a))];
    }
    if (entry[1].some((n) => n === null || Number.isNaN(n))) return null;
    list.push(entry);
  }
  return list;
}

const FILTER_IDENTITY = { blur: 0, brightness: 1, contrast: 1, saturate: 1, opacity: 1, grayscale: 0, 'hue-rotate': 0, invert: 0, sepia: 0 };
const filterList = (value) => {
  const list = functions(value).map(({ name, args }) => [name, [/%$/.test(args[0]) ? parseFloat(args[0]) / 100 : parseFloat(args[0])]]);
  return list.every(([name, [n]]) => name in FILTER_IDENTITY && !Number.isNaN(n)) ? list : null;
};

/** Pads every list to the longest one, so that "none" and shorter lists interpolate against it. */
function padLists(lists, identity) {
  const template = lists.reduce((a, b) => (b.length > a.length ? b : a), []);
  if (template.some(([name]) => !identity(name)) && lists.some((l) => l.length !== template.length)) return null;
  const out = [];
  for (const list of lists) {
    const row = [];
    let i = 0;
    for (const [name] of template) {
      if (list[i]?.[0] === name) row.push(...list[i++][1]); else row.push(...identity(name));
    }
    if (i !== list.length) return null;
    out.push(row);
  }
  return { names: template.map(([name, args]) => [name, args.length]), rows: out };
}

function alignTransforms(values) {
  const lists = values.map(transformList);
  if (lists.includes(null)) return null;
  const padded = padLists(lists, (name) => IDENTITY[name]);
  if (!padded) return null;
  const { names, rows } = padded;
  // Written in 2D and pixels where nothing else is used: shorter, and it does not force a compositor layer.
  const flags = [];
  let offset = 0;
  for (const [name, size] of names) {
    const used = (k, neutral) => rows.some((r) => Math.abs(r[offset + k] - neutral) > 1e-6);
    if (name === 'translate') flags.push({ px: used(0, 0), py: used(2, 0), z: used(4, 0), ax: used(1, 0), ay: used(3, 0) });
    else if (name === 'scale') flags.push({ z: used(2, 1), same: rows.every((r) => Math.abs(r[offset] - r[offset + 1]) < 1e-6) });
    else flags.push({});
    offset += size;
  }
  const len = (pct, px, hasPct, hasPx) => (hasPct && hasPx ? `calc(${fmt(pct)}% + ${fmt(px)}px)` : hasPct ? `${fmt(pct)}%` : `${fmt(px)}px`);
  const write = (v) => {
    let i = 0;
    return names.map(([name, size], k) => {
      const n = v.slice(i, i + size);
      const f = flags[k];
      i += size;
      if (name === 'translate') {
        const xy = `${len(n[0], n[1], f.px, f.ax)}, ${len(n[2], n[3], f.py, f.ay)}`;
        return f.z ? `translate3d(${xy}, ${fmt(n[4])}px)` : `translate(${xy})`;
      }
      if (name === 'scale') return f.z ? `scale3d(${n.map(fmt).join(', ')})` : f.same ? `scale(${fmt(n[0])})` : `scale(${fmt(n[0])}, ${fmt(n[1])})`;
      if (/^(rotate|skew)/.test(name)) return `${name}(${n.map((x) => fmt(x) + 'deg').join(', ')})`;
      return `${name}(${n.map(fmt).join(', ')}${name === 'perspective' ? 'px' : ''})`;
    }).join(' ') || 'none';
  };
  return { rows, write };
}

function alignFilters(values) {
  const lists = values.map(filterList);
  if (lists.includes(null)) return null;
  const padded = padLists(lists, (name) => (name in FILTER_IDENTITY ? [FILTER_IDENTITY[name]] : null));
  if (!padded) return null;
  const unit = (name) => (name === 'blur' ? 'px' : name === 'hue-rotate' ? 'deg' : '');
  return { rows: padded.rows, write: (v) => padded.names.map(([name], i) => `${name}(${fmt(v[i])}${unit(name)})`).join(' ') || 'none' };
}

function canonical(value) {
  return value
    .replace(/rgb\(([^()/]+)\)/g, (_, inner) => `rgba(${splitArgs(inner.includes(',') ? inner : inner.trim().split(/\s+/).join(',')).join(', ')}, 1)`)
    .replace(/\btransparent\b/g, 'rgba(0, 0, 0, 0)')
    .replace(/inset\(([^()]*?)(\s+round\s[^()]*)?\)/g, (all, sides, tail = '') => {
      const s = sides.trim().split(/\s+/);
      if (s.length > 4 || !s[0]) return all;
      const [a, b = a, c = a, d = b] = s;
      return `inset(${a} ${b} ${c} ${d}${tail})`;
    });
}
function alignGeneric(values) {
  const parsed = values.map((value) => {
    const numbers = [];
    const units = [];
    const template = canonical(value).replace(/(?<![\w#-])([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(%|[a-z]+)?/gi, (_, n, unit = '') => { numbers.push(Number(n)); units.push(unit); return '\u0000'; });
    return { template, numbers, units };
  });
  const [head] = parsed;
  if (!head.numbers.length || parsed.some((p) => p.template !== head.template)) return null;
  const units = [...head.units];
  for (const p of parsed) {
    for (let i = 0; i < units.length; i++) {
      if (p.units[i] === units[i] || p.numbers[i] === 0) continue;
      if (parsed.every((q) => q.units[i] !== units[i] || q.numbers[i] === 0)) units[i] = p.units[i];
      else return null;
    }
  }
  const pieces = head.template.split('\u0000');
  return { rows: parsed.map((p) => p.numbers), write: (v) => pieces.reduce((s, piece, i) => s + fmt(v[i - 1]) + units[i - 1] + piece) };
}

/** Gives all values of one property the same shape. Returns null when they cannot be interpolated. */
export function align(prop, values) {
  if (values.some((v) => typeof v !== 'string')) return null;
  if (prop === 'transform') return alignTransforms(values);
  if (prop === 'filter' || prop === 'backdrop-filter') return alignFilters(values);
  return alignGeneric(values);
}
