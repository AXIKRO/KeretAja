import {
  getStationById,
  getNearbyStations,
  getTransitConnectors,
  calculateRailFare,
  planRailJourneys,
  parseTimeToSec,
  formatSecToHHMM,
  getCurrentWibHHMM,
  haversineMeters,
} from './railEngine.js';
import {
  computeRoute,
  buildTransitGoogleMapsUrl,
  getTrafficMultiplier,
} from './geoProviders.js';

function badRequestError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function normalizeHHMM(raw) {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function resolveLocationInput(raw, fieldName) {
  if (!raw || typeof raw !== 'object') {
    throw badRequestError(`Field "${fieldName}" wajib diisi.`);
  }
  if (raw.stationId) {
    const st = getStationById(String(raw.stationId).trim().toUpperCase()) || getStationById(String(raw.stationId).trim());
    if (!st) {
      throw badRequestError(`Stasiun "${raw.stationId}" pada "${fieldName}" tidak ditemukan.`);
    }
    const defaultLabel = /^stasiun\s+/i.test(st.name) ? st.name : `Stasiun ${st.name}`;
    return {
      label: raw.label ? String(raw.label).trim() : defaultLabel,
      lat: Number.isFinite(Number(raw.lat)) ? Number(raw.lat) : st.lat,
      lng: Number.isFinite(Number(raw.lng)) ? Number(raw.lng) : st.lng,
      stationId: st.id,
      source: raw.source || 'station',
    };
  }

  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw badRequestError(`Koordinat "${fieldName}" tidak valid.`);
  }
  return {
    label: String(raw.label || fieldName).trim(),
    lat,
    lng,
    source: raw.source || 'pin',
  };
}

function isCurrentWibWeekend() {
  const wd = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    weekday: 'short',
  }).format(new Date());
  return wd === 'Sat' || wd === 'Sun';
}

function estimateRoadMinutesFast(distMeters, accessMode, targetTimeHHMM, isWeekend) {
  if (distMeters < 15) return accessMode === 'walk' ? 2 : 0;
  if (accessMode === 'walk') {
    return Math.max(2, Math.ceil((distMeters * 1.2) / 75));
  }
  const distKm = (distMeters * 1.35) / 1000;
  const speedKmh = accessMode === 'motorcycle' ? 26 : 28;
  const traffic = getTrafficMultiplier(targetTimeHHMM, accessMode, isWeekend);
  const baseMin = Math.max(distMeters > 300 ? 4 : 1, Math.round((distKm / speedKmh) * 60));
  return Math.max(baseMin, Math.round(baseMin * traffic.multiplier));
}

function estimateLastMileMinutesFast(distMeters, targetTimeHHMM, isWeekend) {
  const walkMeters = distMeters * 1.25;
  if (walkMeters <= 900) {
    return Math.max(2, Math.ceil(walkMeters / 75));
  }
  return estimateRoadMinutesFast(distMeters, 'motorcycle', targetTimeHHMM, isWeekend);
}

function getVariantClockTimes(variant) {
  const legs = Array.isArray(variant?.legs) ? variant.legs : [];
  const firstLeg = legs[0];
  const lastLeg = legs[legs.length - 1];
  const railDepartureAt = variant.railDepartureAt || firstLeg?.departureTime || '00:00';
  const railArrivalAt = variant.railArrivalAt || lastLeg?.arrivalTime || railDepartureAt;
  const depSec = parseTimeToSec(railDepartureAt);
  let arrSec = parseTimeToSec(railArrivalAt);
  if (arrSec < depSec) arrSec += 86400;
  const railDurationMin = variant.railDurationMin ?? Math.max(1, Math.round((arrSec - depSec) / 60));
  const transfersCount = variant.transfersCount ?? Math.max(0, legs.length - 1);
  return {
    railDepartureAt,
    railArrivalAt,
    depSec,
    arrSec,
    railDurationMin,
    transfersCount,
  };
}

function pickPrimaryVariant(railPlan) {
  if (!railPlan || !railPlan.variants) return null;
  const rec = railPlan.recommendedMode;
  if (rec && railPlan.variants[rec]) return railPlan.variants[rec];
  return railPlan.variants['N-1'] || railPlan.variants.N || railPlan.variants['N-2'] || null;
}

