// Builds data/schedules.json from the official GAPEKA 2026 timetable
// (KP DJKA 116 Tahun 2026, Lampiran II "Buku Perjalanan KA", valid from 1 Dec 2026),
// extracted to data/gapeka2026_krl_compact.txt, then regenerates server/railData.js.
//
// Compact line format: <trainNo>|<line code>|<STATION>:<times>;...
// times are minutes after midnight: "dep" or "dep,arr" (either order), empty when the
// decree marks the stop "Sb/Berh" without a printed time (we interpolate those).
// Passing stations ("Ls") and fakultatif (F) trains were left out at extraction.
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const read = (p) => JSON.parse(readFileSync(root + p, 'utf8'));
const stations = read('data/stations.json');
const stationList = Array.isArray(stations) ? stations : stations.stations;
const byId = new Map(stationList.map((s) => [s.id, s]));

const LINE = { B: 'BOGOR', C: 'CIKARANG', R: 'RANGKAS', T: 'TANGERANG', P: 'PRIOK', M: 'MERAK', W: 'WALAHAR', J: 'JATILUHUR' };

function hav(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function lineFor(code, ids) {
  if (code !== 'F') return LINE[code];
  // Feeder trains: the line most of their stations belong to.
  const count = new Map();
  for (const id of ids) for (const l of byId.get(id)?.lines || []) count.set(l, (count.get(l) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function direction(lineId, stops) {
  const first = byId.get(stops[0][0]);
  const last = byId.get(stops[stops.length - 1][0]);
  const kmFirst = first.lineKm?.[lineId] ?? 0;
  const kmLast = last.lineKm?.[lineId] ?? 0;
  const up = kmLast > kmFirst; // km grows away from the line's zero point
  const ids = stops.map((s) => s[0]);
  const name = last.name;
  switch (lineId) {
    case 'BOGOR':
      if (!up) return ['NORTHBOUND', name];
      return [ids.includes('NMO') ? 'SOUTHBOUND_NAMBO' : 'SOUTHBOUND', name];
    case 'CIKARANG': {
      const iM = ids.indexOf('MRI');
      const iS = ids.indexOf('PSE');
      if (iM >= 0 && iS >= 0) {
        return iS < iM ? ['LOOP_CW', `${name} (via Senen - Manggarai)`] : ['LOOP_CCW', `${name} (via Manggarai - Senen)`];
      }
      const via = iM >= 0 ? 'MRI' : iS >= 0 ? 'PSE' : 'LOCAL';
      const viaLabel = (via === 'MRI' && last.id === 'MRI') || (via === 'PSE' && last.id === 'PSE') ? '' : via === 'MRI' ? ' (via Manggarai)' : via === 'PSE' ? ' (via Senen)' : '';
      return [`${up ? 'WESTBOUND' : 'EASTBOUND'}_${via}`, `${name}${viaLabel}`];
    }
    case 'RANGKAS':
    case 'TANGERANG':
    case 'MERAK':
      return [up ? 'WESTBOUND' : 'EASTBOUND', name];
    default: // PRIOK, WALAHAR, JATILUHUR
      return [up ? 'EASTBOUND' : 'WESTBOUND', name];
  }
}

const trips = [];
const raw = readFileSync(root + 'data/gapeka2026_krl_compact.txt', 'utf8').trim().split('\n');
for (const row of raw) {
  const [trainNo, code, body] = row.split('|');
  const parts = body.split(';').map((p) => {
    const [id, t] = p.split(':');
    return { id, times: t ? t.split(',').map(Number) : [] };
  });
  // Unroll midnight: keep times increasing along the trip.
  let prev = null;
  for (const p of parts) {
    p.times = p.times.map((m) => {
      let v = m;
      while (prev !== null && v < prev - 360) v += 1440;
      return v;
    });
    if (p.times.length) prev = Math.max(...p.times);
  }
  // Cumulative distance for interpolation and fares.
  // shortcut: straight-line km from station pins. data/schedules.json predates the 2026-12 pin fixes, so
  // rerunning this changes 16 KRL station-pair fares; decide on track km for fares before committing that.
  let km = 0;
  parts.forEach((p, i) => {
    if (i > 0) km += hav(byId.get(parts[i - 1].id), byId.get(p.id));
    p.km = Math.round(km * 10) / 10;
  });
  // Fill stops printed without a time, by distance between the nearest timed stops.
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].times.length) continue;
    let a = i - 1;
    while (a >= 0 && !parts[a].times.length) a--;
    let b = i + 1;
    while (b < parts.length && !parts[b].times.length) b++;
    if (a < 0 || b >= parts.length) continue;
    const ta = Math.max(...parts[a].times);
    const tb = Math.min(...parts[b].times);
    const span = parts[b].km - parts[a].km || 1;
    const t = Math.round(ta + ((tb - ta) * (parts[i].km - parts[a].km)) / span);
    parts[i].interp = [t];
  }
  const stops = parts
    .filter((p) => p.times.length || p.interp)
    .map((p) => {
      const ts = p.times.length ? p.times : p.interp;
      return [p.id, Math.min(...ts) * 60, Math.max(...ts) * 60, p.km];
    });
  if (stops.length < 2) continue;
  const lineId = lineFor(code, stops.map((s) => s[0]));
  const [directionGroup, headsign] = direction(lineId, stops);
  trips.push({ trainNo, lineId, headsign, directionGroup, stops, official: true });
}
trips.sort((a, b) => a.stops[0][2] - b.stops[0][2]);

const schedules = {
  version: 'GAPEKA 2026',
  source: 'KP DJKA 116 Tahun 2026 (Kementerian Perhubungan), berlaku 1 Desember 2026',
  trips,
};
writeFileSync(root + 'data/schedules.json', JSON.stringify(schedules));

// Regenerate the bundled data module used by the server, the Pages Function and offline mode.
const files = {
  linesData: 'data/lines.json',
  stationsData: 'data/stations.json',
  stationAccessData: 'data/station_access.json',
  transitConnectorsData: 'data/transit_connectors.json',
  schedulesData: 'data/schedules.json',
  railGeometryData: 'data/rail_geometry.json',
};
let out = '// Generated from data/*.json for universal ESM compatibility (Node 22, Vercel, Wrangler 3/4)\n';
out += '// Regenerate with: node scripts/build-schedules.mjs\n';
for (const [name, p] of Object.entries(files)) {
  out += `export const ${name} = ${JSON.stringify(read(p))};\n`;
}
writeFileSync(root + 'server/railData.js', out);
console.log(`trips: ${trips.length}`);
