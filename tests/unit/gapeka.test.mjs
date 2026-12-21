import test from 'node:test';
import assert from 'node:assert/strict';
import { schedulesData, stationsData } from '../../server/railData.js';
import { getStationDepartures, getTripDetail } from '../../server/railEngine.js';

test('GAPEKA 2026 timetable', async (t) => {
  await t.test('uses official train numbers for every trip', () => {
    assert.equal(schedulesData.version, 'GAPEKA 2026');
    assert.ok(schedulesData.trips.length > 1100);
    for (const trip of schedulesData.trips) assert.match(trip.trainNo, /^\d{2,4}$/);
  });

  await t.test('every stop is a known station and times never go backwards', () => {
    const ids = new Set(stationsData.map((s) => s.id));
    for (const trip of schedulesData.trips) {
      for (let i = 0; i < trip.stops.length; i++) {
        const [id, arr, dep] = trip.stops[i];
        assert.ok(ids.has(id), `${trip.trainNo} ${id}`);
        assert.ok(dep >= arr, `${trip.trainNo} ${id}`);
        if (i) assert.ok(arr >= trip.stops[i - 1][2], `${trip.trainNo} ${id}`);
      }
    }
  });

  await t.test('includes stations opened since the old data (Jatake, Tigaraksa, Pondok Rajeg)', () => {
    for (const id of ['JTK', 'TGS', 'PDRG']) {
      assert.ok(getStationDepartures(id, '07:00', null, {}).length > 0, id);
    }
  });

  await t.test('trip detail is found by its official number', () => {
    const first = getStationDepartures('MRI', '08:00', null, {})[0];
    const detail = getTripDetail(first.trainNo, '08:00', {});
    assert.equal(detail.trainNo, first.trainNo);
  });
});
