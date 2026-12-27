import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { designTokens, oklab, tokensCss, tailwindTheme, writeColour } from '../src/tokens.js';
import { copyFixture, openCopy } from './helpers.js';

let copy;
before(async () => { copy = await copyFixture('tokens', { mode: 'rebuild', verify: false }); });
after(() => copy?.clean());
const pairs = (list) => Object.fromEntries(list.map((t) => [t.name, t.value]));

test('tokens: a known palette and scale come back exactly, and nothing else does', () => {
  const t = copy.report.tokens;
  assert.deepEqual(Object.fromEntries(t.colors.map((c) => [c.name, [c.value, c.role]])), {
    '--paper': ['#faf6ee', 'background'], '--color-text': ['#2a211b', 'text'], '--color-text-2': ['#7a6a5c', 'text'], '--color-surface': ['#ffffff', 'surface'], '--color-border': ['#ddd2c0', 'border'], '--crust': ['#a14d17', 'accent'],
  });
  assert.deepEqual(pairs(t.fontFamilies), { '--font-loaf-sans': '"Loaf Sans", sans-serif' });
  assert.deepEqual(pairs(t.fontSizes), { '--text-sm': '13px', '--text-base': '16px', '--text-lg': '20px', '--text-xl': '28px', '--text-2xl': '48px' });
  assert.deepEqual(pairs(t.fontWeights), { '--font-weight-normal': '400', '--font-weight-bold': '700' });
  assert.deepEqual(pairs(t.lineHeights), { '--leading-1-1': '1.1', '--leading-1-5': '1.5' });
  assert.deepEqual(pairs(t.spacing), { '--space-1': '8px', '--gap-m': '16px', '--space-3': '32px', '--space-4': '64px' });
  assert.deepEqual(pairs(t.radii), { '--radius-md': '6px', '--radius-lg': '12px', '--radius-full': '999px' });
  assert.deepEqual(t.shadows.map((s) => s.value), ['rgba(42, 33, 27, 0.12) 0px 2px 8px 0px']);
  assert.deepEqual(t.breakpoints.map((b) => [b.value, b.queries]), [['900px', ['max-width: 899px', 'min-width: 900px']]]);
  assert.deepEqual(pairs(t.durations), { '--quick': '200ms' });
  assert.deepEqual(t.easings.map((e) => e.value), ['ease-out']);
  assert.deepEqual(t.merged.map((m) => [m.value, m.into]), [['#ddd2bf', '#ddd2c0'], ['17px', '16px']]);
});

test('tokens: fonts are listed with their source', () => {
  const [font, ...rest] = copy.report.tokens.fonts;
  assert.deepEqual(rest, []);
  assert.equal(font.name, 'Loaf Sans');
  assert.equal(font.source, 'file');
  assert.match(font.files[0], /\/loaf\.ttf$/);
  assert.match(copy.report.tokens.fontNote, /licence/);
});

test('tokens: every token is painted somewhere on the page', async () => {
  const { tokens } = copy.report;
  const c = await openCopy(path.join(copy.dir, 'rebuild'), `/${copy.page.path.replace(/index\.html$/, '')}`);
  try {
    const painted = await c.page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      const found = {};
      const note = (group, value) => { (found[group] ??= []).push(value); };
      for (const el of document.querySelectorAll('body, body *')) {
        if (el === probe || !el.checkVisibility()) continue;
        const s = getComputedStyle(el);
        const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
        note('colors', s.backgroundColor);
        if (text) { note('colors', s.color); note('fontSizes', s.fontSize); note('fontFamilies', s.fontFamily); note('fontWeights', s.fontWeight); note('lineHeights', String(Math.round(parseFloat(s.lineHeight) / parseFloat(s.fontSize) * 1000) / 1000)); }
        if (parseFloat(s.borderBottomWidth)) note('colors', s.borderBottomColor);
        for (const v of [s.paddingTop, s.paddingLeft, s.marginBottom, s.rowGap]) note('spacing', v);
        note('radii', s.borderTopLeftRadius);
        note('shadows', s.boxShadow);
      }
      probe.remove();
      return found;
    });
    const hex = (v) => writeColour([...v.match(/[\d.]+/g).slice(0, 3).map((n) => n / 255), Number(v.match(/[\d.]+/g)[3] ?? 1)], v);
    painted.colors = painted.colors.map(hex);
    for (const [group, values] of Object.entries(painted)) for (const t of tokens[group]) assert.ok(values.includes(t.value), `${group}: ${t.name} ${t.value} is not used`);
    for (const group of ['durations', 'easings', 'breakpoints']) for (const t of tokens[group]) assert.ok(group === 'breakpoints' ? t.rules > 0 : Object.values(t.uses).some((n) => n > 0));
  } finally { await c.close(); }
});

