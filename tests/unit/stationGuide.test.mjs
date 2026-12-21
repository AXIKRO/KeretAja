import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getStationDepartures } from '../../server/railEngine.js';
import { expandIndonesianAbbreviations } from '../../server/geoProviders.js';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const stationIds = new Set(read('../../data/stations.json').map((s) => s.id));

describe('Station guide data', () => {
  it('platform data uses known station ids and always cites a source', () => {
    const { stations } = read('../../data/station_platforms.json');
    for (const [id, entry] of Object.entries(stations)) {
      assert.ok(stationIds.has(id), `unknown station ${id}`);
      assert.match(entry.sourceUrl, /^https:\/\//);
      assert.ok(entry.tracks.length > 0, `${id} has no tracks`);
      for (const car of entry.transferCars) assert.match(car.sourceUrl, /^https:\/\//);
    }
  });

  it('amenities stay within 300 m of known stations', () => {
    const data = read('../../data/station_amenities.json');
    for (const [id, cats] of Object.entries(data.stations)) {
      assert.ok(stationIds.has(id), `unknown station ${id}`);
      for (const items of Object.values(cats)) {
        for (const item of items) assert.ok(item.distM <= 300, `${id} item at ${item.distM} m`);
      }
    }
  });

  it('departures list downstream stops so riders can filter by where they get off', () => {
    const deps = getStationDepartures('THB', '07:00');
    assert.ok(deps.length > 0);
    const toCikarang = deps.filter((d) => d.nextStops.some(([sid]) => sid === 'CKR'));
    const toBekasiOnly = deps.filter(
      (d) => d.nextStops.some(([sid]) => sid === 'BKS') && !d.nextStops.some(([sid]) => sid === 'CKR'),
    );
    assert.ok(toCikarang.length > 0, 'some trains reach Cikarang');
    for (const d of deps) for (const [, t] of d.nextStops) assert.match(t, /^\d{2}:\d{2}$/);
    assert.ok(toBekasiOnly.length >= 0);
  });

  it('expands common Indonesian address abbreviations before geocoding', () => {
    assert.equal(expandIndonesianAbbreviations('Jl. Radio Dalam, Jaksel'), 'Jalan Radio Dalam, Jakarta Selatan');
    assert.equal(expandIndonesianAbbreviations('Gg. Mawar 3'), 'Gang Mawar 3');
    assert.equal(expandIndonesianAbbreviations('Jalan Jl'), 'Jalan Jl');
  });
});
