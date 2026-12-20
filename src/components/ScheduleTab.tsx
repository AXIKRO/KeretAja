import React, { useCallback, useEffect, useMemo, useState } from 'react';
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

export interface ScheduleTabProps {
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

export const ScheduleTab: React.FC<ScheduleTabProps> = ({
  stations,
  lines,
  isOffline,
  initialStationId,
  onConsumeInitialStation,
  onTrackTrainOnMap,
  onPlanFromStation,
}) => {
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() =>
    getFavoriteStationIds(),
  );
  const [selectedStationId, setSelectedStationId] = useState<string>(() => {
    if (initialStationId) return initialStationId;
    const favs = getFavoriteStationIds();
    return favs[0] || 'THB';
  });

  const [stationSearch, setStationSearch] = useState<string>('');
  const [searchFocused, setSearchFocused] = useState<boolean>(false);
  const [nearbyStations, setNearbyStations] = useState<Station[]>([]);
  const [loadingNearby, setLoadingNearby] = useState<boolean>(false);

  const [queryTime, setQueryTime] = useState<string>(() => formatWibClockHHMM());
  const [selectedDirection, setSelectedDirection] = useState<string>('ALL');

  const [departures, setDepartures] = useState<TrainDeparture[]>([]);
  const [servedFromCache, setServedFromCache] = useState<boolean>(false);
  const [cachedSavedAt, setCachedSavedAt] = useState<string | null>(null);
  const [hasCacheCopy, setHasCacheCopy] = useState<boolean>(false);
  const [loadingDeps, setLoadingDeps] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedTrip, setSelectedTrip] = useState<TripDetail | null>(null);
  const [loadingTrip, setLoadingTrip] = useState<boolean>(false);
  const [tripError, setTripError] = useState<string | null>(null);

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
    async (stationId: string, timeStr: string) => {
      if (!stationId) return;
      setLoadingDeps(true);
      setErrorMsg(null);

      // Check existing cache first so we know whether offline copy exists
      const cached = await getCachedStationDepartures(stationId);
      if (cached) {
        setHasCacheCopy(true);
      }

      if (isOffline) {
        if (cached) {
          setDepartures(cached.departures);
          setServedFromCache(true);
          setCachedSavedAt(cached.savedAt);
          setHasCacheCopy(true);
        } else {
          setDepartures([]);
          setServedFromCache(false);
          setErrorMsg(
            'Mode offline aktif dan jadwal stasiun ini belum tersimpan di perangkat.',
          );
        }
        setLoadingDeps(false);
        return;
      }

      try {
        const res = await fetchStationDepartures(stationId, timeStr);
        setDepartures(res.departures);
        setServedFromCache(false);
        setCachedSavedAt(null);
        await cacheStationDepartures(stationId, {
          station: res.station,
          timeWib: res.timeWib,
          departures: res.departures,
        });
        setHasCacheCopy(true);
      } catch (err) {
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
        setLoadingDeps(false);
      }
    },
    [isOffline],
  );

  useEffect(() => {
    if (!selectedStationId) return;
    void loadDepartures(selectedStationId, queryTime);
  }, [selectedStationId, queryTime, loadDepartures]);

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
            handleSelectStation(res.stations[0].id);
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
      setSelectedTrip(detail);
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
    if (!q) return stations.slice(0, 10);
    return stations
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.id.toLowerCase().includes(q) ||
          s.city.toLowerCase().includes(q),
      )
      .slice(0, 12);
  }, [stations, stationSearch]);

  const directionGroups = useMemo(() => {
    const groups = new Set<string>();
    for (const dep of departures) {
      if (dep.directionGroup) groups.add(dep.directionGroup);
    }
    return Array.from(groups);
  }, [departures]);

  const filteredDepartures = useMemo(() => {
    if (selectedDirection === 'ALL') return departures;
    return departures.filter((d) => d.directionGroup === selectedDirection);
  }, [departures, selectedDirection]);

  const isFavorite = selectedStation ? favoriteIds.includes(selectedStation.id) : false;

  return (
    <section aria-labelledby="schedule-heading" className="view-container planner-form-stack">
      <header className="view-header" style={{ marginBottom: 4 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <h1 id="schedule-heading" className="view-title">
              Jadwal Stasiun
            </h1>
            <p className="view-subtitle">
              Papan keberangkatan KRL &amp; KA Lokal dengan dukungan simpan offline
            </p>
          </div>

          <span
            className={`badge ${isOffline || servedFromCache ? 'badge-warn' : 'badge-safe'}`}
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
                  ? 'Data Jadwal GAPEKA · Tersimpan Offline'
                  : 'Data Jadwal GAPEKA'}
              </>
            )}
          </span>
        </div>
      </header>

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
              placeholder="Cari nama stasiun (mis. Tanah Abang, Manggarai, Bogor)..."
              value={stationSearch}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => {
                window.setTimeout(() => setSearchFocused(false), 180);
              }}
              onChange={(e) => {
                setStationSearch(e.target.value);
                setSearchFocused(true);
              }}
            />
            <div className="location-inline-actions">
              <Search size={15} color="var(--ink-muted)" aria-hidden="true" />
            </div>
          </div>

          {searchFocused && matchingStations.length > 0 && (
            <div
              className="location-dropdown"
              role="listbox"
              aria-label="Daftar stasiun"
              data-testid="schedule-station-dropdown"
            >
              {matchingStations.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  id={`schedule-station-opt-${st.id}`}
                  data-testid={`schedule-station-opt-${st.id}`}
                  className="location-option"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelectStation(st.id);
                  }}
                >
                  <div>
                    <div className="location-option-title">
                      {st.name} ({st.id})
                    </div>
                    <div className="location-option-sub">
                      {st.city} ·{' '}
                      {st.lines
                        .map((lid) => lineMap.get(lid)?.shortName || lid)
                        .join(', ')}
                    </div>
                  </div>
                  <span className="badge badge-neutral">{st.serviceType}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Favorite & Nearby Station Chips */}
        <div className="chip-row" aria-label="Stasiun favorit dan terdekat">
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

          {nearbyStations
            .filter((s) => !favoriteIds.includes(s.id))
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
        </div>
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
                  {selectedStation.id}
                </span>
                {selectedStation.isTransferHub && (
                  <span className="badge badge-safe">Stasiun Transit</span>
                )}
              </div>
              <div className="timeline-sub" style={{ marginTop: 4 }}>
                {selectedStation.city} · Lintas:{' '}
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
                {isFavorite ? 'Tersimpan' : 'Favoritkan'}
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
                  Rencanakan Dari Sini
                </button>
              )}
            </div>
          </div>

          <div className="divider" style={{ margin: '4px 0' }} />

          {/* Time & Refresh Controls */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div className="input-row">
              <label htmlFor="schedule-time-input" className="input-label" style={{ whiteSpace: 'nowrap' }}>
                <Clock size={14} aria-hidden="true" />
                Mulai Pukul
              </label>
              <input
                id="schedule-time-input"
                data-testid="schedule-time-input"
                type="time"
                className="input-field tabular-nums"
                style={{ width: 120, padding: '6px 10px' }}
                value={queryTime}
                onChange={(e) => setQueryTime(e.target.value)}
              />
              <button
                type="button"
                id="schedule-now-btn"
                data-testid="schedule-now-btn"
                className="btn btn-secondary btn-sm"
                onClick={() => setQueryTime(formatWibClockHHMM())}
              >
                Sekarang
              </button>
            </div>

            <button
              type="button"
              id="schedule-refresh-btn"
              data-testid="schedule-refresh-btn"
              className="btn btn-ghost btn-sm"
              onClick={() => void loadDepartures(selectedStation.id, queryTime)}
              disabled={loadingDeps}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Muat Ulang
            </button>
          </div>

          {/* Direction Filter Chips */}
          {directionGroups.length > 0 && (
            <div className="chip-row" role="group" aria-label="Filter arah perjalanan">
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
            </div>
          )}
        </div>
      )}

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
        <div role="alert" className="warning-banner delay" data-testid="schedule-error">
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
            Tidak ada jadwal keberangkatan setelah pukul {queryTime} WIB
          </div>
          <p style={{ fontSize: 13 }}>
            Coba ubah jam mulai ke pagi hari (mis. 05:00) atau pilih arah lain.
          </p>
        </div>
      ) : (
        <div className="departure-group" data-testid="schedule-departure-board">
          {filteredDepartures.map((dep, idx) => (
            <button
              key={`${dep.trainNo}-${dep.scheduledDeparture}-${idx}`}
              type="button"
              id={`departure-row-${dep.trainNo}`}
              data-testid={`departure-row-${dep.trainNo}`}
              className="departure-row"
              onClick={() => void handleOpenTripModal(dep)}
            >
              <div>
                <div className="departure-time">{dep.effectiveDeparture}</div>
                {dep.isDelayed && dep.scheduledDeparture !== dep.effectiveDeparture && (
                  <div
                    className="tabular-nums"
                    style={{
                      fontSize: 11,
                      color: 'var(--ink-muted)',
                      textDecoration: 'line-through',
                    }}
                  >
                    {dep.scheduledDeparture}
                  </div>
                )}
              </div>

              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <span
                    className="line-pill"
                    style={{ backgroundColor: dep.colorHex }}
                  >
                    {dep.lineName.replace('Commuter Line ', '')}
                  </span>
                  <span
                    className="tabular-nums"
                    style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-secondary)' }}
                  >
                    KA {dep.trainNo}
                  </span>
                  {dep.delayMinutes > 0 && (
                    <span className="badge badge-danger tabular-nums">
                      +{dep.delayMinutes} mnt
                    </span>
                  )}
                </div>

                <div
                  style={{
                    marginTop: 4,
                    fontSize: 14,
                    fontWeight: 700,
                    color: 'var(--ink-primary)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  Arah {dep.headsign}
                </div>

                <div className="timeline-sub" style={{ fontSize: 11.5 }}>
                  {dep.stopsCount} stasiun · Tiba tujuan {dep.estimatedArrivalTerminus} ·{' '}
                  {dep.dataSource}
                </div>
              </div>

              <div className="departure-countdown">
                {dep.countdownMin <= 0 ? 'Segera' : `${dep.countdownMin} mnt`}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Trip Stop-by-Stop Modal */}
      {selectedTrip && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="trip-modal-title"
          data-testid="trip-detail-modal"
          onClick={() => setSelectedTrip(null)}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span
                    className="line-pill"
                    style={{ backgroundColor: selectedTrip.colorHex }}
                  >
                    {selectedTrip.lineName}
                  </span>
                  <span className="badge badge-neutral tabular-nums">
                    KA {selectedTrip.trainNo}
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
                <div className="stop-list" data-testid="trip-stops-list">
                  {selectedTrip.stops.map((stop) => (
                    <div
                      key={`${stop.stationId}-${stop.stopSequence}`}
                      className={`stop-item${stop.passed ? ' passed' : ''}${
                        stop.isCurrent ? ' current' : ''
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
                          backgroundColor: stop.isCurrent
                            ? selectedTrip.colorHex
                            : stop.passed
                              ? 'var(--border-strong)'
                              : 'var(--bg-surface)',
                          border: `2px solid ${
                            stop.passed ? 'var(--border-strong)' : selectedTrip.colorHex
                          }`,
                          display: 'inline-block',
                        }}
                      />

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span>{stop.stationName}</span>
                        {stop.isCurrent && (
                          <span className="badge badge-safe">Posisi Saat Ini</span>
                        )}
                      </div>
                    </div>
                  ))}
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
        </div>
      )}
    </section>
  );
};
