import type {
  ActiveTrainPosition,
  CommunityReport,
  GeoSearchResult,
  JourneyPlanRequest,
  JourneyPlanResponse,
  RailLine,
  ReportCategory,
  Station,
  StationAccessDetail,
  TrainDeparture,
  TripDetail,
  NextTrainsResponse,
  VoteType,
} from '@shared/types';

export interface StationsCatalogResponse {
  version: string;
  stations: Station[];
  lines: RailLine[];
}

export interface StationDeparturesResponse {
  station: Station;
  timeWib: string;
  departures: TrainDeparture[];
}

export interface ActiveTrainsResponse {
  wibTime: string;
  trains: ActiveTrainPosition[];
  trackingMode?: string;
  crowdsourcedCount?: number;
}

export interface TrainCheckinPayload {
  trainNo: string;
  clientId?: string;
  lat: number;
  lng: number;
}

export interface TrainCheckinResponse {
  ok: boolean;
  trainNo: string;
  checkin: {
    lat: number;
    lng: number;
    count: number;
    updatedAt: string;
    ageMin: number;
  };
}

export interface RailGeometryFeature {
  type: 'Feature';
  properties: {
    lineId: string;
    segment?: string;
    name: string;
    shortName: string;
    colorHex: string;
    operator: string;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface RailGeometryCollection {
  type: 'FeatureCollection';
  features: RailGeometryFeature[];
}

export interface ParsedGoogleMapsLocation {
  label: string;
  lat: number;
  lng: number;
  source: 'google_maps_link';
}

export interface CreateReportPayload {
  clientId?: string;
  displayAuthor?: string;
  lineId: string;
  stationId: string;
  category: ReportCategory;
  estimatedDelayMin?: number;
  note?: string;
}

export interface VoteReportPayload {
  clientId?: string;
  voteType: VoteType;
}

function isNetworkFailure(err: unknown): boolean {
  // fetch() rejects with a TypeError when there is no connection; a 5xx from a
  // missing or broken backend counts too, so the local engine can answer.
  if (err instanceof TypeError) return true;
  return Boolean(err && typeof err === 'object' && (err as { serverDown?: boolean }).serverDown);
}

/** Try the server first; when offline or unreachable, answer from the local engine. */
async function withOfflineFallback<T>(online: () => Promise<T>, offline: () => Promise<unknown>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return (await offline()) as T;
  }
  try {
    return await online();
  } catch (err) {
    if (!isNetworkFailure(err)) throw err;
    return (await offline()) as T;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const serverMessage =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Permintaan gagal (${response.status})`;
    const error = new Error(serverMessage) as Error & { serverDown?: boolean };
    if (response.status >= 500 || (response.status === 404 && parsed === null)) error.serverDown = true;
    throw error;
  }

  return parsed as T;
}

export function fetchStations(): Promise<StationsCatalogResponse> {
  return withOfflineFallback(
    () => requestJson<StationsCatalogResponse>('/api/v1/stations'),
    () => import('./offlineEngine').then((m) => m.offlineStations()),
  );
}

export function fetchNearbyStations(
  lat: number,
  lng: number,
  limit = 5,
): Promise<{ stations: Station[] }> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    limit: String(limit),
  });
  return withOfflineFallback(
    () => requestJson<{ stations: Station[] }>(`/api/v1/stations/nearby?${params.toString()}`),
    () => import('./offlineEngine').then((m) => m.offlineNearbyStations(lat, lng, limit)),
  );
}

export function fetchStationAccess(stationId: string): Promise<StationAccessDetail> {
  return withOfflineFallback(
    () => requestJson<StationAccessDetail>(`/api/v1/stations/${encodeURIComponent(stationId)}/access`),
    () => import('./offlineEngine').then((m) => m.offlineStationAccess(stationId)),
  );
}

export function fetchStationDepartures(
  stationId: string,
  time?: string,
  direction?: string,
): Promise<StationDeparturesResponse> {
  const params = new URLSearchParams();
  if (time) params.set('time', time);
  if (direction) params.set('direction', direction);
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : '';
  return withOfflineFallback(
    () =>
      requestJson<StationDeparturesResponse>(
        `/api/v1/stations/${encodeURIComponent(stationId)}/departures${suffix}`,
      ),
    () => import('./offlineEngine').then((m) => m.offlineStationDepartures(stationId, time, direction)),
  );
}

export function fetchNextTrains(from: string, to: string): Promise<NextTrainsResponse> {
  const qs = new URLSearchParams({ from, to }).toString();
  return withOfflineFallback(
    () => requestJson<NextTrainsResponse>(`/api/v1/routes/next?${qs}`),
    () => import('./offlineEngine').then((m) => m.offlineNextTrains(from, to)),
  );
}

export function fetchTripDetail(trainNo: string): Promise<TripDetail> {
  return withOfflineFallback(
    () => requestJson<TripDetail>(`/api/v1/trips/${encodeURIComponent(trainNo)}`),
    () => import('./offlineEngine').then((m) => m.offlineTripDetail(trainNo)),
  );
}

export function fetchActiveTrains(lineIds?: string[]): Promise<ActiveTrainsResponse> {
  const params = new URLSearchParams();
  if (lineIds && lineIds.length > 0) {
    params.set('lines', lineIds.join(','));
  }
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : '';
  return withOfflineFallback(
    () => requestJson<ActiveTrainsResponse>(`/api/v1/trains/live${suffix}`),
    () => import('./offlineEngine').then((m) => m.offlineActiveTrains(lineIds)),
  );
}

export function fetchRailGeometry(): Promise<RailGeometryCollection> {
  return withOfflineFallback(
    () => requestJson<RailGeometryCollection>('/api/v1/rail-geometry'),
    () => import('./offlineEngine').then((m) => m.offlineRailGeometry()),
  );
}

export function postPlanJourney(req: JourneyPlanRequest): Promise<JourneyPlanResponse> {
  return withOfflineFallback(
    () =>
      requestJson<JourneyPlanResponse>('/api/v1/plan/journey', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    () => import('./offlineEngine').then((m) => m.offlinePlanJourney(req)),
  );
}

export function searchGeoPlaces(
  query: string,
  lat?: number,
  lng?: number,
): Promise<{ results: GeoSearchResult[] }> {
  const params = new URLSearchParams({ q: query });
  if (typeof lat === 'number' && Number.isFinite(lat) && typeof lng === 'number' && Number.isFinite(lng)) {
    params.set('lat', String(lat));
    params.set('lng', String(lng));
  }
  return withOfflineFallback(
    () => requestJson<{ results: GeoSearchResult[] }>(`/api/v1/geo/search?${params.toString()}`),
    () => import('./offlineEngine').then((m) => m.offlineSearchPlaces(query)),
  );
}

export function parseGoogleMapsUrl(url: string): Promise<ParsedGoogleMapsLocation> {
  return requestJson<ParsedGoogleMapsLocation>('/api/v1/geo/parse-link', {
    method: 'POST',
    body: JSON.stringify({ url }),
  });
}

export function fetchReports(params?: {
  lineId?: string;
  stationId?: string;
}): Promise<{ reports: CommunityReport[] }> {
  const search = new URLSearchParams();
  if (params?.lineId) search.set('lineId', params.lineId);
  if (params?.stationId) search.set('stationId', params.stationId);
  const qs = search.toString();
  const suffix = qs ? `?${qs}` : '';
  return requestJson<{ reports: CommunityReport[] }>(`/api/v1/reports${suffix}`);
}

export function postReport(
  payload: CreateReportPayload,
): Promise<{ report: CommunityReport }> {
  return requestJson<{ report: CommunityReport }>('/api/v1/reports', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function postReportVote(
  reportId: string,
  payload: VoteReportPayload,
): Promise<{ report: CommunityReport }> {
  return requestJson<{ report: CommunityReport }>(
    `/api/v1/reports/${encodeURIComponent(reportId)}/vote`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function postTrainCheckin(
  payload: TrainCheckinPayload,
): Promise<TrainCheckinResponse> {
  return requestJson<TrainCheckinResponse>('/api/v1/trains/checkin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
