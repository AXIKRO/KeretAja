import {
  linesData,
  stationsData,
  stationAccessData,
  transitConnectorsData,
  schedulesData,
  railGeometryData,
} from './railData.js';

const lineMap = new Map(linesData.map((l) => [l.id, l]));
const stationMap = new Map(stationsData.map((s) => [s.id, s]));
const trips = schedulesData.trips || [];

// Connectors indexed by stationId
const connectorsByStation = new Map();
for (const tc of transitConnectorsData) {
  if (!connectorsByStation.has(tc.stationId)) {
    connectorsByStation.set(tc.stationId, []);
  }
  connectorsByStation.get(tc.stationId).push(tc);
}

// Precompute station stop index & bucketed departure index for fast CSA/RAPTOR search
const stationDeparturesIndex = new Map(); // stationId -> Array<{ tripIdx, stopIdx, depSec, bucketKey }>
const stationBucketIndex = new Map(); // stationId -> Map<bucketKey, Array<{ tripIdx, stopIdx, depSec }>>

function canTransferAtStation(stationId) {
  const st = stationMap.get(stationId);
  if (!st) return false;
  return Boolean(st.isTransferHub || (st.lines && st.lines.length > 1));
}

for (let tripIdx = 0; tripIdx < trips.length; tripIdx++) {
  const trip = trips[tripIdx];
  const bucketKey = `${trip.lineId}|${trip.directionGroup}|${trip.headsign}`;
  const stops = trip.stops;
  for (let stopIdx = 0; stopIdx < stops.length - 1; stopIdx++) {
    const [stationId, , depSec] = stops[stopIdx];
    if (!stationDeparturesIndex.has(stationId)) {
      stationDeparturesIndex.set(stationId, []);
      stationBucketIndex.set(stationId, new Map());
    }
    stationDeparturesIndex.get(stationId).push({ tripIdx, stopIdx, depSec, bucketKey });

    const bMap = stationBucketIndex.get(stationId);
    if (!bMap.has(bucketKey)) bMap.set(bucketKey, []);
    bMap.get(bucketKey).push({ tripIdx, stopIdx, depSec });
  }
}

for (const list of stationDeparturesIndex.values()) {
  list.sort((a, b) => a.depSec - b.depSec);
}
for (const bMap of stationBucketIndex.values()) {
  for (const list of bMap.values()) {
    list.sort((a, b) => a.depSec - b.depSec);
  }
}

// Stations no trip calls at. That is all the timetable says, so the app does not call them closed.
const servedStationIds = new Set(trips.flatMap((t) => t.stops.map((s) => s[0])));
for (const st of stationsData) if (!servedStationIds.has(st.id)) st.noTrips = true;

// --- Utilities ---

export function parseTimeToSec(hhmm) {
  if (!hhmm || typeof hhmm !== 'string') return 0;
  const parts = hhmm.trim().split(':');
  const h = Number(parts[0]) || 0;
  const m = Number(parts[1]) || 0;
  const s = Number(parts[2]) || 0;
  return h * 3600 + m * 60 + s;
}

