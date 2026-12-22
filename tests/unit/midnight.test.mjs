import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getStationDepartures,
  getNextTrainsBetween,
  getTripDetail,
  planRailJourneys,
} from '../../server/railEngine.js';
import { planJourney } from '../../server/multimodalPlanner.js';

// THB: KA 5176 leaves 23:54, KA 5178 leaves 00:07 (stored above 24:00). MRI -> BKS: 00:08 and 00:22.
const row = (time, trainNo, delays) =>
  getStationDepartures('THB', time, null, delays).filter((d) => d.trainNo === trainNo);

test('board keeps the after-midnight train before and after 00:00', () => {
  const before = row('23:50', '5178');
  const after = row('00:05', '5178');
  assert.equal(before.length, 1);
  assert.equal(after.length, 1);
  assert.equal(before[0].countdownMin, 17);
  assert.equal(after[0].countdownMin, 2);
  assert.equal(after[0].isLastTrain, true);
  assert.equal(after[0].isNextDay, undefined);
  // Same service-day seconds on both sides of midnight.
  assert.equal(after[0].departureSec, before[0].departureSec);

  const board = getStationDepartures('THB', '00:05');
  assert.equal(board[0].trainNo, '5178');
  assert.equal(board[1].effectiveDeparture, '04:26');
  assert.equal(new Set(board.map((d) => d.trainNo)).size, board.length, 'no duplicate rows');
  for (let i = 1; i < board.length; i++) assert.ok(board[i].departureSec >= board[i - 1].departureSec);
  assert.deepEqual(row('00:10', '5178').filter((d) => d.countdownMin < 60), []);
});

test('a delay that pushes a train past midnight keeps it on the board', () => {
  const delays = { CIKARANG: 20 };
  const [late] = row('00:05', '5176', delays);
  assert.equal(late.effectiveDeparture, '00:14');
  assert.equal(late.countdownMin, 9);
});

test('next trains between stations keep the after-midnight trains first', () => {
  const before = getNextTrainsBetween('MRI', 'BKS', '00:05');
  assert.deepEqual(before.next.map((t) => t.departureTime), ['00:08', '00:22', '04:10']);
  const late = getNextTrainsBetween('MRI', 'BKS', '23:50');
  const same = late.next.find((t) => t.trainNo === before.next[0].trainNo);
  assert.equal(same.departureSec, before.next[0].departureSec);
  assert.ok(before.next[0].departureSec <= before.lastTrain.departureSec);
});

test('trip detail marks stops already passed after midnight', () => {
  const stops = getTripDetail('5178', '00:10').stops;
  const thb = stops.findIndex((s) => s.stationId === 'THB');
  assert.equal(stops[thb].passed, true);
  assert.equal(stops.at(-1).passed, false);
});

test('arrive-by an early-hours time uses the evening trains', () => {
  const plan = planRailJourneys({ originStationId: 'MRI', destStationId: 'BKS', mode: 'ARRIVE_BY', targetTimeWib: '00:45' });
  assert.equal(plan.status, 'OK');
  assert.ok(plan.variants.N.railArrivalSec <= 86400 + 35 * 60);
});

test('journey planner: last train after midnight, and no unreachable "tomorrow" train', async () => {
  const station = (id) => ({ label: id, stationId: id, lat: 0, lng: 0, source: 'station' });
  const ask = (targetTime) =>
    planJourney({ origin: station('MRI'), destination: station('BKS'), mode: 'DEPART_NOW', targetTime, entryBufferMin: 0 }, {});
  const night = await ask('00:10');
  assert.equal(night.variants.N.railDepartureAt, '00:22');
  assert.equal(night.warnings.isLastTrain, true);
  const tooLate = await planJourney(
    { origin: station('MRI'), destination: station('BKS'), mode: 'DEPART_NOW', targetTime: '23:50', entryBufferMin: 60 },
    {},
  );
  assert.equal(tooLate.plannedForTomorrow, true);
  assert.equal(tooLate.variants.N.railDepartureAt, '04:10');
});

test('daytime board and next trains are plain clock times', () => {
  const sec = (hhmm) => Number(hhmm.slice(0, 2)) * 3600 + Number(hhmm.slice(3)) * 60;
  const board = getStationDepartures('THB', '08:00');
  assert.ok(board.length === 40 && board[0].departureSec >= sec('08:00'));
  for (const d of board) {
    assert.equal(Math.floor(d.departureSec / 60) * 60, sec(d.effectiveDeparture));
    assert.equal(d.countdownMin, Math.round((d.departureSec - sec('08:00')) / 60));
    assert.equal(d.isNextDay, undefined);
  }
  const next = getNextTrainsBetween('MRI', 'BKS', '08:00').next;
  assert.ok(next[0].departureSec >= sec('08:00') && next[0].departureSec < sec('09:00'));
});
