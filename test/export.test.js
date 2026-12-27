import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { easings, toLinear } from '../src/easing.js';
import { FORMATS, animationCode, exportAll } from '../src/export.js';
import { motionModel } from '../src/model.js';
import { assertExports, checkExports } from './playback.js';

/** One animation of the model, with only the interesting parts given. */
function animation(selector, changes = {}) {
  const { count = 1, each = count > 1 ? Array.from({ length: count }, (_, i) => `${selector}:nth-of-type(${i + 1})`) : [selector], ...rest } = changes;
  const a = {
    id: `${selector.replace(/\W+/g, '')}-${changes.type ?? 'load'}`, size: 'desktop', type: 'load', trigger: { on: changes.type ?? 'load' },
    target: { selector, each, tag: 'div', classes: selector.startsWith('.') ? [selector.slice(1)] : [], svg: false, count }, paths: each,
    keyframes: [{ offset: 0, easing: 'linear', opacity: '0' }, { offset: 1, easing: 'linear', opacity: '1' }],
    duration: 500, delay: 0, easing: { name: 'linear', css: 'linear' }, iterations: 1, alternate: false, stagger: 0, back: null,
    confidence: { level: 'exact', error: 0, reason: null }, scroller: null, ...rest,
  };
  a.properties = [...new Set(a.keyframes.flatMap((f) => Object.keys(f).filter((k) => k !== 'offset' && k !== 'easing')))];
  a.code = Object.fromEntries(Object.keys(FORMATS).map((f) => [f, animationCode(a, f)]));
  return a;
}
const frames = (...list) => list.map(([offset, values, easing = 'linear']) => ({ offset, easing, ...values }));
const codes = (a) => Object.values(a.code).map((c) => c.code ?? '').join('\n');

/** The model of a page with one box for each delay, which all fade in. */
function boxes(delays, change = () => ({}), attributes = 'class="box"') {
  const events = delays.map((delay, i) => ({
    phase: 'load', id: i + 1, type: 'animation', name: 'in', iterations: '1', direction: 'normal', duration: 400, delay, easing: 'ease-out', at: 0, trigger: { on: 'load' }, back: null,
    keyframes: frames([0, { opacity: '0' }, 'ease-out'], [1, { opacity: '1' }]), ...change(i),
  }));
  const els = Object.fromEntries(delays.map((_, i) => [i + 1, { path: `html:nth-of-type(1) > body:nth-of-type(1) > div:nth-of-type(${i + 1})`, label: 'div.box' }]));
  const html = `<html><head></head><body>${`<div ${attributes}></div>`.repeat(delays.length)}</body></html>`;
  return motionModel({ motion: { els, tracks: [], events, max: 0 }, snapshot: { doctype: '<!DOCTYPE html>', html } }, 'desktop').animations;
}

test('siblings with evenly spaced delays become one animation', () => {
  const [one, ...none] = boxes([100, 210, 300, 405]);
  assert.equal(none.length, 0);
  assert.deepEqual([one.stagger, one.delay, one.target.count, one.target.selector], [102, 100, 4, '.box']);
  assert.notEqual(boxes([0, 100, 300]).length, 1);
  assert.equal(boxes([0, 100, 200], (i) => (i === 1 ? { duration: 600 } : {})).length, 2);
  assert.equal(boxes([0, 100, 200], (i) => (i === 1 ? { keyframes: frames([0, { opacity: '0.5' }, 'ease-out'], [1, { opacity: '1' }]) } : {})).length, 2);
});

