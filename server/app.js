import express from 'express';
import {
  getLines,
  getStations,
  getStationById,
  getNearbyStations,
  getStationAccess,
  getStationDepartures,
  getNextTrainsBetween,
  getTripDetail,
  getActiveTrains,
  getRailGeometry,
  getScheduleVersion,
  getCurrentWibHHMM,
} from './railEngine.js';
import { searchPlaces, resolveGoogleMapsLocation } from './geoProviders.js';
import { planJourney } from './multimodalPlanner.js';
import {
  listActiveReports,
  createReport,
  voteReport,
  getActiveDelaysByLine,
} from './reportsStore.js';
import {
  submitTrainCheckin,
  getActiveTrainCheckins,
} from './liveCheckinsCore.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.use(express.json({ limit: '64kb' }));

function createInMemoryRateLimiter({ windowMs, maxRequests, keyPrefix }) {
  const buckets = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const entry = buckets.get(key);

    if (!entry || now > entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      if (buckets.size > 2000) {
        for (const [k, v] of buckets.entries()) {
          if (now > v.resetAt) buckets.delete(k);
        }
      }
      return next();
    }

    if (entry.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: 'Terlalu banyak permintaan. Silakan coba lagi sebentar.',
      });
    }

    entry.count += 1;
    return next();
  };
}

const geoRateLimiter = createInMemoryRateLimiter({
  windowMs: 60_000,
  maxRequests: 90,
  keyPrefix: 'geo',
});

const reportsWriteRateLimiter = createInMemoryRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'reports',
});

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

app.get('/api/v1/health', (_req, res) => {
  res.json({
    status: 'ok',
    app: 'KeretAja',
    scheduleVersion: getScheduleVersion(),
    wibTime: getCurrentWibHHMM(),
  });
});

app.get('/api/v1/stations', (_req, res) => {
  res.json({
    version: getScheduleVersion(),
    stations: getStations(),
    lines: getLines(),
  });
});

app.get('/api/v1/stations/nearby', (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw httpError(400, 'Parameter lat dan lng tidak valid.');
  }
  const rawLimit = Number(req.query.limit ?? 5);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.round(rawLimit))) : 5;
  res.json({
    stations: getNearbyStations(lat, lng, limit),
  });
});

app.get('/api/v1/stations/:id/access', (req, res) => {
  const detail = getStationAccess(req.params.id);
  if (!detail) {
    throw httpError(404, `Stasiun "${req.params.id}" tidak ditemukan.`);
  }
  res.json(detail);
});

app.get('/api/v1/stations/:id/departures', (req, res) => {
  const station = getStationById(req.params.id);
  if (!station) {
    throw httpError(404, `Stasiun "${req.params.id}" tidak ditemukan.`);
  }
  const timeWib = typeof req.query.time === 'string' && /^\d{1,2}:\d{2}$/.test(req.query.time.trim())
    ? req.query.time.trim().padStart(5, '0')
    : getCurrentWibHHMM();
  const direction = typeof req.query.direction === 'string' && req.query.direction.trim()
    ? req.query.direction.trim()
    : null;
  const activeDelays = getActiveDelaysByLine();
  const departures = getStationDepartures(station.id, timeWib, direction, activeDelays);
  res.json({
    station,
    timeWib,
    departures,
  });
});

app.get('/api/v1/routes/next', (req, res) => {
  const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
  const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
  const result = getNextTrainsBetween(from, to, null, getActiveDelaysByLine());
  if (!result) throw httpError(404, 'Rute tidak ditemukan.');
  res.json(result);
});

app.get('/api/v1/trips/:trainNo', (req, res) => {
  const activeDelays = getActiveDelaysByLine();
  const nowWib = typeof req.query.time === 'string' && /^\d{1,2}:\d{2}$/.test(req.query.time.trim())
    ? req.query.time.trim().padStart(5, '0')
    : getCurrentWibHHMM();
  const detail = getTripDetail(req.params.trainNo, nowWib, activeDelays);
  if (!detail) {
    throw httpError(404, `Perjalanan kereta "${req.params.trainNo}" tidak ditemukan.`);
  }
  res.json(detail);
});