function scoreConnectorMatch(connector, destLabel) {
  const stopWords = new Set([
    'jalan', 'jln', 'jakarta', 'selatan', 'barat', 'timur', 'utara', 'pusat',
    'kota', 'kabupaten', 'stasiun', 'caffe', 'cafe', 'mall', 'indonesia',
  ]);
  const tokens = String(destLabel || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !stopWords.has(t));

  const dests = (connector.destinations || []).map((d) => d.toLowerCase());
  const poolText = [
    ...dests,
    (connector.stopName || '').toLowerCase(),
    ...(connector.corridors || []).map((c) => c.toLowerCase()),
    (connector.notes || '').toLowerCase(),
  ].join(' ');

  let score = 0;
  for (const token of tokens) {
    if (dests.some((d) => d.includes(token))) {
      score += 3;
    } else if (poolText.includes(token)) {
      score += 1;
    }
  }
  return score;
}

function formatIdr(value) {
  return `Rp${Math.round(value).toLocaleString('id-ID')}`;
}

function buildLastMileOptions(destStation, destination, walkLeg, motorLeg) {
  const options = [];
  const walkMeters = walkLeg.distanceMeters;
  const isWalkRecommended = walkMeters <= 900;

  const walkOption = {
    id: 'walk',
    mode: 'WALK',
    title: 'Jalan Kaki',
    subtitle: `${walkMeters} m · ~4,5 km/jam dari ${destStation.name}`,
    recommended: isWalkRecommended,
    distanceKm: walkLeg.distanceKm,
    durationMin: walkLeg.durationMin,
    fareMinIdr: 0,
    fareMaxIdr: 0,
    fareLabel: 'Gratis',
    ...(isWalkRecommended ? { badge: 'Rekomendasi · Dekat' } : {}),
    deepLinks: {
      googleMaps: walkLeg.deepLinks.googleMaps,
    },
    geometry: walkLeg.geometry,
  };

  // Transum connector scoring
  const connectors = getTransitConnectors(destStation.id) || [];
  let transumOption = null;
  let bestMatchScore = 0;

  if (connectors.length > 0) {
    let bestConnector = connectors[0];
    let bestRank = -Infinity;
    for (const c of connectors) {
      const mScore = scoreConnectorMatch(c, destination.label);
      const modeBonus = c.mode === 'TRANSJAKARTA' || c.mode === 'MRT' ? 0.5 : 0;
      const rank = mScore * 10 + modeBonus - (c.walkMinutes || 5) * 0.1;
      if (rank > bestRank) {
        bestRank = rank;
        bestConnector = c;
        bestMatchScore = mScore;
      }
    }

    const walkToStopMin = bestConnector.walkMinutes || 3;
    const transitRideMin = Math.max(6, Math.round((motorLeg.distanceKm / 18) * 60));
    const walkFromStopMin = 4;
    const transumDurationMin = walkToStopMin + transitRideMin + walkFromStopMin;
    const fare = Number(bestConnector.baseFareIdr || 0);

    const isTransumRecommended = !isWalkRecommended && bestMatchScore >= 1;

    transumOption = {
      id: 'transum',
      mode: 'TRANSUM',
      title: `${bestConnector.mode} · ${(bestConnector.corridors || []).slice(0, 2).join(' / ') || bestConnector.stopName}`,
      subtitle: `Halte ${bestConnector.stopName} (jalan ${walkToStopMin} mnt + naik ~${transitRideMin} mnt)`,
      recommended: isTransumRecommended,
      distanceKm: motorLeg.distanceKm,
      durationMin: transumDurationMin,
      fareMinIdr: fare,
      fareMaxIdr: fare,
      fareLabel: fare === 0 ? 'Gratis (JakLingko)' : formatIdr(fare),
      badge: isTransumRecommended ? 'Rekomendasi · Hemat' : 'Hemat · Transum',
      connector: bestConnector,
      matchedCorridors: bestConnector.corridors || [],
      deepLinks: {
        googleMaps: buildTransitGoogleMapsUrl(destStation, destination),
      },
      geometry: motorLeg.geometry,
    };
  }

  const isOjolRecommended = !isWalkRecommended && !(transumOption && transumOption.recommended);
  const ojolOption = {
    id: 'ojol_motor',
    mode: 'OJOL',
    title: 'Ojek Online (Motor)',
    subtitle: `${motorLeg.distanceKm} km · ${motorLeg.trafficLabel}`,
    recommended: isOjolRecommended,
    distanceKm: motorLeg.distanceKm,
    durationMin: motorLeg.durationMin,
    fareMinIdr: motorLeg.fareMinIdr || 10000,
    fareMaxIdr: motorLeg.fareMaxIdr || 13000,
    fareLabel: `${formatIdr(motorLeg.fareMinIdr || 10000)}–${formatIdr(motorLeg.fareMaxIdr || 13000)}`,
    badge: isOjolRecommended ? 'Rekomendasi · Tercepat' : 'Tercepat',
    deepLinks: motorLeg.deepLinks,
    geometry: motorLeg.geometry,
  };

  options.push(walkOption);
  if (transumOption) options.push(transumOption);
  options.push(ojolOption);

  // Put recommended option first, preserve order for the rest
  options.sort((a, b) => (a.recommended === b.recommended ? 0 : a.recommended ? -1 : 1));
  return options;
}