export function formatSecToHHMM(sec) {
  const clamped = Math.max(0, Math.round(sec));
  const totalMin = Math.floor(clamped / 60);
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getCurrentWibDate() {
  const wibStr = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  return new Date(wibStr);
}

export function getCurrentWibHHMM() {
  const d = getCurrentWibDate();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// The service day runs past 24:00 (last arrival about 01:23, first departure 03:45), so before
// 03:00 the running service day is still yesterday's. Keep in step with src/components/FavoriteRoutes.tsx.
const SERVICE_DAY_CUTOFF_SEC = 3 * 3600;

/** Add to clock seconds to get seconds counted from the current service day's 00:00. */
function serviceShiftSec(clockSec) {
  return clockSec < SERVICE_DAY_CUTOFF_SEC ? 86400 : 0;
}

/** Next clock second, on the caller's calendar day, at which a timetable time comes round; null if gone. */
function nextOccurrenceSec(serviceSec, fromSec) {
  if (serviceSec - 86400 >= fromSec) return serviceSec - 86400; // yesterday's run, due after midnight
  return serviceSec >= fromSec ? serviceSec : null;
}

const MAX_CHECKIN_OFFSET_M = 3000;

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

function computeBearing(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const brng = (toDeg(Math.atan2(y, x)) + 360) % 360;
  return Math.round(brng);
}

function resolveDelayMinutes(activeDelaysByLine, lineId) {
  const entry = activeDelaysByLine?.[lineId];
  if (entry == null) return 0;
  if (typeof entry === 'number') return Number.isFinite(entry) && entry > 0 ? Math.round(entry) : 0;
  if (typeof entry === 'object') {
    if (entry.verified === false) return 0;
    const mins = Number(entry.delayMinutes || 0);
    return Number.isFinite(mins) && mins > 0 ? Math.round(mins) : 0;
  }
  return 0;
}

function getDelaySecForLine(lineId, activeDelaysByLine = {}) {
  const mins = resolveDelayMinutes(activeDelaysByLine, lineId);
  return mins > 0 ? Math.round(mins * 60) : 0;
}

function formatDataSource(delayMinutes) {
  return delayMinutes > 0
    ? `Jadwal GAPEKA 2026, dikoreksi laporan (+${delayMinutes} mnt)`
    : 'Jadwal GAPEKA 2026';
}

// --- Data Getters ---

export function getLines() {
  return linesData;
}

export function getStations() {
  return stationsData;
}

const stationAliasMap = new Map();
for (const st of stationsData) {
  if (st.officialCode) stationAliasMap.set(st.officialCode.toUpperCase(), st);
  if (Array.isArray(st.aliases)) {
    for (const a of st.aliases) {
      stationAliasMap.set(String(a).toUpperCase(), st);
    }
  }
}
for (const st of stationsData) {
  stationAliasMap.set(st.id.toUpperCase(), st);
}

export function getStationById(id) {
  if (!id) return null;
  const raw = String(id).trim();
  return stationMap.get(raw) || stationAliasMap.get(raw.toUpperCase()) || null;
}

export function getNearbyStations(lat, lng, limit = 5) {
  const enriched = stationsData.map((st) => {
    const distanceMeters = haversineMeters(lat, lng, st.lat, st.lng);
    const walkMinutes = Math.max(1, Math.round(distanceMeters / 75));
    const driveMinutes = Math.max(2, Math.round((distanceMeters * 1.35) / 420));
    return {
      ...st,
      distanceMeters,
      walkMinutes,
      driveMinutes,
    };
  });
  enriched.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return enriched.slice(0, limit);
}

export function getStationAccess(stationId) {
  const station = getStationById(stationId);
  if (!station) return null;
  const access = stationAccessData[station.id] || stationAccessData[stationId] || {
    gates: [],
    parking: [],
    ojolDropoffs: [],
  };
  return {
    station,
    gates: access.gates || [],
    parking: access.parking || [],
    ojolDropoffs: access.ojolDropoffs || [],
    transitConnectors: getTransitConnectors(station.id),
  };
}

export function getTransitConnectors(stationId) {
  if (!stationId) return transitConnectorsData;
  return connectorsByStation.get(stationId) || [];
}

export function getRailGeometry() {
  return railGeometryData;
}

export function getScheduleVersion() {
  return schedulesData.version || 'GAPEKA-2026.1';
}

// --- Fare Calculation ---

function computeKrlDistanceFare(km) {
  if (km <= 0) return 3000;
  return 3000 + Math.max(0, Math.ceil((km - 25) / 10)) * 1000;
}

export function calculateRailFare(legs = []) {
  if (!Array.isArray(legs) || legs.length === 0) {
    return { krlFareIdr: 0, kaLokalFareIdr: 0, railTotalIdr: 0, legFares: [] };
  }

  let krlFareIdr = 0;
  let kaLokalFareIdr = 0;
  const legFares = new Array(legs.length).fill(0);

  // Contiguous KRL legs share one tap-in/tap-out fare based on cumulative KRL distance
  let idx = 0;
  while (idx < legs.length) {
    const leg = legs[idx];
    const line = lineMap.get(leg.lineId);
    const operator = leg.operator || line?.operator || 'KRL';

    if (operator === 'KA_LOKAL') {
      const flatFare = line?.flatFareIdr ?? 3000;
      legFares[idx] = flatFare;
      kaLokalFareIdr += flatFare;
      idx += 1;
    } else {
      // Group contiguous KRL legs
      let cumKm = 0;
      let prevTotalFare = 0;
      while (idx < legs.length) {
        const curLeg = legs[idx];
        const curLine = lineMap.get(curLeg.lineId);
        const curOp = curLeg.operator || curLine?.operator || 'KRL';
        if (curOp !== 'KRL') break;
        cumKm += Number(curLeg.distanceKm || 0);
        const newTotalFare = computeKrlDistanceFare(cumKm);
        const incremental = newTotalFare - prevTotalFare;
        legFares[idx] = incremental;
        prevTotalFare = newTotalFare;
        idx += 1;
      }
      krlFareIdr += prevTotalFare;
    }
  }

  return {
    krlFareIdr,
    kaLokalFareIdr,
    railTotalIdr: krlFareIdr + kaLokalFareIdr,
    legFares,
  };
}

// --- Station Departures, Trip Detail & Active Trains ---

export function getStationDepartures(
  stationId,
  timeWib = null,
  direction = null,
  activeDelaysByLine = {}
) {
  const entries = stationDeparturesIndex.get(stationId);
  if (!entries) return [];

  const nowSec = parseTimeToSec(timeWib || getCurrentWibHHMM());
  const shiftSec = serviceShiftSec(nowSec);
  const dirNeedle = direction ? String(direction).trim().toLowerCase() : null;

  const lastDepByBucket = new Map();
  for (const entry of entries) {
    const trip = trips[entry.tripIdx];
    const delaySec = resolveDelayMinutes(activeDelaysByLine, trip.lineId) * 60;
    const eff = entry.depSec + delaySec;
    const prev = lastDepByBucket.get(entry.bucketKey) ?? -1;
    if (eff > prev) lastDepByBucket.set(entry.bucketKey, eff);
  }

  const results = [];
  const pushResult = (entry, isNextDay = false) => {
    const trip = trips[entry.tripIdx];
    const line = lineMap.get(trip.lineId);
    if (!line) return;

    if (dirNeedle) {
      const matchDir =
        trip.directionGroup.toLowerCase().includes(dirNeedle) ||
        trip.headsign.toLowerCase().includes(dirNeedle);
      if (!matchDir) return;
    }

    const delayMinutes = resolveDelayMinutes(activeDelaysByLine, trip.lineId);
    const delaySec = delayMinutes * 60;
    const schedDepSec = entry.depSec;
    const serviceDepSec = schedDepSec + delaySec;
    const effDepSec = isNextDay ? serviceDepSec + 86400 : nextOccurrenceSec(serviceDepSec, nowSec);

    if (effDepSec === null || effDepSec < nowSec) return;
    const dayOffsetSec = effDepSec - serviceDepSec;

    const lastStop = trip.stops[trip.stops.length - 1];
    const effTerminusArrSec = lastStop[1] + delaySec;
    const isLastTrain =
      !isNextDay && Math.abs(serviceDepSec - (lastDepByBucket.get(entry.bucketKey) ?? -1)) <= 1;

    results.push({
      trainNo: trip.trainNo,
      lineId: trip.lineId,
      lineName: line.name,
      colorHex: line.colorHex,
      operator: line.operator,
      headsign: trip.headsign,
      directionGroup: trip.directionGroup,
      scheduledDeparture: formatSecToHHMM(schedDepSec),
      effectiveDeparture: formatSecToHHMM(effDepSec),
      departureSec: effDepSec + shiftSec,
      countdownMin: Math.max(0, Math.round((effDepSec - nowSec) / 60)),
      stopsCount: trip.stops.length - entry.stopIdx - 1,
      // Downstream stops, so the board can show only trains that reach a chosen station.
      nextStops: trip.stops
        .slice(entry.stopIdx + 1)
        .map(([sid, arrSec]) => [sid, formatSecToHHMM(arrSec + delaySec + dayOffsetSec)]),
      estimatedArrivalTerminus: formatSecToHHMM(effTerminusArrSec),
      delayMinutes,
      dataSource: formatDataSource(delayMinutes),
      isDelayed: delayMinutes > 0,
      ...(isLastTrain ? { isLastTrain: true } : {}),
      ...(isNextDay ? { isNextDay: true } : {}),
    });
  };

  for (const entry of entries) {
    pushResult(entry);
  }

  // After 22:00 WIB, append early-morning departures (+24h) if remaining today trips are few
  if (nowSec >= 22 * 3600 && results.length < 15) {
    for (const entry of entries) {
      if (entry.depSec <= 7 * 3600) {
        pushResult(entry, true);
      }
    }
  }

  results.sort((a, b) => a.departureSec - b.departureSec);
  return results.slice(0, 40);
}

export function getTripDetail(trainNo, nowWib = null, activeDelaysByLine = {}) {
  const trip = trips.find((t) => t.trainNo === trainNo);
  if (!trip) return null;

  const line = lineMap.get(trip.lineId);
  let nowSec = parseTimeToSec(nowWib || getCurrentWibHHMM());
  const delayMinutes = resolveDelayMinutes(activeDelaysByLine, trip.lineId);
  const delaySec = delayMinutes * 60;
  // Same rule as getActiveTrains: after midnight an evening trip is still on times above 24:00.
  if (nowSec < trip.stops[0][2] + delaySec && nowSec + 86400 <= trip.stops[trip.stops.length - 1][1] + delaySec) {
    nowSec += 86400;
  }

  const stops = trip.stops.map(([stationId, arrSec, depSec, cumKm], idx) => {
    const st = stationMap.get(stationId);
    const effArr = arrSec + delaySec;
    const effDep = depSec + delaySec;
    return {
      stationId,
      stationName: st ? st.name : stationId,
      arrivalTime: formatSecToHHMM(arrSec),
      departureTime: formatSecToHHMM(depSec),
      effectiveArrivalTime: formatSecToHHMM(effArr),
      effectiveDepartureTime: formatSecToHHMM(effDep),
      stopSequence: idx + 1,
      cumulativeKm: cumKm,
      passed: nowSec > effDep,
      isCurrent: nowSec >= effArr && nowSec <= effDep,
    };
  });

  return {
    trainNo: trip.trainNo,
    lineId: trip.lineId,
    lineName: line ? line.name : trip.lineId,
    colorHex: line ? line.colorHex : '#64748B',
    operator: line ? line.operator : 'KRL',
    headsign: trip.headsign,
    delayMinutes,
    dataSource: formatDataSource(delayMinutes),
    stops,
  };
}

export function getActiveTrains(
  nowWib = null,
  lineFilter = null,
  activeDelaysByLine = {},
  liveCheckinsByTrain = {}
) {
  const nowSec = parseTimeToSec(nowWib || getCurrentWibHHMM());
  const active = [];

  let allowedLines = null;
  if (Array.isArray(lineFilter) && lineFilter.length > 0) {
    allowedLines = new Set(lineFilter.map((id) => String(id).trim()).filter(Boolean));
  } else if (typeof lineFilter === 'string' && lineFilter.trim()) {
    allowedLines = new Set(lineFilter.split(',').map((id) => id.trim()).filter(Boolean));
  }

  for (const trip of trips) {
    if (allowedLines && !allowedLines.has(trip.lineId)) continue;
    const line = lineMap.get(trip.lineId);
    if (!line) continue;

    const delayMinutes = resolveDelayMinutes(activeDelaysByLine, trip.lineId);
    let effectiveSec = nowSec - delayMinutes * 60;
    const stops = trip.stops;
    const firstDep = stops[0][2];
    const lastArr = stops[stops.length - 1][1];

    // After midnight, trips that started the evening before run on times above 24:00.
    if (effectiveSec < firstDep && effectiveSec + 86400 <= lastArr) effectiveSec += 86400;
    if (effectiveSec < firstDep || effectiveSec > lastArr) continue;

    let pos = null;
    for (let i = 0; i < stops.length; i++) {
      const [sid, arrSec, depSec, km] = stops[i];
      const st = stationMap.get(sid);
      if (!st) continue;

      if (effectiveSec >= arrSec && effectiveSec <= depSec) {
        const nextStop = i + 1 < stops.length ? stops[i + 1] : null;
        const nextSt = nextStop ? stationMap.get(nextStop[0]) : null;
        const prevSt = i > 0 ? stationMap.get(stops[i - 1][0]) : null;
        const bearing = nextSt
          ? computeBearing(st.lat, st.lng, nextSt.lat, nextSt.lng)
          : prevSt
            ? computeBearing(prevSt.lat, prevSt.lng, st.lat, st.lng)
            : 0;

        pos = {
          trainNo: trip.trainNo,
          lineId: trip.lineId,
          lineName: line.name,
          colorHex: line.colorHex,
          operator: line.operator,
          headsign: trip.headsign,
          lat: st.lat,
          lng: st.lng,
          bearing,
          speedKmh: 0,
          status: 'BERHENTI',
          currentOrLastStationId: sid,
          currentOrLastStationName: st.name,
          nextStationId: nextStop ? nextStop[0] : null,
          nextStationName: nextSt ? nextSt.name : null,
          nextStationEtaMin: nextStop
            ? Math.max(1, Math.round((nextStop[1] - effectiveSec) / 60))
            : null,
          segmentProgress: 0,
          lastStopTime: formatSecToHHMM(depSec + delayMinutes * 60),
          nextStopTime: nextStop ? formatSecToHHMM(nextStop[1] + delayMinutes * 60) : null,
          lastStationLat: st.lat,
          lastStationLng: st.lng,
          nextStationLat: nextSt ? nextSt.lat : st.lat,
          nextStationLng: nextSt ? nextSt.lng : st.lng,
          lastStopSec: depSec + delayMinutes * 60,
          nextStopSec: nextStop ? nextStop[1] + delayMinutes * 60 : depSec + delayMinutes * 60,
          serverNowSec: nowSec,
          delayMinutes,
          dataSource: formatDataSource(delayMinutes),
        };
        break;
      }

      if (i + 1 < stops.length) {
        const [nextId, nextArrSec, , nextKm] = stops[i + 1];
        if (effectiveSec > depSec && effectiveSec < nextArrSec) {
          const nextSt = stationMap.get(nextId);
          if (!nextSt) break;
          const spanSec = Math.max(1, nextArrSec - depSec);
          const ratio = (effectiveSec - depSec) / spanSec;
          const lat = Number((st.lat + (nextSt.lat - st.lat) * ratio).toFixed(5));
          const lng = Number((st.lng + (nextSt.lng - st.lng) * ratio).toFixed(5));
          const segKm = Math.max(0.6, nextKm - km);
          const rawSpeed = Math.round(segKm / (spanSec / 3600));
          const speedKmh = Math.min(78, Math.max(25, rawSpeed));

          pos = {
            trainNo: trip.trainNo,
            lineId: trip.lineId,
            lineName: line.name,
            colorHex: line.colorHex,
            operator: line.operator,
            headsign: trip.headsign,
            lat,
            lng,
            bearing: computeBearing(st.lat, st.lng, nextSt.lat, nextSt.lng),
            speedKmh,
            status: 'MELAJU',
            currentOrLastStationId: sid,
            currentOrLastStationName: st.name,
            nextStationId: nextId,
            nextStationName: nextSt.name,
            nextStationEtaMin: Math.max(1, Math.round((nextArrSec - effectiveSec) / 60)),
            segmentProgress: Number(ratio.toFixed(2)),
            lastStopTime: formatSecToHHMM(depSec + delayMinutes * 60),
            nextStopTime: formatSecToHHMM(nextArrSec + delayMinutes * 60),
            lastStationLat: st.lat,
            lastStationLng: st.lng,
            nextStationLat: nextSt.lat,
            nextStationLng: nextSt.lng,
            lastStopSec: depSec + delayMinutes * 60,
            nextStopSec: nextArrSec + delayMinutes * 60,
            serverNowSec: nowSec,
            delayMinutes,
            dataSource: formatDataSource(delayMinutes),
          };
          break;
        }
      }
    }

    if (pos) {
      const checkin = liveCheckinsByTrain?.[trip.trainNo.toUpperCase()];
      // Only trust a passenger GPS point that sits near where the timetable puts
      // the train; a far-off point is more likely a wrong train or a fake.
      const nearSchedule =
        checkin &&
        Number.isFinite(checkin.lat) &&
        Number.isFinite(checkin.lng) &&
        haversineMeters(pos.lat, pos.lng, checkin.lat, checkin.lng) <= MAX_CHECKIN_OFFSET_M;
      if (nearSchedule) {
        pos.lat = checkin.lat;
        pos.lng = checkin.lng;
        pos.isCrowdsourced = true;
        pos.livePassengerCount = checkin.count || 1;
        pos.lastCheckinAgoMin = checkin.ageMin ?? 0;
        pos.dataSource = `Laporan GPS penumpang (${pos.livePassengerCount})`;
      }
      active.push(pos);
    }
  }

  return active;
}

// --- Journey Planning (CSA / Multi-Round RAPTOR) ---

function binarySearchFirst(arr, minSchedDepSec) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].depSec >= minSchedDepSec) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

