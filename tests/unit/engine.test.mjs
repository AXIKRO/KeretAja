import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';

import {
  getLines,
  getStationById,
  getStations,
  getRailGeometry,
  haversineMeters,
  getStationDepartures,
  calculateRailFare,
  getActiveTrains,
  parseTimeToSec,
} from '../../server/railEngine.js';
import { planJourney } from '../../server/multimodalPlanner.js';
import { parseGoogleMapsLink, isGoogleMapsUrl } from '../../server/googleMapsLinkParser.js';
import {
  listActiveReports,
  createReport,
  voteReport,
  getActiveDelaysByLine,
  resetReportsStoreForTest,
} from '../../server/reportsStore.js';
import {
  submitTrainCheckin,
  getActiveTrainCheckins,
} from '../../server/liveCheckinsCore.js';

const TEST_REPORTS_PATH = path.join(os.tmpdir(), 'keretaja-unit-reports.json');

describe('KeretAja Backend Engine & Security Suite', () => {
  beforeEach(() => {
    resetReportsStoreForTest(TEST_REPORTS_PATH);
  });

  it('Scenario #3: Pondok Pinang -> Stasiun Rangkasbitung (ARRIVE_BY 10:00, buf 10m) picks KBY and N-1', async () => {
    const plan = await planJourney({
      origin: {
        label: 'Pondok Pinang',
        lat: -6.2715,
        lng: 106.7755,
        source: 'landmark',
      },
      destination: {
        label: 'Stasiun Rangkasbitung',
        stationId: 'RK',
        lat: -6.3554,
        lng: 106.2512,
        source: 'station',
      },
      mode: 'ARRIVE_BY',
      targetTime: '10:00',
      arrivalBufferMin: 10,
      accessMode: 'motorcycle',
      isWeekend: false,
    });

    assert.equal(plan.status, 'OK');
    assert.ok(
      plan.selectedOriginStation.id === 'KBY' || plan.selectedOriginStation.id === 'PDJ',
      `Harus memilih KBY atau PDJ dari Pondok Pinang, mendapat ${plan.selectedOriginStation.id}`,
    );
    assert.ok(
      plan.selectedOriginStation.id === 'KBY' || plan.alternativeOriginStations.some((s) => s.stationId === 'KBY'),
      'Stasiun Kebayoran (KBY) harus selalu tersedia sebagai pilihan asal',
    );
    assert.equal(plan.selectedDestStation.id, 'RK');
    assert.equal(plan.recommendedMode, 'N-1');

    const vN1 = plan.variants['N-1'];
    assert.ok(vN1, 'Varian N-1 harus tersedia');
    assert.equal(vN1.recommended, true);

    const leaveSec = parseTimeToSec(vN1.leaveOriginAt);
    const depSec = parseTimeToSec(vN1.railDepartureAt);
    const arrSec = parseTimeToSec(vN1.railArrivalAt);
    const limitSec = parseTimeToSec('09:50');

    assert.ok(leaveSec < depSec, `leaveOriginAt (${vN1.leaveOriginAt}) harus < railDepartureAt (${vN1.railDepartureAt})`);
    assert.ok(depSec < arrSec, `railDepartureAt (${vN1.railDepartureAt}) harus < railArrivalAt (${vN1.railArrivalAt})`);
    assert.ok(arrSec <= limitSec, `railArrivalAt (${vN1.railArrivalAt}) harus <= 09:50`);

    if (plan.variants.N) {
      assert.ok(
        parseTimeToSec(plan.variants.N.railDepartureAt) > depSec,
        'Kereta N harus lebih siang daripada N-1',
      );
    }
    if (plan.variants['N-2']) {
      assert.ok(
        depSec > parseTimeToSec(plan.variants['N-2'].railDepartureAt),
        'Kereta N-1 harus lebih siang daripada N-2',
      );
    }
  });

  it('Scenario #4: Bogor -> Caffe X / Kopi Kalyan Senopati picks Bogor origin, Jakarta dest + Walk/Transum/Ojol options', async () => {
    const plan = await planJourney({
      origin: {
        label: 'Bogor / Kebun Raya',
        lat: -6.5976,
        lng: 106.7996,
        source: 'landmark',
      },
      destination: {
        label: 'Caffe X / Kopi Kalyan Senopati',
        lat: -6.2368,
        lng: 106.8112,
        source: 'landmark',
      },
      mode: 'DEPART_NOW',
      targetTime: '08:00',
      accessMode: 'motorcycle',
      isWeekend: false,
    });

    assert.equal(plan.status, 'OK');
    assert.equal(plan.selectedOriginStation.id, 'BOO');
    assert.ok(plan.selectedDestStation?.id, 'Harus memilih stasiun turun di Jakarta');
    assert.ok(plan.alternativeDestStations.length >= 1, 'Harus ada alternatif stasiun tujuan');

    const modes = plan.lastMileOptions.map((o) => o.id);
    assert.ok(modes.includes('walk'), 'Harus menyertakan opsi Jalan Kaki');
    assert.ok(modes.includes('ojol_motor'), 'Harus menyertakan opsi Ojol Motor');
    assert.ok(modes.includes('transum'), 'Harus menyertakan opsi Transum');

    for (const opt of plan.lastMileOptions) {
      assert.ok(
        opt.deepLinks?.googleMaps?.startsWith('https://www.google.com/maps/dir/'),
        `Deep link Google Maps tidak valid untuk ${opt.id}`,
      );
    }
  });

  it('KA Lokal Merak (KBY -> CLG) includes RK transfer >= 20m, kaLokalTicketRequired, and longHeadway warning', async () => {
    const plan = await planJourney({
      origin: {
        label: 'Stasiun Kebayoran',
        stationId: 'KBY',
        source: 'station',
      },
      destination: {
        label: 'Stasiun Cilegon',
        stationId: 'CLG',
        source: 'station',
      },
      mode: 'DEPART_NOW',
      targetTime: '06:00',
      accessMode: 'walk',
      isWeekend: false,
    });

    assert.equal(plan.status, 'OK');
    assert.equal(plan.warnings.kaLokalTicketRequired, true);
    assert.equal(plan.warnings.longHeadway, true);

    const primary = plan.variants[plan.recommendedMode] || plan.variants['N-1'] || plan.variants.N;
    assert.ok(primary, 'Harus ada varian perjalanan KBY -> CLG');
    assert.ok(primary.legs.length >= 2, 'Harus ada minimal 2 leg (KRL + KA Lokal)');

    const rkTransferIdx = primary.legs.findIndex((l) => l.fromStationId === 'RK');
    assert.ok(rkTransferIdx > 0, 'Harus transit di Stasiun Rangkasbitung (RK)');
    const krlArriveSec = parseTimeToSec(primary.legs[rkTransferIdx - 1].arrivalTime);
    const lokalDepartSec = parseTimeToSec(primary.legs[rkTransferIdx].departureTime);
    assert.ok(lokalDepartSec - krlArriveSec >= 20 * 60, 'Jeda pindah gate KRL -> KA Lokal di RK harus >= 20 menit');
  });

  it('KRL tariff formula (<=25km=3000, 35km=4000, 46km=6000) and KA Lokal flat fares', () => {
    const lines = getLines();
    const krlLine = lines.find((l) => l.operator === 'KRL');
    const merakLine = lines.find((l) => l.operator === 'KA_LOKAL' && l.name.toLowerCase().includes('merak'));
    const walaharLine = lines.find((l) => l.operator === 'KA_LOKAL' && l.name.toLowerCase().includes('walahar'));
    const jatiluhurLine = lines.find((l) => l.operator === 'KA_LOKAL' && l.name.toLowerCase().includes('jatiluhur'));

    assert.ok(krlLine && merakLine && walaharLine && jatiluhurLine, 'Semua lintas KRL & KA Lokal harus tersedia');

    assert.equal(
      calculateRailFare([{ lineId: krlLine.id, operator: 'KRL', distanceKm: 20 }]).krlFareIdr,
      3000,
    );
    assert.equal(
      calculateRailFare([{ lineId: krlLine.id, operator: 'KRL', distanceKm: 25 }]).krlFareIdr,
      3000,
    );
    assert.equal(
      calculateRailFare([{ lineId: krlLine.id, operator: 'KRL', distanceKm: 35 }]).krlFareIdr,
      4000,
    );
    assert.equal(
      calculateRailFare([{ lineId: krlLine.id, operator: 'KRL', distanceKm: 46 }]).krlFareIdr,
      6000,
    );

    assert.equal(
      calculateRailFare([{ lineId: merakLine.id, operator: 'KA_LOKAL', distanceKm: 60 }]).kaLokalFareIdr,
      3000,
    );
    assert.equal(
      calculateRailFare([{ lineId: walaharLine.id, operator: 'KA_LOKAL', distanceKm: 40 }]).kaLokalFareIdr,
      4000,
    );
    assert.equal(
      calculateRailFare([{ lineId: jatiluhurLine.id, operator: 'KA_LOKAL', distanceKm: 35 }]).kaLokalFareIdr,
      3000,
    );
  });

  it('Live train interpolation returns valid coordinates, bearing, status, and reflects verified delay', () => {
    const normalTrains = getActiveTrains('08:00', null, {});
    assert.ok(Array.isArray(normalTrains) && normalTrains.length > 0, 'Harus ada kereta aktif pukul 08:00 WIB');

    const sample = normalTrains[0];
    assert.ok(Number.isFinite(sample.lat) && sample.lat >= -7.5 && sample.lat <= -5.5);
    assert.ok(Number.isFinite(sample.lng) && sample.lng >= 105.5 && sample.lng <= 108.0);
    assert.ok(Number.isFinite(sample.bearing) && sample.bearing >= 0 && sample.bearing <= 360);
    assert.ok(sample.status === 'BERHENTI' || sample.status === 'MELAJU');

    const targetLineId = sample.lineId;
    const delayedTrains = getActiveTrains('08:00', [targetLineId], {
      [targetLineId]: { delayMinutes: 15, verified: true, reportCount: 2, note: 'Antrean masuk sinyal' },
    });
    assert.ok(delayedTrains.length > 0);
    assert.ok(
      delayedTrains.some((t) => t.delayMinutes === 15),
      'Kereta pada lintas terdampak harus merefleksikan delayMinutes = 15',
    );
  });

  it('Google Maps link parser extracts coords and blocks SSRF targets', async () => {
    const validUrl = 'https://www.google.com/maps/place/Kopi+Kalyan/@-6.2368,106.8112,17z';
    assert.equal(isGoogleMapsUrl(validUrl), true);

    const parsed = await parseGoogleMapsLink(validUrl);
    assert.equal(parsed.label, 'Kopi Kalyan');
    assert.ok(Math.abs(parsed.lat - (-6.2368)) < 1e-6);
    assert.ok(Math.abs(parsed.lng - 106.8112) < 1e-6);
    assert.equal(parsed.source, 'google_maps_link');

    const ssrfTargets = [
      'http://127.0.0.1:8080/api/v1/health',
      'http://169.254.169.254/latest/meta-data',
      'https://evil.com/maps',
    ];

    for (const badUrl of ssrfTargets) {
      await assert.rejects(
        () => parseGoogleMapsLink(badUrl),
        (err) => err?.statusCode === 400,
        `SSRF URL ${badUrl} wajib ditolak dengan statusCode 400`,
      );
    }
  });

  it('Community reports store: unverified initial report, duplicate vote 409, confirm activates delay, 3 resolved closes', () => {
    const lines = getLines();
    const firstLine = lines.find((l) => l.operator === 'KRL') || lines[0];

    const created = createReport({
      clientId: 'user-a',
      displayAuthor: 'Budi',
      lineId: firstLine.id,
      stationId: 'KBY',
      category: 'DELAY',
      estimatedDelayMin: 12,
      note: 'Tertahan sinyal masuk Tanah Abang',
    });

    assert.equal(created.verified, false);
    assert.equal(created.status, 'ACTIVE');

    let delays = getActiveDelaysByLine();
    assert.equal(delays[firstLine.id]?.verified, false);
    assert.equal(delays[firstLine.id]?.delayMinutes, 0);

    // Confirm by user-b -> verifies report & activates delay
    const confirmed = voteReport({
      clientId: 'user-b',
      reportId: created.id,
      voteType: 'CONFIRM',
    });
    assert.equal(confirmed.confirmCount, 1);
    assert.equal(confirmed.verified, true);

    delays = getActiveDelaysByLine();
    assert.equal(delays[firstLine.id]?.verified, true);
    assert.equal(delays[firstLine.id]?.delayMinutes, 12);

    // Duplicate vote by same clientId -> 409
    assert.throws(
      () => voteReport({ clientId: 'user-b', reportId: created.id, voteType: 'CONFIRM' }),
      (err) => err?.statusCode === 409,
    );

    // 3 RESOLVED votes close the report
    voteReport({ clientId: 'user-c', reportId: created.id, voteType: 'RESOLVED' });
    voteReport({ clientId: 'user-d', reportId: created.id, voteType: 'RESOLVED' });
    const closed = voteReport({ clientId: 'user-e', reportId: created.id, voteType: 'RESOLVED' });

    assert.equal(closed.resolvedCount, 3);
    assert.equal(closed.status, 'RESOLVED');
    assert.equal(listActiveReports({ lineId: firstLine.id }).length, 0);
  });

  it('KA Lokal Merak official code aliases (KEN->KRC, SG->SRG) and real GAPEKA 2026 departures', () => {
    const krc = getStationById('KEN');
    assert.ok(krc && krc.id === 'KRC', 'Kode resmi KEN harus memetakan ke Krenceng (KRC)');
    const srg = getStationById('SG');
    assert.ok(srg && srg.id === 'SRG', 'Kode resmi SG harus memetakan ke Serang (SRG)');

    const krcDeps = getStationDepartures('KRC', '05:00', null, {});
    assert.ok(krcDeps.length >= 6, 'Krenceng harus punya jadwal keberangkatan KA Lokal Merak resmi');
    assert.ok(
      krcDeps.some((d) => d.lineId === 'MERAK'),
      'Jadwal Krenceng harus berasal dari lintas MERAK',
    );
  });

  it('Crowdsourced live train check-in validates bounds and overlays GPS onto getActiveTrains', () => {
    assert.throws(
      () => submitTrainCheckin({ trainNo: 'KA-357', clientId: 'u1', lat: 12.34, lng: 106.5 }),
      (err) => err?.statusCode === 400,
      'Koordinat di luar koridor harus ditolak 400',
    );

    const active = getActiveTrains('08:00', null, {});
    assert.ok(active.length > 0);
    const target = active[0];
    const nearLat = target.lat + 0.004;
    const nearLng = target.lng + 0.004;
    const saved = submitTrainCheckin({
      trainNo: target.trainNo,
      clientId: 'passenger-1',
      lat: nearLat,
      lng: nearLng,
    });
    assert.equal(saved.count, 1);

    const checkins = getActiveTrainCheckins();
    const overlaid = getActiveTrains('08:00', [target.lineId], {}, checkins);
    const found = overlaid.find((t) => t.trainNo === target.trainNo);
    assert.ok(found, 'Kereta hasil check-in harus muncul');
    assert.equal(found.isCrowdsourced, true);
    assert.equal(found.livePassengerCount, 1);
    assert.ok(Math.abs(found.lat - nearLat) < 1e-4);
    assert.ok(Math.abs(found.lng - nearLng) < 1e-4);

    // A GPS point far from the scheduled position is ignored (wrong train or fake).
    const farCheckins = { [target.trainNo.toUpperCase()]: { lat: target.lat - 0.3, lng: target.lng + 0.3, count: 1, ageMin: 0 } };
    const farOverlay = getActiveTrains('08:00', [target.lineId], {}, farCheckins);
    const farFound = farOverlay.find((t) => t.trainNo === target.trainNo);
    assert.notEqual(farFound.isCrowdsourced, true);
  });

  it('Planner rejects empty or out-of-area coordinates instead of planning from 0,0', async () => {
    const base = { mode: 'DEPART_NOW', targetTime: '08:00', destination: { stationId: 'MRI' } };
    for (const origin of [{ label: 'x', lat: null, lng: null }, { label: 'x', lat: '', lng: '' }, { label: 'x', lat: 0, lng: 0 }]) {
      await assert.rejects(() => planJourney({ ...base, origin }, {}), (err) => err?.statusCode === 400);
    }
  });

  it('Stage 1 fixes: DEPART_NOW never yields past leaveOriginAt & station-to-station alt chips keep real distances', async () => {
    const plan = await planJourney({
      origin: { label: 'Pondok Pinang', lat: -6.2715, lng: 106.7755, source: 'landmark' },
      destination: { label: 'Stasiun Rangkasbitung', lat: -6.3526, lng: 106.2515, stationId: 'RK', source: 'station' },
      mode: 'DEPART_NOW',
      targetTime: '08:00',
      accessMode: 'motorcycle',
    });
    assert.equal(plan.status, 'OK');
    const fastest = plan.variants.N;
    assert.ok(fastest, 'DEPART_NOW harus menghasilkan varian Berangkat Tercepat (N)');
    assert.equal(fastest.label, 'Berangkat Tercepat');
    assert.ok(
      parseTimeToSec(fastest.leaveOriginAt) >= parseTimeToSec('08:00'),
      `leaveOriginAt (${fastest.leaveOriginAt}) tidak boleh di masa lalu (< 08:00)`,
    );

    const rkChip = plan.alternativeDestStations.find((s) => s.stationId === 'RK');
    const otherDestChip = plan.alternativeDestStations.find((s) => s.stationId !== 'RK');
    assert.ok(rkChip && rkChip.distanceKm === 0);
    if (otherDestChip) {
      assert.ok(otherDestChip.distanceKm > 0, `Stasiun alternatif (${otherDestChip.stationId}) tidak boleh 0 km`);
    }
  });

  it('Stage 1 fixes: CT vs CTR alias precision, 3-transfer MER->TNG RAPTOR, and train interpolation metadata', async () => {
    assert.equal(getStationById('CT')?.id, 'CT');
    assert.equal(getStationById('CTR')?.id, 'CTR');

    const merToTng = await planJourney({
      origin: { label: 'Stasiun Merak', lat: -5.9317, lng: 105.9998, stationId: 'MER', source: 'station' },
      destination: { label: 'Stasiun Tangerang', lat: -6.1767, lng: 106.6327, stationId: 'TNG', source: 'station' },
      mode: 'ARRIVE_BY',
      targetTime: '14:00',
      arrivalBufferMin: 5,
    });
    assert.equal(merToTng.status, 'OK', 'MER -> TNG (3 transfer: RK -> THB -> DU -> TNG) harus terpecahkan');
    const v = merToTng.variants[merToTng.recommendedMode] || merToTng.variants.N;
    assert.ok(v.legs.length >= 3, `Harus memiliki minimal 3 leg, dapat ${v.legs.length}`);
    const krlTransfers = v.legs.filter((l) => l.fareIncludedInKrlTap === true);
    assert.ok(krlTransfers.length >= 1, 'Leg transfer sesama KRL harus bertanda fareIncludedInKrlTap');

    const trains = getActiveTrains('08:30', null, {});
    const moving = trains.find((t) => t.status === 'MELAJU');
    assert.ok(moving, 'Harus ada kereta berstatus MELAJU di jam 08:30');
    assert.equal(typeof moving.lastStationLat, 'number');
    assert.equal(typeof moving.nextStationLat, 'number');
    assert.equal(typeof moving.lastStopSec, 'number');
    assert.equal(typeof moving.nextStopSec, 'number');
    assert.equal(typeof moving.serverNowSec, 'number');
    assert.ok(moving.nextStopSec > moving.lastStopSec);
  });
});

