import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  Crosshair,
  ExternalLink,
  Eye,
  EyeOff,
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
  RailLeg,
  RailLine,
  Station,
} from '@shared/types';
import {
  fetchActiveTrains,
  fetchNearbyStations,
  fetchRailGeometry,
  postTrainCheckin,
  type RailGeometryCollection,
} from '../lib/api';
import { getClientId } from '../lib/storage';

export interface LiveMapViewProps {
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
}

const DEFAULT_CENTER: [number, number] = [106.827, -6.208];
const DEFAULT_ZOOM = 10.6;
const FALLBACK_JAKARTA_PUSAT = { lat: -6.1862, lng: 106.8341 };

const LABELED_STATION_IDS = new Set([
  'MER',
  'KRC',
  'CLG',
  'SRG',
  'RK',
  'KBY',
  'THB',
  'MRI',
  'SUD',
  'BOO',
  'BKS',
  'CKR',
  'PWK',
  'TNG',
  'JAKK',
  'KWG',
]);

const KA_LOKAL_LINES = new Set(['MERAK', 'WALAHAR', 'JATILUHUR']);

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

function haversineMetersClient(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

function getLegCorridorStations(leg: RailLeg, stations: Station[]): Station[] {
  const stationMap = new Map(stations.map((s) => [s.id, s]));
  const fromSt = stationMap.get(leg.fromStationId);
  const toSt = stationMap.get(leg.toStationId);
  if (!fromSt || !toSt) return [];

  const fromKm = fromSt.lineKm?.[leg.lineId];
  const toKm = toSt.lineKm?.[leg.lineId];
  if (typeof fromKm === 'number' && typeof toKm === 'number') {
    const minKm = Math.min(fromKm, toKm);
    const maxKm = Math.max(fromKm, toKm);
    const ascending = fromKm <= toKm;
    const namboBranch = new Set(['CBN', 'NMO']);
    const involvesNambo =
      namboBranch.has(leg.fromStationId) || namboBranch.has(leg.toStationId);
    const senenBranch = new Set(['PSE', 'GST', 'KMT', 'POK', 'MAT', 'KMO', 'RJW']);
    const involvesSenen =
      senenBranch.has(leg.fromStationId) || senenBranch.has(leg.toStationId);
    const manggaraiBranch = new Set(['MRI', 'SUD', 'BNI', 'KAT', 'THB', 'DU', 'AK']);
    const involvesManggarai =
      manggaraiBranch.has(leg.fromStationId) ||
      manggaraiBranch.has(leg.toStationId);

    const corridor = stations
      .filter((s) => {
        if (leg.lineId === 'BOGOR' && !involvesNambo && namboBranch.has(s.id)) {
          return false;
        }
        if (
          leg.lineId === 'CIKARANG' &&
          involvesManggarai &&
          !involvesSenen &&
          senenBranch.has(s.id)
        ) {
          return false;
        }
        if (
          leg.lineId === 'CIKARANG' &&
          involvesSenen &&
          !involvesManggarai &&
          manggaraiBranch.has(s.id)
        ) {
          return false;
        }
        const km = s.lineKm?.[leg.lineId];
        return typeof km === 'number' && km >= minKm && km <= maxKm;
      })
      .sort((a, b) => {
        const ka = a.lineKm?.[leg.lineId] ?? 0;
        const kb = b.lineKm?.[leg.lineId] ?? 0;
        return ascending ? ka - kb : kb - ka;
      });
    if (corridor.length >= 2) {
      return corridor;
    }
  }

  return [fromSt, toSt];
}

function formatStationShortLabel(st: Station): string {
  if (st.officialCode && st.officialCode !== st.id) {
    return `${st.name} (${st.officialCode})`;
  }
  return st.name;
}

export const LiveMapView: React.FC<LiveMapViewProps> = ({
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
}) => {
  const [activeLineFilter, setActiveLineFilter] = useState<string>(
    focusLineFilter || 'ALL'
  );
  const [focusOnlyPlanned, setFocusOnlyPlanned] = useState<boolean>(true);
  const [railGeometry, setRailGeometry] = useState<RailGeometryCollection | null>(
    null
  );
  const [trains, setTrains] = useState<ActiveTrainPosition[]>([]);
  const [followTrain, setFollowTrain] = useState<boolean>(false);
  const [useFallbackMap, setUseFallbackMap] = useState<boolean>(false);
  const [mapReady, setMapReady] = useState<boolean>(false);

  const [userLocation, setUserLocation] = useState<{
    lat: number;
    lng: number;
    accuracy?: number;
  } | null>(null);
  const [locatingUser, setLocatingUser] = useState<boolean>(false);
  const [gpsStatusMsg, setGpsStatusMsg] = useState<string | null>(null);

  const [nearestInfo, setNearestInfo] = useState<{
    station: Station;
    distanceMeters: number;
    usedFallbackGps: boolean;
  } | null>(null);
  const [findingNearest, setFindingNearest] = useState<boolean>(false);
  const [activeFocusPin, setActiveFocusPin] = useState<{
    lat: number;
    lng: number;
    label: string;
  } | null>(null);
  const [svgScope, setSvgScope] = useState<'jabodetabek' | 'all'>('jabodetabek');

  const [checkingIn, setCheckingIn] = useState<boolean>(false);
  const [checkinMsg, setCheckinMsg] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stationMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const trainMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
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

  // Clear check-in feedback when switching trains
  useEffect(() => {
    setCheckinMsg(null);
  }, [selectedTrainNo]);

  // Whenever a new plan arrives, default to focusing ONLY on the planned route
  const activePlanKey = activePlan
    ? `${activePlan.selectedOriginStation.id}-${activePlan.selectedDestStation.id}-${activePlan.query.targetTime}`
    : null;
  useEffect(() => {
    if (activePlanKey) {
      setFocusOnlyPlanned(true);
    }
  }, [activePlanKey]);

  // Sync external focusLineFilter when changed (e.g., from ScheduleTab "Lacak di Peta")
  useEffect(() => {
    if (focusLineFilter) {
      setActiveLineFilter(focusLineFilter);
      setFocusOnlyPlanned(false);
    }
  }, [focusLineFilter]);

  // Silently request user GPS location on mount if available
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
      () => {
        // Silent — user can press "Lokasi Saya" explicitly anytime
      },
      { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
    );
  }, []);

  // Load rail GeoJSON once
  useEffect(() => {
    let cancelled = false;
    fetchRailGeometry()
      .then((geo) => {
        if (!cancelled) setRailGeometry(geo);
      })
      .catch(() => {
        // Fails softly if offline
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Extract active variant for route overlay & focus filtering
  const activeVariant = useMemo(() => {
    if (!activePlan) return null;
    return (
      activePlan.variants[activePlan.recommendedMode] ||
      Object.values(activePlan.variants).find(Boolean) ||
      null
    );
  }, [activePlan]);

  const isRouteFocusActive = Boolean(focusOnlyPlanned && activePlan && activeVariant);

  // Compute planned route segments, station IDs, highlight station IDs, and line IDs
  const plannedOverlay = useMemo(() => {
    if (!activePlan || !activeVariant) return null;

    const originPt: [number, number] = [
      activePlan.query.origin.lng,
      activePlan.query.origin.lat,
    ];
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
      activePlan.lastMileOptions.find((o) => o.recommended) ||
      activePlan.lastMileOptions[0];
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

    const railSegments = activeVariant.legs.map((leg) => {
      lineIds.add(leg.lineId);
      highlightStationIds.add(leg.fromStationId);
      highlightStationIds.add(leg.toStationId);
      const corridor = getLegCorridorStations(leg, stations);
      for (const st of corridor) {
        stationIds.add(st.id);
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
      lineIds,
    };
  }, [activePlan, activeVariant, stations]);

  // Poll live trains every 5000ms
  const loadTrains = useCallback(async () => {
    try {
      const filterLines = isRouteFocusActive && plannedOverlay
        ? Array.from(plannedOverlay.lineIds)
        : activeLineFilter === 'ALL'
          ? undefined
          : [activeLineFilter];
      const res = await fetchActiveTrains(filterLines);
      setTrains(Array.isArray(res.trains) ? res.trains : []);
    } catch {
      // Keep previous positions softly on transient network blip
    }
  }, [activeLineFilter, isRouteFocusActive, plannedOverlay]);

  useEffect(() => {
    void loadTrains();
    const timer = window.setInterval(() => {
      void loadTrains();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadTrains]);

  // Filter trains strictly to planned lines AND corridor bbox when route focus mode is on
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
        return (
          t.lng >= minLng - pad &&
          t.lng <= maxLng + pad &&
          t.lat >= minLat - pad &&
          t.lat <= maxLat + pad
        );
      });
    }
    return trains;
  }, [trains, isRouteFocusActive, plannedOverlay, selectedTrainNo]);

  const selectedTrain = useMemo(
    () =>
      selectedTrainNo
        ? trains.find((t) => t.trainNo === selectedTrainNo) || null
        : null,
    [trains, selectedTrainNo]
  );

  // Filter stations strictly when route focus mode is on
  const visibleStations = useMemo(() => {
    if (isRouteFocusActive && plannedOverlay) {
      return stations.filter((s) => plannedOverlay.stationIds.has(s.id));
    }
    return stations;
  }, [stations, isRouteFocusActive, plannedOverlay]);

  // Initialize MapLibre instance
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

    try {
      map = new maplibregl.Map({
        container,
        style: 'https://tiles.openfreemap.org/styles/positron',
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        attributionControl: { compact: true },
      });

      map.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        'bottom-right'
      );

      mapRef.current = map;

      map.on('load', () => {
        loaded = true;
        setMapReady(true);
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
      trainMarkersRef.current.forEach((m) => m.remove());
      trainMarkersRef.current.clear();
      planMarkersRef.current.forEach((m) => m.remove());
      planMarkersRef.current = [];
      if (focusMarkerRef.current) {
        focusMarkerRef.current.remove();
        focusMarkerRef.current = null;
      }
      if (userMarkerRef.current) {
        userMarkerRef.current.remove();
        userMarkerRef.current = null;
      }
      if (map) {
        try {
          map.remove();
        } catch {
          // ignore
        }
      }
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Render / update rail geometry layer on MapLibre (HIDE unrelated lines in route focus mode!)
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
      const src = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
      src?.setData(railGeometry as unknown as GeoJSON.FeatureCollection);
    }

    if (!map.getLayer(layerId)) {
      map.addLayer({
        id: layerId,
        type: 'line',
        source: sourceId,
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': ['get', 'colorHex'],
          'line-width': [
            'case',
            ['==', ['get', 'operator'], 'KRL'],
            3.5,
            2.8,
          ],
          'line-opacity': 0.85,
        },
      });
    }

    if (map.getLayer(layerId)) {
      if (isRouteFocusActive) {
        // Hide ALL non-planned rail lines completely so map stays crystal clear
        map.setPaintProperty(layerId, 'line-opacity', 0);
      } else if (activeLineFilter === 'ALL') {
        map.setPaintProperty(layerId, 'line-opacity', 0.82);
        map.setPaintProperty(layerId, 'line-width', [
          'case',
          ['==', ['get', 'operator'], 'KRL'],
          3.4,
          2.8,
        ]);
      } else {
        map.setPaintProperty(layerId, 'line-opacity', [
          'case',
          ['==', ['get', 'lineId'], activeLineFilter],
          0.95,
          0.12,
        ]);
        map.setPaintProperty(layerId, 'line-width', [
          'case',
          ['==', ['get', 'lineId'], activeLineFilter],
          4.8,
          1.8,
        ]);
      }
    }
  }, [mapReady, railGeometry, activeLineFilter, isRouteFocusActive]);

  // Render / update planned route overlay on MapLibre
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const srcId = 'planned-route-source';
    const roadLayerId = 'planned-road-layer';
    const railLayerId = 'planned-rail-layer';

    planMarkersRef.current.forEach((m) => m.remove());
    planMarkersRef.current = [];

    if (!plannedOverlay) {
      const emptyCollection: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: [],
      };
      const existing = map.getSource(srcId) as maplibregl.GeoJSONSource | undefined;
      existing?.setData(emptyCollection);
      return;
    }

    const features: GeoJSON.Feature[] = [];
    if (plannedOverlay.firstMileCoords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { kind: 'road', colorHex: '#141923' },
        geometry: {
          type: 'LineString',
          coordinates: plannedOverlay.firstMileCoords,
        },
      });
    }
    if (plannedOverlay.lastMileCoords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { kind: 'road', colorHex: '#141923' },
        geometry: {
          type: 'LineString',
          coordinates: plannedOverlay.lastMileCoords,
        },
      });
    }
    for (const seg of plannedOverlay.railSegments) {
      if (seg.coordinates.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { kind: 'rail', colorHex: seg.colorHex },
          geometry: {
            type: 'LineString',
            coordinates: seg.coordinates,
          },
        });
      }
    }

    const geojson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features,
    };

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
          'line-color': '#141923',
          'line-width': 3,
          'line-dasharray': [2, 2],
          'line-opacity': 0.85,
        },
      });
    }

    if (!map.getLayer(railLayerId)) {
      map.addLayer({
        id: railLayerId,
        type: 'line',
        source: srcId,
        filter: ['==', ['get', 'kind'], 'rail'],
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': ['get', 'colorHex'],
          'line-width': 6,
          'line-opacity': 0.96,
        },
      });
    }

    const makeEndpointEl = (letter: string, bg: string, title: string) => {
      const el = document.createElement('div');
      el.title = title;
      el.style.width = '26px';
      el.style.height = '26px';
      el.style.borderRadius = '9999px';
      el.style.backgroundColor = bg;
      el.style.color = '#ffffff';
      el.style.border = '2.5px solid #ffffff';
      el.style.display = 'grid';
      el.style.placeItems = 'center';
      el.style.fontSize = '11px';
      el.style.fontWeight = '800';
      el.style.boxShadow = '0 3px 10px rgba(20,25,35,0.32)';
      el.textContent = letter;
      return el;
    };

    const originMarker = new maplibregl.Marker({
      element: makeEndpointEl('A', '#141923', `Asal: ${plannedOverlay.originLabel}`),
    })
      .setLngLat(plannedOverlay.originPt)
      .addTo(map);

    const destMarker = new maplibregl.Marker({
      element: makeEndpointEl('B', '#15803D', `Tujuan: ${plannedOverlay.destLabel}`),
    })
      .setLngLat(plannedOverlay.destPt)
      .addTo(map);

    planMarkersRef.current = [originMarker, destMarker];

    // Fit map bounds around planned route
    const bounds = new maplibregl.LngLatBounds();
    bounds.extend(plannedOverlay.originPt);
    bounds.extend(plannedOverlay.destPt);
    for (const seg of plannedOverlay.railSegments) {
      for (const c of seg.coordinates) bounds.extend(c);
    }
    if (!bounds.isEmpty()) {
      map.fitBounds(bounds, {
        padding: { top: 112, bottom: 72, left: 56, right: 56 },
        maxZoom: 13.5,
        duration: 650,
      });
    }
  }, [mapReady, plannedOverlay]);

  // Render station markers (with crisp labels on hubs, KA Lokal stations & planned stops)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    stationMarkersRef.current.forEach((m) => m.remove());
    stationMarkersRef.current.clear();

    for (const st of visibleStations) {
      const matchesFilter =
        isRouteFocusActive ||
        activeLineFilter === 'ALL' ||
        st.lines.includes(activeLineFilter);

      const isPlanEndpoint = Boolean(
        isRouteFocusActive && plannedOverlay?.highlightStationIds.has(st.id)
      );

      const showLabel =
        isPlanEndpoint ||
        (!isRouteFocusActive &&
          ((activeLineFilter !== 'ALL' &&
            KA_LOKAL_LINES.has(activeLineFilter) &&
            st.lines.includes(activeLineFilter)) ||
            (activeLineFilter === 'ALL' && LABELED_STATION_IDS.has(st.id)) ||
            (activeLineFilter !== 'ALL' &&
              st.lines.includes(activeLineFilter) &&
              (st.isTransferHub || LABELED_STATION_IDS.has(st.id)))));

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'station-marker-wrap';
      btn.setAttribute('data-testid', `station-marker-${st.id}`);
      btn.setAttribute('aria-label', `Stasiun ${st.name}`);
      btn.title = `Stasiun ${formatStationShortLabel(st)}`;
      btn.style.opacity = matchesFilter ? '1' : '0.18';

      const dot = document.createElement('span');
      const size = isPlanEndpoint ? 14 : st.isTransferHub ? 12 : 8;
      dot.style.display = 'block';
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      dot.style.borderRadius = '9999px';
      dot.style.backgroundColor = '#ffffff';
      dot.style.border = isPlanEndpoint
        ? '3.5px solid #141923'
        : st.isTransferHub
          ? '2.5px solid #141923'
          : '2px solid #525B6B';
      dot.style.boxShadow = '0 1px 4px rgba(20,25,35,0.22)';
      btn.appendChild(dot);

      if (showLabel) {
        const lbl = document.createElement('span');
        lbl.className = `station-map-label${isPlanEndpoint ? ' is-highlight' : ''}`;
        lbl.textContent = formatStationShortLabel(st);
        btn.appendChild(lbl);
      }

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectStationRef.current(st.id);
      });

      const marker = new maplibregl.Marker({
        element: btn,
        anchor: showLabel ? 'top' : 'center',
      })
        .setLngLat([st.lng, st.lat])
        .addTo(map);
      stationMarkersRef.current.set(st.id, marker);
    }
  }, [
    mapReady,
    visibleStations,
    activeLineFilter,
    isRouteFocusActive,
    plannedOverlay,
  ]);

  // Render live train markers on MapLibre
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const activeIds = new Set(visibleTrains.map((t) => t.trainNo));
    for (const [trainNo, marker] of trainMarkersRef.current.entries()) {
      if (!activeIds.has(trainNo)) {
        marker.remove();
        trainMarkersRef.current.delete(trainNo);
      }
    }

    for (const train of visibleTrains) {
      const isSelected = train.trainNo === selectedTrainNo;
      let existing = trainMarkersRef.current.get(train.trainNo);

      if (!existing) {
        const el = document.createElement('button');
        el.type = 'button';
        el.setAttribute('data-testid', `train-marker-${train.trainNo}`);
        el.setAttribute(
          'aria-label',
          `Kereta ${train.trainNo} arah ${train.headsign}`
        );
        el.title = `KA ${train.trainNo} → ${train.headsign}`;
        el.style.width = '24px';
        el.style.height = '24px';
        el.style.padding = '0';
        el.style.borderRadius = '9999px';
        el.style.border = train.isCrowdsourced
          ? '2.5px solid #22C55E'
          : '2px solid #ffffff';
        el.style.backgroundColor = train.colorHex;
        el.style.color = '#ffffff';
        el.style.display = 'grid';
        el.style.placeItems = 'center';
        el.style.cursor = 'pointer';
        el.style.boxShadow = '0 2px 8px rgba(20,25,35,0.28)';
        el.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="transform: rotate(${train.bearing}deg)"><path d="M12 2L19 21L12 17L5 21L12 2Z"/></svg>`;

        el.addEventListener('click', (e) => {
          e.stopPropagation();
          onSelectTrainRef.current(train.trainNo);
        });

        existing = new maplibregl.Marker({ element: el })
          .setLngLat([train.lng, train.lat])
          .addTo(map);
        trainMarkersRef.current.set(train.trainNo, existing);
      } else {
        existing.setLngLat([train.lng, train.lat]);
        const el = existing.getElement();
        el.style.backgroundColor = train.colorHex;
        el.style.border = train.isCrowdsourced
          ? '2.5px solid #22C55E'
          : '2px solid #ffffff';
        el.style.transform = isSelected ? 'scale(1.22)' : '';
        el.style.boxShadow = isSelected
          ? '0 0 0 3px #141923, 0 3px 10px rgba(20,25,35,0.38)'
          : '0 2px 8px rgba(20,25,35,0.28)';
        const svg = el.querySelector('svg');
        if (svg) {
          svg.style.transform = `rotate(${train.bearing}deg)`;
        }
      }
    }
  }, [mapReady, visibleTrains, selectedTrainNo]);

  // Render User Current Location (Blue GPS Dot + Soft Halo) on MapLibre
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !userLocation) return;

    if (!userMarkerRef.current) {
      const wrap = document.createElement('div');
      wrap.className = 'user-gps-marker';
      wrap.setAttribute('data-testid', 'user-location-marker');
      wrap.setAttribute('aria-label', 'Lokasi Anda saat ini');
      wrap.title = 'Lokasi Anda';
      wrap.innerHTML = `<div class="user-gps-halo"></div><div class="user-gps-dot"></div>`;
      userMarkerRef.current = new maplibregl.Marker({ element: wrap })
        .setLngLat([userLocation.lng, userLocation.lat])
        .addTo(map);
    } else {
      userMarkerRef.current.setLngLat([userLocation.lng, userLocation.lat]);
    }
  }, [mapReady, userLocation]);

  // Follow selected train smoothly when toggle is on
  useEffect(() => {
    if (!followTrain || !selectedTrain || !mapRef.current || useFallbackMap) {
      return;
    }
    mapRef.current.easeTo({
      center: [selectedTrain.lng, selectedTrain.lat],
      zoom: Math.max(mapRef.current.getZoom(), 12.5),
      duration: 700,
    });
  }, [followTrain, selectedTrain, useFallbackMap]);

  // Handle external focusCoords (e.g. from StationAccessSheet "Fokus di Peta")
  useEffect(() => {
    if (!focusCoords) return;
    setActiveFocusPin(focusCoords);

    if (mapRef.current && mapReady && !useFallbackMap) {
      if (focusMarkerRef.current) {
        focusMarkerRef.current.remove();
      }
      const el = document.createElement('div');
      el.title = focusCoords.label;
      el.style.width = '18px';
      el.style.height = '18px';
      el.style.borderRadius = '9999px';
      el.style.backgroundColor = '#D11A34';
      el.style.border = '3px solid #ffffff';
      el.style.boxShadow = '0 2px 8px rgba(20,25,35,0.35)';

      focusMarkerRef.current = new maplibregl.Marker({ element: el })
        .setLngLat([focusCoords.lng, focusCoords.lat])
        .addTo(mapRef.current);

      mapRef.current.easeTo({
        center: [focusCoords.lng, focusCoords.lat],
        zoom: 15.5,
        duration: 650,
      });
    }

    onConsumeFocusCoords?.();
  }, [focusCoords, mapReady, useFallbackMap, onConsumeFocusCoords]);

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
        for (const s of lineStations) {
          bounds.extend([s.lng, s.lat]);
        }
        map.fitBounds(bounds, {
          padding: { top: 96, bottom: 72, left: 64, right: 64 },
          maxZoom: 12.2,
          duration: 650,
        });
        return true;
      }
      return false;
    },
    [mapReady, useFallbackMap, stations]
  );

  // Flush any queued line corridor zoom once MapLibre finishes loading
  useEffect(() => {
    if (!mapReady || useFallbackMap || stations.length === 0) return;
    if (!pendingLineFitRef.current) return;
    const target = pendingLineFitRef.current;
    if (applyLineFit(target)) {
      pendingLineFitRef.current = null;
    }
  }, [mapReady, useFallbackMap, stations, applyLineFit]);

  // Fit bounds when user clicks a line filter chip (e.g. MERAK shows Krenceng -> Cilegon -> Serang -> Merak!)
  const handleSelectLineFilter = (lineId: string) => {
    setActiveLineFilter(lineId);
    if (lineId !== 'ALL') {
      setFocusOnlyPlanned(false);
    }
    if (KA_LOKAL_LINES.has(lineId)) {
      setSvgScope('all');
    } else if (lineId !== 'ALL') {
      setSvgScope('jabodetabek');
    }

    if (!applyLineFit(lineId)) {
      pendingLineFitRef.current = lineId;
    } else {
      pendingLineFitRef.current = null;
    }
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
        const loc = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        };
        setUserLocation(loc);
        if (mapRef.current && mapReady && !useFallbackMap) {
          mapRef.current.easeTo({
            center: [loc.lng, loc.lat],
            zoom: Math.max(mapRef.current.getZoom(), 13.5),
            duration: 650,
          });
        }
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

    const resolveNearest = async (
      lat: number,
      lng: number,
      usedFallbackGps: boolean
    ) => {
      if (!usedFallbackGps) {
        setUserLocation({ lat, lng });
      }
      let best: Station | null = null;
      let dist = 0;

      try {
        const res = await fetchNearbyStations(lat, lng, 1);
        if (res.stations && res.stations.length > 0) {
          best = res.stations[0];
          dist =
            best.distanceMeters ??
            haversineMetersClient(lat, lng, best.lat, best.lng);
        }
      } catch {
        // Offline client-side Haversine fallback
      }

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
        if (mapRef.current && mapReady && !useFallbackMap) {
          mapRef.current.easeTo({
            center: [best.lng, best.lat],
            zoom: 13.5,
            duration: 650,
          });
        }
      }
      setFindingNearest(false);
    };

    if (!navigator.geolocation) {
      await resolveNearest(
        FALLBACK_JAKARTA_PUSAT.lat,
        FALLBACK_JAKARTA_PUSAT.lng,
        true
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void resolveNearest(pos.coords.latitude, pos.coords.longitude, false);
      },
      () => {
        void resolveNearest(
          FALLBACK_JAKARTA_PUSAT.lat,
          FALLBACK_JAKARTA_PUSAT.lng,
          true
        );
      },
      { enableHighAccuracy: true, timeout: 5000 }
    );
  };

  const handleCheckinTrain = () => {
    if (!selectedTrain) return;
    setCheckinMsg(null);

    const submitCoords = async (lat: number, lng: number) => {
      try {
        await postTrainCheckin({
          trainNo: selectedTrain.trainNo,
          clientId: getClientId(),
          lat,
          lng,
        });
        setUserLocation({ lat, lng });
        setCheckinMsg({
          type: 'ok',
          text: 'GPS terkirim! Posisi kereta diperbarui selama 10 menit.',
        });
        await loadTrains();
      } catch (err) {
        setCheckinMsg({
          type: 'err',
          text:
            err instanceof Error
              ? err.message
              : 'Gagal mengirim check-in posisi kereta.',
        });
      } finally {
        setCheckingIn(false);
      }
    };

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setCheckinMsg({
        type: 'err',
        text: 'Peramban tidak mendukung GPS untuk berbagi posisi.',
      });
      return;
    }

    setCheckingIn(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void submitCoords(pos.coords.latitude, pos.coords.longitude);
      },
      () => {
        setCheckingIn(false);
        setCheckinMsg({
          type: 'err',
          text: 'Aktifkan izin lokasi untuk membagikan posisi kereta ini.',
        });
      },
      { enableHighAccuracy: true, timeout: 7000 }
    );
  };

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
      return {
        minLng: minLng - padLng,
        maxLng: maxLng + padLng,
        minLat: minLat - padLat,
        maxLat: maxLat + padLat,
      };
    }
    if (svgScope === 'all' || KA_LOKAL_LINES.has(activeLineFilter)) {
      return { minLng: 105.95, maxLng: 107.48, maxLat: -5.88, minLat: -6.68 };
    }
    return { minLng: 106.48, maxLng: 107.2, maxLat: -6.08, minLat: -6.63 };
  }, [svgScope, activeLineFilter, isRouteFocusActive, plannedOverlay]);

  const projectToSvg = useCallback(
    (lng: number, lat: number): [number, number] => {
      const w = 800;
      const h = 520;
      const pad = 34;
      const x =
        pad +
        ((lng - svgBounds.minLng) / (svgBounds.maxLng - svgBounds.minLng)) *
          (w - pad * 2);
      const y =
        pad +
        ((svgBounds.maxLat - lat) / (svgBounds.maxLat - svgBounds.minLat)) *
          (h - pad * 2);
      return [x, y];
    },
    [svgBounds]
  );

  const progressPct =
    typeof selectedTrain?.segmentProgress === 'number'
      ? Math.max(4, Math.min(96, Math.round(selectedTrain.segmentProgress * 100)))
      : selectedTrain?.status === 'BERHENTI'
        ? 0
        : 50;

  return (
    <div
      className="map-shell"
      data-testid="live-map-container"
      style={{
        height: isPanelMode ? '100%' : 'calc(100dvh - var(--topbar-height))',
      }}
    >
      {!isPanelMode && (
        <h1 className="sr-only">Peta Live KRL &amp; KA Lokal</h1>
      )}

      {/* Single-Row Non-Clipping Floating Controls */}
      <div className="map-controls-top">
        <div className="map-top-bar">
          <div
            className="map-filter-strip"
            role="group"
            aria-label="Filter lintas kereta"
          >
            <button
              type="button"
              id="map-line-filter-ALL"
              data-testid="map-line-filter-ALL"
              className={`chip ${
                !isRouteFocusActive && activeLineFilter === 'ALL' ? 'active' : ''
              }`}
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
                  style={
                    active
                      ? { backgroundColor: line.colorHex, borderColor: line.colorHex }
                      : undefined
                  }
                  onClick={() => handleSelectLineFilter(line.id)}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '9999px',
                      backgroundColor: active ? '#ffffff' : line.colorHex,
                      flexShrink: 0,
                    }}
                    aria-hidden="true"
                  />
                  <span>{line.shortName}</span>
                </button>
              );
            })}
          </div>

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
              <Crosshair size={16} aria-hidden="true" />
              <span className="map-action-label">
                {locatingUser ? 'GPS...' : 'Lokasi Saya'}
              </span>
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
              <LocateFixed size={16} aria-hidden="true" />
              <span className="map-action-label">
                {findingNearest ? 'Mencari...' : 'Terdekat'}
              </span>
            </button>
          </div>
        </div>

        {/* Route Focus Toggle Pill (only shown when a journey plan is active) */}
        {activePlan && plannedOverlay && (
          <div className="map-focus-toggle-row">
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
          </div>
        )}

        {gpsStatusMsg && (
          <div className="map-focus-toggle-row">
            <span className="badge badge-warn" role="status">
              {gpsStatusMsg}
            </span>
          </div>
        )}
      </div>

      {/* Loading Overlay while MapLibre tiles initialize */}
      {!useFallbackMap && !mapReady && (
        <div className="map-loading-overlay" data-testid="map-loading-overlay">
          <span className="spinner" aria-hidden="true" />
          <span>Memuat peta jaringan rel...</span>
        </div>
      )}

      {/* Main Map Surface OR Resilient SVG Fallback */}
      {!useFallbackMap ? (
        <div
          ref={mapContainerRef}
          className="map-canvas"
          aria-label="Peta interaktif jaringan KRL Jabodetabek dan KA Lokal"
        />
      ) : (
        <div className="map-fallback">
          <div
            style={{
              width: '100%',
              maxWidth: 820,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 8,
              marginTop: activePlan ? 86 : 52,
              flexWrap: 'wrap',
            }}
          >
            <span className="badge badge-neutral">
              Peta Skematik Jaringan Rel
            </span>
            {!isRouteFocusActive && (
              <div className="chip-row">
                <button
                  type="button"
                  className={`chip ${svgScope === 'jabodetabek' ? 'active' : ''}`}
                  onClick={() => setSvgScope('jabodetabek')}
                >
                  Jabodetabek
                </button>
                <button
                  type="button"
                  className={`chip ${svgScope === 'all' ? 'active' : ''}`}
                  onClick={() => setSvgScope('all')}
                >
                  Merak – Purwakarta
                </button>
              </div>
            )}
          </div>

          <svg
            viewBox="0 0 800 520"
            className="map-fallback-svg"
            role="img"
            aria-label="Peta skematik stasiun dan posisi kereta KRL & KA Lokal"
          >
            <rect x="0" y="0" width="800" height="520" fill="#F8FAFC" />

            {/* Subtle grid */}
            <g stroke="#E5E8EE" strokeWidth="1">
              {[130, 260, 390].map((y) => (
                <line key={`hy-${y}`} x1="0" y1={y} x2="800" y2={y} />
              ))}
              {[200, 400, 600].map((x) => (
                <line key={`vx-${x}`} x1={x} y1="0" x2={x} y2="520" />
              ))}
            </g>

            {/* Rail Geometry Corridors (Hidden in route focus mode!) */}
            {!isRouteFocusActive &&
              railGeometry?.features.map((feat, i) => {
                const pts = feat.geometry.coordinates
                  .map(([lng, lat]) => projectToSvg(lng, lat).join(','))
                  .join(' ');
                const dim =
                  activeLineFilter !== 'ALL' &&
                  feat.properties.lineId !== activeLineFilter;
                return (
                  <polyline
                    key={`${feat.properties.lineId}-${feat.properties.segment || i}`}
                    points={pts}
                    fill="none"
                    stroke={feat.properties.colorHex}
                    strokeWidth={dim ? 1.8 : feat.properties.operator === 'KRL' ? 4 : 3.2}
                    strokeOpacity={dim ? 0.14 : 0.85}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                );
              })}

            {/* Planned Route Overlay */}
            {plannedOverlay && (
              <g data-testid="svg-planned-route">
                {plannedOverlay.firstMileCoords.length >= 2 && (
                  <polyline
                    points={plannedOverlay.firstMileCoords
                      .map(([lng, lat]) => projectToSvg(lng, lat).join(','))
                      .join(' ')}
                    fill="none"
                    stroke="#141923"
                    strokeWidth="2.5"
                    strokeDasharray="5 4"
                  />
                )}
                {plannedOverlay.lastMileCoords.length >= 2 && (
                  <polyline
                    points={plannedOverlay.lastMileCoords
                      .map(([lng, lat]) => projectToSvg(lng, lat).join(','))
                      .join(' ')}
                    fill="none"
                    stroke="#141923"
                    strokeWidth="2.5"
                    strokeDasharray="5 4"
                  />
                )}
                {plannedOverlay.railSegments.map((seg, idx) => (
                  <polyline
                    key={`plan-rail-${idx}`}
                    points={seg.coordinates
                      .map(([lng, lat]) => projectToSvg(lng, lat).join(','))
                      .join(' ')}
                    fill="none"
                    stroke={seg.colorHex}
                    strokeWidth="6.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
                {(() => {
                  const [ox, oy] = projectToSvg(...plannedOverlay.originPt);
                  const [dx, dy] = projectToSvg(...plannedOverlay.destPt);
                  return (
                    <>
                      <circle cx={ox} cy={oy} r={9} fill="#141923" stroke="#fff" strokeWidth={2.2} />
                      <text x={ox} y={oy + 3.5} textAnchor="middle" fill="#fff" fontSize="9.5" fontWeight="700">
                        A
                      </text>
                      <circle cx={dx} cy={dy} r={9} fill="#15803D" stroke="#fff" strokeWidth={2.2} />
                      <text x={dx} y={dy + 3.5} textAnchor="middle" fill="#fff" fontSize="9.5" fontWeight="700">
                        B
                      </text>
                    </>
                  );
                })()}
              </g>
            )}

            {/* Stations */}
            {visibleStations.map((st) => {
              const [sx, sy] = projectToSvg(st.lng, st.lat);
              if (sx < 0 || sx > 800 || sy < 0 || sy > 520) return null;
              const matches =
                isRouteFocusActive ||
                activeLineFilter === 'ALL' ||
                st.lines.includes(activeLineFilter);
              const isPlanHighlight = Boolean(
                isRouteFocusActive && plannedOverlay?.highlightStationIds.has(st.id)
              );
              const showLabel =
                isPlanHighlight ||
                LABELED_STATION_IDS.has(st.id) ||
                st.isTransferHub ||
                (activeLineFilter !== 'ALL' &&
                  KA_LOKAL_LINES.has(activeLineFilter) &&
                  st.lines.includes(activeLineFilter));
              return (
                <g
                  key={st.id}
                  data-testid={`station-marker-${st.id}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Stasiun ${st.name}`}
                  style={{ cursor: 'pointer', opacity: matches ? 1 : 0.2 }}
                  onClick={() => onSelectStation(st.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectStation(st.id);
                    }
                  }}
                >
                  <title>Stasiun {formatStationShortLabel(st)}</title>
                  <circle
                    cx={sx}
                    cy={sy}
                    r={isPlanHighlight ? 7 : st.isTransferHub ? 6 : 3.8}
                    fill="#ffffff"
                    stroke={isPlanHighlight || st.isTransferHub ? '#141923' : '#525B6B'}
                    strokeWidth={isPlanHighlight ? 3 : st.isTransferHub ? 2.4 : 1.6}
                  />
                  {showLabel && (
                    <text
                      x={sx + 9}
                      y={sy + 3}
                      fontSize={isPlanHighlight ? '11' : '9.5'}
                      fontWeight={isPlanHighlight ? '800' : '700'}
                      fill="#141923"
                      fontFamily="var(--font-sans)"
                    >
                      {formatStationShortLabel(st)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* User GPS Dot on SVG Fallback */}
            {userLocation && (() => {
              const [ux, uy] = projectToSvg(userLocation.lng, userLocation.lat);
              if (ux < -20 || ux > 820 || uy < -20 || uy > 540) return null;
              return (
                <g
                  transform={`translate(${ux}, ${uy})`}
                  data-testid="user-location-marker"
                >
                  <title>Lokasi Anda</title>
                  <circle r="13" fill="rgba(37, 99, 235, 0.22)" />
                  <circle r="6" fill="#2563EB" stroke="#ffffff" strokeWidth="2.2" />
                </g>
              );
            })()}

            {/* Active Focus Pin */}
            {activeFocusPin && (() => {
              const [fx, fy] = projectToSvg(activeFocusPin.lng, activeFocusPin.lat);
              return (
                <g transform={`translate(${fx}, ${fy})`}>
                  <circle r="11" fill="rgba(209, 26, 52, 0.2)" />
                  <circle r="5" fill="#D11A34" stroke="#fff" strokeWidth="2" />
                </g>
              );
            })()}

            {/* Active Trains */}
            {visibleTrains.map((train) => {
              const [tx, ty] = projectToSvg(train.lng, train.lat);
              if (tx < 0 || tx > 800 || ty < 0 || ty > 520) return null;
              const isSelected = train.trainNo === selectedTrainNo;
              return (
                <g
                  key={train.trainNo}
                  data-testid={`train-marker-${train.trainNo}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Kereta ${train.trainNo} arah ${train.headsign}`}
                  transform={`translate(${tx}, ${ty})`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectTrain(train.trainNo)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectTrain(train.trainNo);
                    }
                  }}
                >
                  <title>
                    KA {train.trainNo} → {train.headsign}
                  </title>
                  <circle
                    r={isSelected ? 10 : 7.5}
                    fill={train.colorHex}
                    stroke={
                      isSelected
                        ? '#141923'
                        : train.isCrowdsourced
                          ? '#22C55E'
                          : '#ffffff'
                    }
                    strokeWidth={isSelected || train.isCrowdsourced ? 2.6 : 1.8}
                  />
                  <path
                    d="M0 -4 L3.5 3.5 L0 1.5 L-3.5 3.5 Z"
                    fill="#ffffff"
                    transform={`rotate(${train.bearing})`}
                  />
                </g>
              );
            })}
          </svg>

          <p
            style={{
              marginTop: 6,
              fontSize: 11,
              color: 'var(--ink-muted)',
              textAlign: 'center',
            }}
          >
            © OpenStreetMap · Klik stasiun untuk pintu masuk &amp; konektor, atau
            klik titik kereta untuk telemetri &amp; check-in GPS.
          </p>
        </div>
      )}

      {/* Bottom Floating Cards */}
      <div className="map-controls-bottom">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {nearestInfo && (
            <div className="map-floating-card" data-testid="nearest-station-card">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)', fontWeight: 600 }}>
                    {nearestInfo.usedFallbackGps
                      ? 'Terdekat (Pusat Jakarta)'
                      : 'Stasiun Terdekat dari Anda'}
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 800 }}>
                    Stasiun {nearestInfo.station.name}{' '}
                    <span className="tabular-nums" style={{ fontWeight: 600, fontSize: 12.5 }}>
                      ({(nearestInfo.distanceMeters / 1000).toFixed(1)} km)
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onSelectStation(nearestInfo.station.id)}
                >
                  Akses
                </button>
              </div>
            </div>
          )}

          {activeFocusPin && (
            <div className="map-floating-card" style={{ padding: '8px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Crosshair size={14} color="#D11A34" aria-hidden="true" />
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {activeFocusPin.label}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  style={{ width: 24, height: 24, padding: 2 }}
                  onClick={() => setActiveFocusPin(null)}
                  aria-label="Hapus penanda fokus"
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Upgraded Selected Train Telemetry Card */}
        {selectedTrainNo && (
          <div
            className="map-floating-card"
            data-testid="train-telemetry-card"
            style={{ minWidth: 286 }}
          >
            {selectedTrain ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div>
                    <div className="chip-row">
                      <span
                        className="line-pill"
                        style={{ backgroundColor: selectedTrain.colorHex }}
                      >
                        <TrainFront size={11} aria-hidden="true" />
                        <span>{selectedTrain.lineName}</span>
                      </span>
                      <span
                        className={`badge ${
                          selectedTrain.isCrowdsourced
                            ? 'badge-safe'
                            : selectedTrain.delayMinutes > 0
                              ? 'badge-warn'
                              : 'badge-neutral'
                        }`}
                        data-testid="telemetry-source-badge"
                      >
                        {selectedTrain.isCrowdsourced
                          ? `GPS Penumpang Live (${selectedTrain.livePassengerCount ?? 1})`
                          : selectedTrain.delayMinutes > 0
                            ? `Terkoreksi +${selectedTrain.delayMinutes} mnt`
                            : 'Estimasi GAPEKA'}
                      </span>
                    </div>
                    <div style={{ marginTop: 6, fontSize: 14.5, fontWeight: 800 }}>
                      {selectedTrain.trainNo.startsWith('KA-')
                        ? selectedTrain.trainNo
                        : `KA ${selectedTrain.trainNo}`}{' '}
                      → {selectedTrain.headsign}
                    </div>
                  </div>
                  <button
                    type="button"
                    id="btn-close-telemetry"
                    data-testid="close-telemetry-btn"
                    className="btn btn-ghost btn-icon"
                    style={{ width: 28, height: 28, padding: 4 }}
                    onClick={() => {
                      setFollowTrain(false);
                      onSelectTrain(null);
                    }}
                    aria-label="Tutup kartu kereta"
                  >
                    <X size={15} />
                  </button>
                </div>

                {/* Live Segment Progress Bar */}
                <div className="train-progress-wrap">
                  <div className="train-progress-labels">
                    <span>
                      <strong>{selectedTrain.currentOrLastStationName}</strong>
                      {selectedTrain.lastStopTime ? ` · ${selectedTrain.lastStopTime}` : ''}
                    </span>
                    {selectedTrain.nextStationName && (
                      <span>
                        <strong>{selectedTrain.nextStationName}</strong>
                        {selectedTrain.nextStopTime ? ` · ${selectedTrain.nextStopTime}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="train-progress-track">
                    <div
                      className="train-progress-fill"
                      style={{
                        width: `${progressPct}%`,
                        backgroundColor: selectedTrain.colorHex,
                      }}
                    />
                    <div
                      className="train-progress-dot"
                      style={{
                        left: `${progressPct}%`,
                        backgroundColor: selectedTrain.isCrowdsourced
                          ? '#22C55E'
                          : selectedTrain.colorHex,
                      }}
                    />
                  </div>
                  <div className="train-progress-labels" style={{ fontSize: 11, color: 'var(--ink-secondary)' }}>
                    <span>
                      {selectedTrain.status === 'MELAJU'
                        ? `Melaju ${selectedTrain.speedKmh} km/jam`
                        : 'Berhenti di stasiun'}
                    </span>
                    {selectedTrain.nextStationEtaMin !== null && (
                      <span>ETA {selectedTrain.nextStationEtaMin} mnt</span>
                    )}
                  </div>
                </div>

                {/* Actions: Follow + Crowdsourced Passenger GPS Check-In */}
                <div className="chip-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    id="btn-follow-train"
                    data-testid="follow-train-btn"
                    className={`btn btn-sm ${
                      followTrain ? 'btn-primary' : 'btn-secondary'
                    }`}
                    onClick={() => setFollowTrain((v) => !v)}
                  >
                    {followTrain ? (
                      <Radio size={13} aria-hidden="true" />
                    ) : (
                      <Navigation size={13} aria-hidden="true" />
                    )}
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
                    <Share2 size={13} aria-hidden="true" />
                    <span>
                      {checkingIn ? 'Mengirim...' : 'Saya di Kereta Ini'}
                    </span>
                  </button>
                </div>

                {checkinMsg && (
                  <div
                    role="status"
                    className={`badge ${
                      checkinMsg.type === 'ok' ? 'badge-safe' : 'badge-warn'
                    }`}
                    style={{ whiteSpace: 'normal', lineHeight: 1.35 }}
                    data-testid="checkin-status-msg"
                  >
                    {checkinMsg.text}
                  </div>
                )}

                <div
                  style={{
                    fontSize: 10.5,
                    color: 'var(--ink-muted)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span>
                    {selectedTrain.isCrowdsourced
                      ? `Diperbarui penumpang ${selectedTrain.lastCheckinAgoMin ?? 0} mnt lalu`
                      : 'KAI belum membuka GPS publik'}
                  </span>
                  <a
                    href="https://www.kai.id/"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      color: 'var(--ink-secondary)',
                      fontWeight: 600,
                    }}
                  >
                    Access by KAI
                    <ExternalLink size={10} aria-hidden="true" />
                  </a>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  KA {selectedTrainNo} sedang disinkronkan atau belum/sudah selesai beroperasi.
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  style={{ width: 26, height: 26 }}
                  onClick={() => onSelectTrain(null)}
                  aria-label="Tutup kartu kereta"
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default LiveMapView;
