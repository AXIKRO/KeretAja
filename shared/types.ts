export type RailOperator = 'KRL' | 'KA_LOKAL';
export type ServiceType = 'KRL' | 'LOKAL' | 'BOTH';
export type AccessMode = 'walk' | 'motorcycle' | 'car';
export type SafetyMode = 'N' | 'N-1' | 'N-2';
export type PlanTimeMode = 'ARRIVE_BY' | 'DEPART_NOW';
export type ReportCategory = 'DELAY' | 'DISRUPTION' | 'TAPIN_QUEUE' | 'CROWDING';
export type VoteType = 'CONFIRM' | 'RESOLVED';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface RailLine {
  id: string;
  name: string;
  shortName: string;
  colorHex: string;
  operator: RailOperator;
  flatFareIdr: number | null;
  routeLabel: string;
}

export interface Station {
  id: string;
  name: string;
  city: string;
  lat: number;
  lng: number;
  serviceType: ServiceType;
  isTransferHub: boolean;
  defaultEntryBufferMin: number;
  defaultTransferBufferMin: number;
  lines: string[];
  officialCode?: string;
  aliases?: string[];
  lineKm?: Record<string, number>;
  distanceMeters?: number;
  /** No trip in the timetable calls here. */
  noTrips?: boolean;
  walkMinutes?: number;
  driveMinutes?: number;
}

export interface StationAccessPoint {
  id: string;
  stationId: string;
  type: 'GATE' | 'PARKING' | 'OJOL_DROPOFF';
  label: string;
  lat: number;
  lng: number;
  notes: string;
  accessible?: boolean;
  parkingCapacity?: string;
}

export interface TransitConnector {
  id: string;
  stationId: string;
  mode: 'TRANSJAKARTA' | 'JAKLINGKO' | 'MRT' | 'LRT';
  stopName: string;
  corridors: string[];
  walkMinutes: number;
  baseFareIdr: number;
  lat: number;
  lng: number;
  destinations?: string[];
  notes?: string;
}

export interface StationAccessDetail {
  station: Station;
  gates: StationAccessPoint[];
  parking: StationAccessPoint[];
  ojolDropoffs: StationAccessPoint[];
  transitConnectors: TransitConnector[];
}

export interface TrainDeparture {
  trainNo: string;
  lineId: string;
  lineName: string;
  colorHex: string;
  operator: RailOperator;
  headsign: string;
  directionGroup: string;
  scheduledDeparture: string; // HH:mm
  effectiveDeparture: string; // HH:mm
  departureSec: number;
  countdownMin: number;
  stopsCount: number;
  /** [stationId, arrival HH:mm] for every stop after this one. */
  nextStops?: [string, string][];
  estimatedArrivalTerminus: string;
  delayMinutes: number;
  dataSource: string;
  isDelayed: boolean;
  isLastTrain?: boolean;
  isNextDay?: boolean;
}

export interface TripStop {
  stationId: string;
  stationName: string;
  arrivalTime: string;
  departureTime: string;
  effectiveArrivalTime: string;
  effectiveDepartureTime: string;
  stopSequence: number;
  cumulativeKm: number;
  passed: boolean;
  isCurrent: boolean;
}

export interface TripDetail {
  trainNo: string;
  lineId: string;
  lineName: string;
  colorHex: string;
  operator: RailOperator;
  headsign: string;
  delayMinutes: number;
  dataSource: string;
  stops: TripStop[];
}

export interface ActiveTrainPosition {
  trainNo: string;
  lineId: string;
  lineName: string;
  colorHex: string;
  operator: RailOperator;
  headsign: string;
  lat: number;
  lng: number;
  bearing: number;
  speedKmh: number;
  status: 'BERHENTI' | 'MELAJU';
  currentOrLastStationId: string;
  currentOrLastStationName: string;
  nextStationId: string | null;
  nextStationName: string | null;
  nextStationEtaMin: number | null;
  segmentProgress?: number; // 0..1 between currentOrLast and next station
  lastStopTime?: string; // HH:mm
  nextStopTime?: string | null; // HH:mm
  lastStationLat?: number;
  lastStationLng?: number;
  nextStationLat?: number;
  nextStationLng?: number;
  lastStopSec?: number;
  nextStopSec?: number;
  serverNowSec?: number;
  isCrowdsourced?: boolean;
  livePassengerCount?: number;
  lastCheckinAgoMin?: number;
  delayMinutes: number;
  dataSource: string;
}