function buildRailLeg(segment, delayMinutes, transferWaitBeforeMin, transferStationName, transferBufferMin) {
  const trip = trips[segment.tripIdx];
  const line = lineMap.get(trip.lineId);
  const fromStop = trip.stops[segment.fromIdx];
  const toStop = trip.stops[segment.toIdx];
  const fromSt = stationMap.get(fromStop[0]);
  const toSt = stationMap.get(toStop[0]);

  const delaySec = delayMinutes * 60;
  const schedDepSec = fromStop[2];
  const schedArrSec = toStop[1];
  const effDepSec = schedDepSec + delaySec;
  const effArrSec = schedArrSec + delaySec;
  const distanceKm = Number(Math.max(0.5, toStop[3] - fromStop[3]).toFixed(1));

  const leg = {
    lineId: trip.lineId,
    lineName: line ? line.name : trip.lineId,
    colorHex: line ? line.colorHex : '#64748B',
    operator: line ? line.operator : 'KRL',
    trainNo: trip.trainNo,
    headsign: trip.headsign,
    fromStationId: fromStop[0],
    fromStationName: fromSt ? fromSt.name : fromStop[0],
    toStationId: toStop[0],
    toStationName: toSt ? toSt.name : toStop[0],
    departureTime: formatSecToHHMM(effDepSec),
    arrivalTime: formatSecToHHMM(effArrSec),
    scheduledDepartureTime: formatSecToHHMM(schedDepSec),
    scheduledArrivalTime: formatSecToHHMM(schedArrSec),
    durationMin: Math.max(1, Math.round((effArrSec - effDepSec) / 60)),
    stopsCount: segment.toIdx - segment.fromIdx,
    distanceKm,
    delayMinutes,
    dataSource: formatDataSource(delayMinutes),
    fareIdr: 0,
  };

  if (transferWaitBeforeMin !== undefined) {
    leg.transferWaitBeforeMin = transferWaitBeforeMin;
    leg.transferStationNote = `Waktu pindah peron ±${transferBufferMin} mnt`;
  }

  return leg;
}

