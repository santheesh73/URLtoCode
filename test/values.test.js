import assert from 'node:assert/strict';
import { test } from 'node:test';
import { align, parseDeclarations } from '../src/values.js';

test('transforms share one function list', () => {
  const { rows, write } = align('transform', ['translate3d(10px, 20px, 0px)', 'translateX(4px)', 'none', 'translate(1px, 2px) rotate(90deg)']);
  assert.equal(new Set(rows.map((r) => r.length)).size, 1);
  assert.equal(write(rows[0]), 'translate(10px, 20px) rotate(0deg)');
  assert.equal(write(rows[2]), 'translate(0px, 0px) rotate(0deg)');
  assert.equal(write(rows[3]), 'translate(1px, 2px) rotate(90deg)');
});
test('percent and pixel offsets survive together', () => {
  const { rows, write } = align('transform', ['translate(-50%, -50%)', 'translate(calc(-50% + 12px), -50%)']);
  assert.equal(write(rows[1]), 'translate(calc(-50% + 12px), -50%)');
});
test('incompatible lists are refused', () => assert.equal(align('transform', ['rotate(1deg) translate(1px)', 'translate(1px) rotate(1deg)']), null));
test('colours, insets and filters align', () => {
  assert.deepEqual(align('color', ['rgb(1, 2, 3)', 'rgba(1, 2, 3, 0.5)']).rows, [[1, 2, 3, 1], [1, 2, 3, 0.5]]);
  assert.deepEqual(align('clip-path', ['inset(0% 100% 0% 0%)', 'inset(0px)']).rows, [[0, 100, 0, 0], [0, 0, 0, 0]]);
  assert.deepEqual(align('filter', ['blur(4px)', 'none']).rows, [[4], [0]]);
  assert.equal(align('position', ['fixed', 'relative']), null);
});
test('declarations split outside quotes and brackets', () => {
  assert.deepEqual([...parseDeclarations('a: url("x;y"); --b: 1; c: calc(1px + (2px))')], [['a', 'url("x;y")'], ['--b', '1'], ['c', 'calc(1px + (2px))']]);
});
