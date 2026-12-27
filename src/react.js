// Turns the rebuild into a Vite project with React components.
// Everything from the page is untrusted: text, attributes and names leave this file as quoted strings or as checked identifiers.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildRebuild } from './build.js';
import { camel, clean, js, raw as jsRaw, motionComponents, motionFile, pascal } from './export.js';
import { motionModel } from './model.js';
import { relativeLink, rewriteCss } from './rewrite.js';
import { insideRoot } from './store.js';
import { tokensCss } from './tokens.js';
import { align, parseDeclarations } from './values.js';

// Tested together. The project pins them.
export const VERSIONS = { motion: '15.0.3', react: '19.3.1', 'react-dom': '19.3.1', vite: '8.4.6' };
const SIZES = ['desktop', 'tablet', 'mobile'];
const BODY = 'html > body:nth-of-type(1)';

class Code { constructor(text) { this.text = text; } }
const code = (text) => new Code(text);
const show = (v) => (v instanceof Code ? v.text : js(v));

// ---- CSS ---------------------------------------------------------------------------------------------------------

/** Calls `change(name, value, rules)` for every declaration and puts what it returns in place of the value. */
export function mapDeclarations(css, change) {
  let out = '';
  let start = 0; // of the current declaration or selector
  const rules = [];
  const finish = (end) => {
    const text = css.slice(start, end);
    const m = /^((?:\s|\/\*[\s\S]*?\*\/)*)([\w-]+)(\s*:\s*)([\s\S]*?)(\s*(?:!important\s*)?)$/.exec(text);
    out += m && rules.length ? m[1] + m[2] + m[3] + change(m[2].startsWith('--') ? m[2] : m[2].toLowerCase(), m[4], rules) + m[5] : text;
  };
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\\') i++;
    else if (c === '/' && css[i + 1] === '*') { const end = css.indexOf('*/', i + 2); i = end < 0 ? css.length : end + 1; } else if (c === '"' || c === "'") { for (i++; i < css.length && css[i] !== c; i++) if (css[i] === '\\') i++; } else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (!depth && (c === '{' || c === '}' || c === ';')) {
      if (c === '{') { out += css.slice(start, i); rules.push(css.slice(start, i).replace(/\/\*[\s\S]*?\*\//g, '').trim()); } else finish(i);
      if (c === '}') rules.pop();
      out += c;
      start = i + 1;
    }
  }
  finish(css.length);
  return out;
}

const hexOf = (text) => {
  const hex = /^#([\da-f]{3,8})$/i.exec(text)?.[1].toLowerCase();
  if (hex) return hex.length === 3 ? `#${[...hex].map((c) => c + c).join('')}` : hex.length === 6 ? `#${hex}` : null;
  const n = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)\s*(?:[,/]\s*([\d.]+)\s*)?\)$/i.exec(text);
  if (!n) return null;
  return n[4] === undefined || Number(n[4]) === 1 ? `#${n.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : `rgb(${n[1]} ${n[2]} ${n[3]} / ${Number(n[4])})`;
};
const stack = (text) => text.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '').toLowerCase()).join();

/** Returns a function that writes the design tokens into a stylesheet, wherever a value is exactly the same. */
export function tokenWriter(tokens, sheets) {
  // A variable that the page sets in several places may mean something else further down, so only constants are used.
  const set = new Map();
  for (const css of sheets) mapDeclarations(css, (name, value, rules) => { if (name.startsWith('--')) { const at = set.get(name) ?? []; at.push(rules.length === 1 && /^(:root|html)$/.test(rules[0])); set.set(name, at); } return value; });
  const table = (list, key = (v) => v) => new Map(list.filter((t) => { const at = set.get(t.name); return !at || (at.length === 1 && at[0]); }).map((t) => [key(t.value), t.name]));
  const colours = table(tokens.colors, (v) => hexOf(v) ?? v);
  const families = table(tokens.fontFamilies, stack);
  const whole = { 'font-size': table(tokens.fontSizes), 'font-weight': table(tokens.fontWeights, (v) => ({ 400: 'normal', 700: 'bold' }[v] ?? v)), 'line-height': table(tokens.lineHeights), 'transition-duration': table(tokens.durations, parseFloat), 'animation-duration': table(tokens.durations, parseFloat) };
  const spaces = table(tokens.spacing);
  const radii = table(tokens.radii);
  const use = (name) => `var(${name})`;
  const each = (value, map) => (/[(),/]/.test(value) ? value : value.replace(/\S+/g, (v) => (map.has(v) ? use(map.get(v)) : v)));
  return (css) => mapDeclarations(css, (name, value, rules) => {
    if (name.startsWith('--') || rules.some((r) => /^@(font-face|property|counter-style|font-palette)/i.test(r))) return value;
    if (name === 'font-family') return families.has(stack(value)) ? use(families.get(stack(value))) : value;
    if (whole[name]) {
      const key = name === 'font-weight' ? { 400: 'normal', 700: 'bold' }[value] ?? value : /duration/.test(name) ? parseFloat(value) * (/\dms$/.test(value) ? 1 : 1000) : value;
      return whole[name].has(key) ? use(whole[name].get(key)) : value;
    }
    if (/^(padding|margin)(-|$)|^((row|column)-)?gap$/.test(name)) return each(value, spaces);
    if (/^border(-\w+)*-radius$/.test(name)) return each(value, radii);
    if (/color$|^background(-image)?$|^border|^outline|shadow$|^(fill|stroke)$/.test(name)) return value.replace(/"[^"]*"|'[^']*'|url\([^)]*\)|#[\da-f]{3,8}\b|rgba?\([^()]*\)/gi, (v) => (colours.has(hexOf(v)) ? use(colours.get(hexOf(v))) : v));
    return value;
  });
}

// ---- names -------------------------------------------------------------------------------------------------------

const identifier = (text, words = 4) => pascal(text.normalize('NFKD').replace(/[^\w\s-]/g, '').replace(/_/g, ' ').trim().split(/[\s-]+/).filter(Boolean).slice(0, words).map((w) => w.replace(/^[A-Z]+$/, (s) => s.toLowerCase())).join('-')).slice(0, 48).replace(/^\d/, 'A$&');
const RESERVED = 'App Fragment Array Object String Number Boolean Map Set Date Error Promise Symbol Infinity NaN ShadowHost Element Node Text Image Math JSON'.split(' ');
class Names {
  constructor(taken = RESERVED) { this.taken = new Set(taken); }
  claim(name) { let out = name; for (let i = 2; this.taken.has(out); i++) out = `${name}${i}`; this.taken.add(out); return out; }
}

// ---- the tree ----------------------------------------------------------------------------------------------------

const isElement = (n) => n.type === 'tag' || n.type === 'style' || n.type === 'script';
const shadowOf = (node) => node.children.find((c) => c.name === 'template' && c.attribs.shadowrootmode);
const inner = (template) => (template.children[0]?.type === 'root' ? template.children[0].children : template.children);
const kids = (node) => node.children.filter((c) => isElement(c) && !(c.name === 'template' && c.attribs.shadowrootmode));
const every = (node, visit) => { visit(node); for (const c of node.children ?? []) if (isElement(c)) every(c, visit); };
const textOf = (node) => (node.type === 'text' ? node.data : (node.children ?? []).map(textOf).join(''));

/** Labels each element with its path and each text with what its white space is worth. Order as in the snapshot. */
function annotate(body, spaces) {
  let at = 0;
  const walk = (nodes, here) => {
    const counts = {};
    for (const n of nodes) {
      if (n.type === 'text') { n.worth = spaces[at++] ?? '2'; continue; }
      if (!isElement(n)) continue;
      counts[n.name] = (counts[n.name] ?? 0) + 1;
      n.path = `${here}${n.name.replace(/[^\w-]/g, '\\$&')}:nth-of-type(${counts[n.name]})`;
      if (/^(style|script|textarea|template|iframe|noembed|noframes|xmp|plaintext)$/.test(n.name)) continue;
      const shadow = shadowOf(n);
      if (shadow) walk(inner(shadow), `${n.path} >>> `);
      walk(n.children.filter((c) => c !== shadow), `${n.path} > `);
    }
  };
  body.path = BODY;
  walk(body.children, `${BODY} > `);
  return at === spaces.length;
}

// ---- attributes --------------------------------------------------------------------------------------------------

const RENAMED = Object.fromEntries('className:class htmlFor:for acceptCharset:accept-charset httpEquiv:http-equiv accessKey allowFullScreen autoCapitalize autoComplete autoCorrect autoFocus autoPlay cellPadding cellSpacing charSet colSpan contentEditable controlsList crossOrigin dateTime disablePictureInPicture disableRemotePlayback encType enterKeyHint fetchPriority formNoValidate frameBorder hrefLang imageSizes imageSrcSet inputMode isMap itemID itemProp itemRef itemScope itemType marginHeight marginWidth maxLength minLength noModule noValidate playsInline popoverTarget popoverTargetAction radioGroup readOnly referrerPolicy rowSpan spellCheck srcDoc srcLang srcSet tabIndex useMap vAlign bgColor xlinkHref:xlink:href xmlnsXlink:xmlns:xlink xmlSpace:xml:space xmlLang:xml:lang'
  .split(' ').map((p) => { const i = p.indexOf(':'); return i < 0 ? [p.toLowerCase(), p] : [p.slice(i + 1), p.slice(0, i)]; }));
const SVG_NAMES = /^(accent-height|alignment-baseline|arabic-form|baseline-shift|cap-height|clip-path|clip-rule|color-interpolation|color-interpolation-filters|color-profile|color-rendering|dominant-baseline|enable-background|fill-opacity|fill-rule|flood-color|flood-opacity|font-family|font-size|font-size-adjust|font-stretch|font-style|font-variant|font-weight|glyph-name|image-rendering|letter-spacing|lighting-color|marker-end|marker-mid|marker-start|paint-order|pointer-events|shape-rendering|stop-color|stop-opacity|stroke-dasharray|stroke-dashoffset|stroke-linecap|stroke-linejoin|stroke-miterlimit|stroke-opacity|stroke-width|text-anchor|text-decoration|text-rendering|transform-origin|unicode-bidi|vector-effect|word-spacing|writing-mode)$/;
const FLAGS = new Set('allowFullScreen async autoFocus autoPlay checked controls default defaultChecked defer disabled disablePictureInPicture disableRemotePlayback formNoValidate hidden inert isMap itemScope loop multiple muted noModule noValidate open playsInline readOnly required reversed selected'.split(' '));
const propName = (name) => RENAMED[name] ?? (SVG_NAMES.test(name) ? camel(name) : name);
/** Names that a component of Motion takes for its own. */
const MOTION_PROPS = /^(initial|animate|exit|transition|variants|viewport|custom|inherit|values|index|layout.*|drag.*|while.*|on.*)$/;

/** The style attribute as an object, or null where React would lose something. */
function styleObject(text, without = null) {
  if (/!important/i.test(text)) return null;
  const drop = (k) => without && (without.has(k) || (without.has('transform') && /^(translate|rotate|scale)$/.test(k)));
  return Object.fromEntries([...parseDeclarations(text)].filter(([k]) => !drop(k)).map(([k, v]) => [k.startsWith('--') ? k : camel(k.replace(/^-ms-/, 'ms-')), v]));
}
/** One attribute as [name, value] of a React element. */
function property(node, name, value, without) {
  const tag = node.name;
  if (/^on/i.test(name) || !/^[\w:.-]+$/.test(name) || name === 'action' || name === 'formaction') return null;
  if (name === 'style') { const style = styleObject(value, without); return style ? (Object.keys(style).length ? ['style', style] : null) : ['ref', code(`styleText(${js(value)})`)]; }
  let prop = tag.includes('-') && name !== 'class' ? name : propName(name);
  if (tag === 'input' && prop === 'checked') prop = 'defaultChecked';
  if (tag === 'input' && prop === 'value' && !/^(checkbox|radio|button|submit|reset|hidden|image)$/i.test(node.attribs.type ?? '')) prop = 'defaultValue';
  if (prop === 'contentEditable') return [prop, value === '' ? 'true' : value];
  if (FLAGS.has(prop) && !tag.includes('-') && !(prop === 'hidden' && value === 'until-found')) return [prop, true];
  return [prop, value];
}

const pick = (values) => { const list = Object.entries(values); return list.every(([, v]) => v === list[0][1]) ? list[0][1] : `bySize({ ${list.map(([s, v]) => `${s}: ${v}`).join(', ')} })`; };
/** Attribute of a tag: name="text" where that is safe, else name={code}. */
const written = (name, value) => {
  if (value === 'true') return name;
  if (/^'[^'"\\&{}\n]*'$/.test(value)) return `${name}="${value.slice(1, -1)}"`;
  return `${name}={${value}}`;
};

// ---- one page of one structure ------------------------------------------------------------------------------------

/** Writes the components of a page. `shared` holds the motion components, `differences` the attributes that change with the size. */
function writePage({ $, spaces, sizes, attrs, motionOf, folder, log }) {
  const body = $('body')[0];
  if (!annotate(body, spaces)) log('The white space of this page could not be matched, so all of it was kept.');
  const names = new Names([...RESERVED, ...motionOf.names]);
  const files = new Map();
  let sections = 0;

  // ---- elements
  const attribsAt = (node, size) => { const more = attrs[size]?.[node.path]; return more ? Object.fromEntries(Object.entries({ ...node.attribs, ...more }).filter(([, v]) => v !== null)) : node.attribs; };
  /** All properties of an element as name -> code. A value that is undefined at one size is left out there. */
  function propsOf(node, use) {
    const by = Object.fromEntries(sizes.map((size) => [size, new Map()]));
    const styles = {};
    for (const size of sizes) {
      const own = attribsAt(node, size);
      const without = motionOf.at(node.path, size)?.properties ?? null;
      for (const [name, value] of Object.entries(own)) {
        if (name === 'shadowrootmode') continue;
        const p = property(node, name, value, without);
        if (!p) continue;
        const text = show(p[1]);
        if (p[1] instanceof Code) use.dom.add('styleText');
        by[size].set(p[0], text);
        if (p[0] === 'style') styles[size] = p[1];
      }
    }
    const out = new Map();
    // Where every size sets the same style properties, only the values that differ are asked for by size.
    const keys = Object.keys(styles[sizes[0]] ?? {});
    const merged = keys.length && sizes.every((s) => styles[s] && Object.keys(styles[s]).join() === keys.join())
      ? js(Object.fromEntries(keys.map((k) => [k, jsRaw(pick(Object.fromEntries(sizes.map((s) => [s, js(styles[s][k])]))))]))) : null;
    for (const name of new Set(sizes.flatMap((s) => [...by[s].keys()]))) {
      const value = pick(Object.fromEntries(sizes.map((s) => [s, by[s].get(name) ?? 'undefined'])));
      if (value.startsWith('bySize(')) use.dom.add('bySize');
      out.set(name, name === 'style' && merged ? merged : value);
    }
    if (out.has('contentEditable')) out.set('suppressContentEditableWarning', 'true');
    if (node.name === 'select') {
      const chosen = $(node).find('option[selected]').toArray().map((o) => o.attribs.value ?? textOf(o).trim());
      if (chosen.length) out.set('defaultValue', 'multiple' in node.attribs ? js(chosen) : js(chosen.at(-1)));
    }
    if (node.name === 'option') out.delete('selected');
    if (node.name === 'textarea') out.set('defaultValue', js(textOf(node)));
    return out;
  }
  const literal = (text, worth) => (worth === '2' ? text : text.replace(/[ \t\n\r\f]+/g, ' '));
  /** Text between tags. Whatever could be read as code is written as a string. */
  const words = (text) => (/^[^{}<>&\\\n]*$/.test(text) && text.trim() && !/^\s|\s$|\s\s/.test(text) && !/^\/[/*]/.test(text) ? text : null);

  /** One element as lines. `slot` lets a list put a property in place of a value. */
  function element(node, use, slot = null) {
    const props = propsOf(node, use);
    for (const name of slot?.names(node, use) ?? []) if (!props.has(name)) props.set(name, 'undefined');
    const bound = motionOf.element(node.path);
    let tag = node.name;
    if (bound) {
      use.motion.add(bound.name);
      tag = bound.name;
      if (bound.index !== null) props.set('index', slot ? slot(node, 'index', bound.index) : bound.index);
    }
    const shadow = shadowOf(node);
    if (shadow) { use.dom.add('ShadowHost'); props.set('as', js(node.name)); tag = 'ShadowHost'; }
    const list = [...props].map(([name, value]) => [name, slot && name !== 'index' ? slot(node, name, value) : value]).filter(([, v]) => v !== 'undefined');
    if (shadow) list.push(['shadow', `<>\n${indent(children(inner(shadow), use, slot).join('\n'))}\n</>`]);
    const attributes = list.map(([name, value]) => written(name, value));
    const flat = attributes.join(' ');
    const open = flat.length > 140 || flat.includes('\n') ? `<${tag}\n${attributes.map((a) => indent(a)).join('\n')}\n` : `<${tag}${flat ? ` ${flat}` : ''}`;
    const end = open.endsWith('\n') ? '' : ' ';
    if (node.name === 'textarea') return [`${open}${end}/>`];
    if (node.name === 'style' || node.name === 'template') {
      const html = node.name === 'style' ? textOf(node) : $(node).html() ?? '';
      return html ? [`${open}${end}dangerouslySetInnerHTML={{ __html: ${slot ? slot(node, 'html', js(html)) : js(html)} }}${end}/>`] : [`${open}${end}/>`];
    }
    const content = node.children.filter((c) => c !== shadow);
    const lines = children(content, use, slot);
    if (!lines.length) return [`${open}${end}/>`];
    const line = lines.map((l) => /^\{'([^'"\\{}<>&]+)'\}$/.exec(l)?.[1] ?? l).join('');
    const single = lines.length === 1 && !lines[0].includes('\n') && lines[0].length + open.length < 160;
    // Text next to elements stays on one line, because a line break would swallow its spaces.
    const mixed = content.some((c) => c.type === 'text' && c.data.trim()) && lines.every((l) => !l.includes('\n')) && lines.join('').length < 400;
    return single || mixed ? [`${open}>${line}</${tag}>`] : [`${open}>\n${indent(lines.join('\n'))}\n</${tag}>`];
  }

  // ---- lists
  const plainClass = (node) => (node.attribs.class ?? '').split(/\s+/).filter(Boolean);
  const shape = (node) => `${node.name}(${node.children.map((c) => (c.type === 'text' ? (c.data.trim() ? 't' : c.worth === '0' ? '' : 's') : isElement(c) ? shape(c) : '')).join('')})`;
  /** Runs of siblings that are built the same: [{ from, to }] over the elements. */
  function runs(nodes) {
    const elements = nodes.filter(isElement);
    const out = [];
    for (let i = 0; i < elements.length; i++) {
      const first = elements[i];
      if (/^(style|script|template|br|source|option|col|path|circle|rect|line|g|use|defs|stop)$/.test(first.name) || shadowOf(first)) continue;
      const mark = shape(first);
      const shared = plainClass(first);
      let j = i + 1;
      while (j < elements.length && shape(elements[j]) === mark && (!shared.length ? !plainClass(elements[j]).length : plainClass(elements[j]).includes(shared[0]))) j++;
      const rich = kids(first).length > 0;
      if (j - i >= (rich ? 2 : 3)) {
        const run = elements.slice(i, j);
        const bad = differing(run);
        if (!bad) out.push(run); else log(`${run.length} similar <${clean(first.name)}> elements were kept as they are, because ${bad}.`);
        i = j - 1;
      }
    }
    return out;
  }
  function differing(run) {
    const flat = run.map((n) => { const list = []; every(n, (e) => list.push(e)); return list; });
    for (let k = 0; k < flat[0].length; k++) {
      const bound = flat.map((l) => motionOf.element(l[k].path)?.name ?? null);
      if (new Set(bound).size > 1) return 'they move in different ways';
      if (flat.some((l) => shadowOf(l[k]))) return 'they have a shadow root';
    }
    // Between two items there is either always a space or never.
    const gaps = run.slice(1).map((n) => { let s = ''; for (let p = n.prev; p && !isElement(p); p = p.prev) if (p.type === 'text') s = p.data.trim() ? 'text' : p.worth === '0' ? s : 'space'; return s; });
    return new Set(gaps).size > 1 || gaps.includes('text') ? 'there is text between some of them' : null;
  }

  const TEXT_PROPS = { h1: 'title', h2: 'title', h3: 'title', h4: 'title', h5: 'title', h6: 'title', p: 'text', a: 'label', button: 'label', time: 'date', small: 'note', strong: 'strong', li: 'text', summary: 'title', td: 'cell', th: 'heading' };
  /** Writes a run as one component, its data and the line that repeats it. */
  function list(run, use) {
    const [first] = run;
    const own = plainClass(first).find((c) => run.every((n) => plainClass(n).includes(c)) && /^[a-z][a-z-]{2,20}$/i.test(c));
    const title = names.claim(identifier(own ?? { li: 'item', a: 'link', p: 'paragraph', tr: 'row', td: 'cell', img: 'picture', button: 'button', div: 'box', span: 'label', figure: 'figure', details: 'question' }[first.name] ?? `${first.name}-item`) || 'Item');
    const fields = new Map(); // name -> values
    const taken = new Set(['key', 'ref', 'children', 'default', 'class', 'const', 'for', 'new', 'return', 'function', 'index', 'props', title]);
    const others = (node) => { // the same element in every item
      const steps = [];
      for (let n = node; n !== first; n = n.parent) steps.unshift(kidsAll(n.parent).indexOf(n));
      return run.map((item) => steps.reduce((n, i) => kidsAll(n)[i], item));
    };
    const kidsAll = (n) => n.children.filter((c) => isElement(c) || c.type === 'text');
    const field = (wish, values) => {
      if (values.every((v) => v === values[0])) return null;
      for (const [name, known] of fields) if (known.every((v, i) => v === values[i]) && name.replace(/\d+$/, '') === wish) return name;
      let name = wish;
      for (let i = 2; taken.has(name); i++) name = `${wish}${i}`;
      taken.add(name);
      fields.set(name, values);
      return name;
    };
    let counts = false;
    const slot = (node, name, value) => {
      const same = others(node);
      if (name === 'text') return field(TEXT_PROPS[node.parent.name] ?? 'text', same.map((n) => js(literal(n.data, n.worth))));
      if (name === 'html') { const f = field('html', same.map((n) => js(n.name === 'style' ? textOf(n) : $(n).html() ?? ''))); return f ?? value; }
      if (name === 'index') {
        const all = same.map((n) => motionOf.element(n.path).index);
        if (all.every((v, i) => v === String(i))) { counts = true; return 'index'; }
        return field('order', all) ?? value;
      }
      const wish = { className: 'className', 'data-motion': 'motionId', src: 'image', style: 'style', srcSet: 'srcSet', defaultValue: 'value' }[name] ?? (/^[a-z][a-zA-Z]*$/.test(name) ? name : camel(name.replace(/[^\w-]/g, '-')).replace(/[^\w]/g, ''));
      return field(wish || 'value', same.map((n) => propsOf(n, use).get(name) ?? 'undefined')) ?? value;
    };
    // An attribute that the first item lacks has to be asked for as well.
    slot.names = (node) => new Set(others(node).flatMap((n) => [...propsOf(n, use).keys()]));
    const markup = element(first, use, slot).join('\n');
    const rows = run.map((_, i) => `  { ${[...fields].filter(([, v]) => v[i] !== 'undefined').map(([name, v]) => `${name}: ${v[i]}`).join(', ')} },`);
    const data = names.claim(`${title[0].toLowerCase()}${title.slice(1).replace(/y$/, 'ie').replace(/(s|x|ch|sh)$/, '$1e')}s`);
    const args = [...fields.keys(), ...(counts ? ['index'] : [])];
    use.blocks.push(`${fields.size ? `const ${data} = [\n${rows.join('\n')}\n];\n\n` : ''}function ${title}(${args.length ? `{ ${args.join(', ')} }` : ''}) {\n  return (\n${indent(markup, 2)}\n  );\n}`);
    let gap = false;
    for (let p = run[1].prev; p && !isElement(p); p = p.prev) if (p.type === 'text' && p.worth !== '0') gap = true;
    const each = fields.size ? `${data}.map((item, index) =>` : `Array.from({ length: ${run.length} }, (_, index) =>`;
    const tag = (key) => `<${title}${key}${counts ? ' index={index}' : ''}${fields.size ? ' {...item}' : ''} />`;
    if (gap) use.fragment = true;
    return gap ? `{${each} <Fragment key={index}>{index > 0 && ' '}${tag('')}</Fragment>)}` : `{${each} ${tag(' key={index}')})}`;
  }

  /** The content of an element as lines. `split` may turn a child into a component of its own. */
  function children(nodes, use, slot = null, split = null) {
    const lines = [];
    const repeated = slot ? [] : runs(nodes);
    for (const n of nodes) {
      if (n.type === 'text') {
        const run = repeated.find((r) => r.some((e, i) => i && between(r[i - 1], n, e)));
        if (run) continue;
        if (!n.data.trim() && n.worth !== '2') { if (n.worth === '1') lines.push("{' '}"); continue; }
        const text = literal(n.data, n.worth);
        const prop = slot?.(n, 'text');
        lines.push(prop ? `{${prop}}` : words(text) ?? `{${js(text)}}`);
        continue;
      }
      if (!isElement(n)) continue;
      const run = repeated.find((r) => r.includes(n));
      if (run) { if (run[0] === n) lines.push(list(run, use)); continue; }
      const whole = split?.(n);
      lines.push(...(whole ?? element(n, use, slot)));
    }
    while (lines[0] === "{' '}" && !slot && split) lines.shift();
    return lines;
  }
  const between = (a, text, b) => { for (let n = a.next; n && n !== b; n = n.next) if (n === text) return true; return false; };

  // ---- sections
  const LANDMARK = /^(header|nav|section|article|aside|footer|form)$/;
  const heading = (node) => $(node).find('h1, h2, h3, h4').first();
  const sectionLike = (n) => LANDMARK.test(n.name) || (!/^(h\d|p|ul|ol|table|a|span|button)$/.test(n.name) && (heading(n).length > 0 || $(n).find('*').length > 5));
  const isContainer = (n) => {
    if (!/^(main|div)$/.test(n.name) || shadowOf(n)) return false;
    const inside = kids(n);
    const listed = new Set(runs(n.children).flat());
    const parts = inside.filter((c) => !listed.has(c) && (sectionLike(c) || isContainer(c)));
    return parts.length >= 2 || (parts.length === 1 && (n.name === 'main' || (inside.length === 1 && isContainer(parts[0])) || LANDMARK.test(parts[0].name)));
  };
  const quiet = (fn) => { const real = log; log = () => {}; try { return fn(); } finally { log = real; } };
  function titleOf(n) {
    const { id = '' } = n.attribs;
    const landmark = { header: 'Header', nav: 'Navigation', footer: 'Footer', aside: 'Aside' }[n.name];
    const named = (/^[a-z][a-z_-]{2,30}$/i.test(id) && identifier(id)) || landmark || identifier(heading(n).find('*').addBack().contents().toArray().filter((c) => c.type === 'text').map((c) => c.data).join(' '));
    sections++;
    return names.claim(/^[A-Za-z]\w*$/.test(named || '') ? named : `Section${sections}`);
  }
  const fresh = () => ({ motion: new Set(), dom: new Set(), blocks: [], fragment: false, parts: new Set() });
  const file = (use, title, lines, up) => {
    const depth = '../'.repeat(up);
    const imports = [
      use.fragment ? "import { Fragment } from 'react';" : null,
      ...[...use.parts].sort().map((p) => `import ${p} from './components/${p}.jsx';`),
      use.motion.size ? `import { ${[...use.motion].sort().join(', ')} } from '${depth || './'}motion.jsx';` : null,
      use.dom.size ? `import { ${[...use.dom].sort().join(', ')} } from '${depth || './'}dom.jsx';` : null,
    ].filter(Boolean);
    const one = lines.length === 1 && !lines[0].startsWith('{');
    return `${[imports.join('\n'), ...use.blocks, `export default function ${title}() {\n  return (\n${one ? indent(lines[0], 2) : `    <>\n${indent(lines.join('\n'), 3)}\n    </>`}\n  );\n}`].filter(Boolean).join('\n\n')}\n`;
  };
  const app = fresh();
  const split = (n) => {
    if (quiet(() => isContainer(n))) {
      const use = app;
      const open = element({ ...n, children: [], path: n.path }, use)[0].replace(/ ?\/>$/, '>');
      const tag = /^<([\w.]+)/.exec(open)[1];
      return [`${open}\n${indent(children(n.children, app, null, split).join('\n'))}\n</${tag}>`];
    }
    if (!sectionLike(n)) return null;
    const title = titleOf(n);
    const use = fresh();
    files.set(`${folder}components/${title}.jsx`, file(use, title, element(n, use), folder ? 2 : 1));
    app.parts.add(title);
    return [`<${title} />`];
  };
  const lines = children(body.children, app, null, split);
  files.set(`${folder}App.jsx`, file(app, 'App', lines, folder ? 1 : 0));
  return files;
}
const indent = (text, by = 1) => text.split('\n').map((l) => (l ? '  '.repeat(by) + l : l)).join('\n');

// ---- motion ------------------------------------------------------------------------------------------------------

const same = (name, a, b) => { const both = align(name, [a, b]); return both ? both.write(both.rows[0]) === both.write(both.rows[1]) : a === b; };

/** Splits the motion of one size: what components of Motion can play, and what stays with the runtime. */
function takeOver(view, size, $) {
  const { motion } = view;
  if (!motion) return { groups: [], left: { init: [], tracks: [], els: [] } };
  const pathOf = (id) => (typeof id === 'string' ? id : motion.els[id].path);
  const tracks = new Set(motion.tracks);
  // CSS transitions and keyframes stay in the stylesheet, where they already work.
  const animations = motionModel(view, size).animations.filter((a) => a.sources.every((s) => tracks.has(s)) && !a.shadow && !a.scroller);
  let groups = motionComponents(animations);
  const nodes = new Map();
  $('body').each((_, body) => every(body, (n) => nodes.set(n.path, n)));
  const start = new Map(motion.init.map((i) => [pathOf(i.id), i]));
  const properties = (g) => new Set(g.list.flatMap((a) => a.properties));
  const paths = (g) => [...new Set(g.list.flatMap((a) => a.paths))];
  const fits = (g) => {
    const props = properties(g);
    if (g.part.outer) return false;
    return paths(g).every((p) => {
      const node = nodes.get(p);
      const first = start.get(p);
      if (!node || Object.keys(node.attribs).some((k) => MOTION_PROPS.test(propName(k))) || !styleObject(node.attribs.style)) return false;
      if (first && (Object.keys(first.class ?? {}).length || Object.keys(first.style ?? {}).some((k) => !props.has(k)))) return false;
      // An element that shows until its moment comes would be hidden from the start.
      const waits = g.list.filter((a) => a.type === 'reveal' || a.type === 'load');
      return [...new Set(waits.flatMap((a) => a.properties))].every((k) => {
        const from = waits.find((a) => a.properties.includes(k)).keyframes.find((f) => k in f)[k];
        const shown = first?.style?.[k];
        return shown !== undefined && same(k, String(shown), String(from));
      });
    });
  };
  groups = groups.filter(fits);
  for (let before = -1; before !== groups.length;) {
    before = groups.length;
    const taken = new Set(groups.flatMap((g) => g.list.flatMap((a) => a.sources)));
    const held = new Set();
    const filled = [];
    for (const t of motion.tracks) if (!taken.has(t)) for (const id of t.ids ?? [t.id]) { held.add(pathOf(id)); if (t.prop === '@html') filled.push(`${pathOf(id)} `); }
    for (const c of motion.clicks ?? []) for (const e of [...c.states.flat(), ...c.on.flatMap((o) => o.moves)]) { held.add(e.el); if (e.style && '@html' in e.style) filled.push(`${e.el} `); }
    const count = new Map();
    for (const g of groups) for (const p of paths(g)) count.set(p, (count.get(p) ?? 0) + 1);
    groups = groups.filter((g) => paths(g).every((p) => !held.has(p) && count.get(p) === 1 && !filled.some((f) => p.startsWith(f))));
  }
  const taken = new Set(groups.flatMap((g) => g.list.flatMap((a) => a.sources)));
  const own = new Set(groups.flatMap(paths));
  return { groups: groups.map((g) => ({ ...g, paths: paths(g), properties: properties(g) })), left: { ...motion, tracks: motion.tracks.filter((t) => !taken.has(t)), init: motion.init.filter((i) => !own.has(pathOf(i.id))) } };
}

/** All motion components of a page in one file. The same component is written once, however many sizes use it. */
class MotionFile {
  names = new Names();
  parts = [];
  known = new Map();
  bindings = new Map();
  dom = new Set();

  add({ part }, size) {
    const body = part.js.replace(/^\/\/.*\n/gm, '').replace(`function ${part.name}(`, 'function (');
    if (!this.known.has(body)) {
      const name = this.names.claim(this.names.taken.has(part.name) ? `${part.name}${pascal(size)}` : part.name);
      this.known.set(body, name);
      this.parts.push({ needs: part.needs, js: part.js.replace(`function ${part.name}(`, `function ${name}(`) });
    }
    return this.known.get(body);
  }

  /** `bySize` maps each size to the name of its component, or to nothing where the element stands still. */
  bind(bySize, tag) {
    const names = Object.values(bySize);
    if (names.every((n) => n === names[0])) return names[0];
    const base = names.find(Boolean);
    const value = `bySize({ ${Object.entries(bySize).map(([s, n]) => { if (!n) this.dom.add('still'); return `${s}: ${n ?? `still(${js(tag)})`}`; }).join(', ')} })`;
    if (!this.bindings.has(value)) this.bindings.set(value, this.names.claim(`${base}BySize`));
    this.dom.add('bySize');
    return this.bindings.get(value);
  }

  text() {
    const own = [...this.bindings].map(([value, name]) => `export const ${name} = ${value};\n`).join('');
    const file = this.parts.length ? motionFile(this.parts) : '';
    return `// Recovered motion, one component for each movement. A comment says where a value is not exact.\n${this.dom.size ? `import { ${[...this.dom].sort().join(', ')} } from './dom.jsx';\n` : ''}${file}${own ? `\n// Elements that move in another way on other screens.\n${own}` : ''}`;
  }
}

// ---- the project -------------------------------------------------------------------------------------------------

const DOM = `// Small helpers that React has no own way for.
import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';

const { tablet, mobile } = document.querySelector('script[data-mobile]').dataset;
const upTo = (px) => matchMedia(\`(max-width: \${px}px)\`).matches;
/** The screen size. The page loads again when it changes, so it stays the same for the life of a component. */
export const size = upTo(mobile) ? 'mobile' : upTo(tablet) ? 'tablet' : 'desktop';
export const bySize = (values) => values[size];

/** An element without motion where a motion component stands on other screens. */
export const still = (Tag) => function Still({ index, ...props }) { return <Tag {...props} />; };

/** For styles with "!important", which a style object cannot hold. */
export const styleText = (text) => (el) => { el?.setAttribute('style', text); };

export function ShadowHost({ as: Tag, shadow, children, ...props }) {
  const [root, setRoot] = useState(null);
  const attach = useCallback((el) => { if (el) setRoot(el.shadowRoot ?? el.attachShadow({ mode: 'open' })); }, []);
  return <Tag ref={attach} {...props}>{children}{root && createPortal(shadow, root)}</Tag>;
}
`;

const readme = (sources) => `# React version of a copied page

Made by TwinFrame from ${sources.map((s) => `\`${s.replace(/`/g, '')}\``).join(', ')}. Use it only if you own the page or have permission to copy it.