function finalizeItinerary(segments, activeDelaysByLine, offsetSec = 0) {
  const legs = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const trip = trips[seg.tripIdx];
    const delayMinutes = resolveDelayMinutes(activeDelaysByLine, trip.lineId);
    if (i === 0) {
      legs.push(buildRailLeg(seg, delayMinutes));
    } else {
      const prevSeg = segments[i - 1];
      const prevTrip = trips[prevSeg.tripIdx];
      const prevDelaySec = getDelaySecForLine(prevTrip.lineId, activeDelaysByLine);
      const curDelaySec = delayMinutes * 60;
      const prevArrEff = prevTrip.stops[prevSeg.toIdx][1] + prevDelaySec;
      const curDepEff = trip.stops[seg.fromIdx][2] + curDelaySec;
      const transferStId = trip.stops[seg.fromIdx][0];
      const transferSt = stationMap.get(transferStId);
      const transferWaitMin = Math.max(0, Math.round((curDepEff - prevArrEff) / 60));
      legs.push(
        buildRailLeg(
          seg,
          delayMinutes,
          transferWaitMin,
          transferSt ? transferSt.name : transferStId,
          transferSt ? transferSt.defaultTransferBufferMin : 6
        )
      );
    }
  }

  const fareResult = calculateRailFare(legs);
  for (let i = 0; i < legs.length; i++) {
    legs[i].fareIdr = fareResult.legFares[i];
  }

  const firstTrip = trips[segments[0].tripIdx];
  const lastTrip = trips[segments[segments.length - 1].tripIdx];
  const railDepartureSec =
    firstTrip.stops[segments[0].fromIdx][2] +
    getDelaySecForLine(firstTrip.lineId, activeDelaysByLine);
  const railArrivalSec =
    lastTrip.stops[segments[segments.length - 1].toIdx][1] +
    getDelaySecForLine(lastTrip.lineId, activeDelaysByLine);

  return {
    legs,
    railDepartureSec: railDepartureSec + offsetSec,
    railArrivalSec: railArrivalSec + offsetSec,
    railDurationMin: Math.max(1, Math.round((railArrivalSec - railDepartureSec) / 60)),
    transfersCount: segments.length - 1,
    fareBreakdown: {
      krlFareIdr: fareResult.krlFareIdr,
      kaLokalFareIdr: fareResult.kaLokalFareIdr,
      railTotalIdr: fareResult.railTotalIdr,
    },
  };
}

