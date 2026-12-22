import test from 'node:test';
import assert from 'node:assert/strict';
import { getTripDetail } from '../../server/railEngine.js';
import { schedulesData } from '../../server/railData.js';
import { legStopIds } from '../../src/lib/routeCorridor.ts';

/** The first real trip that calls at `from` and later at `to`. */
function legFor(from, to) {
  for (const trip of schedulesData.trips) {
    const ids = trip.stops.map((s) => s[0]);
    const a = ids.indexOf(from);
    if (a < 0 || ids.indexOf(to, a + 1) < 0) continue;
    const { stops } = getTripDetail(trip.trainNo);
    return { stops, leg: { fromStationId: from, toStationId: to, scheduledDepartureTime: stops[a].departureTime } };
  }
  throw new Error(`no trip ${from} -> ${to}`);
}

test('a Bogor line route does not run through the Nambo branch', () => {
  const { stops, leg } = legFor('BOO', 'CTA');
  assert.deepEqual(legStopIds(stops, leg), ['BOO', 'CLT', 'BJD', 'CTA']);
});

test('a Nambo route keeps its branch stations, in riding order', () => {
  const { stops, leg } = legFor('NMO', 'CTA');
  assert.deepEqual(legStopIds(stops, leg), ['NMO', 'CBN', 'PDRG', 'CTA']);
});

test('falls back to the two ends when the trip does not cover the leg', () => {
  const leg = { fromStationId: 'A', toStationId: 'B', scheduledDepartureTime: '10:00' };
  assert.deepEqual(legStopIds([], leg), ['A', 'B']);
});