const VARIANT_META = {
  N: {
    label: 'Paling Mepet (N)',
    description: 'Kereta terakhir yang masih memenuhi batas waktu.',
  },
  'N-1': {
    label: 'Rekomendasi Aman (N-1)',
    description: 'Berangkat 1 kereta lebih awal sebagai cadangan anti-telat.',
  },
  'N-2': {
    label: 'Ekstra Santai (N-2)',
    description: 'Berangkat 2 kereta lebih awal dengan jeda waktu paling lega.',
  },
};

function enrichLegs(legs, railFareResult) {
  const legFares = Array.isArray(railFareResult?.legFares) ? railFareResult.legFares : [];
  return legs.map((leg, idx) => {
    const prevLeg = idx > 0 ? legs[idx - 1] : null;
    let transferNote = leg.transferStationNote;
    if (idx > 0 && !transferNote) {
      if (leg.fromStationId === 'MRI') {
        transferNote = 'Pindah peron lantai berbeda (~12 mnt)';
      } else if (
        (leg.fromStationId === 'RK' || leg.fromStationId === 'CKR') &&
        (leg.operator === 'KA_LOKAL' || prevLeg?.operator === 'KA_LOKAL')
      ) {
        transferNote = 'Tap-out KRL & pindah gate KA Lokal Access by KAI (~20 mnt)';
      } else {
        transferNote = `Pindah kereta di ${leg.fromStationName}`;
      }
    }
    return {
      ...leg,
      fareIdr: leg.fareIdr > 0 ? leg.fareIdr : (legFares[idx] ?? 0),
      ...(transferNote ? { transferStationNote: transferNote } : {}),
    };
  });
}