function findBestJourneyFromDeparture(
  originStationId,
  destStationId,
  entry0,
  maxArriveSec,
  activeDelaysByLine
) {
  const trip0 = trips[entry0.tripIdx];
  const delay0 = getDelaySecForLine(trip0.lineId, activeDelaysByLine);
  const dep0Eff = entry0.depSec + delay0;

  let best = null;
  const consider = (segments, arrEff) => {
    if (maxArriveSec !== null && arrEff > maxArriveSec) return;
    const transfers = segments.length - 1;
    // Prefer fastest arrival; mild 8-minute preference for fewer transfers
    const score = (arrEff - dep0Eff) + transfers * 480;
    if (!best || score < best.score || (score === best.score && transfers < best.transfers)) {
      best = { segments, arrEff, transfers, score };
    }
  };

  // Global earliest arrival seen at each hub across rounds (for dominance pruning)
  const bestArrAtHub = new Map([[originStationId, dep0Eff]]);
  let frontier = new Map(); // hubId -> { arrEff, segments }

  // Round 0: 0 transfers
  for (let i = entry0.stopIdx + 1; i < trip0.stops.length; i++) {
    const [sid, arrSec] = trip0.stops[i];
    if (sid === originStationId) break;
    const arrEff = arrSec + delay0;
    if (maxArriveSec !== null && arrEff > maxArriveSec) break;

    const seg0 = { tripIdx: entry0.tripIdx, fromIdx: entry0.stopIdx, toIdx: i };
    if (sid === destStationId) {
      consider([seg0], arrEff);
      break;
    }
    if (canTransferAtStation(sid)) {
      const prevBest = bestArrAtHub.get(sid);
      if (prevBest === undefined || arrEff < prevBest) {
        bestArrAtHub.set(sid, arrEff);
        frontier.set(sid, { arrEff, segments: [seg0] });
      }
    }
  }

  // Rounds 1..3: up to 3 transfers (4 rail legs). Run Round 1 even if direct exists; run Rounds 2-3 if !best.
  for (let round = 1; round <= 3; round += 1) {
    if (frontier.size === 0) break;
    if (round >= 2 && best) break;

    const nextFrontier = new Map();
    for (const [hubId, hubInfo] of frontier.entries()) {
      const hubSt = stationMap.get(hubId);
      const bufSec = (hubSt ? hubSt.defaultTransferBufferMin : 6) * 60;
      const minBoardEff = hubInfo.arrEff + bufSec;
      if (maxArriveSec !== null && minBoardEff >= maxArriveSec) continue;

      const bMap = stationBucketIndex.get(hubId);
      if (!bMap) continue;
      const lastTripIdx = hubInfo.segments[hubInfo.segments.length - 1].tripIdx;

      for (const [bucketKey, list] of bMap.entries()) {
        const [lineId] = bucketKey.split('|');
        const delay = getDelaySecForLine(lineId, activeDelaysByLine);
        const minSchedDep = minBoardEff - delay;
        const idx = binarySearchFirst(list, minSchedDep);
        if (idx === -1) continue;

        const entry = list[idx];
        if (entry.tripIdx === lastTripIdx) continue;
        const trip = trips[entry.tripIdx];

        for (let k = entry.stopIdx + 1; k < trip.stops.length; k++) {
          const [sidNext, arrSecNext] = trip.stops[k];
          if (sidNext === hubId || sidNext === originStationId) break;
          const arrEffNext = arrSecNext + delay;
          if (maxArriveSec !== null && arrEffNext > maxArriveSec) break;

          const newSeg = { tripIdx: entry.tripIdx, fromIdx: entry.stopIdx, toIdx: k };
          if (sidNext === destStationId) {
            consider([...hubInfo.segments, newSeg], arrEffNext);
            break;
          }
          if (canTransferAtStation(sidNext)) {
            const prevBest = bestArrAtHub.get(sidNext);
            if (prevBest === undefined || arrEffNext < prevBest) {
              bestArrAtHub.set(sidNext, arrEffNext);
              nextFrontier.set(sidNext, {
                arrEff: arrEffNext,
                segments: [...hubInfo.segments, newSeg],
              });
            }
          }
        }
      }
    }
    frontier = nextFrontier;
  }

  return best;
}

