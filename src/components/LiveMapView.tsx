import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  Check,
  Crosshair,
  ExternalLink,
  Eye,
  EyeOff,
  Gauge,
  LocateFixed,
  Navigation,
  Radio,
  Share2,
  TrainFront,
  X,
} from 'lucide-react';
import type {
  ActiveTrainPosition,
  JourneyPlanResponse,
  RailLine,
  Station,
  TripDetail,
  TripStop,
} from '@shared/types';
import {
  fetchActiveTrains,
  fetchNearbyStations,
  fetchRailGeometry,
  fetchTripDetail,
  postTrainCheckin,
  type RailGeometryCollection,
} from '../lib/api';
import { getClientId } from '../lib/storage';
import { placeLabels } from '../lib/placeLabels';
import { ensureTabStop, markerKeys } from '../lib/markerNav';
import { legStopIds } from '../lib/routeCorridor';
import { ScrollStrip } from './ScrollStrip';
import { underWhiteText } from '../lib/color';
import { useAnnounce } from '../lib/interaction';

export interface LiveMapViewProps {
  theme?: 'light' | 'dark';
  stations: Station[];
  lines: RailLine[];
  activePlan: JourneyPlanResponse | null;
  selectedTrainNo: string | null;
  focusLineFilter: string | null;
  focusCoords?: { lat: number; lng: number; label: string } | null;
  onConsumeFocusCoords?: () => void;
  onSelectStation: (stationId: string) => void;
  onSelectTrain: (trainNo: string | null) => void;
  isPanelMode?: boolean;
  /** Desktop only: the schematic map fills its box and keeps labels apart. */
  isDesktop?: boolean;
}

const DEFAULT_CENTER: [number, number] = [106.827, -6.208];
const DEFAULT_ZOOM = 10.6;
const FALLBACK_JAKARTA_PUSAT = { lat: -6.1862, lng: 106.8341 };
const MAP_STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/positron';
const MAP_STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';

const BRAND_RED = '#D91B33';
const BRAND_RED_DARK = '#E31F39';

// Ordered by importance: when schematic labels collide, the earlier one wins.
const LABELED_STATION_IDS = new Set([
  'MRI', 'THB', 'JAKK', 'BOO', 'BKS', 'RK', 'CKR', 'TNG',
  'PWK', 'MER', 'KWG', 'SRG', 'CLG', 'KRC', 'KBY', 'SUD',
]);

const KA_LOKAL_LINES = new Set(['MERAK', 'WALAHAR', 'JATILUHUR']);

const MINOR_LABEL_ZOOM = 12.5;
const STATION_GLYPH_SVG =
  '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C8 2 4 2.5 4 6v9.5A3.5 3.5 0 0 0 7.5 19L6 20.5v.5h2.2l2-2h3.6l2 2H18v-.5L16.5 19a3.5 3.5 0 0 0 3.5-3.5V6c0-3.5-3.6-4-8-4zM7.5 17a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3.5-7H6V6h5v4zm2 0V6h5v4h-5zm3.5 7a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/></svg>';

const MAX_TAGGED_TRAINS = 6;
// The list and panels refresh every few seconds; the map layer moves trains smoothly on its own.
const UI_TICK_MS = 5000;
const MAP_FRAME_MS = 250;

/** Seconds since midnight in Jakarta time, from the device clock (keeps moving between server polls). */
function wibSecondsNow(): number {
  return ((Date.now() / 1000 + 7 * 3600) % 86400 + 86400) % 86400;
}

/** Place each train between its last and next stop using the device clock. */
function interpolateTrains(raw: ActiveTrainPosition[], nowSecOfDay: number): ActiveTrainPosition[] {
  return raw.map((t) => {
    if (
      t.isCrowdsourced ||
      typeof t.lastStationLat !== 'number' ||
      typeof t.lastStationLng !== 'number' ||
      typeof t.nextStationLat !== 'number' ||
      typeof t.nextStationLng !== 'number' ||
      typeof t.lastStopSec !== 'number' ||
      typeof t.nextStopSec !== 'number'
    ) {
      return t;
    }
    // Trips that run past midnight keep counting above 24:00 in the timetable.
    const simSec = t.lastStopSec >= 86400 && nowSecOfDay < 43200 ? nowSecOfDay + 86400 : nowSecOfDay;
    const span = t.nextStopSec - t.lastStopSec;
    if (span <= 0) return t;
    const p = Math.max(0, Math.min(1, (simSec - t.lastStopSec) / span));
    return {
      ...t,
      lat: t.lastStationLat + (t.nextStationLat - t.lastStationLat) * p,
      lng: t.lastStationLng + (t.nextStationLng - t.lastStationLng) * p,
      segmentProgress: Number(p.toFixed(3)),
      nextStationEtaMin: Math.max(0, Math.ceil((t.nextStopSec - simSec) / 60)),
    };
  });
}

/** A white arrow drawn once into the map's sprite, tinted per line through icon-color (SDF). */
function trainArrowImage(size = 48): ImageData {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size * 0.12);
  ctx.lineTo(size * 0.8, size * 0.84);
  ctx.lineTo(size * 0.5, size * 0.66);
  ctx.lineTo(size * 0.2, size * 0.84);
  ctx.closePath();
  ctx.fill();
  return ctx.getImageData(0, 0, size, size);
}

function formatTrainCode(trainNo: string): string {
  return trainNo.startsWith('KA-') ? trainNo : `KA ${trainNo}`;
}

function hasWebGLSupport(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') || canvas.getContext('webgl'))
    );
  } catch {
    return false;
  }
}

function haversineMetersClient(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

function formatStationShortLabel(st: Station): string {
  if (st.officialCode && st.officialCode !== st.id) {
    return `${st.name} (${st.officialCode})`;
  }
  return st.name;
}

interface StepperStop {
  id: string;
  name: string;
  time: string;
  passed: boolean;
  current: boolean;
}

function sampleStops<T>(items: T[], maxCount = 5): T[] {
  if (items.length <= maxCount) return items;
  const result: T[] = [];
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i * (items.length - 1)) / (maxCount - 1));
    result.push(items[idx]);
  }
  return result;
}

