// Offline fallback: runs the same rail engine the server uses, inside the browser.
// Loaded lazily so it costs nothing until the app first goes idle (then the
// service worker keeps it for offline use).

type Engine = typeof import('../../server/railEngine.js');
type Planner = typeof import('../../server/multimodalPlanner.js');

let enginePromise: Promise<Engine> | null = null;
let plannerPromise: Promise<Planner> | null = null;

export function loadEngine(): Promise<Engine> {
  if (!enginePromise) enginePromise = import('../../server/railEngine.js');
  return enginePromise;
}

function loadPlanner(): Promise<Planner> {
  if (!plannerPromise) plannerPromise = import('../../server/multimodalPlanner.js');
  return plannerPromise;
}

/** Download the engine in the background so it is cached for offline use. */
export function warmOfflineEngine(): void {
  loadEngine().catch(() => {});
  loadPlanner().catch(() => {});
}

function notFound(message: string): Error {
  const err = new Error(message) as Error & { offlineNotFound?: boolean };
  err.offlineNotFound = true;
  return err;
}

export async function offlineStations() {
  const e: any = await loadEngine();
  return { version: e.getScheduleVersion(), stations: e.getStations(), lines: e.getLines() };
}

export async function offlineNearbyStations(lat: number, lng: number, limit: number) {
  const e: any = await loadEngine();
  return { stations: e.getNearbyStations(lat, lng, limit) };
}

export async function offlineStationAccess(stationId: string) {
  const e: any = await loadEngine();
  const detail = e.getStationAccess(stationId);
  if (!detail) throw notFound(`Stasiun "${stationId}" tidak ditemukan.`);
  return detail;
}

export async function offlineStationDepartures(stationId: string, time?: string, direction?: string) {
  const e: any = await loadEngine();
  const station = e.getStationById(stationId);
  if (!station) throw notFound(`Stasiun "${stationId}" tidak ditemukan.`);
  const timeWib = time && /^\d{1,2}:\d{2}$/.test(time) ? time.padStart(5, '0') : e.getCurrentWibHHMM();
  return {
    station,
    timeWib,
    departures: e.getStationDepartures(station.id, timeWib, direction || null, {}),
  };
}

export async function offlineTripDetail(trainNo: string) {
  const e: any = await loadEngine();
  const detail = e.getTripDetail(trainNo, e.getCurrentWibHHMM(), {});
  if (!detail) throw notFound(`Perjalanan kereta "${trainNo}" tidak ditemukan.`);
  return detail;
}

export async function offlineActiveTrains(lineIds?: string[]) {
  const e: any = await loadEngine();
  const nowWib = e.getCurrentWibHHMM();
  return {
    wibTime: nowWib,
    trains: e.getActiveTrains(nowWib, lineIds && lineIds.length ? lineIds : null, {}, {}),
    trackingMode: 'SCHEDULE_ESTIMATE_CROWDSOURCED',
    crowdsourcedCount: 0,
  };
}

export async function offlineRailGeometry() {
  const e: any = await loadEngine();
  return e.getRailGeometry();
}

export async function offlinePlanJourney(req: unknown) {
  const p: any = await loadPlanner();
  return p.planJourney(req, {});
}

/** Offline place search: stations and saved landmarks only (address lookup needs internet). */
export async function offlineSearchPlaces(query: string) {
  const g: any = await import('../../server/geoProviders.js');
  try {
    const results = await g.searchPlaces(query, null);
    return { results };
  } catch {
    return { results: [] };
  }
}

export async function offlineNextTrains(from: string, to: string) {
  const e: any = await loadEngine();
  const result = e.getNextTrainsBetween(from, to, null, {});
  if (!result) throw notFound('Rute tidak ditemukan.');
  return result;
}