function findNextDayFirstTrain(originStationId, destStationId, activeDelaysByLine) {
  const entries = stationDeparturesIndex.get(originStationId) || [];
  const sorted = entries
    .map((e) => ({
      entry: e,
      effDep: e.depSec + getDelaySecForLine(trips[e.tripIdx].lineId, activeDelaysByLine),
    }))
    .sort((a, b) => a.effDep - b.effDep);

  for (const { entry } of sorted) {
    const found = findBestJourneyFromDeparture(
      originStationId,
      destStationId,
      entry,
      null,
      activeDelaysByLine
    );
    if (found) {
      const fin = finalizeItinerary(found.segments, activeDelaysByLine);
      const firstLeg = fin.legs[0];
      return {
        trainNo: firstLeg.trainNo,
        lineName: firstLeg.lineName,
        fromStationName: firstLeg.fromStationName,
        departureTime: formatSecToHHMM(fin.railDepartureSec),
        arrivalTime: formatSecToHHMM(fin.railArrivalSec),
      };
    }
  }
  return undefined;
}

/** Latest departure from origin today that still reaches dest (any number of transfers). */
export function findLastTrainToday(originStationId, destStationId, activeDelaysByLine = {}) {
  const entries = stationDeparturesIndex.get(originStationId) || [];
  const sorted = entries
    .map((e) => ({
      entry: e,
      effDep: e.depSec + getDelaySecForLine(trips[e.tripIdx].lineId, activeDelaysByLine),
    }))
    .sort((a, b) => b.effDep - a.effDep);

  let tries = 0;
  for (const { entry } of sorted) {
    if (++tries > 80) break;
    const found = findBestJourneyFromDeparture(
      originStationId,
      destStationId,
      entry,
      null,
      activeDelaysByLine
    );
    if (!found) continue;
    const fin = finalizeItinerary(found.segments, activeDelaysByLine);
    const firstLeg = fin.legs[0];
    return {
      trainNo: firstLeg.trainNo,
      lineName: firstLeg.lineName,
      fromStationName: firstLeg.fromStationName,
      departureSec: fin.railDepartureSec,
      arrivalSec: fin.railArrivalSec,
      departureTime: formatSecToHHMM(fin.railDepartureSec),
      arrivalTime: formatSecToHHMM(fin.railArrivalSec),
      transfers: Math.max(0, fin.legs.length - 1),
    };
  }
  return undefined;
}

