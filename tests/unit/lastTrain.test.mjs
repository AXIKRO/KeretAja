import test from 'node:test';
import assert from 'node:assert/strict';
import { findLastTrainToday, getNextTrainsBetween } from '../../server/railEngine.js';
import { leavesNearLastTrain } from '../../src/lib/lastTrain.ts';

test('last train Bogor to Jakarta Kota is the latest departure that still arrives', () => {
  const last = findLastTrainToday('BOO', 'JAKK');
  assert.ok(last, 'expected a last train');
  assert.ok(last.departureSec >= 22 * 3600, 'last train should leave late in the evening');
  assert.ok(last.arrivalSec > last.departureSec);
  assert.match(last.trainNo, /^\d+/);
});

test('last train with transfers is found (Rangkasbitung to Kampung Bandan)', () => {
  const last = findLastTrainToday('RK', 'KPB');
  assert.ok(last);
  assert.ok(last.transfers >= 1);
});

test('next trains come in departure order and after the asked time', () => {
  const r = getNextTrainsBetween('BOO', 'JAKK', '07:00');
  assert.ok(r && r.next.length > 0);
  assert.ok(r.next[0].departureSec >= 7 * 3600);
  for (let i = 1; i < r.next.length; i++) assert.ok(r.next[i].departureSec >= r.next[i - 1].departureSec);
  assert.ok(r.lastTrain && r.lastTrain.departureSec >= r.next[0].departureSec);
});

test('next trains returns null for unknown or same station', () => {
  assert.equal(getNextTrainsBetween('BOO', 'BOO'), null);
  assert.equal(getNextTrainsBetween('XXX', 'BOO'), null);
});

test('last-train note: shown near the last train, also when a delay carries it past 03:00', () => {
  const at = (h, m) => h * 3600 + m * 60; // service seconds, 24+ is after midnight
  const near = leavesNearLastTrain;
  assert.ok(near('23:10', at(24, 20), at(22, 0)));
  assert.ok(near('00:05', at(24, 20), at(23, 50)));
  assert.ok(near('03:03', at(27, 22), at(26, 50)), 'delayed past 03:00');
  assert.ok(!near('18:00', at(24, 20), at(17, 0)), 'more than 3 h before');
  assert.ok(!near('06:50', at(24, 20), at(20, 0)), 'planned for tomorrow morning');
  assert.ok(!near('21:00', at(24, 20), at(22, 0)), 'already left');
});
