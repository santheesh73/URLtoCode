// Reads the computed styles of everything visible and counts how often, and on how much area, each value is used.
// `texts` holds the captured CSS files, because a page may not read stylesheets of another origin itself.
(texts) => {
  const uses = new Map();
  const add = (kind, value, prop, el, area, more) => {
    const key = `${kind}|${value}|${prop}|${more ?? ''}`;
    let use = uses.get(key);
    if (!use) uses.set(key, use = { kind, value, prop, count: 0, area: 0, example: label(el), ...(more ? { interactive: true } : {}) });
    use.count++;
    use.area += area;
  };
  const label = (el) => `${el.localName}${el.id ? `#${el.id}` : ''}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')}`.slice(0, 80);

  // ---- values
  const probe = document.createElement('i');
  probe.style.setProperty('display', 'none', 'important');
  document.documentElement.append(probe);
  const computed = (prop, value) => {
    if (!CSS.supports(prop, value)) return null;
    probe.style.setProperty(prop, value, 'important');
    const out = getComputedStyle(probe).getPropertyValue(prop);
    probe.style.removeProperty(prop);
    return out;
  };
  const colours = new Map();
  /** [red, green, blue, alpha] from 0 to 1, in sRGB. */
  function colour(value) {
    if (!colours.has(value)) {
      const plain = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(value);
      const parts = plain ? [plain[1] / 255, plain[2] / 255, plain[3] / 255, Number(plain[4] ?? 1)]
        : (computed('color', `color(from ${value} srgb r g b / alpha)`)?.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
      colours.set(value, parts.length === 3 ? [...parts, 1] : parts.length === 4 ? parts : null);
    }
    return colours.get(value);
  }
  const addColour = (value, prop, el, area, interactive) => { if (value && colour(value)?.[3] > 0) add('colour', value, prop, el, area, interactive); };
  const px = (value) => (/^-?[\d.]+px$/.test(value) ? Number(parseFloat(value).toFixed(2)) : null);

  // ---- elements
  const roots = [document];
  const elements = [];
  for (let i = 0; i < roots.length; i++) {
    for (const el of roots[i].querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (el !== probe && !el.closest('head')) elements.push(el);
    }
  }
  const SHAPES = new Set(['path', 'circle', 'rect', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan']);
  const SIDES = ['top', 'right', 'bottom', 'left'];

  function box(style, el, width, height, interactive) {
    addColour(style.backgroundColor, 'background-color', el, width * height, interactive);
    if (style.backgroundImage.includes('gradient(')) for (const [c] of style.backgroundImage.matchAll(/(?:rgba?|color|lab|lch|oklab|oklch)\([^()]*\)/g)) addColour(c, 'background-image', el, width * height / 2);
    SIDES.forEach((side, i) => {
      const thick = parseFloat(style[`border-${side}-width`]);
      if (thick && style[`border-${side}-style`] !== 'none') addColour(style[`border-${side}-color`], 'border-color', el, thick * (i % 2 ? height : width), interactive);
    });
    const radius = style.borderTopLeftRadius;
    if (radius !== '0px' && !radius.includes(' ')) add('radius', radius, 'border-radius', el, width * height);
    if (style.boxShadow !== 'none') add('shadow', style.boxShadow, 'box-shadow', el, width * height);
  }
  /** Computed margins say how wide "auto" turned out. The style map still knows that it was "auto". */
  function spacing(el, style, width, height) {
    const map = el.computedStyleMap();
    const names = [...SIDES.flatMap((s) => [`padding-${s}`, `margin-${s}`]), ...(/flex|grid/.test(style.display) ? ['row-gap', 'column-gap'] : [])];
    for (const name of names) {
      const v = map.get(name);
      const length = v?.unit === 'px' ? v.value : v && !(v instanceof CSSKeywordValue) && v.unit !== 'percent' ? px(style.getPropertyValue(name)) : null;
      if (length) add('space', `${Number(Math.abs(length).toFixed(2))}px`, name.replace(/-(top|right|bottom|left)$/, ''), el, /top|bottom|row/.test(name) ? width * Math.abs(length) : height * Math.abs(length));
    }
  }

  const page = { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight };
  const canvas = [document.documentElement, document.body].map((el) => el && getComputedStyle(el).backgroundColor).find((c) => c && colour(c)?.[3] > 0) ?? 'rgb(255, 255, 255)';
  addColour(canvas, 'canvas', document.body ?? document.documentElement, page.width * page.height);
  let count = 0;
  for (const el of elements) {
    if (count > 20000 || !el.checkVisibility({ visibilityProperty: true })) continue;
    const { width, height } = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if ((!width || !height) && style.display !== 'contents') continue;
    count++;
    const interactive = Boolean(el.closest('a[href], button, [role="button"], input, select, summary'));
    if (el instanceof SVGElement && el.localName !== 'svg') {
      if (!SHAPES.has(el.localName)) continue;
      if (style.fill !== 'none') addColour(style.fill, 'fill', el, width * height / 2, interactive);
      if (style.stroke !== 'none') addColour(style.stroke, 'stroke', el, (width + height) * (parseFloat(style.strokeWidth) || 0), interactive);
      if (!/^t/.test(el.localName)) continue;
    } else {
      box(style, el, width, height, interactive);
      spacing(el, style, width, height);
      for (const pseudo of ['::before', '::after']) {
        const own = getComputedStyle(el, pseudo);
        if (own.content === 'none' || own.content === 'normal' || own.display === 'none') continue;
        box(own, el, parseFloat(own.width) || 0, parseFloat(own.height) || 0, interactive);
        if (/^["'][^"']*\S/.test(own.content)) text(own, el, own.content.length - 2, interactive);
      }
    }
    const length = [...el.childNodes].reduce((n, c) => n + (c.nodeType === Node.TEXT_NODE ? c.data.trim().length : 0), 0) || (/^(input|textarea|select)$/.test(el.localName) ? (el.value || el.placeholder || '').length : 0);
    if (length) text(style, el, length, interactive);
  }
  function text(style, el, length, interactive) {
    const size = parseFloat(style.fontSize);
    if (!size) return;
    const area = length * size * size / 2;
    if (!(el instanceof SVGElement)) addColour(style.color, 'color', el, area, interactive);
    add('size', `${Number(size.toFixed(2))}px`, 'font-size', el, area);
    add('family', style.fontFamily, 'font-family', el, area);
    add('weight', style.fontWeight, 'font-weight', el, area);
    const line = px(style.lineHeight);
    if (line) add('line', String(Number((line / size).toFixed(3))), 'line-height', el, area);
  }

  // ---- stylesheets
  const KINDS = [
    ['colour', /color|^background|^border(-(top|right|bottom|left|block|inline)(-(start|end))?)?$|^(fill|stroke|outline)$/, 'color'], ['size', /^font(-size)?$/, 'font-size'], ['family', /^font(-family)?$/, 'font-family'],
    ['weight', /^font(-weight)?$/, 'font-weight'], ['line', /^(line-height|font)$/, 'line-height'], ['space', /^(margin|padding)|gap$/, 'padding-left'], ['radius', /radius$/, 'border-top-left-radius'],
    ['shadow', /^box-shadow$/, 'box-shadow'], ['time', /^(transition|animation)(-duration)?$/, 'transition-duration'], ['easing', /^(transition|animation)(-timing-function)?$/, 'transition-timing-function'],
  ];
  const declared = new Map(); // variable -> { kinds: kind -> count, inside: variables it is made of, at: elements that set it }
  const variable = (name) => { if (!declared.has(name)) declared.set(name, { kinds: {}, inside: new Set(), at: new Set() }); return declared.get(name); };
  const breakpoints = new Map();
  const faces = [];
  const find = (selector) => {
    const bare = selector.replace(/::[\w-]+(\([^)]*\))?|:(hover|focus|active|visited|focus-visible|focus-within|before|after)\b/g, '') || '*';
    if (/^:host\b/.test(bare)) return roots[1]?.host ?? null;
    for (const root of roots) { try { const el = root.querySelector(bare); if (el) return el; } catch { return null; } }
    return null;
  };
  function read(css, el) {
    for (const [, name, value] of css.matchAll(/(?:^|[;\s{])(--[\w-]+|[a-z-]+)\s*:\s*((?:[^;"'()]|"[^"]*"|'[^']*'|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*)/g)) {
      const inner = [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);
      if (name.startsWith('--')) { variable(name).at.add(el); for (const i of inner) variable(name).inside.add(i); } else for (const i of inner) for (const [kind, pattern] of KINDS) if (pattern.test(name)) variable(i).kinds[kind] = (variable(i).kinds[kind] ?? 0) + 1;
    }
  }
  function widths(media) {
    const size = (n, unit) => Number(n) * (unit === 'px' ? 1 : 16);
    return [
      ...[...media.matchAll(/(min|max)-width:\s*([\d.]+)(px|r?em)/g)].map(([, side, n, unit]) => [side, size(n, unit)]),
      ...[...media.matchAll(/width\s*(<=?|>=?)\s*([\d.]+)(px|r?em)/g)].map(([, sign, n, unit]) => [sign[0] === '>' || sign === '<' ? 'min' : 'max', size(n, unit)]),
      ...[...media.matchAll(/([\d.]+)(px|r?em)\s*(<=?)\s*width/g)].map(([, n, unit]) => ['min', size(n, unit)]),
    ];
  }
  function walk(rules, media) {
    let used = false;
    for (const rule of rules) {
      if (rule instanceof CSSFontFaceRule) {
        const get = (n) => rule.style.getPropertyValue(n);
        faces.push({ family: get('font-family').replace(/^["']|["']$/g, ''), weight: get('font-weight') || '400', style: get('font-style') || 'normal', src: get('src').slice(0, 2000), base: rule.parentStyleSheet?.href ?? document.baseURI });
      } else if (rule.selectorText !== undefined) {
        const el = find(rule.selectorText);
        if (el) { used = true; read(rule.style.cssText, el); }
        if (rule.cssRules?.length) used = walk(rule.cssRules, media) || used;
      } else if (rule instanceof CSSImportRule) { try { if (rule.styleSheet) used = walk(rule.styleSheet.cssRules, media) || used; } catch { blocked = true; } } else if (rule.cssRules && !(rule instanceof CSSKeyframesRule)) {
        const own = rule instanceof CSSMediaRule && !/print/.test(rule.media.mediaText) ? widths(rule.media.mediaText) : [];
        const inside = walk(rule.cssRules, media);
        if (inside) for (const [side, at] of own) { const key = `${side}|${at}`; breakpoints.set(key, (breakpoints.get(key) ?? 0) + rule.cssRules.length); }
        used = used || inside;
      }
    }
    return used;
  }
  let blocked = false;
  for (const root of roots) for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) { try { if (!sheet.disabled) walk(sheet.cssRules); } catch { blocked = true; } }
  if (blocked) {
    for (const { url, text: css } of texts) {
      try { const sheet = new CSSStyleSheet({ baseURL: url }); sheet.replaceSync(css.replace(/@import[^;]*;/g, '')); const before = faces.length; walk(sheet.cssRules); for (const face of faces.slice(before)) face.base = url; } catch { /* not a stylesheet the browser accepts */ }
    }
  }
  for (const el of elements) if (el.style?.cssText.includes('--')) read(el.style.cssText, el);

  // ---- variables
  const variables = [];
  const reach = (name, seen = new Set()) => { if (seen.has(name)) return seen; seen.add(name); for (const i of declared.get(name)?.inside ?? []) reach(i, seen); return seen; };
  const indirect = new Map();
  for (const [name, v] of declared) for (const inner of reach(name)) if (inner !== name) for (const [kind, n] of Object.entries(v.kinds)) { const own = indirect.get(inner) ?? {}; own[kind] = (own[kind] ?? 0) + n; indirect.set(inner, own); }
  for (const [name, v] of declared) {
    if (/^--tw-/.test(name)) continue;
    const seen = new Set();
    for (const el of v.at) {
      const raw = getComputedStyle(el).getPropertyValue(name).trim();
      if (!raw || seen.has(raw)) continue;
      seen.add(raw);
      for (const [kind, , prop] of KINDS) {
        const direct = v.kinds[kind] ?? 0;
        const through = indirect.get(name)?.[kind] ?? 0;
        if (!direct && !through) continue;
        let value = computed(prop, raw);
        if (kind === 'line' && value) value = /^[\d.]+$/.test(raw) ? String(Number(Number(raw).toFixed(3))) : null;
        if (value && (kind === 'space' || kind === 'size')) value = px(value) === null ? null : `${px(value)}px`;
        if (value) variables.push({ name, kind, value, uses: direct + through / 1000, scoped: el !== document.documentElement });
      }
    }
  }
  probe.remove();
  const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => ({ family: f.family.replace(/^["']|["']$/g, ''), weight: f.weight, style: f.style }));
  return {
    uses: [...uses.values()], colours: Object.fromEntries([...colours].filter(([, v]) => v)), variables,
    breakpoints: [...breakpoints].map(([key, rules]) => ({ side: key.split('|')[0], at: Number(key.split('|')[1]), rules })), faces, loaded,
  };
}