/** Next few trains between two stations from a WIB time, plus today's last one. */
export function getNextTrainsBetween(fromStationId, toStationId, timeWib = null, activeDelaysByLine = {}) {
  const from = getStationById(fromStationId);
  const to = getStationById(toStationId);
  if (!from || !to || from.id === to.id) return null;
  const nowHHMM = timeWib || getCurrentWibHHMM();
  const plan = planRailJourneys({
    originStationId: from.id,
    destStationId: to.id,
    mode: 'DEPART_NOW',
    targetTimeWib: nowHHMM,
    activeDelaysByLine,
  });
  const next = Object.values(plan.variants || {})
    .sort((a, b) => a.railDepartureSec - b.railDepartureSec)
    .map((v) => ({
      trainNo: v.legs[0]?.trainNo,
      lineName: v.legs[0]?.lineName,
      departureSec: v.railDepartureSec,
      arrivalSec: v.railArrivalSec,
      departureTime: formatSecToHHMM(v.railDepartureSec),
      arrivalTime: formatSecToHHMM(v.railArrivalSec),
      transfers: Math.max(0, v.legs.length - 1),
    }));
  return {
    from: { id: from.id, name: from.name },
    to: { id: to.id, name: to.name },
    timeWib: nowHHMM,
    next,
    lastTrain: plan.lastTrain || findLastTrainToday(from.id, to.id, activeDelaysByLine),
    nextDayFirstTrain: plan.nextDayFirstTrain,
  };
}

