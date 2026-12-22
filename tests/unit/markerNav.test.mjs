import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextInDirection } from '../../src/lib/markerNav.ts';

const points = [
  { x: 0, y: 0 },
  { x: 10, y: 1 },
  { x: 5, y: 40 },
  { x: 10, y: 1 },
];

test('arrows go to the closest marker that way and stay put at the edge', () => {
  assert.equal(nextInDirection(points, 0, 'ArrowRight'), 1);
  assert.equal(nextInDirection(points, 0, 'ArrowDown'), 1);
  assert.equal(nextInDirection(points, 2, 'ArrowUp'), 1);
  assert.equal(nextInDirection(points, 0, 'ArrowLeft'), 0);
});

test('markers on the same spot are both reachable', () => {
  assert.equal(nextInDirection(points, 1, 'ArrowRight'), 3);
  assert.equal(nextInDirection(points, 3, 'ArrowLeft'), 1);
});
