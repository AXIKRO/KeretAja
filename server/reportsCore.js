import { getLines, getStationById } from './railEngine.js';

const VALID_CATEGORIES = new Set(['DELAY', 'DISRUPTION', 'TAPIN_QUEUE', 'CROWDING']);
const VALID_VOTE_TYPES = new Set(['CONFIRM', 'RESOLVED']);
const REPORT_TTL_MS = 35 * 60 * 1000;
const CONFIRM_EXTEND_MS = 15 * 60 * 1000;
export const RATE_LIMIT_MS = 10 * 60 * 1000;
export const RATE_LIMIT_MESSAGE =
  'Anda baru saja mengirim laporan untuk lintas ini. Tunggu 10 menit sebelum mengirim lagi.';
export const DUPLICATE_VOTE_MESSAGE = 'Anda sudah memberikan suara pada laporan ini.';

export function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function generateId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `rpt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isActiveReport(report, nowMs) {
  if (!report || report.status === 'RESOLVED') return false;
  const expMs = new Date(report.expiresAt).getTime();
  return Number.isFinite(expMs) && expMs > nowMs;
}

function computeVerifiedByLine(activeReports) {
  const byLine = new Map();
  for (const r of activeReports) {
    if (!byLine.has(r.lineId)) byLine.set(r.lineId, []);
    byLine.get(r.lineId).push(r);
  }

  const lineVerified = new Map();
  for (const [lineId, items] of byLine.entries()) {
    const hasConfirmed = items.some((r) => (r.confirmCount || 0) >= 1);
    const uniqueClients = new Set(items.map((r) => r.clientId || r.id)).size;
    lineVerified.set(lineId, hasConfirmed || uniqueClients >= 2);
  }
  return lineVerified;
}

function enrichReport(report, linesById, lineVerifiedMap, nowMs) {
  const line = linesById.get(report.lineId);
  const station = getStationById(report.stationId);
  const expMs = new Date(report.expiresAt).getTime();
  const remainingMinutes = Math.max(0, Math.ceil((expMs - nowMs) / 60000));
  const verified = Boolean(lineVerifiedMap.get(report.lineId) || (report.confirmCount || 0) >= 1);

  return {
    id: report.id,
    displayAuthor: report.displayAuthor,
    lineId: report.lineId,
    lineName: line?.name || report.lineId,
    colorHex: line?.colorHex || '#64748b',
    stationId: report.stationId,
    stationName: station?.name || report.stationId,
    category: report.category,
    estimatedDelayMin: report.estimatedDelayMin,
    note: report.note,
    confirmCount: report.confirmCount,
    resolvedCount: report.resolvedCount,
    status: report.status,
    verified,
    createdAt: report.createdAt,
    expiresAt: report.expiresAt,
    remainingMinutes,
  };
}

/** What one accepted vote does to a report. The D1 store replays stored votes through this. */
export function applyVote(report, clientId, voteType, nowMs) {
  report.voters[clientId] = voteType;
  if (voteType === 'CONFIRM') {
    report.confirmCount = (report.confirmCount || 0) + 1;
    const baseExp = Math.max(new Date(report.expiresAt).getTime(), nowMs);
    report.expiresAt = new Date(baseExp + CONFIRM_EXTEND_MS).toISOString();
  } else if (voteType === 'RESOLVED') {
    report.resolvedCount = (report.resolvedCount || 0) + 1;
    if (report.resolvedCount >= 3) {
      report.status = 'RESOLVED';
    }
  }
}

export function createReportsStore(storageAdapter = null) {
  let memoryReports = null;
  let lastRateLimitMap = new Map();

  function loadAll() {
    if (Array.isArray(memoryReports)) return memoryReports;
    if (storageAdapter?.load) {
      const loaded = storageAdapter.load();
      if (Array.isArray(loaded)) {
        memoryReports = loaded;
        return memoryReports;
      }
    }
    memoryReports = [];
    return memoryReports;
  }

  function saveAll(reports) {
    memoryReports = reports;
    if (storageAdapter?.save) {
      storageAdapter.save(reports);
    }
  }

  function listActiveReports({ lineId, stationId } = {}) {
    const nowMs = Date.now();
    const all = loadAll();
    const active = all.filter((r) => isActiveReport(r, nowMs));

    const linesById = new Map(getLines().map((l) => [l.id, l]));
    const lineVerifiedMap = computeVerifiedByLine(active);

    return active
      .filter((r) => (!lineId || r.lineId === lineId) && (!stationId || r.stationId === stationId))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((r) => enrichReport(r, linesById, lineVerifiedMap, nowMs));
  }

  function createReport({
    clientId,
    displayAuthor,
    lineId,
    stationId,
    category,
    estimatedDelayMin,
    note,
  }) {
    const cleanClientId = String(clientId || '').trim() || 'anonymous';
    const cleanLineId = String(lineId || '').trim();
    const cleanStationId = String(stationId || '').trim().toUpperCase();
    const cleanCategory = String(category || '').trim().toUpperCase();

    const lines = getLines();
    const line = lines.find((l) => l.id === cleanLineId);
    if (!line) {
      throw createHttpError(400, `Lintas "${cleanLineId}" tidak dikenali.`);
    }

    const station = getStationById(cleanStationId) || getStationById(String(stationId || '').trim());
    if (!station) {
      throw createHttpError(400, `Stasiun "${stationId}" tidak ditemukan.`);
    }

    if (!VALID_CATEGORIES.has(cleanCategory)) {
      throw createHttpError(
        400,
        'Kategori laporan harus salah satu dari DELAY, DISRUPTION, TAPIN_QUEUE, atau CROWDING.',
      );
    }

    const rawDelay = Number(estimatedDelayMin ?? 0);
    const clampedDelay = Number.isFinite(rawDelay)
      ? Math.max(0, Math.min(180, Math.round(rawDelay)))
      : 0;

    const cleanNote = String(note || '').trim().slice(0, 240);
    const cleanAuthor = String(displayAuthor || '').trim().slice(0, 40) || 'Komuter';

    const nowMs = Date.now();
    const rateKey = `${cleanClientId}:${cleanLineId}`;
    const lastSubmittedAt = lastRateLimitMap.get(rateKey);
    if (lastSubmittedAt && nowMs - lastSubmittedAt < RATE_LIMIT_MS) {
      throw createHttpError(429, RATE_LIMIT_MESSAGE);
    }

    const all = loadAll();
    const recentSameClient = all.find(
      (r) =>
        r.clientId === cleanClientId &&
        r.lineId === cleanLineId &&
        nowMs - new Date(r.createdAt).getTime() < RATE_LIMIT_MS,
    );
    if (recentSameClient) {
      lastRateLimitMap.set(rateKey, new Date(recentSameClient.createdAt).getTime());
      throw createHttpError(429, RATE_LIMIT_MESSAGE);
    }

    const newReport = {
      id: generateId(),
      clientId: cleanClientId,
      displayAuthor: cleanAuthor,
      lineId: line.id,
      stationId: station.id,
      category: cleanCategory,
      estimatedDelayMin: clampedDelay,
      note: cleanNote,
      confirmCount: 0,
      resolvedCount: 0,
      status: 'ACTIVE',
      voters: {},
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + REPORT_TTL_MS).toISOString(),
    };

    lastRateLimitMap.set(rateKey, nowMs);

    const pruned = all.filter((r) => nowMs - new Date(r.createdAt).getTime() < 24 * 60 * 60 * 1000);
    pruned.push(newReport);
    saveAll(pruned);

    const active = pruned.filter((r) => isActiveReport(r, nowMs));
    const linesById = new Map(lines.map((l) => [l.id, l]));
    const lineVerifiedMap = computeVerifiedByLine(active);

    return enrichReport(newReport, linesById, lineVerifiedMap, nowMs);
  }

  function voteReport({ clientId, reportId, voteType }) {
    const cleanClientId = String(clientId || '').trim() || 'anonymous';
    const cleanReportId = String(reportId || '').trim();
    const cleanVote = String(voteType || '').trim().toUpperCase();

    if (!VALID_VOTE_TYPES.has(cleanVote)) {
      throw createHttpError(400, 'Tipe vote harus CONFIRM atau RESOLVED.');
    }

    const nowMs = Date.now();
    const all = loadAll();
    const target = all.find((r) => r.id === cleanReportId);

    if (!target) {
      throw createHttpError(404, 'Laporan tidak ditemukan.');
    }

    if (target.status === 'RESOLVED' || new Date(target.expiresAt).getTime() <= nowMs) {
      throw createHttpError(400, 'Laporan sudah selesai atau kedaluwarsa.');
    }

    if (!target.voters || typeof target.voters !== 'object') {
      target.voters = {};
    }

    if (target.voters[cleanClientId]) {
      throw createHttpError(409, DUPLICATE_VOTE_MESSAGE);
    }

    applyVote(target, cleanClientId, cleanVote, nowMs);

    saveAll(all);

    const active = all.filter((r) => isActiveReport(r, nowMs));
    const linesById = new Map(getLines().map((l) => [l.id, l]));
    const lineVerifiedMap = computeVerifiedByLine(active);

    return enrichReport(target, linesById, lineVerifiedMap, nowMs);
  }

  function getActiveDelaysByLine() {
    const nowMs = Date.now();
    const all = loadAll();
    const active = all.filter((r) => isActiveReport(r, nowMs));
    const lineVerifiedMap = computeVerifiedByLine(active);

    const grouped = new Map();
    for (const r of active) {
      if (!grouped.has(r.lineId)) grouped.set(r.lineId, []);
      grouped.get(r.lineId).push(r);
    }

    const result = {};
    for (const [lineId, items] of grouped.entries()) {
      const verified = Boolean(lineVerifiedMap.get(lineId));
      const uniqueClients = new Set(items.map((r) => r.clientId || r.id)).size;
      const delayValues = verified
        ? items
            .filter((r) => (r.confirmCount || 0) >= 1 || uniqueClients >= 2)
            .map((r) => Number(r.estimatedDelayMin || 0))
            .filter((d) => d > 0)
        : [];

      const delayMinutes = verified && delayValues.length > 0
        ? Math.max(...delayValues)
        : 0;

      const latestNoteItem = [...items]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .find((r) => r.note);

      result[lineId] = {
        delayMinutes,
        verified,
        reportCount: items.length,
        note: latestNoteItem?.note || '',
      };
    }

    return result;
  }

  function reset() {
    memoryReports = [];
    lastRateLimitMap = new Map();
  }

  return {
    listActiveReports,
    createReport,
    voteReport,
    getActiveDelaysByLine,
    reset,
  };
}

const defaultStore = createReportsStore();

export const listActiveReports = defaultStore.listActiveReports;
export const createReport = defaultStore.createReport;
export const voteReport = defaultStore.voteReport;
export const getActiveDelaysByLine = defaultStore.getActiveDelaysByLine;
export const resetReportsStore = defaultStore.reset;
