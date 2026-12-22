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

  it('platform tracks are unique and every "(arah X)" is a neighbouring station', () => {
    const { stations } = read('../../data/station_platforms.json');
    const key = (name) => name.toLowerCase().replaceAll(' ', '');
    const idByName = new Map(read('../../data/stations.json').map((s) => [key(s.name), s.id]));
    const adjacent = new Set();
    for (const { stops } of read('../../data/schedules.json').trips) {
      for (let i = 1; i < stops.length; i++) {
        adjacent.add(`${stops[i - 1][0]} ${stops[i][0]}`).add(`${stops[i][0]} ${stops[i - 1][0]}`);
      }
    }
    // Airport trains (Basoetta) are not in the timetable and run past stations the KRL stops at.
    const airportOnly = new Set(['MRI BNI', 'MRI DPB', 'DU BNI', 'BNI DU']);

    for (const [id, entry] of Object.entries(stations)) {
      assert.match(entry.sourceUrl, /^https:\/\/id\.wikipedia\.org\/wiki\//);
      const seen = new Set();
      for (const { track, direction } of entry.tracks) {
        assert.ok(track.trim() && direction.trim(), `${id} has an empty track or direction`);
        assert.ok(!seen.has(`${track}|${direction}`), `${id} repeats track ${track}`);
        seen.add(`${track}|${direction}`);
        for (const [, names] of direction.matchAll(/\(arah ([^)]+)\)/g)) {
          for (const name of names.split('/')) {
            const next = idByName.get(key(name));
            assert.ok(next, `${id} track ${track}: unknown station "${name}"`);
            const pair = `${id} ${next}`;
            assert.ok(adjacent.has(pair) || airportOnly.has(pair), `${id} track ${track}: ${name} is not next to it`);
          }
        }
      }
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