test('tokens: the files hold the same values, and a browser accepts them', async () => {
  const { tokens } = copy.report;
  const read = (name) => readFile(path.join(copy.dir, 'tokens', name), 'utf8');
  assert.deepEqual(pairs(JSON.parse(await read('tokens.json')).colors), pairs(tokens.colors));
  const css = await read('tokens.css');
  const theme = await read('tailwind.css');
  assert.match(theme, /@theme \{[\s\S]*--color-crust: #a14d17;[\s\S]*--spacing-gap-m: 16px;[\s\S]*--breakpoint-lg: 900px;/);
  const c = await openCopy(path.join(copy.dir, 'rebuild'), `/${copy.page.path.replace(/index\.html$/, '')}`);
  try {
    const seen = await c.page.evaluate((text) => { const s = new CSSStyleSheet(); s.replaceSync(text); const { style } = s.cssRules[0]; return Object.fromEntries([...style].map((n) => [n, style.getPropertyValue(n).trim()])); }, css);
    for (const group of ['colors', 'fontFamilies', 'fontSizes', 'spacing', 'radii', 'shadows', 'durations', 'easings']) for (const t of tokens[group]) assert.equal(seen[t.name], t.value);
  } finally { await c.close(); }
});

test('tokens: names and values from a page cannot break out of the files', () => {
  const styles = {
    uses: [{ kind: 'size', value: '16px', prop: 'font-size', count: 1, area: 1, example: '*/ } body{' }, { kind: 'family', value: '"a*/}b{"', prop: 'font-family', count: 1, area: 1, example: 'p' }],
    colours: {}, variables: [{ name: '--x:red}*/', kind: 'size', value: '16px', uses: 5 }], breakpoints: [], faces: [], loaded: [],
  };
  const t = designTokens([{ finalUrl: 'https://site.example/*/}', views: { desktop: { styles } } }]);
  assert.equal(t.fontSizes[0].name, '--text-base');
  for (const css of [tokensCss(t), tailwindTheme(t)]) {
    const bare = css.replace(/"[^"]*"/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal((bare.match(/[{}]/g) ?? []).join(''), '{}', css);
  }
});

test('tokens: one variable with two values gives two names', () => {
  const make = (value) => ({ uses: [{ kind: 'space', value, prop: 'padding', count: 3, area: 30, example: 'p' }], colours: {}, variables: [{ name: '--gap', kind: 'space', value, uses: 1 }], breakpoints: [], faces: [], loaded: [] });
  const t = designTokens([{ finalUrl: 'https://site.example/', views: { desktop: { styles: make('24px') }, mobile: { styles: make('12px') } } }]);
  assert.deepEqual(pairs(t.spacing), { '--gap-mobile': '12px', '--gap': '24px' });
});

test('tokens: colour distance', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-3, `${a} ${b}`);
  oklab([1, 1, 1]).forEach((v, i) => near(v, [1, 0, 0][i]));
  oklab([1, 0, 0]).forEach((v, i) => near(v, [0.628, 0.2249, 0.1258][i]));
});