export interface LocationInputValue {
  label: string;
  lat: number;
  lng: number;
  stationId?: string;
  source?: 'station' | 'landmark' | 'photon' | 'google_maps_link' | 'pin' | 'gps' | 'saved';
}

export interface RailLeg {
  lineId: string;
  lineName: string;
  colorHex: string;
  operator: RailOperator;
  trainNo: string;
  headsign: string;
  fromStationId: string;
  fromStationName: string;
  toStationId: string;
  toStationName: string;
  departureTime: string; // HH:mm
  arrivalTime: string; // HH:mm
  scheduledDepartureTime: string;
  scheduledArrivalTime: string;
  durationMin: number;
  stopsCount: number;
  distanceKm: number;
  delayMinutes: number;
  dataSource: string;
  fareIdr: number;
  fareIncludedInKrlTap?: boolean;
  transferWaitBeforeMin?: number;
  transferStationNote?: string;
}

export interface RoadLeg {
  distanceMeters: number;
  distanceKm: number;
  durationMin: number;
  baseDurationMin: number;
  trafficMultiplier: number;
  trafficLabel: string;
  mode: AccessMode;
  source: 'osrm' | 'fallback';
  geometry?: [number, number][]; // [lng, lat]
  fareMinIdr?: number;
  fareMaxIdr?: number;
  deepLinks: {
    googleMaps: string;
    gojek?: string;
    grab?: string;
  };
}

export interface LastMileOption {
  id: 'walk' | 'transum' | 'ojol_motor' | 'ojol_car';
  mode: 'WALK' | 'TRANSUM' | 'OJOL';
  title: string;
  subtitle: string;
  recommended: boolean;
  distanceKm: number;
  durationMin: number;
  fareMinIdr: number;
  fareMaxIdr: number;
  fareLabel: string;
  badge?: string;
  connector?: TransitConnector;
  matchedCorridors?: string[];
  deepLinks: {
    googleMaps: string;
    gojek?: string;
    grab?: string;
  };
  geometry?: [number, number][];
}

export interface JourneyVariant {
  safetyMode: SafetyMode;
  label: string;
  description: string;
  recommended: boolean;
  leaveOriginAt: string; // HH:mm
  arriveOriginStationAt: string; // HH:mm
  railDepartureAt: string; // HH:mm
  railArrivalAt: string; // HH:mm
  arriveDestinationAt: string; // HH:mm
  marginBeforeTargetMin: number;
  totalDurationMin: number;
  railDurationMin: number;
  transfersCount: number;
  legs: RailLeg[];
  headwayGapFromLaterMin?: number;
  fareBreakdown: {
    krlFareIdr: number;
    kaLokalFareIdr: number;
    railTotalIdr: number;
    firstMileMinIdr: number;
    firstMileMaxIdr: number;
    lastMileMinHematIdr: number;
    lastMileMaxCepatIdr: number;
    totalHematIdr: number;
    totalCepatIdr: number;
  };
}

export interface StationOptionChip {
  stationId: string;
  stationName: string;
  distanceKm: number;
  accessMinutes: number;
  totalDurationMin: number;
  deltaMin: number;
  transfersCount: number;
  isDirect: boolean;
  isSelected: boolean;
  isBest: boolean;
}

export interface JourneyPlanRequest {
  origin: LocationInputValue;
  destination: LocationInputValue;
  mode: PlanTimeMode;
  targetTime?: string; // HH:mm WIB
  arrivalBufferMin?: number;
  entryBufferMin?: number;
  accessMode?: AccessMode;
  overrideOriginStationId?: string;
  overrideDestStationId?: string;
  isWeekend?: boolean;
}