app.get('/api/v1/trains/live', (req, res) => {
  const rawLines = typeof req.query.lines === 'string' ? req.query.lines.trim() : '';
  const lineFilter = rawLines
    ? rawLines.split(',').map((s) => s.trim()).filter(Boolean)
    : null;
  const nowWib = typeof req.query.time === 'string' && /^\d{1,2}:\d{2}$/.test(req.query.time.trim())
    ? req.query.time.trim().padStart(5, '0')
    : getCurrentWibHHMM();
  const activeDelays = getActiveDelaysByLine();
  const liveCheckins = getActiveTrainCheckins();
  const trains = getActiveTrains(nowWib, lineFilter, activeDelays, liveCheckins);
  res.json({
    wibTime: nowWib,
    trains,
    trackingMode: 'SCHEDULE_ESTIMATE_CROWDSOURCED',
    crowdsourcedCount: Object.keys(liveCheckins).length,
  });
});

app.post('/api/v1/trains/checkin', reportsWriteRateLimiter, (req, res) => {
  // Identity from the network address, never from the body (prevents vote stuffing).
  const clientId = `ip:${req.ip}`;
  const saved = submitTrainCheckin({
    trainNo: req.body?.trainNo,
    clientId,
    lat: req.body?.lat,
    lng: req.body?.lng,
  });
  res.status(201).json({ ok: true, trainNo: req.body?.trainNo, checkin: saved });
});

app.get('/api/v1/rail-geometry', (_req, res) => {
  res.json(getRailGeometry());
});

app.post('/api/v1/plan/journey', geoRateLimiter, async (req, res) => {
  const activeDelays = getActiveDelaysByLine();
  const result = await planJourney(req.body, activeDelays);
  res.json(result);
});

app.get('/api/v1/geo/search', geoRateLimiter, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const biasLatLng = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  const results = await searchPlaces(q, biasLatLng);
  res.json({ results });
});

app.post('/api/v1/geo/parse-link', geoRateLimiter, async (req, res) => {
  const url = req.body?.url;
  const parsed = await resolveGoogleMapsLocation(url);
  res.json(parsed);
});

app.get('/api/v1/reports', (req, res) => {
  const lineId = typeof req.query.lineId === 'string' && req.query.lineId.trim()
    ? req.query.lineId.trim()
    : undefined;
  const stationId = typeof req.query.stationId === 'string' && req.query.stationId.trim()
    ? req.query.stationId.trim()
    : undefined;
  res.json({
    reports: listActiveReports({ lineId, stationId }),
  });
});

app.post('/api/v1/reports', reportsWriteRateLimiter, (req, res) => {
  // Identity from the network address, never from the body (prevents vote stuffing).
  const clientId = `ip:${req.ip}`;
  const created = createReport({
    clientId,
    displayAuthor: req.body?.displayAuthor,
    lineId: req.body?.lineId,
    stationId: req.body?.stationId,
    category: req.body?.category,
    estimatedDelayMin: req.body?.estimatedDelayMin,
    note: req.body?.note,
  });
  res.status(201).json({ report: created });
});

app.post('/api/v1/reports/:id/vote', reportsWriteRateLimiter, (req, res) => {
  // Identity from the network address, never from the body (prevents vote stuffing).
  const clientId = `ip:${req.ip}`;
  const updated = voteReport({
    clientId,
    reportId: req.params.id,
    voteType: req.body?.voteType,
  });
  res.json({ report: updated });
});

// Unknown API routes return clean JSON 404
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
});

// Clean JSON error handler (never leaks stack traces)
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Payload JSON tidak valid.' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload melebihi batas 64kb.' });
  }
  const statusCode = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
    ? err.statusCode
    : 500;
  const message = statusCode >= 500
    ? 'Terjadi kesalahan internal pada server.'
    : (err?.message || 'Permintaan tidak valid.');
  return res.status(statusCode).json({ error: message });
});

export default app;
