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
} from '../../server/railEngine.js';
import { searchPlaces, resolveGoogleMapsLocation } from '../../server/geoProviders.js';
import { planJourney } from '../../server/multimodalPlanner.js';
import * as memoryReports from '../../server/reportsCore.js';
import { createD1Reports } from '../../server/reportsD1.js';
import {
  submitTrainCheckin,
  getActiveTrainCheckins,
} from '../../server/liveCheckinsCore.js';

const MAX_JSON_BYTES = 64 * 1024;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function serverClientKey(request) {
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  return `ip:${ip}`;
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function createInIsolateRateLimiter({ windowMs, maxRequests, keyPrefix }) {
  const buckets = new Map();
  return (request) => {
    const now = Date.now();
    const ip =
      request.headers.get('cf-connecting-ip') ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'unknown';
    const key = `${keyPrefix}:${ip}`;
    const entry = buckets.get(key);

    if (!entry || now > entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      if (buckets.size > 2000) {
        for (const [k, v] of buckets.entries()) {
          if (now > v.resetAt) buckets.delete(k);
        }
      }
      return null;
    }

    if (entry.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      return jsonResponse(
        { error: 'Terlalu banyak permintaan. Silakan coba lagi sebentar.' },
        429,
        { 'Retry-After': String(retryAfterSec) },
      );
    }

    entry.count += 1;
    return null;
  };
}

const geoRateLimit = createInIsolateRateLimiter({
  windowMs: 60_000,
  maxRequests: 90,
  keyPrefix: 'geo',
});

const reportsWriteRateLimit = createInIsolateRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'reports',
});

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw httpError(400, 'Alamat permintaan tidak valid.');
  }
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BYTES) {
    throw httpError(413, 'Payload melebihi batas 64kb.');
  }

  let raw = '';
  try {
    raw = await request.text();
  } catch {
    throw httpError(400, 'Gagal membaca body permintaan.');
  }

  if (new TextEncoder().encode(raw).length > MAX_JSON_BYTES) {
    throw httpError(413, 'Payload melebihi batas 64kb.');
  }

  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw httpError(400, 'Payload JSON tidak valid.');
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  // Reports survive restarts only with the D1 binding; without it they live in this isolate.
  const reports = env?.REPORTS_DB
    ? createD1Reports(env.REPORTS_DB, env.REPORTS_SALT)
    : memoryReports;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  try {
    // Health
    if (method === 'GET' && pathname === '/api/v1/health') {
      return jsonResponse({
        status: 'ok',
        app: 'KeretAja',
        scheduleVersion: getScheduleVersion(),
        wibTime: getCurrentWibHHMM(),
      });
    }

    // Stations catalog
    if (method === 'GET' && pathname === '/api/v1/stations') {
      return jsonResponse({
        version: getScheduleVersion(),
        stations: getStations(),
        lines: getLines(),
      });
    }

    // Nearby stations
    if (method === 'GET' && pathname === '/api/v1/stations/nearby') {
      const lat = Number(url.searchParams.get('lat'));
      const lng = Number(url.searchParams.get('lng'));
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw httpError(400, 'Parameter lat dan lng tidak valid.');
      }
      const rawLimit = Number(url.searchParams.get('limit') ?? 5);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.round(rawLimit))) : 5;
      return jsonResponse({ stations: getNearbyStations(lat, lng, limit) });
    }

    // Station access detail: /api/v1/stations/:id/access
    const accessMatch = pathname.match(/^\/api\/v1\/stations\/([^/]+)\/access$/);
    if (method === 'GET' && accessMatch) {
      const stationId = decodeSegment(accessMatch[1]);
      const detail = getStationAccess(stationId);
      if (!detail) {
        throw httpError(404, `Stasiun "${stationId}" tidak ditemukan.`);
      }
      return jsonResponse(detail);
    }

    // Station departures: /api/v1/stations/:id/departures
    const departuresMatch = pathname.match(/^\/api\/v1\/stations\/([^/]+)\/departures$/);
    if (method === 'GET' && departuresMatch) {
      const stationId = decodeSegment(departuresMatch[1]);
      const station = getStationById(stationId);
      if (!station) {
        throw httpError(404, `Stasiun "${stationId}" tidak ditemukan.`);
      }
      const rawTime = url.searchParams.get('time') || '';
      const timeWib = /^\d{1,2}:\d{2}$/.test(rawTime.trim())
        ? rawTime.trim().padStart(5, '0')
        : getCurrentWibHHMM();
      const rawDir = url.searchParams.get('direction') || '';
      const direction = rawDir.trim() || null;
      const activeDelays = await reports.getActiveDelaysByLine();
      const departures = getStationDepartures(station.id, timeWib, direction, activeDelays);
      return jsonResponse({ station, timeWib, departures });
    }

    if (method === 'GET' && pathname === '/api/v1/routes/next') {
      const from = (url.searchParams.get('from') || '').trim();
      const to = (url.searchParams.get('to') || '').trim();
      const result = getNextTrainsBetween(from, to, null, await reports.getActiveDelaysByLine());
      if (!result) throw httpError(404, 'Rute tidak ditemukan.');
      return jsonResponse(result);
    }

    // Trip detail: /api/v1/trips/:trainNo
    const tripMatch = pathname.match(/^\/api\/v1\/trips\/([^/]+)$/);
    if (method === 'GET' && tripMatch) {
      const trainNo = decodeSegment(tripMatch[1]);
      const rawTime = url.searchParams.get('time') || '';
      const nowWib = /^\d{1,2}:\d{2}$/.test(rawTime.trim())
        ? rawTime.trim().padStart(5, '0')
        : getCurrentWibHHMM();
      const activeDelays = await reports.getActiveDelaysByLine();
      const detail = getTripDetail(trainNo, nowWib, activeDelays);
      if (!detail) {
        throw httpError(404, `Perjalanan kereta "${trainNo}" tidak ditemukan.`);
      }
      return jsonResponse(detail);
    }

    // Live trains
    if (method === 'GET' && pathname === '/api/v1/trains/live') {
      const rawLines = (url.searchParams.get('lines') || '').trim();
      const lineFilter = rawLines
        ? rawLines.split(',').map((s) => s.trim()).filter(Boolean)
        : null;
      const rawTime = url.searchParams.get('time') || '';
      const nowWib = /^\d{1,2}:\d{2}$/.test(rawTime.trim())
        ? rawTime.trim().padStart(5, '0')
        : getCurrentWibHHMM();
      const activeDelays = await reports.getActiveDelaysByLine();
      const liveCheckins = getActiveTrainCheckins();
      const trains = getActiveTrains(nowWib, lineFilter, activeDelays, liveCheckins);
      return jsonResponse({
        wibTime: nowWib,
        trains,
        trackingMode: 'SCHEDULE_ESTIMATE_CROWDSOURCED',
        crowdsourcedCount: Object.keys(liveCheckins).length,
      });
    }

    // Live passenger GPS check-in for a train
    if (method === 'POST' && pathname === '/api/v1/trains/checkin') {
      const limited = reportsWriteRateLimit(request);
      if (limited) return limited;
      const body = await readJsonBody(request);
      // Identity comes from the network address, never from the request body,
      // so one person cannot pose as several voters.
      const clientId = serverClientKey(request);
      const saved = submitTrainCheckin({
        trainNo: body?.trainNo,
        clientId,
        lat: body?.lat,
        lng: body?.lng,
      });
      return jsonResponse({ ok: true, trainNo: body?.trainNo, checkin: saved }, 201);
    }

    // Rail GeoJSON geometry
    if (method === 'GET' && pathname === '/api/v1/rail-geometry') {
      return jsonResponse(getRailGeometry());
    }

    // Multimodal journey planner
    if (method === 'POST' && pathname === '/api/v1/plan/journey') {
      const limited = geoRateLimit(request);
      if (limited) return limited;
      const body = await readJsonBody(request);
      const activeDelays = await reports.getActiveDelaysByLine();
      const result = await planJourney(body, activeDelays);
      return jsonResponse(result);
    }

    // Geo search
    if (method === 'GET' && pathname === '/api/v1/geo/search') {
      const limited = geoRateLimit(request);
      if (limited) return limited;
      const q = url.searchParams.get('q') || '';
      const lat = Number(url.searchParams.get('lat'));
      const lng = Number(url.searchParams.get('lng'));
      const biasLatLng = Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
      const results = await searchPlaces(q, biasLatLng);
      return jsonResponse({ results });
    }

    // Google Maps link parser
    if (method === 'POST' && pathname === '/api/v1/geo/parse-link') {
      const limited = geoRateLimit(request);
      if (limited) return limited;
      const body = await readJsonBody(request);
      const parsed = await resolveGoogleMapsLocation(body?.url);
      return jsonResponse(parsed);
    }

    // List community reports
    if (method === 'GET' && pathname === '/api/v1/reports') {
      const lineId = (url.searchParams.get('lineId') || '').trim() || undefined;
      const stationId = (url.searchParams.get('stationId') || '').trim() || undefined;
      return jsonResponse({ reports: await reports.listActiveReports({ lineId, stationId }) });
    }

    // Create community report
    if (method === 'POST' && pathname === '/api/v1/reports') {
      const limited = reportsWriteRateLimit(request);
      if (limited) return limited;
      const body = await readJsonBody(request);
      // Identity comes from the network address, never from the request body,
      // so one person cannot pose as several voters.
      const clientId = serverClientKey(request);
      const created = await reports.createReport({
        clientId,
        displayAuthor: body?.displayAuthor,
        lineId: body?.lineId,
        stationId: body?.stationId,
        category: body?.category,
        estimatedDelayMin: body?.estimatedDelayMin,
        note: body?.note,
      });
      return jsonResponse({ report: created }, 201);
    }

    // Vote community report: /api/v1/reports/:id/vote
    const voteMatch = pathname.match(/^\/api\/v1\/reports\/([^/]+)\/vote$/);
    if (method === 'POST' && voteMatch) {
      const limited = reportsWriteRateLimit(request);
      if (limited) return limited;
      const body = await readJsonBody(request);
      const reportId = decodeSegment(voteMatch[1]);
      // Identity comes from the network address, never from the request body,
      // so one person cannot pose as several voters.
      const clientId = serverClientKey(request);
      const updated = await reports.voteReport({
        clientId,
        reportId,
        voteType: body?.voteType,
      });
      return jsonResponse({ report: updated });
    }

    return jsonResponse({ error: 'Endpoint API tidak ditemukan.' }, 404);
  } catch (err) {
    const statusCode =
      Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
    const message =
      statusCode >= 500
        ? 'Terjadi kesalahan internal pada server.'
        : err?.message || 'Permintaan tidak dapat diproses.';
    return jsonResponse({ error: message }, statusCode);
  }
}