test('names, values and texts of the page cannot leave their quotes', async () => {
  const evil = [`x'"\`\${alert(1)}</script><script>alert(1)//`, '*/ body{display:none} /*', "a\\'];alert(1)//", 'a\u2028alert(1)', '{alert(1)}'];
  for (const text of evil) {
    const a = animation(`[title="${text}"]`, { type: 'hover', trigger: { on: 'hover', target: 'self' }, back: { keyframes: frames([0, { opacity: '1' }], [1, { opacity: '0' }]), duration: 100, delay: 0, easing: { name: 'linear', css: 'linear' } } });
    a.target.classes = [text];
    a.target.attrId = text;
    a.confidence = { level: 'approximate', error: null, reason: `${text}\nalert(1)` };
    for (const format of ['gsap', 'motion']) {
      const { code } = animationCode(a, format);
      assert.ok(!/<\/?script/i.test(code), code);
      const { outputFiles } = await build({ stdin: { contents: code, loader: 'jsx' }, write: false, jsx: 'transform', format: 'cjs' });
      const called = [];
      const stub = new Proxy(() => stub, { get: (target, k) => (k === '__esModule' || k === 'prototype' ? target[k] : k === Symbol.toPrimitive ? () => '' : stub), apply: () => stub });
      vm.runInNewContext(outputFiles[0].text, { module: {}, require: stub, React: stub, document: stub, alert: () => called.push(1) });
      assert.deepEqual(called, [], code);
    }
    const css = animationCode({ ...a, target: { ...a.target, selector: '.a', each: ['.a'] } }, 'css').code;
    assert.equal(css.replace(/\/\*[^]*?\*\//g, '').match(/display:none|alert/), null, css);
  }
  for (const name of ['a</style><script>alert(1)</script>', 'a{}*{display:none}', 'a*/x/*', 'a\n}b{', "a');alert(1);('"]) {
    const [a] = boxes([0], undefined, `id="${name}"`);
    for (const format of Object.keys(FORMATS)) {
      const { code } = animationCode(a, format);
      assert.ok(!(format === 'css' ? /<\/s/i : /<\/?s(cript|tyle)/i).test(code), code);
      if (format === 'css') assert.match(code.replace(/\/\*[^]*?\*\//g, '').replace(/\\[^]/g, ''), /^\s*@keyframes [\w-]+ \{\n.*\n.*\n\}\n#[^{}]*\{[^{}]*\}\s*$/);
      else await build({ stdin: { contents: code, loader: 'jsx' }, write: false });
    }
  }
  const value = animation('.a', { keyframes: frames([0, { filter: 'url("x</style><script>")' }], [1, { filter: 'none; } body { display: none' }]) });
  assert.ok(value.code.css.unsupported);
  assert.ok(!codes(value).includes('</style>'));
});

test('easing formulas give the same curve as the library', () => {
  for (const name of Object.keys(easings).filter((n) => n.includes('.'))) {
    const easing = { name, css: 'linear(0, 0.5 20%, 1)' };
    const { code } = animation('.a', { easing }).code.motion;
    const formula = /ease: (\(p\) => .*?) \}\}/.exec(code)?.[1];
    if (!formula) continue; // written as a name or as points of the curve
    const fn = vm.runInNewContext(formula, { Math });
    for (let p = 0; p <= 1; p += 0.05) assert.ok(Math.abs(fn(p) - easings[name].fn(p)) < 1e-6, `${name} at ${p}: ${formula}`);
  }
});

test('what a format cannot do is said, with a format that can', () => {
  const back = { keyframes: frames([0, { transform: 'none' }], [1, { transform: 'none' }]), duration: 200, delay: 0, easing: { name: 'linear', css: 'linear' } };
  const cases = [
    ['motion', 'gsap', animation('.a', { type: 'scroll', trigger: { on: 'scroll', from: 0, to: 500, px: 500, lag: 400 } })],
    ['css', 'gsap', animation('.a', { type: 'scroll', trigger: { on: 'scroll', from: 0, to: 500, px: 500, lag: 400 } })],
    ['gsap', 'css', animation('.a', { keyframes: frames([0, { transform: 'rotate(20deg) translate(30px, 0px)' }], [1, { transform: 'rotate(0deg) translate(0px, 0px)' }]) })],
    ['gsap', 'css', animation('.a', { keyframes: frames([0, { visibility: 'hidden' }], [1, { visibility: 'visible' }]) })],
    ['css', 'gsap', animation('.a', { type: 'hover', trigger: { on: 'hover', target: 'self' }, back: null })],
    ['motion', 'gsap', animation('.a', { type: 'hover', trigger: { on: 'hover', target: '.b', around: false }, back: { ...back, keyframes: frames([0, { opacity: '1' }], [1, { opacity: '0' }]) } })],
  ];
  for (const [format, other, a] of cases) {
    const { code, unsupported, suggest } = a.code[format];
    assert.equal(code, undefined, `${format}: ${code}`);
    assert.ok(unsupported);
    assert.equal(suggest, other, unsupported);
    assert.ok(a.code[other].code);
    const { files, left } = exportAll([a], format);
    assert.equal(left.length, 1);
    assert.match(Object.values(files).join(''), /Left out/);
  }
});

test('anything that is not exact is marked in the code', () => {
  const fitted = animation('.a', { confidence: { level: 'fitted', error: 0.004, reason: null } });
  const rough = animation('.a', { confidence: { level: 'approximate', error: null, reason: 'the loop is longer than the recording' } });
  for (const format of Object.keys(FORMATS)) {
    assert.match(fitted.code[format].code, /Not exact: measured from the page, 0\.4% off/);
    assert.match(rough.code[format].code, /Only approximate: the loop is longer/);
    assert.doesNotMatch(animation('.a').code[format].code, /exact|approximate/);
  }
});

test('movements that no fixture has look the same in every format', async () => {
  const reveal = { on: 'reveal', enter: { target: 'self', edge: 0, offset: 0, view: 0.8 }, leave: null, once: true };
  const back = { keyframes: frames([0, { opacity: '1', transform: 'translateY(0px)' }], [1, { opacity: '0', transform: 'translateY(60px)' }]), duration: 250, delay: 0, easing: { name: 'ease-in', css: 'ease-in' } };
  const ease = { name: 'ease-out', css: 'ease-out' };
  const animations = [
    animation('.steps', { duration: 900, delay: 200, keyframes: frames([0, { transform: 'translateX(0px) rotate(0deg)', opacity: '0.2' }, 'ease-in'], [0.3, { transform: 'translateX(120px) rotate(30deg)', opacity: '1' }, 'cubic-bezier(0.2, 0.8, 0.3, 1)'], [1, { transform: 'translateX(40px) rotate(0deg)', opacity: '0.6' }]) }),
    animation('.twice', { duration: 300, iterations: 4, alternate: true, easing: ease, keyframes: frames([0, { transform: 'scale(1)' }, 'ease-out'], [1, { transform: 'scale(1.4)' }]) }),
    animation('.wave', { type: 'reveal', trigger: reveal, count: 3, stagger: 90, duration: 600, keyframes: frames([0, { transform: 'translateY(80px) scale(0.5)' }], [0.5, { transform: 'translateY(-20px) scale(1.1)' }], [1, { transform: 'translateY(0px) scale(1)' }]) }),
    animation('.toggle', { type: 'reveal', trigger: { ...reveal, once: false }, easing: ease, back, keyframes: frames([0, { opacity: '0', transform: 'translateY(60px)' }], [1, { opacity: '1', transform: 'translateY(0px)' }]) }),
    animation('.percent', { type: 'reveal', trigger: reveal, easing: { name: 'power3.out', css: 'linear(0, 1)' }, keyframes: frames([0, { transform: 'translate(-50%, 100%)' }], [1, { transform: 'translate(-50%, 0%)' }]) }),
  ];
  // The CSS stands in for the original, so its curve must be the true one.
  animations.at(-1).easing.css = toLinear(easings['power3.out'].fn);
  for (const a of animations) a.code = Object.fromEntries(Object.keys(FORMATS).map((f) => [f, animationCode(a, f)]));
  assertExports(await checkExports({ animations, skeleton: '<div class="steps"></div><div class="twice"></div><main><div class="wave"></div><div class="wave"></div><div class="wave"></div></main><section><div class="toggle"></div></section><div class="percent"></div>' }));
});
