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
    throw new Error(serverMessage);
  }

  return parsed as T;
}

export function fetchStations(): Promise<StationsCatalogResponse> {
  return requestJson<StationsCatalogResponse>('/api/v1/stations');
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
  return requestJson<{ stations: Station[] }>(`/api/v1/stations/nearby?${params.toString()}`);
}

export function fetchStationAccess(stationId: string): Promise<StationAccessDetail> {
  return requestJson<StationAccessDetail>(
    `/api/v1/stations/${encodeURIComponent(stationId)}/access`,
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
  return requestJson<StationDeparturesResponse>(
    `/api/v1/stations/${encodeURIComponent(stationId)}/departures${suffix}`,
  );
}

export function fetchTripDetail(trainNo: string): Promise<TripDetail> {
  return requestJson<TripDetail>(`/api/v1/trips/${encodeURIComponent(trainNo)}`);
}

export function fetchActiveTrains(lineIds?: string[]): Promise<ActiveTrainsResponse> {
  const params = new URLSearchParams();
  if (lineIds && lineIds.length > 0) {
    params.set('lines', lineIds.join(','));
  }
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : '';
  return requestJson<ActiveTrainsResponse>(`/api/v1/trains/live${suffix}`);
}

export function fetchRailGeometry(): Promise<RailGeometryCollection> {
  return requestJson<RailGeometryCollection>('/api/v1/rail-geometry');
}

export function postPlanJourney(req: JourneyPlanRequest): Promise<JourneyPlanResponse> {
  return requestJson<JourneyPlanResponse>('/api/v1/plan/journey', {
    method: 'POST',
    body: JSON.stringify(req),
  });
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
  return requestJson<{ results: GeoSearchResult[] }>(`/api/v1/geo/search?${params.toString()}`);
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
