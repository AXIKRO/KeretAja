import test from 'node:test';
import assert from 'node:assert/strict';
import { placeLabels } from '../../src/lib/placeLabels.ts';

const label = (key, x, y) => ({ key, x, y, text: 'Manggarai', fontSize: 10 });

test('keeps the higher-priority label, flips the next one, drops the one with no room', () => {
  const placed = placeLabels([label('a', 200, 100), label('b', 205, 102), label('c', 203, 101)], 800, 520);
  assert.deepEqual(placed.map((p) => [p.key, p.anchor]), [['a', 'start'], ['b', 'end']]);
});

test('flips a label that would leave the map and avoids dots', () => {
  assert.equal(placeLabels([label('a', 790, 100)], 800, 520)[0].anchor, 'end');
  assert.equal(placeLabels([label('a', 100, 100)], 800, 520, [{ x: 130, y: 100, r: 5 }])[0].anchor, 'end');
});