export function planRailJourneys({
  originStationId,
  destStationId,
  mode = 'ARRIVE_BY',
  targetTimeWib = '10:00',
  arrivalBufferMin = 10,
  exitBufferMin = 0,
  lastMileDurationMin = 0,
  minRailDepartureBufferMin = 0,
  activeDelaysByLine = {},
}) {
  const originSt = getStationById(originStationId);
  const destSt = getStationById(destStationId);
  const clockSec = parseTimeToSec(targetTimeWib);
  // Both modes count from the service day's 00:00, so "00:45" means after tonight's trains.
  const shiftSec = serviceShiftSec(clockSec);
  const targetSec = clockSec + shiftSec;

  const effectiveRailArriveLimitSec =
    mode === 'ARRIVE_BY'
      ? targetSec -
        Number(arrivalBufferMin || 0) * 60 -
        Number(exitBufferMin || 0) * 60 -
        Number(lastMileDurationMin || 0) * 60
      : targetSec;

  // Clock seconds, not service-day seconds: compared with nextOccurrenceSec below.
  const minRailDepSec =
    mode === 'DEPART_NOW'
      ? clockSec + Math.max(0, Number(minRailDepartureBufferMin || 0)) * 60
      : 0;
  // DEPART_NOW trains that belong to the service day after the one now running.
  const nextServiceRuns = new WeakSet();

  // Build delay summary if any line has active delay
  const delayEntries = Object.keys(activeDelaysByLine || {})
    .map((lineId) => [lineId, resolveDelayMinutes(activeDelaysByLine, lineId)])
    .filter(([, mins]) => mins > 0);

  if (!originSt || !destSt || originStationId === destStationId) {
    return {
      status: 'NO_SERVICE_TODAY',
      variants: {},
      recommendedMode: 'N',
      effectiveRailArriveLimitSec,
      longHeadwayWarning: false,
      kaLokalWarning: false,
      delayDetected: false,
    };
  }

  const originEntries = stationDeparturesIndex.get(originStationId) || [];
  const entriesWithEff = originEntries.map((entry) => {
    const trip = trips[entry.tripIdx];
    const delaySec = getDelaySecForLine(trip.lineId, activeDelaysByLine);
    return { entry, effDep: entry.depSec + delaySec };
  });

  const rawCandidates = [];

  if (mode === 'ARRIVE_BY') {
    if (effectiveRailArriveLimitSec > 0) {
      // Sort departures descending (latest first)
      const candidates = entriesWithEff
        .filter((x) => x.effDep < effectiveRailArriveLimitSec)
        .sort((a, b) => b.effDep - a.effDep);

      let minArrSeen = Infinity;
      for (const { entry, effDep } of candidates) {
        const found = findBestJourneyFromDeparture(
          originStationId,
          destStationId,
          entry,
          effectiveRailArriveLimitSec,
          activeDelaysByLine
        );
        if (!found) continue;

        // If same departure time as previous, replace only if strictly better score
        const last = rawCandidates[rawCandidates.length - 1];
        if (last && last.railDepartureSec === effDep) {
          if (found.score < last._score) {
            const fin = finalizeItinerary(found.segments, activeDelaysByLine);
            fin._score = found.score;
            rawCandidates[rawCandidates.length - 1] = fin;
            minArrSeen = Math.min(minArrSeen, fin.railArrivalSec);
          }
          continue;
        }

        // Pareto filter: earlier departure MUST achieve a strictly earlier arrival
        if (found.arrEff < minArrSeen) {
          const fin = finalizeItinerary(found.segments, activeDelaysByLine);
          fin._score = found.score;
          rawCandidates.push(fin);
          minArrSeen = fin.railArrivalSec;
          if (rawCandidates.length >= 3) break;
        }
      }
    }
  } else {
    // DEPART_NOW: earliest departures >= minRailDepSec, removing strictly dominated departures
    const candidates = entriesWithEff
      .map(({ entry, effDep }) => {
        const occSec = nextOccurrenceSec(effDep, minRailDepSec);
        if (occSec === null) return null;
        const offsetSec = occSec + shiftSec - effDep;
        return { entry, offsetSec, depSec: effDep + offsetSec };
      })
      .filter(Boolean)
      .sort((a, b) => a.depSec - b.depSec);

    for (const { entry, offsetSec, depSec } of candidates) {
      const found = findBestJourneyFromDeparture(
        originStationId,
        destStationId,
        entry,
        null,
        activeDelaysByLine
      );
      if (!found) continue;

      const last = rawCandidates[rawCandidates.length - 1];
      if (last && last.railDepartureSec === depSec) {
        if (found.score < last._score) {
          const fin = finalizeItinerary(found.segments, activeDelaysByLine, offsetSec);
          fin._score = found.score;
          rawCandidates[rawCandidates.length - 1] = fin;
        }
        continue;
      }

      // If previous earlier departure(s) arrived at >= this arrival, they are dominated by this later departure
      while (
        rawCandidates.length > 0 &&
        rawCandidates[rawCandidates.length - 1].railArrivalSec >= found.arrEff + offsetSec
      ) {
        rawCandidates.pop();
      }

      const fin = finalizeItinerary(found.segments, activeDelaysByLine, offsetSec);
      fin._score = found.score;
      rawCandidates.push(fin);
      if (offsetSec > 0) nextServiceRuns.add(fin);

      // Keep scanning slightly past 3 in case the 4th departure dominates the 3rd
      if (rawCandidates.length >= 5) break;
    }
  }

  const ordered = rawCandidates.slice(0, 3).map((v) => {
    const clean = { ...v };
    delete clean._score;
    return clean;
  });

  if (ordered.length === 0) {
    const nextDayFirstTrain = findNextDayFirstTrain(
      originStationId,
      destStationId,
      activeDelaysByLine
    );
    return {
      status: 'NO_SERVICE_TODAY',
      variants: {},
      recommendedMode: 'N',
      nextDayFirstTrain,
      effectiveRailArriveLimitSec,
      longHeadwayWarning: false,
      kaLokalWarning: false,
      delayDetected: delayEntries.length > 0,
      delayMessage:
        delayEntries.length > 0
          ? `Laporan keterlambatan aktif pada: ${delayEntries
              .map(([lid, m]) => `${lineMap.get(lid)?.shortName || lid} (+${m} mnt)`)
              .join(', ')}`
          : undefined,
    };
  }

  const variants = {};
  if (ordered[0]) variants.N = ordered[0];
  if (ordered[1]) variants['N-1'] = ordered[1];
  if (ordered[2]) variants['N-2'] = ordered[2];

  let headwayGapMin;
  if (mode === 'ARRIVE_BY') {
    if (variants.N && variants['N-1']) {
      headwayGapMin = Math.round(
        (variants.N.railDepartureSec - variants['N-1'].railDepartureSec) / 60
      );
      variants['N-1'].headwayGapFromLaterMin = headwayGapMin;
    }
    if (variants['N-1'] && variants['N-2']) {
      variants['N-2'].headwayGapFromLaterMin = Math.round(
        (variants['N-1'].railDepartureSec - variants['N-2'].railDepartureSec) / 60
      );
    }
  } else {
    if (variants.N && variants['N-1']) {
      headwayGapMin = Math.round(
        (variants['N-1'].railDepartureSec - variants.N.railDepartureSec) / 60
      );
      variants['N-1'].headwayGapFromLaterMin = headwayGapMin;
    }
    if (variants['N-1'] && variants['N-2']) {
      variants['N-2'].headwayGapFromLaterMin = Math.round(
        (variants['N-2'].railDepartureSec - variants['N-1'].railDepartureSec) / 60
      );
    }
  }

  const recommendedMode =
    mode === 'ARRIVE_BY' ? (variants['N-1'] ? 'N-1' : 'N') : 'N';

  const allVariantLegs = Object.values(variants).flatMap((v) => v.legs);
  const kaLokalWarning = allVariantLegs.some((l) => l.operator === 'KA_LOKAL');
  const delayedInResult = allVariantLegs.filter((l) => l.delayMinutes > 0);
  const delayDetected = delayedInResult.length > 0;
  const delayMessage = delayDetected
    ? `Jadwal terkoreksi laporan komunitas: ${Array.from(
        new Set(
          delayedInResult.map((l) => `${l.lineName} (+${l.delayMinutes} mnt)`)
        )
      ).join(', ')}`
    : undefined;

  const longHeadwayWarning =
    typeof headwayGapMin === 'number' && headwayGapMin > 45;

  const thisServiceCount = rawCandidates.slice(0, 3).filter((v) => !nextServiceRuns.has(v)).length;
  const isLastTrain = mode === 'DEPART_NOW' && (thisServiceCount || ordered.length) === 1;

  return {
    status: 'OK',
    variants,
    recommendedMode,
    effectiveRailArriveLimitSec,
    headwayGapMin,
    longHeadwayWarning,
    kaLokalWarning,
    delayDetected,
    delayMessage,
    isLastTrain,
    lastTrain: findLastTrainToday(originStationId, destStationId, activeDelaysByLine),
  };
}
