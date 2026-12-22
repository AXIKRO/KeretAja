import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Clock,
  Crosshair,
  Database,
  MapPin,
  Navigation,
  RefreshCw,
  Search,
  Star,
  TrainFront,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  RailLine,
  Station,
  TrainDeparture,
  TripDetail,
} from '@shared/types';
import {
  fetchNearbyStations,
  fetchStationDepartures,
  fetchTripDetail,
} from '../lib/api';
import {
  cacheStationDepartures,
  getCachedStationDepartures,
} from '../lib/offlineCache';
import {
  getFavoriteStationIds,
  toggleFavoriteStationId,
} from '../lib/storage';
import { useKept } from '../lib/navigation';
import { announce, useCombobox, useDialog, useDragToClose, useAnnounce } from '../lib/interaction';
import { Time24Input } from './Time24Input';
import { StationInfoRibbon } from './StationGuidePanels';
import { ScrollStrip } from './ScrollStrip';
import { underWhiteText } from '../lib/color';

const QUICK_LOKAL_STATION_IDS = ['KRC', 'CLG', 'SRG', 'MER', 'RK', 'PWK'];

export interface ScheduleTabProps {
  onOpenStationInfo?: (stationId: string, tab: 'platforms' | 'nearby') => void;
  stations: Station[];
  lines: RailLine[];
  isOffline: boolean;
  initialStationId?: string | null;
  onConsumeInitialStation?: () => void;
  onTrackTrainOnMap: (trainNo: string, lineId: string) => void;
  onPlanFromStation?: (station: Station) => void;
}