export const LiveMapView: React.FC<LiveMapViewProps> = ({
  theme = 'light',
  stations,
  lines,
  activePlan,
  selectedTrainNo,
  focusLineFilter,
  focusCoords,
  onConsumeFocusCoords,
  onSelectStation,
  onSelectTrain,
  isPanelMode = false,
  isDesktop = false,
}) => {
  const brandRed = theme === 'dark' ? BRAND_RED_DARK : BRAND_RED;

  const [activeLineFilter, setActiveLineFilter] = useState<string>(focusLineFilter || 'ALL');
  const [focusOnlyPlanned, setFocusOnlyPlanned] = useState<boolean>(true);
  const [railGeometry, setRailGeometry] = useState<RailGeometryCollection | null>(null);
  const [rawTrains, setRawTrains] = useState<ActiveTrainPosition[]>([]);
  const [interpTick, setInterpTick] = useState<number>(0);
  const rawTrainsRef = useRef<ActiveTrainPosition[]>([]);
  const [selectedTrip, setSelectedTrip] = useState<TripDetail | null>(null);
  const [followTrain, setFollowTrain] = useState<boolean>(false);
  const [useFallbackMap, setUseFallbackMap] = useState<boolean>(false);
  const [mapReady, setMapReady] = useState<boolean>(false);
  const [styleVersion, setStyleVersion] = useState<number>(0);

  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number; accuracy?: number } | null>(null);
  const [locatingUser, setLocatingUser] = useState<boolean>(false);
  const [gpsStatusMsg, setGpsStatusMsg] = useState<string | null>(null);
  useAnnounce(gpsStatusMsg);

  const [nearestInfo, setNearestInfo] = useState<{
    station: Station;
    distanceMeters: number;
    usedFallbackGps: boolean;
  } | null>(null);
  const [findingNearest, setFindingNearest] = useState<boolean>(false);
  const [activeFocusPin, setActiveFocusPin] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [svgScope, setSvgScope] = useState<'jabodetabek' | 'all'>('jabodetabek');

  const [checkingIn, setCheckingIn] = useState<boolean>(false);
  const [checkinMsg, setCheckinMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  useAnnounce(checkinMsg?.text);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const loadedThemeRef = useRef<'light' | 'dark'>(theme);
  const stationMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const planMarkersRef = useRef<maplibregl.Marker[]>([]);
  const focusMarkerRef = useRef<maplibregl.Marker | null>(null);
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const pendingLineFitRef = useRef<string | null>(null);

  const onSelectStationRef = useRef(onSelectStation);
  const onSelectTrainRef = useRef(onSelectTrain);
  useEffect(() => {
    onSelectStationRef.current = onSelectStation;
    onSelectTrainRef.current = onSelectTrain;
  }, [onSelectStation, onSelectTrain]);

  useEffect(() => {
    setCheckinMsg(null);
    if (!selectedTrainNo) {
      setSelectedTrip(null);
      return;
    }
    let cancelled = false;
    fetchTripDetail(selectedTrainNo)
      .then((detail) => {
        if (!cancelled) setSelectedTrip(detail);
      })
      .catch(() => {
        if (!cancelled) setSelectedTrip(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTrainNo]);

  const activePlanKey = activePlan
    ? `${activePlan.selectedOriginStation.id}-${activePlan.selectedDestStation.id}-${activePlan.query.targetTime}`
    : null;
  useEffect(() => {
    if (activePlanKey) setFocusOnlyPlanned(true);
  }, [activePlanKey]);

  useEffect(() => {
    if (focusLineFilter) {
      setActiveLineFilter(focusLineFilter);
      setFocusOnlyPlanned(false);
    }
  }, [focusLineFilter]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserLocation({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
      },
      () => {},
      { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchRailGeometry()
      .then((geo) => {
        if (!cancelled) setRailGeometry(geo);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const activeVariant = useMemo(() => {
    if (!activePlan) return null;
    return (
      activePlan.variants[activePlan.recommendedMode] ||
      Object.values(activePlan.variants).find(Boolean) ||
      null
    );
  }, [activePlan]);

  const isRouteFocusActive = Boolean(focusOnlyPlanned && activePlan && activeVariant);

  // The drawn route follows each train's real stops.
  const [tripStops, setTripStops] = useState<Record<string, TripStop[]>>({});
  useEffect(() => {
    let cancelled = false;
    for (const { trainNo } of activeVariant?.legs ?? []) {
      fetchTripDetail(trainNo)
        .then((trip) => {
          if (!cancelled) setTripStops((known) => ({ ...known, [trainNo]: trip.stops }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [activeVariant]);

  const plannedOverlay = useMemo(() => {
    if (!activePlan || !activeVariant) return null;

    const originPt: [number, number] = [activePlan.query.origin.lng, activePlan.query.origin.lat];
    const originStationPt: [number, number] = [
      activePlan.selectedOriginStation.lng,
      activePlan.selectedOriginStation.lat,
    ];
    const destStationPt: [number, number] = [
      activePlan.selectedDestStation.lng,
      activePlan.selectedDestStation.lat,
    ];
    const destPt: [number, number] = [
      activePlan.query.destination.lng,
      activePlan.query.destination.lat,
    ];

    const firstMileCoords: [number, number][] =
      activePlan.firstMile?.geometry && activePlan.firstMile.geometry.length >= 2
        ? activePlan.firstMile.geometry
        : [originPt, originStationPt];

    const recommendedLastMile =
      activePlan.lastMileOptions.find((o) => o.recommended) || activePlan.lastMileOptions[0];
    const lastMileCoords: [number, number][] =
      recommendedLastMile?.geometry && recommendedLastMile.geometry.length >= 2
        ? recommendedLastMile.geometry
        : [destStationPt, destPt];

    const stationIds = new Set<string>();
    const highlightStationIds = new Set<string>([
      activePlan.selectedOriginStation.id,
      activePlan.selectedDestStation.id,
    ]);
    const lineIds = new Set<string>();
    const corridorStations: Station[] = [];

    const railSegments = activeVariant.legs.map((leg) => {
      lineIds.add(leg.lineId);
      highlightStationIds.add(leg.fromStationId);
      highlightStationIds.add(leg.toStationId);
      const corridor = legStopIds(tripStops[leg.trainNo] ?? [], leg)
        .map((id) => stations.find((st) => st.id === id))
        .filter((st): st is Station => Boolean(st));
      for (const st of corridor) {
        if (!stationIds.has(st.id)) {
          stationIds.add(st.id);
          corridorStations.push(st);
        }
      }
      return {
        lineId: leg.lineId,
        colorHex: leg.colorHex,
        coordinates: corridor.map((s) => [s.lng, s.lat] as [number, number]),
      };
    });

    return {
      originPt,
      destPt,
      originLabel: activePlan.query.origin.label,
      destLabel: activePlan.query.destination.label,
      firstMileCoords,
      lastMileCoords,
      railSegments,
      stationIds,
      highlightStationIds,
      corridorStations,
      lineIds,
    };
  }, [activePlan, activeVariant, stations, tripStops]);

  const loadTrains = useCallback(async () => {
    try {
      const filterLines =
        isRouteFocusActive && plannedOverlay
          ? Array.from(plannedOverlay.lineIds)
          : activeLineFilter === 'ALL'
            ? undefined
            : [activeLineFilter];
      const res = await fetchActiveTrains(filterLines);
      const list = Array.isArray(res.trains) ? res.trains : [];
      rawTrainsRef.current = list;
      setRawTrains(list);
    } catch {}
  }, [activeLineFilter, isRouteFocusActive, plannedOverlay]);

  useEffect(() => {
    void loadTrains();
    let pollTimer: number | null = null;
    let interpTimer: number | null = null;

    const startLoops = () => {
      if (document.visibilityState === 'hidden') return;
      if (pollTimer === null) {
        pollTimer = window.setInterval(() => {
          void loadTrains();
        }, 15000);
      }
      if (interpTimer === null) {
        interpTimer = window.setInterval(() => {
          setInterpTick((t) => (t + 1) % 100000);
        }, UI_TICK_MS);
      }
    };

    const stopLoops = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (interpTimer !== null) {
        window.clearInterval(interpTimer);
        interpTimer = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopLoops();
      } else {
        void loadTrains();
        startLoops();
      }
    };

    startLoops();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      stopLoops();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadTrains]);

  const trains = useMemo(() => {
    void interpTick;
    return interpolateTrains(rawTrains, wibSecondsNow());
  }, [rawTrains, interpTick]);

  const visibleTrains = useMemo(() => {
    if (isRouteFocusActive && plannedOverlay) {
      let minLng = Math.min(plannedOverlay.originPt[0], plannedOverlay.destPt[0]);
      let maxLng = Math.max(plannedOverlay.originPt[0], plannedOverlay.destPt[0]);
      let minLat = Math.min(plannedOverlay.originPt[1], plannedOverlay.destPt[1]);
      let maxLat = Math.max(plannedOverlay.originPt[1], plannedOverlay.destPt[1]);
      for (const seg of plannedOverlay.railSegments) {
        for (const [lng, lat] of seg.coordinates) {
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      }
      const pad = 0.028;
      return trains.filter((t) => {
        if (t.trainNo === selectedTrainNo) return true;
        if (!plannedOverlay.lineIds.has(t.lineId)) return false;
        return t.lng >= minLng - pad && t.lng <= maxLng + pad && t.lat >= minLat - pad && t.lat <= maxLat + pad;
      });
    }
    return trains;
  }, [trains, isRouteFocusActive, plannedOverlay, selectedTrainNo]);

  const selectedTrain = useMemo(
    () => (selectedTrainNo ? trains.find((t) => t.trainNo === selectedTrainNo) || null : null),
    [trains, selectedTrainNo]
  );

  const visibleStations = useMemo(() => {
    if (isRouteFocusActive && plannedOverlay) {
      return stations.filter((s) => plannedOverlay.stationIds.has(s.id));
    }
    return stations;
  }, [stations, isRouteFocusActive, plannedOverlay]);

  // Initialize MapLibre once
  useEffect(() => {
    if (!hasWebGLSupport() || !navigator.onLine) {
      setUseFallbackMap(true);
      setMapReady(false);
      return;
    }

    const container = mapContainerRef.current;
    if (!container) return;

    setUseFallbackMap(false);
    let loaded = false;
    let map: maplibregl.Map | null = null;
    loadedThemeRef.current = theme;

    try {
      map = new maplibregl.Map({
        container,
        style: theme === 'dark' ? MAP_STYLE_DARK : MAP_STYLE_LIGHT,
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        attributionControl: { compact: true },
      });

      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
      mapRef.current = map;

      map.on('load', () => {
        loaded = true;
        setMapReady(true);
        setStyleVersion((v) => v + 1);
      });

      map.on('error', () => {
        if (!loaded) {
          setUseFallbackMap(true);
          setMapReady(false);
        }
      });
    } catch {
      setUseFallbackMap(true);
      setMapReady(false);
    }

    return () => {
      stationMarkersRef.current.forEach((m) => m.remove());
      stationMarkersRef.current.clear();
      planMarkersRef.current.forEach((m) => m.remove());
      planMarkersRef.current = [];
      focusMarkerRef.current?.remove();
      focusMarkerRef.current = null;
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      if (map) {
        try {
          map.remove();
        } catch {}
      }
      mapRef.current = null;
      setMapReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dynamically switch MapLibre basemap style on Light <-> Dark toggle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || useFallbackMap) return;
    if (loadedThemeRef.current === theme) return;
    loadedThemeRef.current = theme;

    map.once('style.load', () => {
      setStyleVersion((v) => v + 1);
    });
    map.setStyle(theme === 'dark' ? MAP_STYLE_DARK : MAP_STYLE_LIGHT);
  }, [theme, mapReady, useFallbackMap]);

  // Render rail geometry layer (hide unrelated lines in Route Focus Mode)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !railGeometry) return;

    const sourceId = 'rail-lines-source';
    const layerId = 'rail-lines-layer';

    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, {
        type: 'geojson',
        data: railGeometry as unknown as GeoJSON.FeatureCollection,
      });
    } else {
      (map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined)?.setData(
        railGeometry as unknown as GeoJSON.FeatureCollection
      );
    }

    if (!map.getLayer(layerId)) {
      map.addLayer({
        id: layerId,
        type: 'line',
        source: sourceId,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'colorHex'],
          'line-width': ['case', ['==', ['get', 'operator'], 'KRL'], 3.4, 2.8],
          'line-opacity': 0.85,
        },
      });
    }

    if (isRouteFocusActive) {
      map.setPaintProperty(layerId, 'line-opacity', 0);
    } else if (activeLineFilter === 'ALL') {
      map.setPaintProperty(layerId, 'line-opacity', 0.82);
      map.setPaintProperty(layerId, 'line-width', ['case', ['==', ['get', 'operator'], 'KRL'], 3.4, 2.8]);
    } else {
      map.setPaintProperty(layerId, 'line-opacity', ['case', ['==', ['get', 'lineId'], activeLineFilter], 0.96, 0.14]);
      map.setPaintProperty(layerId, 'line-width', ['case', ['==', ['get', 'lineId'], activeLineFilter], 4.8, 1.8]);
    }
  }, [mapReady, styleVersion, railGeometry, activeLineFilter, isRouteFocusActive]);

  // Render glowing crimson planned route overlay (matching image.png & image_2.png)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const srcId = 'planned-route-source';
    const roadLayerId = 'planned-road-layer';
    const railHaloId = 'planned-rail-halo';
    const railLayerId = 'planned-rail-layer';

    planMarkersRef.current.forEach((m) => m.remove());
    planMarkersRef.current = [];

    if (!plannedOverlay) {
      const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
      (map.getSource(srcId) as maplibregl.GeoJSONSource | undefined)?.setData(empty);
      return;
    }

    const features: GeoJSON.Feature[] = [];
    if (plannedOverlay.firstMileCoords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { kind: 'road' },
        geometry: { type: 'LineString', coordinates: plannedOverlay.firstMileCoords },
      });
    }
    if (plannedOverlay.lastMileCoords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { kind: 'road' },
        geometry: { type: 'LineString', coordinates: plannedOverlay.lastMileCoords },
      });
    }
    for (const seg of plannedOverlay.railSegments) {
      if (seg.coordinates.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { kind: 'rail', colorHex: isRouteFocusActive ? brandRed : seg.colorHex },
          geometry: { type: 'LineString', coordinates: seg.coordinates },
        });
      }
    }

    const geojson: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features };
    if (!map.getSource(srcId)) {
      map.addSource(srcId, { type: 'geojson', data: geojson });
    } else {
      (map.getSource(srcId) as maplibregl.GeoJSONSource).setData(geojson);
    }

    if (!map.getLayer(roadLayerId)) {
      map.addLayer({
        id: roadLayerId,
        type: 'line',
        source: srcId,
        filter: ['==', ['get', 'kind'], 'road'],
        paint: {
          'line-color': theme === 'dark' ? '#CBD5E1' : '#14171F',
          'line-width': 2.6,
          'line-dasharray': [2, 2],
          'line-opacity': 0.85,
        },
      });
    } else {
      map.setPaintProperty(roadLayerId, 'line-color', theme === 'dark' ? '#CBD5E1' : '#14171F');
    }

    if (!map.getLayer(railHaloId)) {
      map.addLayer({
        id: railHaloId,
        type: 'line',
        source: srcId,
        filter: ['==', ['get', 'kind'], 'rail'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'colorHex'],
          'line-width': 11,
          'line-opacity': 0.22,
        },
      });
    }

    if (!map.getLayer(railLayerId)) {
      map.addLayer({
        id: railLayerId,
        type: 'line',
        source: srcId,
        filter: ['==', ['get', 'kind'], 'rail'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'colorHex'],
          'line-width': 4.8,
          'line-opacity': 0.98,
        },
      });
    }

    const makeEndpointEl = (letter: string, bg: string, title: string) => {
      const el = document.createElement('div');
      el.title = title;
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', title);
      el.style.cssText = `width:26px;height:26px;border-radius:9999px;background:${bg};color:#fff;border:2.5px solid #fff;display:grid;place-items:center;font-size:11px;font-weight:800;box-shadow:0 3px 10px rgba(0,0,0,0.34);`;
      el.textContent = letter;
      return el;
    };

    planMarkersRef.current = [
      new maplibregl.Marker({ element: makeEndpointEl('A', theme === 'dark' ? '#0F1115' : '#14171F', `Asal: ${plannedOverlay.originLabel}`) })
        .setLngLat(plannedOverlay.originPt)
        .addTo(map),
      new maplibregl.Marker({ element: makeEndpointEl('B', brandRed, `Tujuan: ${plannedOverlay.destLabel}`) })
        .setLngLat(plannedOverlay.destPt)
        .addTo(map),
    ];

    const bounds = new maplibregl.LngLatBounds();
    bounds.extend(plannedOverlay.originPt);
    bounds.extend(plannedOverlay.destPt);
    for (const seg of plannedOverlay.railSegments) {
      for (const c of seg.coordinates) bounds.extend(c);
    }
    if (!bounds.isEmpty()) {
      map.fitBounds(bounds, {
        padding: { top: 124, bottom: 72, left: 56, right: 56 },
        maxZoom: 13.5,
        duration: 600,
      });
    }
  }, [mapReady, styleVersion, plannedOverlay, isRouteFocusActive, brandRed, theme]);

  // Show every station name once the map is zoomed in far enough to fit them.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sync = () => {
      map.getContainer().classList.toggle('show-minor-labels', map.getZoom() >= MINOR_LABEL_ZOOM);
    };
    sync();
    map.on('zoomend', sync);
    return () => {
      map.off('zoomend', sync);
    };
  }, [mapReady]);

  // Station markers with crisp pill labels
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    stationMarkersRef.current.forEach((m) => m.remove());
    stationMarkersRef.current.clear();

    for (const st of visibleStations) {
      const matchesFilter = isRouteFocusActive || activeLineFilter === 'ALL' || st.lines.includes(activeLineFilter);
      const isPlanEndpoint = Boolean(isRouteFocusActive && plannedOverlay?.highlightStationIds.has(st.id));

      const showLabel =
        isPlanEndpoint ||
        (!isRouteFocusActive &&
          ((activeLineFilter !== 'ALL' && KA_LOKAL_LINES.has(activeLineFilter) && st.lines.includes(activeLineFilter)) ||
            (activeLineFilter === 'ALL' && LABELED_STATION_IDS.has(st.id)) ||
            (activeLineFilter !== 'ALL' && st.lines.includes(activeLineFilter) && (st.isTransferHub || LABELED_STATION_IDS.has(st.id)))));

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'station-marker-wrap';
      btn.setAttribute('data-testid', `station-marker-${st.id}`);
      btn.setAttribute('aria-label', `Stasiun ${st.name}`);
      btn.setAttribute('data-marker', '');
      btn.tabIndex = -1;
      btn.title = `Stasiun ${formatStationShortLabel(st)}`;
      btn.style.opacity = matchesFilter ? '1' : '0.2';

      // Station pictogram: transfer hubs get a filled square with a train glyph,
      // other stations a ringed dot. Every station carries a label; minor labels
      // only show when zoomed in (see the zoom listener below).
      const dot = document.createElement('span');
      dot.className = `station-pin${st.isTransferHub ? ' is-hub' : ''}${isPlanEndpoint ? ' is-endpoint' : ''}`;
      if (st.isTransferHub) dot.innerHTML = STATION_GLYPH_SVG;
      btn.appendChild(dot);

      const lbl = document.createElement('span');
      lbl.className = `station-map-label${isPlanEndpoint ? ' is-highlight' : ''}${showLabel ? '' : ' is-minor'}`;
      lbl.textContent = formatStationShortLabel(st);
      btn.appendChild(lbl);

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectStationRef.current(st.id);
      });

      // Anchor at the top, shifted up by half the pin, so the pin's centre sits on the station.
      const marker = new maplibregl.Marker({
        element: btn,
        anchor: 'top',
        offset: [0, st.isTransferHub ? -9 : -5],
      })
        .setLngLat([st.lng, st.lat])
        .addTo(map);
      stationMarkersRef.current.set(st.id, marker);
    }
    const container = map.getContainer();
    const retarget = () => ensureTabStop(container);
    retarget();
    map.on('moveend', retarget);
    return () => {
      map.off('moveend', retarget);
    };
  }, [mapReady, styleVersion, visibleStations, activeLineFilter, isRouteFocusActive, plannedOverlay, brandRed, theme]);

  // Live trains as one GeoJSON layer: the GPU draws them, so zooming and panning stay smooth,
  // and positions come from the device clock, so they never jump back on a server refresh.
  const trainLayerStateRef = useRef({
    visible: [] as ActiveTrainPosition[],
    selected: null as string | null,
    routeFocus: false,
    lineFilter: 'ALL',
    brand: brandRed,
  });
  trainLayerStateRef.current = {
    visible: visibleTrains,
    selected: selectedTrainNo ?? null,
    routeFocus: isRouteFocusActive,
    lineFilter: activeLineFilter,
    brand: brandRed,
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const SRC = 'live-trains';
    if (!map.hasImage('train-arrow')) {
      map.addImage('train-arrow', trainArrowImage(), { sdf: true, pixelRatio: 2 });
    }
    if (!map.getSource(SRC)) {
      map.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'live-trains-dot',
        type: 'circle',
        source: SRC,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, ['case', ['get', 'selected'], 9, 6.5], 14, ['case', ['get', 'selected'], 13, 10]],
          'circle-color': ['get', 'color'],
          'circle-stroke-width': ['case', ['get', 'crowd'], 2.5, 2],
          'circle-stroke-color': ['case', ['get', 'crowd'], '#22C55E', '#ffffff'],
        },
      });
      map.addLayer({
        id: 'live-trains-arrow',
        type: 'symbol',
        source: SRC,
        layout: {
          'icon-image': 'train-arrow',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.42, 14, 0.62],
          'icon-rotate': ['get', 'bearing'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: { 'icon-color': '#ffffff' },
      });
      map.addLayer({
        id: 'live-trains-tag',
        type: 'symbol',
        source: SRC,
        filter: ['get', 'tag'],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 11,
          'text-offset': [1.4, 0],
          'text-anchor': 'left',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': 'rgba(15,17,21,0.92)',
          'text-halo-width': 6,
        },
      });
      const select = (e: maplibregl.MapLayerMouseEvent) => {
        const no = e.features?.[0]?.properties?.trainNo;
        if (no) onSelectTrainRef.current(String(no));
      };
      map.on('click', 'live-trains-dot', select);
      map.on('mouseenter', 'live-trains-dot', () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', 'live-trains-dot', () => (map.getCanvas().style.cursor = ''));
    }

    let raf = 0;
    let last = 0;
    const draw = (ts: number) => {
      raf = requestAnimationFrame(draw);
      if (ts - last < MAP_FRAME_MS || document.visibilityState === 'hidden') return;
      last = ts;
      const st = trainLayerStateRef.current;
      const keep = new Set(st.visible.map((t) => t.trainNo));
      const moving = interpolateTrains(
        rawTrainsRef.current.filter((t) => keep.has(t.trainNo)),
        wibSecondsNow(),
      );
      const tagAll = moving.length <= MAX_TAGGED_TRAINS && (st.routeFocus || st.lineFilter !== 'ALL');
      const features = moving.map((t) => {
        const fromCode = t.currentOrLastStationId || t.currentOrLastStationName.slice(0, 4);
        const toCode = t.nextStationId || t.headsign;
        const selected = t.trainNo === st.selected;
        return {
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [t.lng, t.lat] },
          properties: {
            trainNo: t.trainNo,
            color: st.routeFocus ? st.brand : t.colorHex,
            bearing: t.bearing || 0,
            crowd: Boolean(t.isCrowdsourced),
            selected,
            tag: selected || tagAll || (moving.length <= MAX_TAGGED_TRAINS && KA_LOKAL_LINES.has(t.lineId)),
            label: `${formatTrainCode(t.trainNo)} · ${fromCode}${toCode ? ` → ${toCode}` : ''}`,
          },
        };
      });
      (map.getSource(SRC) as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [mapReady, styleVersion]);

  // Blue GPS dot marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !userLocation) return;

    if (!userMarkerRef.current) {
      const wrap = document.createElement('div');
      wrap.className = 'user-gps-marker';
      wrap.setAttribute('data-testid', 'user-location-marker');
      wrap.setAttribute('role', 'img');
      wrap.setAttribute('aria-label', 'Lokasi Anda saat ini');
      wrap.title = 'Lokasi Anda';
      wrap.innerHTML = `<div class="user-gps-halo"></div><div class="user-gps-dot"></div>`;
      userMarkerRef.current = new maplibregl.Marker({ element: wrap })
        .setLngLat([userLocation.lng, userLocation.lat])
        .addTo(map);
    } else {
      userMarkerRef.current.setLngLat([userLocation.lng, userLocation.lat]);
    }
  }, [mapReady, styleVersion, userLocation]);

  useEffect(() => {
    if (!followTrain || !selectedTrain || !mapRef.current || useFallbackMap) return;
    mapRef.current.easeTo({
      center: [selectedTrain.lng, selectedTrain.lat],
      zoom: Math.max(mapRef.current.getZoom(), 12.5),
      duration: 700,
    });
  }, [followTrain, selectedTrain, useFallbackMap]);

  useEffect(() => {
    if (!focusCoords) return;
    setActiveFocusPin(focusCoords);
    if (mapRef.current && mapReady && !useFallbackMap) {
      focusMarkerRef.current?.remove();
      const el = document.createElement('div');
      el.title = focusCoords.label;
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', focusCoords.label);
      el.style.cssText = `width:18px;height:18px;border-radius:9999px;background:${brandRed};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);`;
      focusMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat([focusCoords.lng, focusCoords.lat])
        .addTo(mapRef.current);
      mapRef.current.easeTo({ center: [focusCoords.lng, focusCoords.lat], zoom: 15.5, duration: 650 });
    }
    onConsumeFocusCoords?.();
  }, [focusCoords, mapReady, useFallbackMap, onConsumeFocusCoords, brandRed]);

  const applyLineFit = useCallback(
    (lineId: string) => {
      const map = mapRef.current;
      if (!map || !mapReady || useFallbackMap) return false;
      if (lineId === 'ALL') {
        map.easeTo({ center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM, duration: 600 });
        return true;
      }
      const lineStations = stations.filter((s) => s.lines.includes(lineId));
      if (lineStations.length >= 2) {
        const bounds = new maplibregl.LngLatBounds();
        for (const s of lineStations) bounds.extend([s.lng, s.lat]);
        map.fitBounds(bounds, { padding: { top: 124, bottom: 72, left: 64, right: 64 }, maxZoom: 12.2, duration: 650 });
        return true;
      }
      return false;
    },
    [mapReady, useFallbackMap, stations]
  );

  useEffect(() => {
    if (!mapReady || useFallbackMap || stations.length === 0 || !pendingLineFitRef.current) return;
    if (applyLineFit(pendingLineFitRef.current)) pendingLineFitRef.current = null;
  }, [mapReady, useFallbackMap, stations, applyLineFit]);

  const handleSelectLineFilter = (lineId: string) => {
    setActiveLineFilter(lineId);
    if (lineId !== 'ALL') setFocusOnlyPlanned(false);
    if (KA_LOKAL_LINES.has(lineId)) setSvgScope('all');
    else if (lineId !== 'ALL') setSvgScope('jabodetabek');
    pendingLineFitRef.current = applyLineFit(lineId) ? null : lineId;
  };

  const handleRecenterUserGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatusMsg('Peramban tidak mendukung GPS.');
      window.setTimeout(() => setGpsStatusMsg(null), 3500);
      return;
    }
    setLocatingUser(true);
    setGpsStatusMsg(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingUser(false);
        const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
        setUserLocation(loc);
        mapRef.current?.easeTo({
          center: [loc.lng, loc.lat],
          zoom: Math.max(mapRef.current.getZoom(), 13.5),
          duration: 650,
        });
      },
      () => {
        setLocatingUser(false);
        setGpsStatusMsg('Izin lokasi tidak aktif.');
        window.setTimeout(() => setGpsStatusMsg(null), 3500);
      },
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 15000 }
    );
  };

  const handleFindNearestStation = async () => {
    setFindingNearest(true);
    const resolveNearest = async (lat: number, lng: number, usedFallbackGps: boolean) => {
      if (!usedFallbackGps) setUserLocation({ lat, lng });
      let best: Station | null = null;
      let dist = 0;
      try {
        const res = await fetchNearbyStations(lat, lng, 1);
        if (res.stations?.[0]) {
          best = res.stations[0];
          dist = best.distanceMeters ?? haversineMetersClient(lat, lng, best.lat, best.lng);
        }
      } catch {}
      if (!best && stations.length > 0) {
        let minD = Infinity;
        for (const st of stations) {
          const d = haversineMetersClient(lat, lng, st.lat, st.lng);
          if (d < minD) {
            minD = d;
            best = st;
          }
        }
        dist = minD;
      }
      if (best) {
        setNearestInfo({ station: best, distanceMeters: dist, usedFallbackGps });
        mapRef.current?.easeTo({ center: [best.lng, best.lat], zoom: 13.5, duration: 650 });
      }
      setFindingNearest(false);
    };
    if (!navigator.geolocation) {
      await resolveNearest(FALLBACK_JAKARTA_PUSAT.lat, FALLBACK_JAKARTA_PUSAT.lng, true);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => void resolveNearest(pos.coords.latitude, pos.coords.longitude, false),
      () => void resolveNearest(FALLBACK_JAKARTA_PUSAT.lat, FALLBACK_JAKARTA_PUSAT.lng, true),
      { enableHighAccuracy: true, timeout: 5000 }
    );
  };

  const handleCheckinTrain = () => {
    if (!selectedTrain) return;
    setCheckinMsg(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setCheckinMsg({ type: 'err', text: 'Peramban tidak mendukung GPS untuk berbagi posisi.' });
      return;
    }
    setCheckingIn(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await postTrainCheckin({
            trainNo: selectedTrain.trainNo,
            clientId: getClientId(),
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
          });
          setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          setCheckinMsg({ type: 'ok', text: 'GPS terkirim! Posisi kereta live 10 menit.' });
          await loadTrains();
        } catch (err) {
          setCheckinMsg({ type: 'err', text: err instanceof Error ? err.message : 'Gagal mengirim check-in.' });
        } finally {
          setCheckingIn(false);
        }
      },
      () => {
        setCheckingIn(false);
        setCheckinMsg({ type: 'err', text: 'Aktifkan izin lokasi untuk check-in GPS kereta.' });
      },
      { enableHighAccuracy: true, timeout: 7000 }
    );
  };

  // Horizontal Linear Stop Progress Strip data (from selectedTrain trip OR activePlan!)
  const stepperData = useMemo<{ stops: StepperStop[]; pct: number; summary: string } | null>(() => {
    if (selectedTrain && selectedTrip && selectedTrip.stops.length >= 2) {
      const sampled = sampleStops(selectedTrip.stops, 5);
      const passedCount = sampled.filter((s) => s.passed).length;
      const pct = Math.max(8, Math.min(98, Math.round((passedCount / Math.max(1, sampled.length - 1)) * 100)));
      return {
        stops: sampled.map((s) => ({
          id: s.stationId,
          name: s.stationName,
          time: s.effectiveDepartureTime || s.effectiveArrivalTime,
          passed: s.passed,
          current: s.isCurrent,
        })),
        pct,
        summary: `Kecepatan: ${selectedTrain.speedKmh} km/jam · Status: ${
          selectedTrain.delayMinutes > 0 ? `Dilaporkan telat +${selectedTrain.delayMinutes} mnt` : 'Tanpa laporan telat'
        } · ${selectedTrain.dataSource}`,
      };
    }

    if (activePlan && activeVariant && plannedOverlay && plannedOverlay.corridorStations.length >= 2) {
      const leg0 = activeVariant.legs[0];
      const legLast = activeVariant.legs[activeVariant.legs.length - 1];
      const sampled = sampleStops(plannedOverlay.corridorStations, 5);
      return {
        stops: sampled.map((st, idx) => ({
          id: st.id,
          name: st.name,
          time:
            idx === 0
              ? leg0.departureTime
              : idx === sampled.length - 1
                ? legLast.arrivalTime
                : plannedOverlay.highlightStationIds.has(st.id)
                  ? 'Transit'
                  : '·',
          passed: idx === 0,
          current: idx === sampled.length - 1,
        })),
        pct: 100,
        summary: `Estimasi Rel: ${activeVariant.railDurationMin} mnt · ${activeVariant.legs
          .map((l) => l.lineName.replace('Commuter Line ', ''))
          .join(' + ')} · ${activePlan.selectedOriginStation.name} → ${activePlan.selectedDestStation.name}`,
      };
    }

    return null;
  }, [selectedTrain, selectedTrip, activePlan, activeVariant, plannedOverlay]);

  // SVG fallback projection bounds
  const svgBounds = useMemo(() => {
    if (isRouteFocusActive && plannedOverlay) {
      let minLng = Math.min(plannedOverlay.originPt[0], plannedOverlay.destPt[0]);
      let maxLng = Math.max(plannedOverlay.originPt[0], plannedOverlay.destPt[0]);
      let minLat = Math.min(plannedOverlay.originPt[1], plannedOverlay.destPt[1]);
      let maxLat = Math.max(plannedOverlay.originPt[1], plannedOverlay.destPt[1]);
      for (const seg of plannedOverlay.railSegments) {
        for (const [lng, lat] of seg.coordinates) {
          if (lng < minLng) minLng = lng;
          if (lng > maxLng) maxLng = lng;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      }
      const padLng = Math.max(0.05, (maxLng - minLng) * 0.18);
      const padLat = Math.max(0.04, (maxLat - minLat) * 0.22);
      return { minLng: minLng - padLng, maxLng: maxLng + padLng, minLat: minLat - padLat, maxLat: maxLat + padLat };
    }
    if (svgScope === 'all' || KA_LOKAL_LINES.has(activeLineFilter)) {
      return { minLng: 105.95, maxLng: 107.48, maxLat: -5.88, minLat: -6.68 };
    }
    return { minLng: 106.48, maxLng: 107.2, maxLat: -6.08, minLat: -6.63 };
  }, [svgScope, activeLineFilter, isRouteFocusActive, plannedOverlay]);

  // Desktop draws the schematic at its real pixel size, so type stays readable.
  const [boxSize, setBoxSize] = useState<{ w: number; h: number } | null>(null);
  const measureSchematic = useCallback(
    (el: SVGSVGElement | null) => {
      if (!el || !isDesktop) return;
      const ro = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        if (width && height) setBoxSize({ w: Math.round(width), h: Math.round(height) });
      });
      ro.observe(el);
      return () => ro.disconnect();
    },
    [isDesktop]
  );
  const { w: svgW, h: svgH } = (isDesktop && boxSize) || { w: 800, h: 520 };

  const projectToSvg = useCallback(
    (lng: number, lat: number): [number, number] => {
      const pad = 34;
      const lngSpan = svgBounds.maxLng - svgBounds.minLng;
      const latSpan = svgBounds.maxLat - svgBounds.minLat;
      let innerW = svgW - pad * 2;
      let innerH = svgH - pad * 2;
      if (isDesktop) {
        // Fill the box, but never stretch one axis far past the other.
        const kx = innerW / lngSpan;
        const ky = innerH / latSpan;
        innerW = Math.min(kx, ky * 1.4) * lngSpan;
        innerH = Math.min(ky, kx * 1.4) * latSpan;
      }
      const x = (svgW - innerW) / 2 + ((lng - svgBounds.minLng) / lngSpan) * innerW;
      const y = (svgH - innerH) / 2 + ((svgBounds.maxLat - lat) / latSpan) * innerH;
      return [x, y];
    },
    [svgBounds, svgW, svgH, isDesktop]
  );

  const progressPct =
    typeof selectedTrain?.segmentProgress === 'number'
      ? Math.max(4, Math.min(96, Math.round(selectedTrain.segmentProgress * 100)))
      : selectedTrain?.status === 'BERHENTI'
        ? 0
        : 50;

  const hasTrainTag = (train: (typeof visibleTrains)[number]) =>
    train.trainNo === selectedTrainNo ||
    (visibleTrains.length <= MAX_TAGGED_TRAINS &&
      (isRouteFocusActive || activeLineFilter !== 'ALL' || KA_LOKAL_LINES.has(train.lineId)));

  // Desktop schematic labels, drawn above the trains: route ends, then route stops, hubs, train tags.
  const fallbackRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const svg = fallbackRef.current?.querySelector('.map-fallback-svg');
    if (svg) ensureTabStop(svg);
  });

  const desktopLabels = () => {
    const highlight = (isRouteFocusActive && plannedOverlay?.highlightStationIds) || null;
    const ends = [activePlan?.selectedOriginStation.id, activePlan?.selectedDestStation.id];
    const order = [...LABELED_STATION_IDS];
    const rank = (id: string) =>
      highlight?.has(id) ? (ends.includes(id) ? 0 : 1) : 2 + order.indexOf(id);
    const stops = visibleStations
      .filter((st) => highlight?.has(st.id) || LABELED_STATION_IDS.has(st.id))
      .sort((a, b) => rank(a.id) - rank(b.id))
      .map((st) => {
        const [x, y] = projectToSvg(st.lng, st.lat);
        return { key: st.id, x, y, text: formatStationShortLabel(st), fontSize: 12, trainNo: '' };
      });
    const tags = visibleTrains.filter(hasTrainTag).map((t) => {
      const [x, y] = projectToSvg(t.lng, t.lat);
      const route = `${t.currentOrLastStationId || ''}→${t.nextStationId || t.headsign}`;
      return { key: `train-${t.trainNo}`, x, y, text: `${formatTrainCode(t.trainNo)} · ${route}`, fontSize: 12, trainNo: t.trainNo };
    });
    const markers =
      isRouteFocusActive && plannedOverlay
        ? [plannedOverlay.originPt, plannedOverlay.destPt].map((pt) => {
            const [x, y] = projectToSvg(...pt);
            return { x, y, r: 9 };
          })
        : [];
    const dots = [...stops.map((s) => ({ x: s.x, y: s.y, r: 5 })), ...markers];
    return placeLabels([...stops, ...tags], svgW, svgH, dots);
  };

  const headerSubtitle = selectedTrain
    ? `${formatTrainCode(selectedTrain.trainNo)} · Menuju ${selectedTrain.headsign}`
    : activePlan
      ? `${activePlan.selectedOriginStation.name} → ${activePlan.selectedDestStation.name}`
      : activeLineFilter === 'ALL'
        ? 'Jaringan KRL Jabodetabek & KA Lokal'
        : lines.find((l) => l.id === activeLineFilter)?.name || activeLineFilter;

  return (
    <div
      className={`map-frame-card${isPanelMode ? '' : ' is-full-view'}`}
      style={isPanelMode ? { height: '100%' } : undefined}
    >
      {/* Framed Map Header (matching image.png & image_2.png) */}
      <div className="map-frame-header">
        <div>
          <div className="map-frame-title">Perkiraan posisi kereta</div>
          <div className="map-frame-sub">
            <span>{headerSubtitle}</span>
            {selectedTrain ? (
              <span className={`badge ${selectedTrain.isCrowdsourced ? 'badge-safe' : selectedTrain.delayMinutes > 0 ? 'badge-warn' : 'badge-safe'}`}>
                {selectedTrain.isCrowdsourced
                  ? `Laporan GPS (${selectedTrain.livePassengerCount ?? 1})`
                  : selectedTrain.delayMinutes > 0
                    ? `Dilaporkan telat +${selectedTrain.delayMinutes} mnt`
                    : 'Dari jadwal'}
              </span>
            ) : (
              <span className="badge badge-neutral tabular-nums">{visibleTrains.length} kereta aktif</span>
            )}
          </div>
        </div>

        {activePlan && plannedOverlay && (
          <button
            type="button"
            id="btn-toggle-route-focus"
            data-testid="toggle-route-focus-btn"
            className={`map-focus-pill${isRouteFocusActive ? '' : ' is-all'}`}
            onClick={() => setFocusOnlyPlanned((v) => !v)}
            aria-pressed={isRouteFocusActive}
          >
            {isRouteFocusActive ? (
              <>
                <Eye size={13} aria-hidden="true" />
                <span>Hanya Rute Saya</span>
              </>
            ) : (
              <>
                <EyeOff size={13} aria-hidden="true" />
                <span>Semua Jalur</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Interactive Map Canvas */}
      <div className="map-shell" data-testid="live-map-container">
        {!isPanelMode && <h1 className="sr-only">Peta Live KRL &amp; KA Lokal</h1>}

        <div className="map-controls-top">
          <div className="map-top-bar">
            <ScrollStrip className="map-filter-strip" role="group" aria-label="Filter lintas kereta">
              <button
                type="button"
                id="map-line-filter-ALL"
                data-testid="map-line-filter-ALL"
                className={`chip ${!isRouteFocusActive && activeLineFilter === 'ALL' ? 'active' : ''}`}
                onClick={() => handleSelectLineFilter('ALL')}
              >
                Semua
              </button>
              {lines.map((line) => {
                const active = !isRouteFocusActive && activeLineFilter === line.id;
                return (
                  <button
                    key={line.id}
                    type="button"
                    id={`map-line-filter-${line.id}`}
                    data-testid={`map-line-filter-${line.id}`}
                    className={`chip ${active ? 'active' : ''}`}
                    style={active ? { backgroundColor: underWhiteText(line.colorHex), borderColor: underWhiteText(line.colorHex) } : undefined}
                    onClick={() => handleSelectLineFilter(line.id)}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '9999px',
                        backgroundColor: active ? '#fff' : line.colorHex,
                        flexShrink: 0,
                      }}
                      aria-hidden="true"
                    />
                    <span>{line.shortName}</span>
                  </button>
                );
              })}
            </ScrollStrip>

            <div className="map-top-actions">
              <button
                type="button"
                id="btn-my-location"
                data-testid="my-location-btn"
                className={`map-action-pill${userLocation ? ' is-gps-active' : ''}`}
                disabled={locatingUser}
                onClick={handleRecenterUserGps}
                aria-label="Tampilkan lokasi saya di peta"
                title="Lokasi Saya"
              >
                <Crosshair size={15} aria-hidden="true" />
                <span className="map-action-label">{locatingUser ? 'GPS...' : 'Lokasi Saya'}</span>
              </button>

              <button
                type="button"
                id="btn-nearest-station"
                data-testid="nearest-station-btn"
                className="map-action-pill"
                disabled={findingNearest}
                onClick={() => void handleFindNearestStation()}
                aria-label="Cari stasiun terdekat"
                title="Stasiun Terdekat"
              >
                <LocateFixed size={15} aria-hidden="true" />
                <span className="map-action-label">{findingNearest ? 'Mencari...' : 'Terdekat'}</span>
              </button>
            </div>
          </div>

          {gpsStatusMsg && (
            <div className="map-focus-toggle-row">
              <span className="badge badge-warn">{gpsStatusMsg}</span>
            </div>
          )}
        </div>

        {!useFallbackMap && !mapReady && (
          <div className="map-loading-overlay" data-testid="map-loading-overlay">
            <span className="spinner" aria-hidden="true" />
            <span>Memuat peta jaringan rel...</span>
          </div>
        )}

        {!useFallbackMap ? (
          <div
            ref={mapContainerRef}
            className="map-canvas"
            role="group"
            aria-label="Peta interaktif jaringan KRL Jabodetabek dan KA Lokal. Tombol panah pindah antar stasiun, Enter membuka."
            onKeyDownCapture={markerKeys}
          />
        ) : (
          <div className="map-fallback" ref={fallbackRef}>
            <div className="map-fallback-head">
              <span className="badge badge-neutral">Peta Skematik Jaringan Rel</span>
              {!isRouteFocusActive && (
                <div className="chip-row">
                  <button type="button" className={`chip ${svgScope === 'jabodetabek' ? 'active' : ''}`} onClick={() => setSvgScope('jabodetabek')}>Jabodetabek</button>
                  <button type="button" className={`chip ${svgScope === 'all' ? 'active' : ''}`} onClick={() => setSvgScope('all')}>Merak – Purwakarta</button>
                </div>
              )}
            </div>
            <svg
              ref={measureSchematic}
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="map-fallback-svg"
              role="group"
              aria-label="Peta skematik stasiun dan posisi kereta. Tombol panah pindah antar penanda, Enter membuka."
              onKeyDownCapture={markerKeys}
            >
              <rect x="0" y="0" width={svgW} height={svgH} fill={theme === 'dark' ? '#13171F' : '#F8FAFC'} />
              {!isRouteFocusActive &&
                railGeometry?.features.map((feat, i) => {
                  const pts = feat.geometry.coordinates.map(([lng, lat]) => projectToSvg(lng, lat).join(',')).join(' ');
                  const dim = activeLineFilter !== 'ALL' && feat.properties.lineId !== activeLineFilter;
                  return (
                    <polyline
                      key={`${feat.properties.lineId}-${feat.properties.segment || i}`}
                      points={pts}
                      fill="none"
                      stroke={feat.properties.colorHex}
                      strokeWidth={dim ? 1.8 : 3.5}
                      strokeOpacity={dim ? 0.16 : 0.85}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  );
                })}
              {plannedOverlay && (
                <g data-testid="svg-planned-route" aria-hidden="true">
                  {plannedOverlay.railSegments.map((seg, idx) => (
                    <polyline
                      key={`plan-rail-${idx}`}
                      points={seg.coordinates.map(([lng, lat]) => projectToSvg(lng, lat).join(',')).join(' ')}
                      fill="none"
                      stroke={isRouteFocusActive ? brandRed : seg.colorHex}
                      strokeWidth="6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
                  {(() => {
                    const [ox, oy] = projectToSvg(...plannedOverlay.originPt);
                    const [dx, dy] = projectToSvg(...plannedOverlay.destPt);
                    return (
                      <>
                        <circle cx={ox} cy={oy} r={9} fill="#14171F" stroke="#fff" strokeWidth={2} />
                        <text x={ox} y={oy + 3.5} textAnchor="middle" fill="#fff" fontSize="9.5" fontWeight="700">A</text>
                        <circle cx={dx} cy={dy} r={9} fill={brandRed} stroke="#fff" strokeWidth={2} />
                        <text x={dx} y={dy + 3.5} textAnchor="middle" fill="#fff" fontSize="9.5" fontWeight="700">B</text>
                      </>
                    );
                  })()}
                </g>
              )}
              {visibleStations.map((st) => {
                const [sx, sy] = projectToSvg(st.lng, st.lat);
                if (sx < 0 || sx > svgW || sy < 0 || sy > svgH) return null;
                const isPlanHighlight = Boolean(isRouteFocusActive && plannedOverlay?.highlightStationIds.has(st.id));
                return (
                  <g key={st.id} className="map-marker" data-testid={`station-marker-${st.id}`} data-marker="" role="button" tabIndex={-1} aria-label={`Stasiun ${st.name}`} onClick={() => onSelectStation(st.id)}>
                    <title>{`Stasiun ${st.name}`}</title>
                    <circle cx={sx} cy={sy} r={isPlanHighlight ? 7 : 4} fill="#fff" stroke={isPlanHighlight ? brandRed : '#64748B'} strokeWidth={isPlanHighlight ? 3 : 1.6} />
                    {!isDesktop && (isPlanHighlight || LABELED_STATION_IDS.has(st.id)) && (
                      <text x={sx + 9} y={sy + 3} fontSize="10" fontWeight="700" fill={theme === 'dark' ? '#F4F6F9' : '#14171F'}>
                        {formatStationShortLabel(st)}
                      </text>
                    )}
                  </g>
                );
              })}
              {userLocation && (() => {
                const [ux, uy] = projectToSvg(userLocation.lng, userLocation.lat);
                return (
                  <g transform={`translate(${ux}, ${uy})`} data-testid="user-location-marker" role="img" aria-label="Lokasi Anda">
                    <circle r="13" fill="rgba(37, 99, 235, 0.25)" />
                    <circle r="6" fill="#2563EB" stroke="#fff" strokeWidth="2" />
                  </g>
                );
              })()}
              {visibleTrains.map((train) => {
                const [tx, ty] = projectToSvg(train.lng, train.lat);
                if (tx < 0 || tx > svgW || ty < 0 || ty > svgH) return null;
                const isSelected = train.trainNo === selectedTrainNo;
                const fill = isRouteFocusActive ? brandRed : train.colorHex;
                const showTag = hasTrainTag(train);
                const fromCode = train.currentOrLastStationId || '';
                const toCode = train.nextStationId || train.headsign;
                const nameOf = (id: string) => stations.find((s) => s.id === id)?.name || id;
                const trainName = `${formatTrainCode(train.trainNo)} · ${nameOf(fromCode)} → ${nameOf(toCode)}`;
                return (
                  <g
                    key={train.trainNo}
                    className="map-marker"
                    data-testid={`train-marker-${train.trainNo}`}
                    data-marker=""
                    role="button"
                    tabIndex={-1}
                    aria-label={trainName}
                    transform={`translate(${tx}, ${ty})`}
                    onClick={() => onSelectTrain(train.trainNo)}
                  >
                    <title>{trainName}</title>
                    <circle r={isSelected ? 11 : 9} fill={fill} stroke={train.isCrowdsourced ? '#22C55E' : '#fff'} strokeWidth="2" />
                    <polygon points="0,-6.5 4.8,4.8 0,2.2 -4.8,4.8" fill="#fff" transform={`rotate(${train.bearing})`} />
                    {!isDesktop && showTag && (
                      <text
                        x="13"
                        y="3.5"
                        fontSize="9.5"
                        fontWeight="800"
                        fill={theme === 'dark' ? '#F4F6F9' : '#14171F'}
                      >
                        {formatTrainCode(train.trainNo)} · {fromCode}→{toCode}
                      </text>
                    )}
                  </g>
                );
              })}
              {isDesktop && desktopLabels().map((label) => (
                <text
                  key={label.key}
                  aria-hidden="true"
                  className="map-label-link"
                  x={label.textX}
                  y={label.y + label.fontSize * 0.35}
                  textAnchor={label.anchor}
                  fontSize={label.fontSize}
                  fontWeight="700"
                  fill={theme === 'dark' ? '#F4F6F9' : '#14171F'}
                  stroke={theme === 'dark' ? '#13171F' : '#F8FAFC'}
                  strokeWidth="3"
                  strokeLinejoin="round"
                  paintOrder="stroke"
                  onClick={() => (label.trainNo ? onSelectTrain(label.trainNo) : onSelectStation(label.key))}
                >
                  {label.text}
                </text>
              ))}
            </svg>
          </div>
        )}

        {/* Bottom Floating ETA Pill + Nearest / Telemetry Card */}
        <div className="map-controls-bottom">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {selectedTrain && (
              <div className="map-eta-pill">
                <span>
                  {selectedTrain.nextStationEtaMin !== null
                    ? `ETA: ${selectedTrain.nextStationEtaMin} mnt`
                    : selectedTrain.status === 'BERHENTI'
                      ? 'Sedang berhenti'
                      : 'Dalam perjalanan'}
                  {selectedTrain.nextStationName ? ` · ${selectedTrain.nextStationName}` : ''}
                </span>
                <span className="map-speed-chip">
                  <Gauge size={11} aria-hidden="true" />
                  {selectedTrain.speedKmh} km/jam
                </span>
              </div>
            )}

            {nearestInfo && (
              <div className="map-floating-card" data-testid="nearest-station-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 12, color: 'var(--ink-secondary)', fontWeight: 600 }}>
                      {nearestInfo.usedFallbackGps ? 'Terdekat (Pusat Jakarta)' : 'Stasiun Terdekat dari Anda'}
                    </div>
                    <div style={{ fontSize: 13.5, fontWeight: 800 }}>
                      Stasiun {nearestInfo.station.name}{' '}
                      <span className="tabular-nums" style={{ fontWeight: 600, fontSize: 12 }}>
                        ({(nearestInfo.distanceMeters / 1000).toFixed(1)} km)
                      </span>
                    </div>
                  </div>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => onSelectStation(nearestInfo.station.id)}>
                    Akses
                  </button>
                </div>
              </div>
            )}

            {activeFocusPin && (
              <div className="map-floating-card" style={{ padding: '7px 11px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Crosshair size={14} color={brandRed} aria-hidden="true" />
                  <span style={{ fontSize: 12, fontWeight: 600 }}>{activeFocusPin.label}</span>
                  <button type="button" className="btn btn-ghost btn-icon" style={{ width: 22, height: 22 }} onClick={() => setActiveFocusPin(null)} aria-label="Hapus penanda fokus">
                    <X size={13} />
                  </button>
                </div>
              </div>
            )}
          </div>

          {selectedTrainNo && (
            <div className="map-floating-card" data-testid="train-telemetry-card" style={{ minWidth: 280 }}>
              {selectedTrain ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <div>
                      <div className="chip-row">
                        <span className="line-pill" style={{ backgroundColor: underWhiteText(selectedTrain.colorHex || brandRed) }}>
                          <TrainFront size={11} aria-hidden="true" />
                          <span>{selectedTrain.lineName}</span>
                        </span>
                        <span
                          className={`badge ${selectedTrain.isCrowdsourced ? 'badge-safe' : selectedTrain.delayMinutes > 0 ? 'badge-warn' : 'badge-neutral'}`}
                          data-testid="telemetry-source-badge"
                        >
                          {selectedTrain.isCrowdsourced
                            ? `Laporan GPS (${selectedTrain.livePassengerCount ?? 1})`
                            : selectedTrain.delayMinutes > 0
                              ? `+${selectedTrain.delayMinutes} mnt · Jadwal`
                              : `Estimasi Jadwal (${selectedTrain.currentOrLastStationId} → ${selectedTrain.nextStationId || selectedTrain.headsign})`}
                        </span>
                      </div>
                      <div style={{ marginTop: 5, fontSize: 14, fontWeight: 800 }}>
                        {formatTrainCode(selectedTrain.trainNo)} → {selectedTrain.headsign}
                      </div>
                    </div>
                    <button
                      type="button"
                      id="btn-close-telemetry"
                      data-testid="close-telemetry-btn"
                      className="btn btn-ghost btn-icon"
                      style={{ width: 26, height: 26 }}
                      onClick={() => {
                        setFollowTrain(false);
                        onSelectTrain(null);
                      }}
                      aria-label="Tutup kartu kereta"
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div className="train-progress-wrap">
                    <div className="train-progress-labels">
                      <span><strong>{selectedTrain.currentOrLastStationName}</strong>{selectedTrain.lastStopTime ? ` · ${selectedTrain.lastStopTime}` : ''}</span>
                      {selectedTrain.nextStationName && (
                        <span><strong>{selectedTrain.nextStationName}</strong>{selectedTrain.nextStopTime ? ` · ${selectedTrain.nextStopTime}` : ''}</span>
                      )}
                    </div>
                    <div className="train-progress-track">
                      <div className="train-progress-fill" style={{ width: `${progressPct}%` }} />
                      <div className="train-progress-dot" style={{ left: `${progressPct}%`, backgroundColor: selectedTrain.isCrowdsourced ? '#22C55E' : (selectedTrain.colorHex || brandRed) }} />
                    </div>
                  </div>

                  <div className="chip-row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      id="btn-follow-train"
                      data-testid="follow-train-btn"
                      className={`btn btn-sm ${followTrain ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setFollowTrain((v) => !v)}
                    >
                      {followTrain ? <Radio size={12} aria-hidden="true" /> : <Navigation size={12} aria-hidden="true" />}
                      <span>{followTrain ? 'Mengikuti' : 'Ikuti'}</span>
                    </button>
                    <button
                      type="button"
                      id="btn-checkin-train"
                      data-testid="checkin-train-btn"
                      className="btn btn-secondary btn-sm"
                      disabled={checkingIn}
                      onClick={handleCheckinTrain}
                    >
                      <Share2 size={12} aria-hidden="true" />
                      <span>{checkingIn ? 'Mengirim...' : 'Saya di Kereta Ini'}</span>
                    </button>
                  </div>

                  {checkinMsg && (
                    <div className={`badge ${checkinMsg.type === 'ok' ? 'badge-safe' : 'badge-warn'}`} style={{ whiteSpace: 'normal' }} data-testid="checkin-status-msg">
                      {checkinMsg.text}
                    </div>
                  )}

                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span>
                      {selectedTrain.isCrowdsourced
                        ? `Update ${selectedTrain.lastCheckinAgoMin ?? 0} mnt lalu`
                        : 'Simulasi bergerak antar stasiun berdasarkan jadwal (KAI belum membuka GPS publik)'}
                    </span>
                    <a href="https://www.kai.id/" target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--ink-secondary)', fontWeight: 600 }}>
                      Access by KAI <ExternalLink size={10} aria-hidden="true" />
                    </a>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                    {formatTrainCode(selectedTrainNo)} sedang tidak beroperasi di jalur saat ini (di luar jam perjalanannya).
                  </span>
                  <button type="button" className="btn btn-ghost btn-icon" style={{ width: 24, height: 24 }} onClick={() => onSelectTrain(null)} aria-label="Tutup kartu kereta"><X size={14} /></button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Horizontal Linear Stop Progress Strip (from image.png & image_2.png) */}
      {stepperData && (
        <div className="stop-progress-strip" data-testid="stop-progress-strip">
          <div className="stop-stepper">
            <div className="stop-stepper-track" aria-hidden="true">
              <div className="stop-stepper-fill" style={{ width: `${stepperData.pct}%` }} />
            </div>
            {stepperData.stops.map((stop) => (
              <div key={stop.id} className="stop-stepper-node">
                <div className={`stop-stepper-dot${stop.passed ? ' passed' : stop.current ? ' current' : ''}`}>
                  {stop.passed ? <Check size={11} strokeWidth={3} aria-hidden="true" /> : null}
                </div>
                <span className="stop-stepper-name" title={stop.name}>{stop.name}</span>
                <span className={`stop-stepper-time${stop.current ? ' is-live' : ''}`}>{stop.time}</span>
              </div>
            ))}
          </div>

          <div className="stop-telemetry-foot">
            <span>{stepperData.summary}</span>
            {selectedTrain && (
              <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '2px 8px' }} onClick={handleCheckinTrain} disabled={checkingIn}>
                <Share2 size={12} aria-hidden="true" />
                {checkingIn ? 'Mengirim...' : 'Check-in GPS'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default LiveMapView;
