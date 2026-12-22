import test from 'node:test';
import assert from 'node:assert/strict';
import { getStationById, getStations } from '../../server/railEngine.js';
import { planJourney } from '../../server/multimodalPlanner.js';

const karet = getStationById('KAT');

test('only stations the timetable never calls at are flagged', () => {
  assert.equal(karet.noTrips, true);
  assert.deepEqual(getStations().filter((s) => s.noTrips).map((s) => s.id), ['KAT']);
});

test('a station without trips is never picked automatically, only when named', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); }); // road routing falls back
  const atKaret = { lat: karet.lat, lng: karet.lng, label: 'Dekat Karet' };
  const bogor = { lat: -6.5956, lng: 106.7904, label: 'Stasiun Bogor', stationId: 'BOO' };
  const base = { mode: 'ARRIVE_BY', targetTime: '10:00' };

  for (const [origin, destination] of [[atKaret, bogor], [bogor, atKaret]]) {
    const plan = await planJourney({ ...base, origin, destination });
    assert.equal(plan.status, 'OK');
    assert.notEqual(plan.selectedOriginStation.id, 'KAT');
    assert.notEqual(plan.selectedDestStation.id, 'KAT');
    assert.ok(!plan.alternativeOriginStations.concat(plan.alternativeDestStations).some((s) => s.stationId === 'KAT'));
  }

  const named = await planJourney({ ...base, origin: { ...atKaret, stationId: 'KAT' }, destination: bogor });
  assert.equal(named.status, 'NO_SERVICE_TODAY');
  assert.equal(named.message, 'Tidak ada jadwal kereta di Stasiun Karet.');
});