\`\`\`bash
npm install
\`\`\`

\`\`\`bash
npm run dev
\`\`\`

\`npm run build\` writes the finished page to \`dist\`, and \`node dist/serve.mjs\` shows it.

- \`src/App.jsx\` puts the sections together. Each one has its own file in \`src/components\`.
- \`src/motion.jsx\` holds the motion as components of Motion for React.
- \`public\` holds the original stylesheets, images and fonts, and \`tokens.css\` with the design tokens.
- \`public/_twin/runtime.js\` plays what Motion for React cannot: clicks, timers, changing text and instant changes. Its data is in the \`motion.*.js\` files next to it.
- Forms do not send anything, password and card fields cannot be typed into, and search engines are told to stay away. Keep it that way.
`;

async function cssFiles(folder) {
  return (await readdir(folder, { recursive: true, withFileTypes: true })).filter((f) => f.isFile() && /\.css$/i.test(f.name)).map((f) => path.join(f.parentPath, f.name));
}

/** Writes the project and says what is in it: { components, animations, runtime, notes }. */
export async function buildReact(store, pages, root, tokens) {
  const files = path.join(root, 'public');
  const outputs = await buildRebuild(store, pages, files);
  const write = async (name, text) => { const file = insideRoot(root, name); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };
  const facts = { components: 0, animations: 0, runtime: 0, notes: [] };
  const inputs = [];

  for (const [i, { page, file, folder, variants, docs, $: sealed, data }] of outputs.entries()) {
    const base = i ? `src/page-${i + 1}/` : 'src/';
    const note = (text) => { const line = `${i ? `${page.finalUrl}: ` : ''}${text}`; if (!facts.notes.includes(line)) facts.notes.push(line); };
    const alike = SIZES.filter((s) => s === 'desktop' || variants[s].same);
    const structures = [{ sizes: alike, $: docs.desktop, folder: '' }, ...SIZES.filter((s) => !alike.includes(s)).map((s) => ({ sizes: [s], $: docs[s], folder: `${s}/` }))];
    const motion = new MotionFile();
    const left = {};

    for (const s of structures) {
      s.attrs = Object.fromEntries(s.sizes.filter((size) => size !== 'desktop' && variants[size].same).map((size) => [size, variants[size].attrs]));
      const codes = s.sizes.map((size) => page.views[size].snapshot.spaces);
      s.spaces = codes.every((c) => c.length === codes[0].length) ? [...codes[0]].map((_, k) => codes.map((c) => c[k]).sort().at(-1)).join('') : codes[0];
      annotate(s.$('body')[0], s.spaces);
      const at = {};
      for (const size of s.sizes) {
        const { groups, left: rest } = takeOver(page.views[size], size, s.$);
        left[size] = rest;
        facts.animations += groups.reduce((n, g) => n + g.list.length, 0);
        facts.runtime += rest.tracks.length + (rest.clicks?.length ?? 0);
        at[size] = new Map();
        for (const g of groups) { const name = motion.add(g, size); g.list[0].paths.forEach((p, index) => at[size].set(p, { name, index: g.list[0].paths.length > 1 ? index : null, properties: g.properties })); }
      }
      const tags = new Map();
      every(s.$('body')[0], (n) => tags.set(n.path, n.name));
      const bound = new Map();
      for (const p of new Set(s.sizes.flatMap((size) => [...at[size].keys()]))) {
        const name = motion.bind(Object.fromEntries(s.sizes.map((size) => [size, at[size].get(p)?.name])), tags.get(p));
        const order = [...new Set(s.sizes.map((size) => at[size].get(p)?.index).filter((n) => n !== undefined && n !== null))];
        bound.set(p, { name, index: order.length ? (order.length === 1 ? String(order[0]) : `bySize({ ${s.sizes.map((size) => `${size}: ${at[size].get(p)?.index ?? 0}`).join(', ')} })`) : null });
      }
      s.motionOf = { at: (p, size) => at[size].get(p), element: (p) => bound.get(p) };
    }

    // What the runtime still plays. Only elements it needs keep their label.
    const used = new Set();
    for (const size of SIZES) {
      const spec = data(size, left[size]);
      const v = variants[size];
      const outer = Object.fromEntries(Object.entries(v.attrs ?? {}).filter(([p]) => p === 'html' || p === BODY));
      if (Object.keys(outer).length) spec.attrs = outer;
      if (v.head) spec.head = v.head;
      const text = JSON.stringify(spec, null, 2).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
      for (const [, id] of text.matchAll(/"(m\d+)"/g)) used.add(id);
      await write(`public/${folder}/motion.${size}.js`, `window.TWIN_MOTION = ${text};\n`);
    }
    for (const $ of [sealed, ...structures.map((s) => s.$)]) $('*').add($('template').contents()).each((_, el) => { if (el.attribs?.['data-motion'] && !used.has(el.attribs['data-motion'])) delete el.attribs['data-motion']; });

    const taken = [...motion.names.taken];
    for (const s of structures) {
      s.motionOf.names = taken;
      const written_ = writePage({ ...s, log: note });
      facts.components += written_.size;
      for (const [name, text] of written_) await write(base + name, text);
    }
    if (motion.parts.length) await write(`${base}motion.jsx`, motion.text());
    await write(`${base}dom.jsx`, i ? "export * from '../dom.jsx';\n" : DOM);
    const own = structures.filter((s) => s.folder);
    await write(`${base}main.jsx`, `import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
${motion.parts.length ? "import { MotionConfig } from 'motion/react';\n" : ''}${own.length ? `import MainApp from './App.jsx';\n${own.map((s) => `import ${pascal(s.sizes[0])}App from './${s.folder}App.jsx';\n`).join('')}import { bySize } from './dom.jsx';

// The site sends another page to some screens.
const App = bySize({ ${SIZES.map((size) => `${size}: ${own.some((s) => s.sizes[0] === size) ? `${pascal(size)}App` : 'MainApp'}`).join(', ')} });` : "import App from './App.jsx';"}

// The runtime starts when the document is ready, so everything has to be there by then.
flushSync(() => createRoot(document.body).render(${motion.parts.length ? '<MotionConfig reducedMotion="user"><App /></MotionConfig>' : '<App />'}));
`);

    // The document around it. Paths start at the root, which is how Vite finds files in "public".
    const $ = sealed;
    const publicPath = (ref) => (/^(\w+:|\/|#)/.test(ref) ? ref : `/${path.posix.normalize(path.posix.join(path.posix.dirname(file), ref))}`);
    let sheet = 0;
    for (const el of $('head style').toArray()) {
      const name = `${folder}/head-${sheet++}.css`;
      const link = (abs) => relativeLink(name, decodeURIComponent(new URL(abs).pathname.slice(1)));
      await write(`public/${name}`, rewriteCss($(el).text(), `http://copy/${file.split('/').map(encodeURIComponent).join('/')}`, (abs) => (abs.startsWith('http://copy/') ? link(abs) : null)));
      const swap = $('<link rel="stylesheet">').attr('href', `/${name}`);
      if (el.attribs.media) swap.attr('media', el.attribs.media);
      $(el).replaceWith(swap);
    }
    $('head link[href]').each((_, el) => { el.attribs.href = publicPath(el.attribs.href); });
    $('head script[src]').each((_, el) => { el.attribs.src = publicPath(el.attribs.src); });
    $('head script[data-base]').each((_, el) => { el.attribs['data-base'] = relativeLink(file, folder); });
    const first = $('head link[rel~="stylesheet"]').first();
    const link = '<link rel="stylesheet" href="/tokens.css">';
    if (first.length) first.before(link); else $('head').append(link);
    $('head').append(`<script type="module" src="/${base}main.jsx"></script>`);
    $('body').empty();
    await rm(insideRoot(files, file), { force: true });
    await write(file, $.html());
    inputs.push(file);
  }

  // The original stylesheets, with a variable wherever a value is exactly a token.
  const sheets = await Promise.all((await cssFiles(files)).map(async (name) => ({ name, css: await readFile(name, 'utf8') })));
  const withTokens = tokenWriter(tokens, sheets.map((s) => s.css));
  for (const { name, css } of sheets) await writeFile(name, withTokens(css));
  await write('public/tokens.css', tokensCss(tokens));

  await write('package.json', `${JSON.stringify({ name: 'twinframe-react', private: true, version: '0.0.0', type: 'module', scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' }, dependencies: { motion: VERSIONS.motion, react: VERSIONS.react, 'react-dom': VERSIONS['react-dom'] }, devDependencies: { vite: VERSIONS.vite } }, null, 2)}\n`);
  await write('vite.config.js', `import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  oxc: { jsx: { runtime: 'automatic' } },
  build: {
    assetsDir: '_app',
    rolldownOptions: {
      input: ${js(inputs)},
      // Motion marks its files for server rendering, which this project does not use.
      onwarn: (warning, warn) => { if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning); },
    },
  },
});
`);
  await write('.gitignore', 'node_modules\ndist\n');
  await write('README.md', readme(pages.map((p) => p.finalUrl)));
  return facts;
}
