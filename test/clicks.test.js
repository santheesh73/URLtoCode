import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyseClicks } from '../src/clicks.js';
import { findCycle } from '../src/motion.js';

test('a slideshow is described by its period and the part before it', () => {
  assert.deepEqual(findCycle([[0, 'x'], [1500, 'a'], [3000, 'b'], [4510, 'a'], [6010, 'b'], [7500, 'a'], [9005, 'b']]), { from: 1, length: 2, every: 3000, seen: 4 });
  assert.equal(findCycle([[0, 'a'], [100, 'b'], [900, 'a'], [5000, 'b'], [5100, 'a']]), null);
  assert.equal(findCycle([[0, 'a'], [1000, 'b']]), null);
});

test('tabs become states that every tab can reach', () => {
  const [group, ...rest] = analyseClicks([
    { step: 1, target: 'b', label: 'b', change: { 'a|@class': ['tab on', 'tab'], 'b|@class': ['tab', 'tab on'] } },
    { step: 2, target: 'c', label: 'c', change: { 'b|@class': ['tab on', 'tab'], 'c|@class': ['tab', 'tab on'] } },
    { step: 3, target: 'a', label: 'a', change: { 'c|@class': ['tab on', 'tab'], 'a|@class': ['tab', 'tab on'] } },
  ], []);
  assert.equal(rest.length, 0);
  assert.deepEqual(group.on.map((o) => [o.target, o.from, o.to]), [['b', 0, 1], ['c', 1, 2], ['a', 2, 0]]);
  // Every state names all three tabs, so a jump from any state is complete. "tab" never changes and is left out.
  assert.deepEqual(group.states[2].map((e) => [e.el, e.class]), [['a', { on: false }], ['b', { on: false }], ['c', { on: true }]]);
});

test('buttons that touch different things stay independent', () => {
  const groups = analyseClicks([
    { step: 1, target: 'x', label: 'x', change: { 'm|@style': [null, 'height: 80px; color: red'] } },
    { step: 2, target: 'y', label: 'y', change: { 'n|@hidden': ['', null] } },
    { step: 3, target: 'x', label: 'x', change: { 'm|@style': ['height: 80px; color: red', null] } },
  ], [{ step: 1, el: 'm', props: { height: ['0px', '80px'] } }]);
  assert.equal(groups.length, 2);
  const x = groups.find((g) => g.on[0].target === 'x');
  assert.deepEqual(x.on.map((o) => [o.from, o.to, o.moves.length]), [[0, 1, 1], [1, 0, 0]]);
  assert.deepEqual(x.states[0][0].style, { height: null, color: null });
});