export async function planJourney(req, activeDelaysByLine = {}) {
  const origin = resolveLocationInput(req?.origin, 'origin');
  const destination = resolveLocationInput(req?.destination, 'destination');

  const mode = req?.mode === 'ARRIVE_BY' ? 'ARRIVE_BY' : 'DEPART_NOW';
  const targetTime = normalizeHHMM(req?.targetTime) || getCurrentWibHHMM();
  const arrivalBufferMin = req?.arrivalBufferMin !== undefined
    ? Math.max(0, Math.min(60, Math.round(Number(req.arrivalBufferMin) || 0)))
    : (mode === 'ARRIVE_BY' ? 10 : 0);
  const accessMode = ['walk', 'motorcycle', 'car'].includes(req?.accessMode)
    ? req.accessMode
    : 'motorcycle';
  const isWeekend = typeof req?.isWeekend === 'boolean' ? req.isWeekend : isCurrentWibWeekend();

  const originIsStation = Boolean(origin.stationId);
  const destIsStation = Boolean(destination.stationId);

  if (originIsStation && destIsStation && origin.stationId === destination.stationId) {
    throw badRequestError('Stasiun asal dan stasiun tujuan tidak boleh sama.');
  }

  const exitBufferMin = destIsStation ? 0 : 5;

  // Build candidate stations (K=3 nearest, preserving explicit stationId/overrides)
  let originCandidates = [];
  if (originIsStation) {
    const primary = getStationById(origin.stationId);
    const nearby = getNearbyStations(origin.lat, origin.lng, 3);
    originCandidates = [primary, ...nearby.filter((s) => s.id !== primary.id)].slice(0, 3);
  } else {
    originCandidates = getNearbyStations(origin.lat, origin.lng, 3);
  }

  if (req?.overrideOriginStationId) {
    const ovOrig = getStationById(String(req.overrideOriginStationId).trim().toUpperCase())
      || getStationById(String(req.overrideOriginStationId).trim());
    if (!ovOrig) {
      throw badRequestError(`Stasiun asal "${req.overrideOriginStationId}" tidak ditemukan.`);
    }
    if (!originCandidates.some((s) => s.id === ovOrig.id)) {
      originCandidates.push(ovOrig);
    }
  }

  let destCandidates = [];
  if (destIsStation) {
    const primary = getStationById(destination.stationId);
    const nearby = getNearbyStations(destination.lat, destination.lng, 3);
    destCandidates = [primary, ...nearby.filter((s) => s.id !== primary.id)].slice(0, 3);
  } else {
    destCandidates = getNearbyStations(destination.lat, destination.lng, 4);
  }

  if (req?.overrideDestStationId) {
    const ovDest = getStationById(String(req.overrideDestStationId).trim().toUpperCase())
      || getStationById(String(req.overrideDestStationId).trim());
    if (!ovDest) {
      throw badRequestError(`Stasiun tujuan "${req.overrideDestStationId}" tidak ditemukan.`);
    }
    if (!destCandidates.some((s) => s.id === ovDest.id)) {
      destCandidates.push(ovDest);
    }
  }

  if (originCandidates.length === 0 || destCandidates.length === 0) {
    throw badRequestError('Tidak ada stasiun terdekat yang tersedia.');
  }

  // Evaluate candidate pairs using fast Haversine estimate + rail engine
  const pairMatrix = new Map();
  let bestAutoPair = null;

  for (const oSt of originCandidates) {
    const firstMileDistM = originIsStation
      ? 0
      : haversineMeters(origin.lat, origin.lng, oSt.lat, oSt.lng);
    const firstMileEstMin = originIsStation
      ? 0
      : estimateRoadMinutesFast(firstMileDistM, accessMode, targetTime, isWeekend);
    const entryBufEst = req?.entryBufferMin !== undefined
      ? Math.max(0, Math.round(Number(req.entryBufferMin) || 0))
      : (originIsStation ? 5 : (oSt.defaultEntryBufferMin ?? 7));

    for (const dSt of destCandidates) {
      if (oSt.id === dSt.id) continue;

      const lastMileDistM = destIsStation
        ? 0
        : haversineMeters(dSt.lat, dSt.lng, destination.lat, destination.lng);
      const lastMileEstMin = destIsStation
        ? 0
        : estimateLastMileMinutesFast(lastMileDistM, targetTime, isWeekend);

      const railPlan = planRailJourneys({
        originStationId: oSt.id,
        destStationId: dSt.id,
        mode,
        targetTimeWib: targetTime,
        arrivalBufferMin,
        exitBufferMin,
        lastMileDurationMin: lastMileEstMin,
        activeDelaysByLine,
      });

      const primaryVariant = pickPrimaryVariant(railPlan);
      let totalDurationEst = firstMileEstMin + entryBufEst + exitBufferMin + lastMileEstMin;
      let transfersCount = 0;
      let rankingScore = 99999 + totalDurationEst;

      if (railPlan.status === 'OK' && primaryVariant) {
        const clocks = getVariantClockTimes(primaryVariant);
        totalDurationEst += clocks.railDurationMin;
        transfersCount = clocks.transfersCount;
        // +5 min transfer penalty per transfer so direct trips beat marginal 1-transfer trips
        // Prefer stations with Transum connectivity for non-station destinations
        let connectorBonus = 0;
        if (!destIsStation) {
          const conns = getTransitConnectors(dSt.id) || [];
          const hasMatch = conns.some((c) => scoreConnectorMatch(c, destination.label) >= 1);
          connectorBonus = hasMatch ? -4 : (conns.length > 0 ? -1.5 : 0);
        }
        rankingScore = totalDurationEst + transfersCount * 5 + connectorBonus;
      }

      const evalRecord = {
        originStation: oSt,
        destStation: dSt,
        firstMileDistM,
        firstMileEstMin,
        lastMileDistM,
        lastMileEstMin,
        railPlan,
        totalDurationEst,
        transfersCount,
        rankingScore,
      };

      pairMatrix.set(`${oSt.id}->${dSt.id}`, evalRecord);

      if (!bestAutoPair || evalRecord.rankingScore < bestAutoPair.rankingScore) {
        bestAutoPair = evalRecord;
      }
    }
  }

  // Select winning pair honoring explicit station selections and chip overrides
  let selectedOriginStation = bestAutoPair ? bestAutoPair.originStation : originCandidates[0];
  let selectedDestStation = bestAutoPair ? bestAutoPair.destStation : destCandidates[0];

  const effectiveOrigLock = req?.overrideOriginStationId
    ? (getStationById(String(req.overrideOriginStationId).trim().toUpperCase())?.id || req.overrideOriginStationId)
    : (originIsStation ? origin.stationId : null);
  const effectiveDestLock = req?.overrideDestStationId
    ? (getStationById(String(req.overrideDestStationId).trim().toUpperCase())?.id || req.overrideDestStationId)
    : (destIsStation ? destination.stationId : null);

  if (effectiveOrigLock || effectiveDestLock) {
    let bestOverridePair = null;
    for (const rec of pairMatrix.values()) {
      if (effectiveOrigLock && rec.originStation.id !== effectiveOrigLock) continue;
      if (effectiveDestLock && rec.destStation.id !== effectiveDestLock) continue;
      if (!bestOverridePair || rec.rankingScore < bestOverridePair.rankingScore) {
        bestOverridePair = rec;
      }
    }
    if (bestOverridePair) {
      selectedOriginStation = bestOverridePair.originStation;
      selectedDestStation = bestOverridePair.destStation;
    }
  }

  // Build station switcher chips
  const originChipRecords = originCandidates
    .map((oSt) => pairMatrix.get(`${oSt.id}->${selectedDestStation.id}`))
    .filter(Boolean);
  const bestOriginRec = originChipRecords.reduce(
    (best, cur) => (!best || cur.rankingScore < best.rankingScore ? cur : best),
    null,
  );
  const bestOriginTotalMin = bestOriginRec ? bestOriginRec.totalDurationEst : 0;

  const alternativeOriginStations = originChipRecords
    .map((rec) => ({
      stationId: rec.originStation.id,
      stationName: rec.originStation.name,
      distanceKm: Number((rec.firstMileDistM / 1000).toFixed(2)),
      accessMinutes: rec.firstMileEstMin,
      totalDurationMin: rec.totalDurationEst,
      deltaMin: rec.totalDurationEst - bestOriginTotalMin,
      transfersCount: rec.transfersCount,
      isDirect: rec.transfersCount === 0,
      isSelected: rec.originStation.id === selectedOriginStation.id,
      isBest: bestOriginRec ? rec.originStation.id === bestOriginRec.originStation.id : false,
    }))
    .sort((a, b) => a.totalDurationMin - b.totalDurationMin);

  const destChipRecords = destCandidates
    .map((dSt) => pairMatrix.get(`${selectedOriginStation.id}->${dSt.id}`))
    .filter(Boolean);
  const bestDestRec = destChipRecords.reduce(
    (best, cur) => (!best || cur.rankingScore < best.rankingScore ? cur : best),
    null,
  );
  const bestDestTotalMin = bestDestRec ? bestDestRec.totalDurationEst : 0;

  const alternativeDestStations = destChipRecords
    .map((rec) => ({
      stationId: rec.destStation.id,
      stationName: rec.destStation.name,
      distanceKm: Number((rec.lastMileDistM / 1000).toFixed(2)),
      accessMinutes: rec.lastMileEstMin,
      totalDurationMin: rec.totalDurationEst,
      deltaMin: rec.totalDurationEst - bestDestTotalMin,
      transfersCount: rec.transfersCount,
      isDirect: rec.transfersCount === 0,
      isSelected: rec.destStation.id === selectedDestStation.id,
      isBest: bestDestRec ? rec.destStation.id === bestDestRec.destStation.id : false,
    }))
    .sort((a, b) => a.totalDurationMin - b.totalDurationMin);

  // Compute exact OSRM road routes for winning pair
  const firstMile = originIsStation
    ? null
    : await computeRoute(origin, selectedOriginStation, accessMode, targetTime, isWeekend);

  let lastMileOptions = [];
  let chosenLastMileMin = 0;

  if (!destIsStation) {
    const [walkLeg, motorLeg] = await Promise.all([
      computeRoute(selectedDestStation, destination, 'walk', targetTime, isWeekend),
      computeRoute(selectedDestStation, destination, 'motorcycle', targetTime, isWeekend),
    ]);
    lastMileOptions = buildLastMileOptions(selectedDestStation, destination, walkLeg, motorLeg);
    const recommendedLastMile = lastMileOptions.find((o) => o.recommended) || lastMileOptions[0];
    chosenLastMileMin = recommendedLastMile ? recommendedLastMile.durationMin : motorLeg.durationMin;
  }

  const entryBufferMin = req?.entryBufferMin !== undefined
    ? Math.max(0, Math.min(60, Math.round(Number(req.entryBufferMin) || 0)))
    : (originIsStation ? 5 : (selectedOriginStation.defaultEntryBufferMin ?? 7));

  // Re-run rail planner with exact lastMileDurationMin & exitBufferMin
  const finalRailPlan = planRailJourneys({
    originStationId: selectedOriginStation.id,
    destStationId: selectedDestStation.id,
    mode,
    targetTimeWib: targetTime,
    arrivalBufferMin,
    exitBufferMin,
    lastMileDurationMin: chosenLastMileMin,
    activeDelaysByLine,
  });

  const firstMileMin = firstMile ? firstMile.durationMin : 0;
  const firstMileMinIdr = firstMile ? (firstMile.fareMinIdr || 0) : 0;
  const firstMileMaxIdr = firstMile ? (firstMile.fareMaxIdr || 0) : 0;
  const lastMileMinHematIdr = lastMileOptions.length > 0
    ? Math.min(...lastMileOptions.map((o) => o.fareMinIdr))
    : 0;
  const lastMileMaxCepatIdr = lastMileOptions.length > 0
    ? Math.max(...lastMileOptions.map((o) => o.fareMaxIdr))
    : 0;

  const targetSec = parseTimeToSec(targetTime);
  const formattedVariants = {};

  for (const modeKey of ['N', 'N-1', 'N-2']) {
    const rawVariant = finalRailPlan.variants?.[modeKey];
    if (!rawVariant) continue;

    const clocks = getVariantClockTimes(rawVariant);
    const railFare = calculateRailFare(rawVariant.legs || []);
    const formattedLegs = enrichLegs(rawVariant.legs || [], railFare);

    const arriveOriginStationSec = clocks.depSec - entryBufferMin * 60;
    const leaveOriginSec = arriveOriginStationSec - firstMileMin * 60;
    const arriveDestinationSec = clocks.arrSec + (exitBufferMin + chosenLastMileMin) * 60;

    let marginBeforeTargetMin = 0;
    if (mode === 'ARRIVE_BY') {
      let diffSec = targetSec - arriveDestinationSec;
      if (diffSec < -43200) diffSec += 86400;
      marginBeforeTargetMin = Math.round(diffSec / 60);
    }

    const totalDurationMin = Math.max(1, Math.round((arriveDestinationSec - leaveOriginSec) / 60));
    const meta = VARIANT_META[modeKey];

    formattedVariants[modeKey] = {
      safetyMode: modeKey,
      label: rawVariant.label || meta.label,
      description: rawVariant.description || meta.description,
      recommended: modeKey === finalRailPlan.recommendedMode,
      leaveOriginAt: formatSecToHHMM(((leaveOriginSec % 86400) + 86400) % 86400),
      arriveOriginStationAt: formatSecToHHMM(((arriveOriginStationSec % 86400) + 86400) % 86400),
      railDepartureAt: clocks.railDepartureAt,
      railArrivalAt: clocks.railArrivalAt,
      arriveDestinationAt: formatSecToHHMM(((arriveDestinationSec % 86400) + 86400) % 86400),
      marginBeforeTargetMin,
      totalDurationMin,
      railDurationMin: clocks.railDurationMin,
      transfersCount: clocks.transfersCount,
      legs: formattedLegs,
      ...(rawVariant.headwayGapFromLaterMin !== undefined
        ? { headwayGapFromLaterMin: rawVariant.headwayGapFromLaterMin }
        : {}),
      fareBreakdown: {
        krlFareIdr: railFare.krlFareIdr,
        kaLokalFareIdr: railFare.kaLokalFareIdr,
        railTotalIdr: railFare.railTotalIdr,
        firstMileMinIdr,
        firstMileMaxIdr,
        lastMileMinHematIdr,
        lastMileMaxCepatIdr,
        totalHematIdr: railFare.railTotalIdr + firstMileMinIdr + lastMileMinHematIdr,
        totalCepatIdr: railFare.railTotalIdr + firstMileMaxIdr + lastMileMaxCepatIdr,
      },
    };
  }

  const allLegs = Object.values(formattedVariants).flatMap((v) => v.legs || []);
  const hasKaLokal = Boolean(finalRailPlan.kaLokalWarning) || allLegs.some((l) => l.operator === 'KA_LOKAL');
  const hasLongHeadway = Boolean(finalRailPlan.longHeadwayWarning) || (finalRailPlan.headwayGapMin ?? 0) > 45;
  const hasDelay = Boolean(finalRailPlan.delayDetected) || allLegs.some((l) => (l.delayMinutes || 0) > 0);
  const hasReportedSource = allLegs.some((l) => String(l.dataSource || '').toLowerCase().includes('laporan'));

  let directFallback;
  if (finalRailPlan.status === 'NO_SERVICE_TODAY') {
    const directRoad = await computeRoute(origin, destination, 'motorcycle', targetTime, isWeekend);
    directFallback = {
      durationMin: directRoad.durationMin,
      distanceKm: directRoad.distanceKm,
      fareMinIdr: directRoad.fareMinIdr || 15000,
      fareMaxIdr: directRoad.fareMaxIdr || 25000,
      googleMapsUrl: directRoad.deepLinks.googleMaps,
    };
  }

  const effectiveArrivalLimit = finalRailPlan.effectiveRailArriveLimitSec !== undefined
    ? formatSecToHHMM(((finalRailPlan.effectiveRailArriveLimitSec % 86400) + 86400) % 86400)
    : targetTime;

  return {
    status: finalRailPlan.status === 'OK' ? 'OK' : 'NO_SERVICE_TODAY',
    ...(finalRailPlan.status === 'NO_SERVICE_TODAY'
      ? {
          message:
            'Tidak ada kereta yang memenuhi batas waktu tiba hari ini. Gunakan rute cadangan Ojol atau lihat kereta pertama esok hari.',
        }
      : {}),
    ...(finalRailPlan.nextDayFirstTrain ? { nextDayFirstTrain: finalRailPlan.nextDayFirstTrain } : {}),
    query: {
      origin,
      destination,
      mode,
      targetTime,
      effectiveArrivalLimit,
      arrivalBufferMin,
      entryBufferMin,
      accessMode,
      exitBufferMin,
    },
    selectedOriginStation,
    selectedDestStation,
    alternativeOriginStations,
    alternativeDestStations,
    firstMile,
    lastMileOptions,
    recommendedMode: finalRailPlan.recommendedMode || 'N-1',
    variants: formattedVariants,
    warnings: {
      kaLokalTicketRequired: hasKaLokal,
      ...(hasKaLokal
        ? {
            kaLokalMessage:
              'Perjalanan melibatkan KA Lokal (Merak/Walahar/Jatiluhur). Tiket wajib dibeli terpisah di aplikasi Access by KAI; KMT/e-money KRL tidak berlaku.',
          }
        : {}),
      longHeadway: hasLongHeadway,
      ...(hasLongHeadway
        ? {
            longHeadwayMessage: `Headway kereta cukup renggang (${finalRailPlan.headwayGapMin || '>45'} menit). Berangkat sesuai kereta aman agar tidak menunggu lama.`,
          }
        : {}),
      delayDetected: hasDelay,
      ...(hasDelay
        ? {
            delayMessage:
              finalRailPlan.delayMessage ||
              'Terdeteksi keterlambatan terverifikasi dari laporan komunitas pada salah satu lintas.',
          }
        : {}),
    },
    ...(directFallback ? { directFallback } : {}),
    dataSourceSummary: hasDelay || hasReportedSource
      ? 'Jadwal GAPEKA + Terkoreksi Laporan Komunitas'
      : 'Jadwal GAPEKA Resmi',
    generatedAtWib: getCurrentWibHHMM(),
  };
}
