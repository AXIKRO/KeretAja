import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  Crosshair,
  LocateFixed,
  Navigation,
  Radio,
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
  type RailGeometryCollection,
} from '../lib/api';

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
const DEFAULT_ZOOM = 10.5;
const FALLBACK_JAKARTA_PUSAT = { lat: -6.1862, lng: 106.8341 };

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

function buildLegCoordinates(leg: RailLeg, stations: Station[]): [number, number][] {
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
    const involvesNambo = namboBranch.has(leg.fromStationId) || namboBranch.has(leg.toStationId);
    const senenBranch = new Set(['PSE', 'GST', 'KMT', 'POK', 'MAT', 'KMO', 'RJW']);
    const involvesSenen = senenBranch.has(leg.fromStationId) || senenBranch.has(leg.toStationId);
    const manggaraiBranch = new Set(['MRI', 'SUD', 'BNI', 'KAT', 'THB', 'DU', 'AK']);
    const involvesManggarai = manggaraiBranch.has(leg.fromStationId) || manggaraiBranch.has(leg.toStationId);

    const corridor = stations
      .filter((s) => {
        if (leg.lineId === 'BOGOR' && !involvesNambo && namboBranch.has(s.id)) {
          return false;
        }
        if (leg.lineId === 'CIKARANG' && involvesManggarai && !involvesSenen && senenBranch.has(s.id)) {
          return false;
        }
        if (leg.lineId === 'CIKARANG' && involvesSenen && !involvesManggarai && manggaraiBranch.has(s.id)) {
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
      return corridor.map((s) => [s.lng, s.lat]);
    }
  }

  return [
    [fromSt.lng, fromSt.lat],
    [toSt.lng, toSt.lat],
  ];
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
  const [railGeometry, setRailGeometry] = useState<RailGeometryCollection | null>(
    null
  );
  const [trains, setTrains] = useState<ActiveTrainPosition[]>([]);
  const [followTrain, setFollowTrain] = useState<boolean>(false);
  const [useFallbackMap, setUseFallbackMap] = useState<boolean>(false);
  const [mapReady, setMapReady] = useState<boolean>(false);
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

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stationMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const trainMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const planMarkersRef = useRef<maplibregl.Marker[]>([]);
  const focusMarkerRef = useRef<maplibregl.Marker | null>(null);

  const onSelectStationRef = useRef(onSelectStation);
  const onSelectTrainRef = useRef(onSelectTrain);
  useEffect(() => {
    onSelectStationRef.current = onSelectStation;
    onSelectTrainRef.current = onSelectTrain;
  }, [onSelectStation, onSelectTrain]);

  // Sync external focusLineFilter when changed (e.g., from ScheduleTab)
  useEffect(() => {
    if (focusLineFilter) {
      setActiveLineFilter(focusLineFilter);
    }
  }, [focusLineFilter]);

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

  // Poll live trains every 5000ms
  const loadTrains = useCallback(async () => {
    try {
      const res = await fetchActiveTrains(
        activeLineFilter === 'ALL' ? undefined : [activeLineFilter]
      );
      setTrains(Array.isArray(res.trains) ? res.trains : []);
    } catch {
      // Keep previous positions softly on transient network blip
    }
  }, [activeLineFilter]);

  useEffect(() => {
    void loadTrains();
    const timer = window.setInterval(() => {
      void loadTrains();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadTrains]);

  const selectedTrain = useMemo(
    () =>
      selectedTrainNo
        ? trains.find((t) => t.trainNo === selectedTrainNo) || null
        : null,
    [trains, selectedTrainNo]
  );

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

  // Render / update rail geometry layer on MapLibre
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
            2.5,
          ],
          'line-opacity': 0.85,
        },
      });
    }

    if (map.getLayer(layerId)) {
      if (activeLineFilter === 'ALL') {
        map.setPaintProperty(layerId, 'line-opacity', 0.85);
        map.setPaintProperty(layerId, 'line-width', [
          'case',
          ['==', ['get', 'operator'], 'KRL'],
          3.5,
          2.5,
        ]);
      } else {
        map.setPaintProperty(layerId, 'line-opacity', [
          'case',
          ['==', ['get', 'lineId'], activeLineFilter],
          0.95,
          0.18,
        ]);
        map.setPaintProperty(layerId, 'line-width', [
          'case',
          ['==', ['get', 'lineId'], activeLineFilter],
          4.5,
          2,
        ]);
      }
    }
  }, [mapReady, railGeometry, activeLineFilter]);

  // Extract active variant for route overlay
  const activeVariant = useMemo(() => {
    if (!activePlan) return null;
    return (
      activePlan.variants[activePlan.recommendedMode] ||
      Object.values(activePlan.variants).find(Boolean) ||
      null
    );
  }, [activePlan]);

  // Compute planned route segments for both MapLibre and SVG fallback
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

    const railSegments = activeVariant.legs.map((leg) => ({
      colorHex: leg.colorHex,
      coordinates: buildLegCoordinates(leg, stations),
    }));

    return {
      originPt,
      destPt,
      originLabel: activePlan.query.origin.label,
      destLabel: activePlan.query.destination.label,
      firstMileCoords,
      lastMileCoords,
      railSegments,
    };
  }, [activePlan, activeVariant, stations]);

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
        properties: { kind: 'road', colorHex: '#171E2E' },
        geometry: {
          type: 'LineString',
          coordinates: plannedOverlay.firstMileCoords,
        },
      });
    }
    if (plannedOverlay.lastMileCoords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { kind: 'road', colorHex: '#171E2E' },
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
          'line-color': '#171E2E',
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
          'line-opacity': 0.95,
        },
      });
    }

    const makeEndpointEl = (letter: string, bg: string, title: string) => {
      const el = document.createElement('div');
      el.title = title;
      el.style.width = '24px';
      el.style.height = '24px';
      el.style.borderRadius = '9999px';
      el.style.backgroundColor = bg;
      el.style.color = '#ffffff';
      el.style.border = '2.5px solid #ffffff';
      el.style.display = 'grid';
      el.style.placeItems = 'center';
      el.style.fontSize = '11px';
      el.style.fontWeight = '800';
      el.style.boxShadow = '0 2px 6px rgba(17,24,39,0.28)';
      el.textContent = letter;
      return el;
    };

    const originMarker = new maplibregl.Marker({
      element: makeEndpointEl('A', '#171E2E', `Asal: ${plannedOverlay.originLabel}`),
    })
      .setLngLat(plannedOverlay.originPt)
      .addTo(map);

    const destMarker = new maplibregl.Marker({
      element: makeEndpointEl('B', '#1F9957', `Tujuan: ${plannedOverlay.destLabel}`),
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
        padding: { top: 132, bottom: 56, left: 56, right: 56 },
        maxZoom: 13.5,
        duration: 700,
      });
    }
  }, [mapReady, plannedOverlay]);

  // Render station markers on MapLibre
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    stationMarkersRef.current.forEach((m) => m.remove());
    stationMarkersRef.current.clear();

    for (const st of stations) {
      const matchesFilter =
        activeLineFilter === 'ALL' || st.lines.includes(activeLineFilter);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', `station-marker-${st.id}`);
      btn.setAttribute('aria-label', `Stasiun ${st.name}`);
      btn.title = `Stasiun ${st.name}`;

      const size = st.isTransferHub ? 14 : 9;
      btn.style.width = `${size}px`;
      btn.style.height = `${size}px`;
      btn.style.padding = '0';
      btn.style.borderRadius = '9999px';
      btn.style.backgroundColor = '#ffffff';
      btn.style.border = st.isTransferHub
        ? '3px solid #171E2E'
        : '2px solid #4b5563';
      btn.style.cursor = 'pointer';
      btn.style.opacity = matchesFilter ? '1' : '0.3';
      btn.style.boxShadow = '0 1px 3px rgba(17,24,39,0.25)';

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectStationRef.current(st.id);
      });

      const marker = new maplibregl.Marker({ element: btn })
        .setLngLat([st.lng, st.lat])
        .addTo(map);
      stationMarkersRef.current.set(st.id, marker);
    }
  }, [mapReady, stations, activeLineFilter]);

  // Render live train markers on MapLibre
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const activeIds = new Set(trains.map((t) => t.trainNo));
    for (const [trainNo, marker] of trainMarkersRef.current.entries()) {
      if (!activeIds.has(trainNo)) {
        marker.remove();
        trainMarkersRef.current.delete(trainNo);
      }
    }

    for (const train of trains) {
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
        el.style.border = '2px solid #ffffff';
        el.style.backgroundColor = train.colorHex;
        el.style.color = '#ffffff';
        el.style.display = 'grid';
        el.style.placeItems = 'center';
        el.style.cursor = 'pointer';
        el.style.boxShadow = '0 2px 6px rgba(17,24,39,0.28)';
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
        el.style.transform = isSelected ? 'scale(1.2)' : '';
        el.style.boxShadow = isSelected
          ? '0 0 0 3px #171E2E, 0 3px 8px rgba(17,24,39,0.35)'
          : '0 2px 6px rgba(17,24,39,0.28)';
        const svg = el.querySelector('svg');
        if (svg) {
          svg.style.transform = `rotate(${train.bearing}deg)`;
        }
      }
    }
  }, [mapReady, trains, selectedTrainNo]);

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
      el.style.boxShadow = '0 2px 8px rgba(17,24,39,0.35)';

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

  const handleFindNearestStation = async () => {
    setFindingNearest(true);

    const resolveNearest = async (lat: number, lng: number, usedFallbackGps: boolean) => {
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

  // SVG fallback projection bounds
  const svgBounds = useMemo(() => {
    if (svgScope === 'all') {
      return { minLng: 105.95, maxLng: 107.48, maxLat: -5.88, minLat: -6.68 };
    }
    return { minLng: 106.48, maxLng: 107.2, maxLat: -6.08, minLat: -6.63 };
  }, [svgScope]);

  const projectToSvg = useCallback(
    (lng: number, lat: number): [number, number] => {
      const w = 800;
      const h = 520;
      const pad = 28;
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

      {/* Top Floating Controls */}
      <div className="map-controls-top">
        <div
          className="chip-row"
          style={{
            background: 'rgba(255, 255, 255, 0.92)',
            backdropFilter: 'blur(8px)',
            padding: '6px 8px',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-sm)',
            maxWidth: 'calc(100% - 170px)',
          }}
          role="group"
          aria-label="Filter lintas kereta"
        >
          <button
            type="button"
            id="map-line-filter-ALL"
            data-testid="map-line-filter-ALL"
            className={`chip ${activeLineFilter === 'ALL' ? 'active' : ''}`}
            onClick={() => setActiveLineFilter('ALL')}
          >
            Semua
          </button>
          {lines.map((line) => {
            const active = activeLineFilter === line.id;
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
                onClick={() => setActiveLineFilter(line.id)}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '9999px',
                    backgroundColor: active ? '#ffffff' : line.colorHex,
                  }}
                  aria-hidden="true"
                />
                <span>{line.shortName}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          id="btn-nearest-station"
          data-testid="nearest-station-btn"
          className="btn btn-secondary btn-sm"
          style={{ boxShadow: 'var(--shadow-sm)' }}
          disabled={findingNearest}
          onClick={() => void handleFindNearestStation()}
        >
          <LocateFixed size={14} aria-hidden="true" />
          <span>{findingNearest ? 'Mencari...' : 'Stasiun Terdekat'}</span>
        </button>
      </div>

      {/* Main Map Surface OR Resilient SVG Fallback */}
      {!useFallbackMap ? (
        <div
          ref={mapContainerRef}
          className="map-canvas"
          aria-label="Peta interaktif jaringan KRL Jabodetabek dan KA Lokal"
        />
      ) : (
        <div className="map-fallback" style={{ padding: 12, justifyContent: 'center' }}>
          <div
            style={{
              width: '100%',
              maxWidth: 780,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 8,
              marginTop: 48,
              flexWrap: 'wrap',
            }}
          >
            <span className="badge badge-neutral">
              Peta Skematik Jaringan Rel
            </span>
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
                Hingga Merak &amp; Purwakarta
              </button>
            </div>
          </div>

          <svg
            viewBox="0 0 800 520"
            className="map-fallback-svg"
            style={{ maxWidth: 780 }}
            role="img"
            aria-label="Peta skematik stasiun dan posisi kereta KRL & KA Lokal"
          >
            <rect x="0" y="0" width="800" height="520" fill="#FAF9F6" />

            {/* Subtle grid */}
            <g stroke="#eceae3" strokeWidth="1">
              {[130, 260, 390].map((y) => (
                <line key={`hy-${y}`} x1="0" y1={y} x2="800" y2={y} />
              ))}
              {[200, 400, 600].map((x) => (
                <line key={`vx-${x}`} x1={x} y1="0" x2={x} y2="520" />
              ))}
            </g>

            {/* Rail Geometry Corridors */}
            {railGeometry?.features.map((feat, i) => {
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
                  strokeWidth={dim ? 2 : feat.properties.operator === 'KRL' ? 4 : 3}
                  strokeOpacity={dim ? 0.18 : 0.85}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              );
            })}

            {/* Planned Route Overlay */}
            {plannedOverlay && (
              <g>
                {plannedOverlay.firstMileCoords.length >= 2 && (
                  <polyline
                    points={plannedOverlay.firstMileCoords
                      .map(([lng, lat]) => projectToSvg(lng, lat).join(','))
                      .join(' ')}
                    fill="none"
                    stroke="#171E2E"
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
                    stroke="#171E2E"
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
                      <circle cx={ox} cy={oy} r={8} fill="#171E2E" stroke="#fff" strokeWidth={2} />
                      <text x={ox} y={oy + 3.5} textAnchor="middle" fill="#fff" fontSize="9" fontWeight="700">
                        A
                      </text>
                      <circle cx={dx} cy={dy} r={8} fill="#1F9957" stroke="#fff" strokeWidth={2} />
                      <text x={dx} y={dy + 3.5} textAnchor="middle" fill="#fff" fontSize="9" fontWeight="700">
                        B
                      </text>
                    </>
                  );
                })()}
              </g>
            )}

            {/* Stations */}
            {stations.map((st) => {
              const [sx, sy] = projectToSvg(st.lng, st.lat);
              if (sx < 0 || sx > 800 || sy < 0 || sy > 520) return null;
              const matches =
                activeLineFilter === 'ALL' || st.lines.includes(activeLineFilter);
              return (
                <g
                  key={st.id}
                  data-testid={`station-marker-${st.id}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Stasiun ${st.name}`}
                  style={{ cursor: 'pointer', opacity: matches ? 1 : 0.25 }}
                  onClick={() => onSelectStation(st.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectStation(st.id);
                    }
                  }}
                >
                  <title>Stasiun {st.name}</title>
                  <circle
                    cx={sx}
                    cy={sy}
                    r={st.isTransferHub ? 6.5 : 4}
                    fill="#ffffff"
                    stroke={st.isTransferHub ? '#171E2E' : '#4b5563'}
                    strokeWidth={st.isTransferHub ? 2.6 : 1.6}
                  />
                  {st.isTransferHub && (
                    <text
                      x={sx + 9}
                      y={sy + 3}
                      fontSize="10"
                      fontWeight="700"
                      fill="#171E2E"
                      fontFamily="var(--font-sans)"
                    >
                      {st.name}
                    </text>
                  )}
                </g>
              );
            })}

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
            {trains.map((train) => {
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
                    stroke={isSelected ? '#171E2E' : '#ffffff'}
                    strokeWidth={isSelected ? 2.5 : 1.8}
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
            © OpenStreetMap · Klik stasiun untuk lihat pintu masuk &amp; konektor, atau
            klik titik kereta untuk telemetri langsung.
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
                      : 'Stasiun Terdekat dari Lokasi Anda'}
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
                  Info Akses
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

        {/* Selected Train Telemetry Card */}
        {selectedTrainNo && (
          <div
            className="map-floating-card"
            data-testid="train-telemetry-card"
            style={{ minWidth: 270 }}
          >
            {selectedTrain ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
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
                          selectedTrain.status === 'MELAJU'
                            ? 'badge-safe'
                            : 'badge-warn'
                        }`}
                      >
                        {selectedTrain.status === 'MELAJU' ? 'Melaju' : 'Berhenti'}
                      </span>
                    </div>
                    <div style={{ marginTop: 6, fontSize: 14.5, fontWeight: 800 }}>
                      KA {selectedTrain.trainNo} → {selectedTrain.headsign}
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

                <div
                  className="tabular-nums"
                  style={{
                    fontSize: 12.5,
                    color: 'var(--ink-primary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  <div>
                    <strong>{selectedTrain.currentOrLastStationName}</strong>
                    {selectedTrain.nextStationName && (
                      <>
                        {' '}
                        → <strong>{selectedTrain.nextStationName}</strong>
                        {selectedTrain.nextStationEtaMin !== null &&
                          ` (ETA ${selectedTrain.nextStationEtaMin} mnt)`}
                      </>
                    )}
                  </div>
                  <div style={{ color: 'var(--ink-secondary)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span>Kecepatan {selectedTrain.speedKmh} km/jam</span>
                    <span>·</span>
                    <span>{selectedTrain.dataSource}</span>
                  </div>
                </div>

                {selectedTrain.delayMinutes > 0 && (
                  <span className="badge badge-danger tabular-nums" style={{ alignSelf: 'flex-start' }}>
                    Terlambat +{selectedTrain.delayMinutes} mnt
                  </span>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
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
                    <span>{followTrain ? 'Mengikuti Kereta' : 'Ikuti Kereta Ini'}</span>
                  </button>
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
