const CHECKIN_TTL_MS = 10 * 60 * 1000;
const MAX_CHECKINS = 500;

// Bounding box covering Merak–Jabodetabek–Purwakarta rail corridor
const MIN_LAT = -6.85;
const MAX_LAT = -5.85;
const MIN_LNG = 105.85;
const MAX_LNG = 107.65;

const checkinsByTrain = new Map(); // trainNo -> Array<{ clientId, lat, lng, tsMs }>

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function submitTrainCheckin({ trainNo, clientId, lat, lng }) {
  const cleanTrainNo = String(trainNo || '').trim().toUpperCase();
  if (!cleanTrainNo || cleanTrainNo.length > 32) {
    throw createHttpError(400, 'Nomor kereta tidak valid.');
  }

  const numLat = Number(lat);
  const numLng = Number(lng);
  if (
    !Number.isFinite(numLat) ||
    !Number.isFinite(numLng) ||
    numLat < MIN_LAT ||
    numLat > MAX_LAT ||
    numLng < MIN_LNG ||
    numLng > MAX_LNG
  ) {
    throw createHttpError(400, 'Koordinat GPS berada di luar koridor KRL Jabodetabek & KA Lokal.');
  }

  const cleanClientId = String(clientId || '').trim().slice(0, 80) || 'anonymous';
  const nowMs = Date.now();
  const list = (checkinsByTrain.get(cleanTrainNo) || []).filter(
    (entry) => nowMs - entry.tsMs < CHECKIN_TTL_MS && entry.clientId !== cleanClientId,
  );
  list.push({
    clientId: cleanClientId,
    lat: Number(numLat.toFixed(5)),
    lng: Number(numLng.toFixed(5)),
    tsMs: nowMs,
  });
  checkinsByTrain.set(cleanTrainNo, list.slice(-20));

  // Prevent unbounded growth
  if (checkinsByTrain.size > MAX_CHECKINS) {
    for (const [k, v] of checkinsByTrain.entries()) {
      const alive = v.filter((e) => nowMs - e.tsMs < CHECKIN_TTL_MS);
      if (alive.length === 0) checkinsByTrain.delete(k);
      else checkinsByTrain.set(k, alive);
    }
  }

  return getActiveTrainCheckins()[cleanTrainNo];
}

export function getActiveTrainCheckins() {
  const nowMs = Date.now();
  const result = {};
  for (const [trainNo, entries] of checkinsByTrain.entries()) {
    const alive = entries.filter((e) => nowMs - e.tsMs < CHECKIN_TTL_MS);
    if (alive.length === 0) {
      checkinsByTrain.delete(trainNo);
      continue;
    }
    checkinsByTrain.set(trainNo, alive);
    const avgLat = alive.reduce((acc, e) => acc + e.lat, 0) / alive.length;
    const avgLng = alive.reduce((acc, e) => acc + e.lng, 0) / alive.length;
    const latestTs = Math.max(...alive.map((e) => e.tsMs));
    result[trainNo] = {
      lat: Number(avgLat.toFixed(5)),
      lng: Number(avgLng.toFixed(5)),
      count: alive.length,
      updatedAt: new Date(latestTs).toISOString(),
      ageMin: Math.max(0, Math.round((nowMs - latestTs) / 60000)),
    };
  }
  return result;
}