describe('Station coordinates', () => {
  // lineKm is wrong around these stations, so use the "letak" km from their Indonesian Wikipedia articles.
  const TRACK_KM = {
    DAR: 51.174, TEJ: 55.076, TGS: 58.05, CKY: 60.701, MJ: 62.548, // Rangkas
    RK: 79.694, JMB: 86.354, CTR: 90.647, CKS: 97.328, WLT: 104.908, SRG: 113.444, // Merak
    KRM: 121.621, TON: 126.534, CLG: 134.266, KRC: 137.905, MER: 148.115,
    KGD: 56.623, KWG: 62.869, KLI: 69.864, KOS: 73.774, // Walahar / Jatiluhur
  };
  // lineKm has one decimal and a station pin can sit a couple hundred metres from its km post.
  const TOLERANCE_KM = 0.35;

  it('neighbours are never further apart than the track between them, and the route line uses station points', () => {
    const byPoint = new Map(getStations().map((s) => [`${s.lng},${s.lat}`, s]));
    const drawn = new Set();
    for (const { properties, geometry } of getRailGeometry().features) {
      const line = properties.lineId;
      const stops = geometry.coordinates.map((p) => {
        const station = byPoint.get(p.join(','));
        assert.ok(station, `${line}: route point ${p} is not a station coordinate`);
        drawn.add(`${line}:${station.id}`);
        return station;
      });
      for (let i = 1; i < stops.length; i++) {
        const [a, b] = [stops[i - 1], stops[i]];
        const km = TRACK_KM[a.id] && TRACK_KM[b.id] ? TRACK_KM : { [a.id]: a.lineKm[line], [b.id]: b.lineKm[line] };
        const track = Math.abs(km[a.id] - km[b.id]);
        const straight = haversineMeters(a.lat, a.lng, b.lat, b.lng) / 1000;
        assert.ok(straight <= track + TOLERANCE_KM, `${line} ${a.id}-${b.id}: ${straight.toFixed(2)} km straight, ${track.toFixed(2)} km of track`);
      }
    }
    for (const s of getStations()) for (const line of s.lines) assert.ok(drawn.has(`${line}:${s.id}`), `${line}: route line skips ${s.id}`);
  });
});