function formatWibClockHHMM(): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function hhmmToMinutes(hhmm: string): number {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** Where this train probably is now and when it reaches the rider's station (schedule estimate). */
const TripTrackingSummary: React.FC<{ trip: TripDetail; focusStationId: string | null }> = ({
  trip,
  focusStationId,
}) => {
  const nowMin = hhmmToMinutes(formatWibClockHHMM());
  const stops = trip.stops;
  const current = stops.find((s) => s.isCurrent);
  const lastPassedIdx = stops.reduce((acc, s, i) => (s.passed ? i : acc), -1);
  let position: string;
  if (current) {
    position = `Sedang berhenti di ${current.stationName}`;
  } else if (lastPassedIdx === -1) {
    position = `Belum berangkat dari ${stops[0].stationName} (jadwal ${stops[0].effectiveDepartureTime})`;
  } else if (lastPassedIdx >= stops.length - 1) {
    position = `Sudah tiba di ${stops[stops.length - 1].stationName}`;
  } else {
    position = `Antara ${stops[lastPassedIdx].stationName} dan ${stops[lastPassedIdx + 1].stationName}`;
  }

  const focus = focusStationId ? stops.find((s) => s.stationId === focusStationId) : undefined;
  let focusLine: string | null = null;
  if (focus) {
    const depTime = focus.effectiveDepartureTime || focus.effectiveArrivalTime;
    let minsLeft = hhmmToMinutes(depTime) - nowMin;
    if (minsLeft < -720) minsLeft += 1440; // a 00:07 stop seen at 23:50 is ahead, not behind
    focusLine = focus.passed
      ? `Kereta ini sudah lewat ${focus.stationName}.`
      : minsLeft <= 0
        ? `Kereta ini sedang di ${focus.stationName} (${depTime}).`
        : `Tiba di ${focus.stationName} sekitar ${depTime}, ${minsLeft} mnt lagi. Pastikan kamu sudah di peron sebelum itu.`;
  }

  return (
    <div className="trip-tracking" data-testid="trip-tracking-summary">
      <div className="trip-tracking-label">Perkiraan posisi sekarang</div>
      <div className="trip-tracking-value">{position}</div>
      {focusLine && <div className="trip-tracking-focus">{focusLine}</div>}
      <div className="trip-tracking-note">Dihitung dari jadwal resmi GAPEKA 2026, bukan posisi GPS kereta.</div>
    </div>
  );
};

export const ScheduleTab: React.FC<ScheduleTabProps> = ({
  stations,
  lines,
  isOffline,
  initialStationId,
  onConsumeInitialStation,
  onTrackTrainOnMap,
  onPlanFromStation,
  onOpenStationInfo,
}) => {
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() =>
    getFavoriteStationIds(),
  );
  const [selectedStationId, setSelectedStationId] = useKept<string>('schedule.station', () => {
    if (initialStationId) return initialStationId;
    const favs = getFavoriteStationIds();
    return favs[0] || 'THB';
  });

  const [stationSearch, setStationSearch] = useKept<string>('schedule.search', '');
  const [searchFocused, setSearchFocused] = useState<boolean>(false);
  const [nearbyStations, setNearbyStations] = useKept<Station[]>('schedule.nearby', []);
  const [loadingNearby, setLoadingNearby] = useState<boolean>(false);

  const [queryTime, setQueryTime] = useKept<string>('schedule.time', () => formatWibClockHHMM());
  // Live mode follows the WIB clock until the rider types a time of their own.
  const [isLive, setIsLive] = useKept<boolean>('schedule.live', true);
  // True when the next load comes from the clock, so it must not blank the board.
  const clockTickRef = useRef<boolean>(false);
  const requestRef = useRef<number>(0);
  const boardStationRef = useRef<string>('');
  const [selectedDirection, setSelectedDirection] = useKept<string>('schedule.direction', 'ALL');

  const [departures, setDepartures] = useState<TrainDeparture[]>([]);
  const [servedFromCache, setServedFromCache] = useState<boolean>(false);
  const [cachedSavedAt, setCachedSavedAt] = useState<string | null>(null);
  const [hasCacheCopy, setHasCacheCopy] = useState<boolean>(false);
  const [loadingDeps, setLoadingDeps] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  useAnnounce(errorMsg);

  const [selectedTrip, setSelectedTrip] = useState<TripDetail | null>(null);
  const [loadingTrip, setLoadingTrip] = useState<boolean>(false);
  const [tripError, setTripError] = useState<string | null>(null);
  useAnnounce(tripError);

  const closeTrip = useCallback(() => setSelectedTrip(null), []);
  const tripRef = useDialog<HTMLDivElement>(Boolean(selectedTrip), closeTrip);
  const tripDrag = useDragToClose(tripRef, closeTrip);

  const lineMap = useMemo(() => new Map(lines.map((l) => [l.id, l])), [lines]);
  const stationMap = useMemo(
    () => new Map(stations.map((s) => [s.id, s])),
    [stations],
  );

  // Sync initialStationId when navigated from Map or Sheet
  useEffect(() => {
    if (!initialStationId) return;
    setSelectedStationId(initialStationId);
    setSelectedDirection('ALL');
    onConsumeInitialStation?.();
  }, [initialStationId, onConsumeInitialStation]);

  // Ensure selectedStationId exists in stations once loaded
  useEffect(() => {
    if (stations.length === 0) return;
    if (!stationMap.has(selectedStationId)) {
      setSelectedStationId(stations[0].id);
    }
  }, [stations, stationMap, selectedStationId]);

  const selectedStation = stationMap.get(selectedStationId) || stations[0] || null;

  const loadDepartures = useCallback(
    async (stationId: string, timeStr: string, background = false) => {
      if (!stationId) return;
      const requestId = ++requestRef.current;
      const quiet = background && boardStationRef.current === stationId;
      if (!quiet) {
        setLoadingDeps(true);
        setErrorMsg(null);
      }

      // Check existing cache first so we know whether offline copy exists
      const cached = await getCachedStationDepartures(stationId);
      if (cached) {
        setHasCacheCopy(true);
      }

      // Offline, fetchStationDepartures answers from the timetable built into the app,
      // so every station works, not only the ones opened before.
      try {
        const res = await fetchStationDepartures(stationId, timeStr);
        if (requestId !== requestRef.current) return;
        boardStationRef.current = stationId;
        setDepartures(res.departures);
        // The 30-second clock refresh stays silent.
        if (!quiet) announce(`${res.departures.length} keberangkatan dari ${res.station.name}.`);
        setServedFromCache(isOffline);
        setCachedSavedAt(null);
        await cacheStationDepartures(stationId, {
          station: res.station,
          timeWib: res.timeWib,
          departures: res.departures,
        });
        setHasCacheCopy(true);
      } catch (err) {
        // A failed clock refresh keeps the rows already on screen.
        if (requestId !== requestRef.current || quiet) return;
        boardStationRef.current = cached ? stationId : '';
        if (cached) {
          setDepartures(cached.departures);
          setServedFromCache(true);
          setCachedSavedAt(cached.savedAt);
          setHasCacheCopy(true);
        } else {
          setDepartures([]);
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Gagal memuat papan keberangkatan stasiun.',
          );
        }
      } finally {
        if (requestId === requestRef.current) setLoadingDeps(false);
      }
    },
    [isOffline],
  );

  useEffect(() => {
    if (!selectedStationId) return;
    const background = clockTickRef.current;
    clockTickRef.current = false;
    void loadDepartures(selectedStationId, queryTime, background);
  }, [selectedStationId, queryTime, loadDepartures]);

  useEffect(() => {
    if (!isLive) return;
    const followClock = () => {
      const now = formatWibClockHHMM();
      // Do not overwrite the time field while the rider is typing in it.
      if (document.hidden || now === queryTime || document.activeElement?.id === 'schedule-time-input') return;
      clockTickRef.current = true;
      setQueryTime(now);
    };
    // A live board reopened after a tab switch catches up at once.
    followClock();
    const id = window.setInterval(followClock, 30000);
    document.addEventListener('visibilitychange', followClock);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', followClock);
    };
  }, [isLive, queryTime]);

  const handlePickTime = (time: string) => {
    setIsLive(false);
    setQueryTime(time);
  };

  const handleRefresh = (stationId: string) => {
    const now = formatWibClockHHMM();
    // A new time reloads through the effect above.
    if (isLive && now !== queryTime) setQueryTime(now);
    else void loadDepartures(stationId, queryTime);
  };

  const handleSelectStation = (stationId: string) => {
    setSelectedStationId(stationId);
    setSelectedDirection('ALL');
    setStationSearch('');
    setSearchFocused(false);
  };

  const handleToggleFavorite = (stationId: string) => {
    const updated = toggleFavoriteStationId(stationId);
    setFavoriteIds(updated);
  };

  const handleFindNearbyStations = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setErrorMsg('Peramban tidak mendukung pencarian GPS.');
      return;
    }
    setLoadingNearby(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const res = await fetchNearbyStations(
            pos.coords.latitude,
            pos.coords.longitude,
            4,
          );
          setNearbyStations(res.stations || []);
          if (res.stations[0]) {
            handleSelectStation((res.stations.find((s) => !s.noTrips) ?? res.stations[0]).id);
          }
        } catch {
          setErrorMsg('Gagal mencari stasiun terdekat.');
        } finally {
          setLoadingNearby(false);
        }
      },
      () => {
        setLoadingNearby(false);
        setErrorMsg('Izin lokasi tidak tersedia.');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleOpenTripModal = async (dep: TrainDeparture) => {
    setTripError(null);
    setLoadingTrip(true);
    setSelectedTrip({
      trainNo: dep.trainNo,
      lineId: dep.lineId,
      lineName: dep.lineName,
      colorHex: dep.colorHex,
      operator: dep.operator,
      headsign: dep.headsign,
      delayMinutes: dep.delayMinutes,
      dataSource: dep.dataSource,
      stops: [],
    });

    try {
      const detail = await fetchTripDetail(dep.trainNo);
      // A dialog closed while loading stays closed.
      setSelectedTrip((open) => (open?.trainNo === dep.trainNo ? detail : open));
    } catch (err) {
      setTripError(
        err instanceof Error
          ? err.message
          : 'Rincian perhentian kereta tidak tersedia saat ini.',
      );
    } finally {
      setLoadingTrip(false);
    }
  };

  const matchingStations = useMemo(() => {
    const q = stationSearch.trim().toLowerCase();
    if (!q) return stations.slice(0, 12);
    return stations
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.id.toLowerCase().includes(q) ||
          (s.officialCode && s.officialCode.toLowerCase().includes(q)) ||
          (s.aliases && s.aliases.some((a) => a.toLowerCase().includes(q))) ||
          s.city.toLowerCase().includes(q),
      )
      .slice(0, 14);
  }, [stations, stationSearch]);

  const searchOpen = searchFocused && matchingStations.length > 0;
  const combo = useCombobox('schedule-station-listbox', searchOpen, setSearchFocused);

  useEffect(() => {
    if (!searchFocused || !stationSearch.trim()) return;
    announce(matchingStations.length ? `${matchingStations.length} stasiun cocok.` : 'Stasiun tidak ditemukan.');
  }, [matchingStations, searchFocused, stationSearch]);

  const directionGroups = useMemo(() => {
    const groups = new Set<string>();
    for (const dep of departures) {
      if (dep.directionGroup) groups.add(dep.directionGroup);
    }
    return Array.from(groups);
  }, [departures]);

  // "Turun di": on shared lines (e.g. Tanah Abang toward Cikarang) only some trains
  // reach a given station, so let the rider pick where they get off.
  const [alightStationId, setAlightStationId] = useKept<string>('schedule.alight', '');

  const reachableStations = useMemo(() => {
    const ids = new Set<string>();
    for (const dep of departures) for (const [sid] of dep.nextStops ?? []) ids.add(sid);
    return stations
      .filter((st) => ids.has(st.id))
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
  }, [departures, stations]);

  // Reset "Turun di" when the station changes, not when the tab is opened again.
  const alightForRef = useRef(selectedStation?.id);
  useEffect(() => {
    if (alightForRef.current && alightForRef.current !== selectedStation?.id) setAlightStationId('');
    alightForRef.current = selectedStation?.id;
  }, [selectedStation?.id, setAlightStationId]);

  const alightStationName = useMemo(
    () => stations.find((st) => st.id === alightStationId)?.name ?? '',
    [stations, alightStationId],
  );

  const filteredDepartures = useMemo(() => {
    let list = departures;
    if (selectedDirection !== 'ALL') list = list.filter((d) => d.directionGroup === selectedDirection);
    if (alightStationId) {
      list = list.filter((d) => (d.nextStops ?? []).some(([sid]) => sid === alightStationId));
    }
    return list;
  }, [departures, selectedDirection, alightStationId]);

  const isFavorite = selectedStation ? favoriteIds.includes(selectedStation.id) : false;

  return (
    <section aria-labelledby="schedule-heading" className="view-container planner-form-stack schedule-view">
      <header className="view-header" style={{ marginBottom: 4 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <h1 id="schedule-heading" className="view-title">
              Jadwal Stasiun
            </h1>
            <p className="view-subtitle">
              Kereta berikutnya dari stasiun pilihanmu, tetap bisa dibuka saat offline.
            </p>
          </div>

          <span
            className={`badge ${isOffline || servedFromCache ? 'badge-warn' : 'badge-neutral'}`}
            data-testid="schedule-cache-badge"
          >
            {isOffline ? (
              <>
                <WifiOff size={12} aria-hidden="true" />
                Mode Offline
              </>
            ) : (
              <>
                <Database size={12} aria-hidden="true" />
                {hasCacheCopy
                  ? 'Jadwal GAPEKA 2026 · tersimpan offline'
                  : 'Jadwal GAPEKA 2026'}
              </>
            )}
          </span>
        </div>
      </header>

      <div className="schedule-controls">
      {/* Station Selector & Search Card */}
      <div className="card card-padded planner-form-stack">
        <div className="location-field">
          <div className="input-label">
            <label htmlFor="schedule-station-search">Pilih Stasiun</label>
            <button
              type="button"
              id="schedule-nearby-btn"
              data-testid="schedule-nearby-btn"
              className="btn btn-ghost btn-sm"
              style={{ padding: '2px 8px' }}
              onClick={handleFindNearbyStations}
              disabled={loadingNearby || isOffline}
            >
              {loadingNearby ? (
                <span className="spinner" aria-hidden="true" />
              ) : (
                <Crosshair size={13} aria-hidden="true" />
              )}
              Stasiun Terdekat
            </button>
          </div>

          <div className="location-input-wrap">
            <input
              id="schedule-station-search"
              data-testid="schedule-station-search"
              type="text"
              className="input-field"
              placeholder="Cari stasiun (mis. Krenceng, Cilegon, Merak, Kebayoran)..."
              value={stationSearch}
              autoComplete="off"
              {...combo.inputProps}
              onFocus={() => setSearchFocused(true)}
              onClick={() => setSearchFocused(true)}
              onBlur={() => {
                window.setTimeout(() => setSearchFocused(false), 180);
              }}
              onChange={(e) => {
                setStationSearch(e.target.value);
                setSearchFocused(true);
                combo.reset();
              }}
            />
            <div className="location-inline-actions" style={{ right: 12 }}>
              <Search size={15} color="var(--ink-muted)" aria-hidden="true" />
            </div>
          </div>

          {searchOpen && (
            <div
              id="schedule-station-listbox"
              className="location-dropdown"
              role="listbox"
              aria-label="Daftar stasiun"
              data-testid="schedule-station-dropdown"
            >
              {matchingStations.map((st) => {
                const codeLabel =
                  st.officialCode && st.officialCode !== st.id
                    ? `${st.officialCode} · ${st.id}`
                    : st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    id={`schedule-station-opt-${st.id}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={combo.activeId === `schedule-station-opt-${st.id}`}
                    data-testid={`schedule-station-opt-${st.id}`}
                    className="location-option"
                    // Keeps the text box focused, so the blur timer does not eat the click.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleSelectStation(st.id)}
                  >
                    <div>
                      <div className="location-option-title">
                        {st.name} ({codeLabel})
                      </div>
                      <div className="location-option-sub">
                        {st.city} ·{' '}
                        {st.lines
                          .map((lid) => lineMap.get(lid)?.shortName || lid)
                          .join(', ')}
                      </div>
                    </div>
                    <span className="badge badge-neutral">
                      {st.serviceType === 'LOKAL' ? 'KA Lokal' : st.serviceType}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Single-Row Favorite, KA Lokal Quick-Jump & Nearby Station Chips */}
        <ScrollStrip className="scroll-chip-row" aria-label="Stasiun favorit dan KA Lokal">
          {favoriteIds.map((favId) => {
            const st = stationMap.get(favId);
            if (!st) return null;
            return (
              <button
                key={`fav-${st.id}`}
                type="button"
                id={`schedule-fav-chip-${st.id}`}
                data-testid={`schedule-fav-chip-${st.id}`}
                className={`chip${selectedStationId === st.id ? ' active' : ''}`}
                onClick={() => handleSelectStation(st.id)}
              >
                <Star size={12} fill="currentColor" aria-hidden="true" />
                {st.name}
              </button>
            );
          })}

          {QUICK_LOKAL_STATION_IDS.filter((id) => !favoriteIds.includes(id)).map((id) => {
            const st = stationMap.get(id);
            if (!st) return null;
            const code = st.officialCode || st.id;
            return (
              <button
                key={`lokal-${st.id}`}
                type="button"
                id={`schedule-lokal-chip-${st.id}`}
                data-testid={`schedule-lokal-chip-${st.id}`}
                className={`chip${selectedStationId === st.id ? ' active' : ''}`}
                onClick={() => handleSelectStation(st.id)}
              >
                {st.name} ({code})
              </button>
            );
          })}

          {nearbyStations
            .filter((s) => !favoriteIds.includes(s.id) && !QUICK_LOKAL_STATION_IDS.includes(s.id))
            .map((st) => (
              <button
                key={`near-${st.id}`}
                type="button"
                id={`schedule-nearby-chip-${st.id}`}
                data-testid={`schedule-nearby-chip-${st.id}`}
                className={`chip${selectedStationId === st.id ? ' active' : ''}`}
                onClick={() => handleSelectStation(st.id)}
              >
                <MapPin size={12} aria-hidden="true" />
                {st.name}
                {typeof st.distanceMeters === 'number'
                  ? ` (${(st.distanceMeters / 1000).toFixed(1)} km)`
                  : ''}
              </button>
            ))}
        </ScrollStrip>
      </div>

      {/* Selected Station Header & Controls */}
      {selectedStation && (
        <div className="card card-padded planner-form-stack" data-testid="schedule-station-header">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h2 style={{ fontSize: 19, fontWeight: 800, letterSpacing: '-0.02em' }}>
                  Stasiun {selectedStation.name}
                </h2>
                <span className="badge badge-neutral tabular-nums">
                  {selectedStation.officialCode &&
                  selectedStation.officialCode !== selectedStation.id
                    ? `${selectedStation.officialCode} · ${selectedStation.id}`
                    : selectedStation.id}
                </span>
                {selectedStation.serviceType === 'LOKAL' && (
                  <span className="badge badge-info">KA Lokal</span>
                )}
                {selectedStation.isTransferHub && (
                  <span className="badge badge-safe">Transit</span>
                )}
              </div>
              <div className="timeline-sub" style={{ marginTop: 4 }}>
                {selectedStation.city} ·{' '}
                {selectedStation.lines
                  .map((lid) => lineMap.get(lid)?.shortName || lid)
                  .join(' · ')}
              </div>
            </div>

            <div className="chip-row">
              <button
                type="button"
                id="schedule-favorite-toggle-btn"
                data-testid="schedule-favorite-toggle-btn"
                className="btn btn-secondary btn-sm"
                onClick={() => handleToggleFavorite(selectedStation.id)}
                aria-pressed={isFavorite}
              >
                <Star
                  size={14}
                  fill={isFavorite ? 'currentColor' : 'none'}
                  aria-hidden="true"
                />
                {isFavorite ? 'Tersimpan' : 'Favorit'}
              </button>

              {onPlanFromStation && (
                <button
                  type="button"
                  id="schedule-plan-from-btn"
                  data-testid="schedule-plan-from-btn"
                  className="btn btn-primary btn-sm"
                  onClick={() => onPlanFromStation(selectedStation)}
                >
                  <Navigation size={14} aria-hidden="true" />
                  Rencanakan
                </button>
              )}
            </div>
          </div>

          <StationInfoRibbon
            stationId={selectedStation.id}
            onOpen={onOpenStationInfo ? (t) => onOpenStationInfo(selectedStation.id, t) : undefined}
          />

          <div className="divider" style={{ margin: '2px 0' }} />

          {/* 24h WIB Time & Refresh Controls */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div className="input-row">
              <label htmlFor="schedule-time-input" className="input-label" style={{ whiteSpace: 'nowrap' }}>
                <Clock size={14} aria-hidden="true" />
                Mulai
              </label>
              <Time24Input
                id="schedule-time-input"
                testId="schedule-time-input"
                value={queryTime}
                onChange={handlePickTime}
                ariaLabel="Jam mulai papan keberangkatan 24 jam WIB"
                compact
              />
              <button
                type="button"
                id="schedule-now-btn"
                data-testid="schedule-now-btn"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setIsLive(true);
                  setQueryTime(formatWibClockHHMM());
                }}
              >
                Sekarang
              </button>
            </div>

            <button
              type="button"
              id="schedule-refresh-btn"
              data-testid="schedule-refresh-btn"
              className="btn btn-ghost btn-sm"
              onClick={() => handleRefresh(selectedStation.id)}
              disabled={loadingDeps}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Muat Ulang
            </button>
          </div>

          {reachableStations.length > 0 && (
            <label className="alight-filter">
              <span>Turun di</span>
              <select
                id="schedule-alight-select"
                data-testid="schedule-alight-select"
                value={alightStationId}
                onChange={(e) => setAlightStationId(e.target.value)}
              >
                <option value="">Semua tujuan</option>
                {reachableStations.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Single-Row Scrollable Direction Filter Chips */}
          {directionGroups.length > 0 && (
            <ScrollStrip className="scroll-chip-row" role="group" aria-label="Filter arah perjalanan">
              <button
                type="button"
                id="schedule-dir-all"
                data-testid="schedule-dir-all"
                className={`chip${selectedDirection === 'ALL' ? ' active' : ''}`}
                onClick={() => setSelectedDirection('ALL')}
              >
                Semua Arah
              </button>
              {directionGroups.map((dir, idx) => {
                const headsigns = Array.from(
                  new Set(
                    departures
                      .filter((d) => d.directionGroup === dir)
                      .map((d) => d.headsign.replace(/^Arah\s+/i, '').trim())
                      .filter(Boolean),
                  ),
                ).slice(0, 2);
                const dirLabel =
                  headsigns.length > 0
                    ? `Arah ${headsigns.join(' / ')}`
                    : dir === 'WESTBOUND'
                      ? 'Arah Barat'
                      : dir === 'EASTBOUND'
                        ? 'Arah Timur'
                        : dir === 'NORTHBOUND'
                          ? 'Arah Utara'
                          : dir === 'SOUTHBOUND'
                            ? 'Arah Selatan'
                            : dir;
                return (
                  <button
                    key={dir}
                    type="button"
                    id={`schedule-dir-${idx}`}
                    data-testid={`schedule-dir-${idx}`}
                    className={`chip${selectedDirection === dir ? ' active' : ''}`}
                    onClick={() => setSelectedDirection(dir)}
                  >
                    {dirLabel}
                  </button>
                );
              })}
            </ScrollStrip>
          )}
        </div>
      )}

      </div>

      <div className="schedule-results">
      {servedFromCache && cachedSavedAt && (
        <div className="warning-banner" data-testid="schedule-offline-cache-notice">
          <WifiOff size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            Menampilkan jadwal tersimpan offline (diperbarui{' '}
            {new Date(cachedSavedAt).toLocaleTimeString('id-ID', {
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            WIB).
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="warning-banner delay" data-testid="schedule-error">
          {errorMsg}
        </div>
      )}

      {/* Departure Board */}
      {loadingDeps ? (
        <div className="card card-padded" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="spinner" aria-hidden="true" />
          <span style={{ fontSize: 13.5, color: 'var(--ink-secondary)' }}>
            Memuat papan keberangkatan...
          </span>
        </div>
      ) : filteredDepartures.length === 0 ? (
        <div className="empty-state" data-testid="schedule-empty">
          <TrainFront size={24} color="var(--ink-muted)" aria-hidden="true" />
          <div style={{ fontWeight: 700, color: 'var(--ink-primary)' }}>
            {selectedStation?.noTrips
              ? 'Tidak ada jadwal kereta di stasiun ini'
              : `Tidak ada jadwal keberangkatan setelah pukul ${queryTime} WIB`}
          </div>
          {!selectedStation?.noTrips && (
            <p style={{ fontSize: 13 }}>
              Coba ubah jam mulai ke pagi hari (mis. 05:00) atau pilih arah lain.
            </p>
          )}
        </div>
      ) : (
        <div className="departure-group" data-testid="schedule-departure-board">
          {filteredDepartures.map((dep) => (
            <button
              key={`${dep.trainNo}-${dep.departureSec}`}
              type="button"
              id={`departure-row-${dep.trainNo}`}
              data-testid={`departure-row-${dep.trainNo}`}
              className="departure-row"
              onClick={() => void handleOpenTripModal(dep)}
            >
              <div className="departure-card-top">
                <span className="departure-line">
                  {dep.lineName} ·{' '}
                  <span className="tabular-nums departure-train">
                    {dep.trainNo.startsWith('KA-') ? dep.trainNo : `KA ${dep.trainNo}`}
                  </span>
                </span>
                <span className="departure-countdown">
                  {dep.isNextDay
                    ? `Besok ${dep.effectiveDeparture}`
                    : dep.countdownMin <= 0
                      ? 'Segera'
                      : dep.countdownMin >= 60
                        ? `${Math.floor(dep.countdownMin / 60)}j ${dep.countdownMin % 60}m`
                        : `${dep.countdownMin} mnt`}
                </span>
              </div>

              <div className="departure-card-main">
                <div className="departure-main-text">
                  <div className="departure-time">
                    {dep.effectiveDeparture}{' '}
                    <span style={{ color: 'var(--ink-muted)', fontWeight: 500 }}>→</span>{' '}
                    {dep.estimatedArrivalTerminus}
                    {dep.isDelayed && dep.scheduledDeparture !== dep.effectiveDeparture && (
                      <span
                        className="tabular-nums"
                        style={{
                          marginLeft: 6,
                          fontSize: 12,
                          fontWeight: 500,
                          color: 'var(--ink-muted)',
                          textDecoration: 'line-through',
                        }}
                      >
                        {dep.scheduledDeparture}
                      </span>
                    )}
                  </div>
                  <div className="timeline-sub departure-dest">
                    Arah {dep.headsign} · {dep.stopsCount} stasiun
                    {alightStationId &&
                      (() => {
                        const hit = (dep.nextStops ?? []).find(([sid]) => sid === alightStationId);
                        return hit ? (
                          <strong className="alight-eta">
                            {' '}
                            · Tiba di {alightStationName} {hit[1]}
                          </strong>
                        ) : null;
                      })()}
                  </div>
                </div>
              </div>

              <div className="departure-card-foot">
                <div className="chip-row" style={{ gap: 5 }}>
                  {dep.isLastTrain && (
                    <span className="badge badge-warn">Terakhir ke arah ini</span>
                  )}
                  {/* Only show delay when someone reported it; no report is not proof of "on time". */}
                  {dep.delayMinutes > 0 && (
                    <span className="badge badge-danger tabular-nums">
                      Dilaporkan telat +{dep.delayMinutes} mnt
                    </span>
                  )}
                </div>
                <span className="badge badge-neutral">
                  {dep.operator === 'KA_LOKAL' ? 'KA Lokal' : 'KRL'}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      </div>

      {/* Trip Stop-by-Stop Modal */}
      {selectedTrip && createPortal(
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="trip-modal-title"
          data-testid="trip-detail-modal"
          onClick={() => setSelectedTrip(null)}
        >
          <div className="modal" ref={tripRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header drag-grip" {...tripDrag}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span
                    className="line-pill"
                    style={{ backgroundColor: underWhiteText(selectedTrip.colorHex) }}
                  >
                    {selectedTrip.lineName}
                  </span>
                  <span className="badge badge-neutral tabular-nums">
                    {selectedTrip.trainNo.startsWith('KA-')
                      ? selectedTrip.trainNo
                      : `KA ${selectedTrip.trainNo}`}
                  </span>
                </div>
                <h3
                  id="trip-modal-title"
                  style={{ marginTop: 6, fontSize: 16, fontWeight: 800 }}
                >
                  Tujuan Akhir {selectedTrip.headsign}
                </h3>
              </div>

              <button
                type="button"
                id="trip-modal-close-btn"
                data-testid="trip-modal-close-btn"
                className="btn btn-ghost btn-icon"
                onClick={() => setSelectedTrip(null)}
                aria-label="Tutup detail kereta"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-body">
              {selectedTrip.delayMinutes > 0 && (
                <div className="warning-banner delay">
                  Laporan keterlambatan aktif: +{selectedTrip.delayMinutes} menit (
                  {selectedTrip.dataSource})
                </div>
              )}

              {loadingTrip && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0' }}>
                  <span className="spinner" aria-hidden="true" />
                  <span style={{ fontSize: 13.5, color: 'var(--ink-secondary)' }}>
                    Memuat daftar stasiun perhentian...
                  </span>
                </div>
              )}

              {tripError && (
                <div className="warning-banner delay">{tripError}</div>
              )}

              {!loadingTrip && selectedTrip.stops.length > 0 && (
                <TripTrackingSummary trip={selectedTrip} focusStationId={selectedStationId} />
              )}

              {!loadingTrip && selectedTrip.stops.length > 0 && (
                <div className="stop-list" data-testid="trip-stops-list">
                  {selectedTrip.stops.map((stop) => {
                    const isStationFocus = stop.stationId === selectedStationId;
                    return (
                    <div
                      key={`${stop.stationId}-${stop.stopSequence}`}
                      className={`stop-item${stop.passed ? ' passed' : ''}${
                        stop.isCurrent || isStationFocus ? ' current' : ''
                      }`}
                    >
                      <span
                        className="tabular-nums"
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 700,
                          fontSize: 13,
                        }}
                      >
                        {stop.effectiveDepartureTime || stop.effectiveArrivalTime}
                      </span>

                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: '9999px',
                          backgroundColor: stop.isCurrent || isStationFocus
                            ? selectedTrip.colorHex
                            : stop.passed
                              ? 'var(--border-strong)'
                              : 'var(--bg-surface)',
                          border: `2px solid ${
                            stop.passed && !isStationFocus ? 'var(--border-strong)' : selectedTrip.colorHex
                          }`,
                          display: 'inline-block',
                        }}
                      />

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontWeight: isStationFocus ? 800 : undefined }}>{stop.stationName}</span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {isStationFocus && (
                            <span className="badge badge-neutral">Stasiun Anda</span>
                          )}
                          {stop.isCurrent && (
                            <span className="badge badge-safe">Posisi Saat Ini</span>
                          )}
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                id="trip-modal-dismiss-btn"
                data-testid="trip-modal-dismiss-btn"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedTrip(null)}
              >
                Tutup
              </button>
              <button
                type="button"
                id="trip-modal-track-btn"
                data-testid="trip-modal-track-btn"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const tNo = selectedTrip.trainNo;
                  const lId = selectedTrip.lineId;
                  setSelectedTrip(null);
                  onTrackTrainOnMap(tNo, lId);
                }}
              >
                <TrainFront size={14} aria-hidden="true" />
                Lacak di Peta
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
};