export interface LastTrainInfo {
  trainNo: string;
  lineName: string;
  fromStationName: string;
  /** Seconds since 00:00 WIB of the service day; may exceed 86400 after midnight. */
  departureSec: number;
  arrivalSec: number;
  departureTime: string;
  arrivalTime: string;
  transfers: number;
}

export interface JourneyPlanResponse {
  status: 'OK' | 'NO_SERVICE_TODAY';
  message?: string;
  plannedForTomorrow?: boolean;
  nextDayFirstTrain?: {
    trainNo: string;
    lineName: string;
    fromStationName: string;
    departureTime: string;
    arrivalTime: string;
  };
  lastTrain?: LastTrainInfo;
  query: {
    origin: LocationInputValue;
    destination: LocationInputValue;
    mode: PlanTimeMode;
    targetTime: string;
    effectiveArrivalLimit: string;
    arrivalBufferMin: number;
    entryBufferMin: number;
    accessMode: AccessMode;
    exitBufferMin: number;
  };
  selectedOriginStation: Station;
  selectedDestStation: Station;
  alternativeOriginStations: StationOptionChip[];
  alternativeDestStations: StationOptionChip[];
  firstMile: RoadLeg | null;
  lastMileOptions: LastMileOption[];
  recommendedMode: SafetyMode;
  variants: Partial<Record<SafetyMode, JourneyVariant>>;
  warnings: {
    kaLokalTicketRequired: boolean;
    kaLokalMessage?: string;
    longHeadway: boolean;
    longHeadwayMessage?: string;
    delayDetected: boolean;
    delayMessage?: string;
    isLastTrain?: boolean;
    lastTrainMessage?: string;
  };
  directFallback?: {
    durationMin: number;
    distanceKm: number;
    fareMinIdr: number;
    fareMaxIdr: number;
    googleMapsUrl: string;
  };
  dataSourceSummary: string;
  generatedAtWib: string;
}

export interface GeoSearchResult {
  label: string;
  subtitle: string;
  lat: number;
  lng: number;
  stationId?: string;
  source: 'station' | 'landmark' | 'photon' | 'google_maps_link';
}

export interface CommunityReport {
  id: string;
  displayAuthor: string;
  lineId: string;
  lineName?: string;
  colorHex?: string;
  stationId: string;
  stationName?: string;
  category: ReportCategory;
  estimatedDelayMin: number;
  note: string;
  confirmCount: number;
  resolvedCount: number;
  status: 'ACTIVE' | 'RESOLVED';
  verified: boolean;
  createdAt: string;
  expiresAt: string;
  remainingMinutes?: number;
}

export interface SavedPlace {
  id: string;
  label: string;
  address: string;
  lat: number;
  lng: number;
  preferredStationId?: string;
  createdAt: string;
}

export interface RoutineTrip {
  id: string;
  name: string;
  originLabel: string;
  originLat: number;
  originLng: number;
  destLabel: string;
  destLat: number;
  destLng: number;
  destStationId?: string;
  targetArrivalTime: string;
  safetyMode: SafetyMode;
  arrivalBufferMin: number;
  entryBufferMin: number;
  accessMode: AccessMode;
  lastPlanSummary?: string;
  createdAt: string;
}

export interface UserPreferences {
  arrivalBufferMin: number;
  entryBufferMin: number;
  accessMode: AccessMode;
  displayAuthor: string;
}

export interface NextTrainItem {
  trainNo: string;
  lineName: string;
  departureSec: number;
  arrivalSec: number;
  departureTime: string;
  arrivalTime: string;
  transfers: number;
}

export interface NextTrainsResponse {
  from: { id: string; name: string };
  to: { id: string; name: string };
  timeWib: string;
  next: NextTrainItem[];
  lastTrain?: LastTrainInfo;
  nextDayFirstTrain?: {
    trainNo: string;
    lineName: string;
    fromStationName: string;
    departureTime: string;
    arrivalTime: string;
  };
}

export type FavoriteRouteKind = 'home' | 'work' | 'other';

export interface FavoriteRoute {
  id: string;
  kind: FavoriteRouteKind;
  fromStationId: string;
  toStationId: string;
  createdAt: string;
}
