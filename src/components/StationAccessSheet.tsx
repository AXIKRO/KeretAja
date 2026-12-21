import React, { useEffect, useState } from 'react';
import {
  Accessibility,
  ArrowRight,
  Bus,
  Car,
  Clock,
  Crosshair,
  DoorOpen,
  MapPin,
  Navigation,
  TrainFront,
  X,
} from 'lucide-react';
import type {
  Station,
  StationAccessDetail,
  TrainDeparture,
  TransitConnector,
} from '@shared/types';
import { fetchStationAccess, fetchStationDepartures } from '../lib/api';
import { NearbyPanel, PlatformPanel, StationInfoRibbon, hasPlatformInfo } from './StationGuidePanels';

export interface StationAccessSheetProps {
  stationId: string | null;
  onClose: () => void;
  onFocusCoords: (lat: number, lng: number, label: string) => void;
  onSetAsOrigin: (station: Station) => void;
  onSetAsDest: (station: Station) => void;
  onOpenSchedule: (stationId: string) => void;
  initialTab?: 'platforms' | 'nearby' | null;
}

type SheetTab = 'platforms' | 'access' | 'nearby' | 'schedule';

function formatRupiah(amount: number): string {
  if (amount <= 0) return 'Gratis';
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function getConnectorModeLabel(mode: TransitConnector['mode']): string {
  switch (mode) {
    case 'TRANSJAKARTA':
      return 'TransJakarta';
    case 'JAKLINGKO':
      return 'JakLingko';
    case 'MRT':
      return 'MRT Jakarta';
    case 'LRT':
      return 'LRT Jabodebek';
    default:
      return mode;
  }
}

export const StationAccessSheet: React.FC<StationAccessSheetProps> = ({
  stationId,
  onClose,
  onFocusCoords,
  onSetAsOrigin,
  onSetAsDest,
  onOpenSchedule,
  initialTab = null,
}) => {
  const [activeTab, setActiveTab] = useState<SheetTab>('platforms');
  const [accessDetail, setAccessDetail] = useState<StationAccessDetail | null>(null);
  const [departures, setDepartures] = useState<TrainDeparture[]>([]);
  const [timeWib, setTimeWib] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!stationId) {
      setAccessDetail(null);
      setDepartures([]);
      setErrorMsg(null);
      return;
    }

    let cancelled = false;
    setActiveTab(
      initialTab === 'nearby'
        ? 'nearby'
        : hasPlatformInfo(stationId)
          ? 'platforms'
          : 'access',
    );
    setLoading(true);
    setErrorMsg(null);

    Promise.all([
      fetchStationAccess(stationId),
      fetchStationDepartures(stationId).catch(() => ({
        station: null as Station | null,
        timeWib: '',
        departures: [] as TrainDeparture[],
      })),
    ])
      .then(([accessRes, depRes]) => {
        if (cancelled) return;
        setAccessDetail(accessRes);
        setDepartures(Array.isArray(depRes?.departures) ? depRes.departures : []);
        setTimeWib(depRes?.timeWib || '');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Gagal memuat informasi akses stasiun.';
        setErrorMsg(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [stationId]);

  useEffect(() => {
    if (!stationId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [stationId, onClose]);

  if (!stationId) return null;

  const station = accessDetail?.station;

  return (
    <div
      className="sheet-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="station-sheet-title"
      data-testid="station-access-sheet"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="sheet">
        <div className="sheet-handle" aria-hidden="true" />

        <header className="sheet-header">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="chip-row" style={{ marginBottom: 6 }}>
              <span className="badge badge-neutral tabular-nums">
                {station?.id || stationId}
              </span>
              {station?.isTransferHub && (
                <span className="badge badge-safe">Stasiun Transit</span>
              )}
              {station?.serviceType === 'BOTH' && (
                <span className="badge badge-warn">KRL &amp; KA Lokal</span>
              )}
              {station?.serviceType === 'LOKAL' && (
                <span className="badge badge-warn">KA Lokal</span>
              )}
            </div>
            <h2
              id="station-sheet-title"
              style={{
                fontSize: 19,
                fontWeight: 800,
                letterSpacing: '-0.02em',
                lineHeight: 1.2,
              }}
            >
              {station ? `Stasiun ${station.name}` : `Stasiun ${stationId}`}
            </h2>
            {station && (
              <p
                style={{
                  marginTop: 3,
                  fontSize: 12.5,
                  color: 'var(--ink-secondary)',
                }}
              >
                {station.city} · Buffer masuk ±{station.defaultEntryBufferMin} mnt
              </p>
            )}
          </div>

          <button
            type="button"
            id="station-sheet-close"
            data-testid="station-sheet-close"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Tutup detail stasiun"
          >
            <X size={18} />
          </button>
        </header>

        {stationId && <StationInfoRibbon stationId={stationId} onOpen={(t) => setActiveTab(t)} />}

        <div className="sheet-tabs" role="tablist" aria-label="Detail stasiun">
          <button
            type="button"
            role="tab"
            id="sheet-tab-platforms"
            data-testid="sheet-tab-platforms"
            aria-selected={activeTab === 'platforms'}
            className={`chip ${activeTab === 'platforms' ? 'active' : ''}`}
            onClick={() => setActiveTab('platforms')}
          >
            <TrainFront size={14} aria-hidden="true" />
            <span>Peron</span>
          </button>
          <button
            type="button"
            role="tab"
            id="sheet-tab-access"
            data-testid="sheet-tab-access"
            aria-selected={activeTab === 'access'}
            className={`chip ${activeTab === 'access' ? 'active' : ''}`}
            onClick={() => setActiveTab('access')}
          >
            <DoorOpen size={14} aria-hidden="true" />
            <span>Akses</span>
          </button>
          <button
            type="button"
            role="tab"
            id="sheet-tab-nearby"
            data-testid="sheet-tab-nearby"
            aria-selected={activeTab === 'nearby'}
            className={`chip ${activeTab === 'nearby' ? 'active' : ''}`}
            onClick={() => setActiveTab('nearby')}
          >
            <MapPin size={14} aria-hidden="true" />
            <span>Fasilitas</span>
          </button>
          <button
            type="button"
            role="tab"
            id="sheet-tab-schedule"
            data-testid="sheet-tab-schedule"
            aria-selected={activeTab === 'schedule'}
            className={`chip ${activeTab === 'schedule' ? 'active' : ''}`}
            onClick={() => setActiveTab('schedule')}
          >
            <Clock size={14} aria-hidden="true" />
            <span>Jadwal</span>
          </button>
        </div>

        <div className="sheet-body">
          {loading && (activeTab === 'access' || activeTab === 'schedule') && (
            <div
              className="empty-state"
              role="status"
              style={{ flexDirection: 'row', justifyContent: 'center' }}
            >
              <span className="spinner" aria-hidden="true" />
              <span>Memuat informasi stasiun...</span>
            </div>
          )}

          {!loading && errorMsg && (activeTab === 'access' || activeTab === 'schedule') && (
            <div className="warning-banner delay" role="alert">
              {errorMsg}
            </div>
          )}

          {stationId && activeTab === 'platforms' && <PlatformPanel stationId={stationId} />}

          {stationId && activeTab === 'nearby' && <NearbyPanel stationId={stationId} />}

          {!loading && !errorMsg && accessDetail && activeTab === 'access' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              {/* Pintu Masuk & Keluar */}
              <section aria-labelledby="sec-gates">
                <h3
                  id="sec-gates"
                  className="section-title"
                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <DoorOpen size={14} aria-hidden="true" />
                  <span>Pintu Masuk &amp; Keluar</span>
                </h3>
                {accessDetail.gates.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                    Data pintu masuk belum tersedia.
                  </p>
                ) : (
                  <ul className="access-list">
                    {accessDetail.gates.map((gate) => (
                      <li
                        key={gate.id}
                        className="access-item"
                        style={{ flexDirection: 'column', alignItems: 'stretch' }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: 8,
                            flexWrap: 'wrap',
                          }}
                        >
                          <strong style={{ fontSize: 13.5, fontWeight: 700 }}>
                            {gate.label}
                          </strong>
                          <span
                            className={`badge ${
                              gate.accessible ? 'badge-safe' : 'badge-neutral'
                            }`}
                          >
                            <Accessibility size={12} aria-hidden="true" />
                            <span>
                              {gate.accessible ? 'Ramah Kursi Roda' : 'Tangga Biasa'}
                            </span>
                          </span>
                        </div>
                        {gate.notes && (
                          <p
                            style={{
                              fontSize: 12.5,
                              color: 'var(--ink-secondary)',
                              lineHeight: 1.45,
                            }}
                          >
                            {gate.notes}
                          </p>
                        )}
                        <div>
                          <button
                            type="button"
                            id={`btn-focus-gate-${gate.id}`}
                            className="btn btn-ghost btn-sm"
                            onClick={() =>
                              onFocusCoords(gate.lat, gate.lng, gate.label)
                            }
                          >
                            <Crosshair size={13} aria-hidden="true" />
                            <span>Fokus di Peta</span>
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Area Parkir */}
              <section aria-labelledby="sec-parking">
                <h3
                  id="sec-parking"
                  className="section-title"
                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <Car size={14} aria-hidden="true" />
                  <span>Area Parkir</span>
                </h3>
                {accessDetail.parking.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                    Tidak ada data parkir resmi tercatat.
                  </p>
                ) : (
                  <ul className="access-list">
                    {accessDetail.parking.map((park) => (
                      <li
                        key={park.id}
                        className="access-item"
                        style={{ flexDirection: 'column', alignItems: 'stretch' }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: 8,
                            flexWrap: 'wrap',
                          }}
                        >
                          <strong style={{ fontSize: 13.5, fontWeight: 700 }}>
                            {park.label}
                          </strong>
                          {park.parkingCapacity && (
                            <span className="badge badge-neutral">
                              {park.parkingCapacity}
                            </span>
                          )}
                        </div>
                        {park.notes && (
                          <p
                            style={{
                              fontSize: 12.5,
                              color: 'var(--ink-secondary)',
                              lineHeight: 1.45,
                            }}
                          >
                            {park.notes}
                          </p>
                        )}
                        <div>
                          <button
                            type="button"
                            id={`btn-focus-park-${park.id}`}
                            className="btn btn-ghost btn-sm"
                            onClick={() =>
                              onFocusCoords(park.lat, park.lng, park.label)
                            }
                          >
                            <Crosshair size={13} aria-hidden="true" />
                            <span>Fokus di Peta</span>
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Titik Drop-Off Ojol */}
              <section aria-labelledby="sec-ojol">
                <h3
                  id="sec-ojol"
                  className="section-title"
                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <Navigation size={14} aria-hidden="true" />
                  <span>Titik Drop-Off Ojol</span>
                </h3>
                {accessDetail.ojolDropoffs.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                    Data titik drop-off ojol belum tersedia.
                  </p>
                ) : (
                  <ul className="access-list">
                    {accessDetail.ojolDropoffs.map((drop, index) => (
                      <li
                        key={drop.id}
                        className="access-item"
                        style={{ flexDirection: 'column', alignItems: 'stretch' }}
                      >
                        <strong style={{ fontSize: 13.5, fontWeight: 700 }}>
                          {drop.label}
                        </strong>
                        {drop.notes && (
                          <p
                            style={{
                              fontSize: 12.5,
                              color: 'var(--ink-secondary)',
                              lineHeight: 1.45,
                            }}
                          >
                            {drop.notes}
                          </p>
                        )}
                        <div>
                          <button
                            type="button"
                            id={`btn-focus-ojol-${drop.id}`}
                            data-testid={
                              index === 0 ? 'focus-ojol-btn' : `focus-ojol-btn-${drop.id}`
                            }
                            className="btn btn-secondary btn-sm"
                            onClick={() =>
                              onFocusCoords(drop.lat, drop.lng, drop.label)
                            }
                          >
                            <MapPin size={13} aria-hidden="true" />
                            <span>Fokus di Peta</span>
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Konektor Transum */}
              <section aria-labelledby="sec-connectors">
                <h3
                  id="sec-connectors"
                  className="section-title"
                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <Bus size={14} aria-hidden="true" />
                  <span>Konektor Transum</span>
                </h3>
                {accessDetail.transitConnectors.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                    Belum ada konektor angkutan lanjutan terdekat yang tercatat.
                  </p>
                ) : (
                  <ul className="access-list">
                    {accessDetail.transitConnectors.map((conn) => (
                      <li key={conn.id} className="connector-card">
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            flexWrap: 'wrap',
                          }}
                        >
                          <span className="line-pill">
                            {getConnectorModeLabel(conn.mode)}
                          </span>
                          <span className="badge badge-neutral tabular-nums">
                            {conn.walkMinutes} mnt jalan · {formatRupiah(conn.baseFareIdr)}
                          </span>
                        </div>
                        <strong style={{ fontSize: 13.5, fontWeight: 700 }}>
                          {conn.stopName}
                        </strong>
                        {conn.corridors.length > 0 && (
                          <div className="chip-row">
                            {conn.corridors.map((cor) => (
                              <span
                                key={cor}
                                className="badge badge-neutral tabular-nums"
                              >
                                {cor}
                              </span>
                            ))}
                          </div>
                        )}
                        {conn.destinations && conn.destinations.length > 0 && (
                          <p
                            style={{
                              fontSize: 12,
                              color: 'var(--ink-primary)',
                              lineHeight: 1.4,
                            }}
                          >
                            Arah tujuan: {conn.destinations.slice(0, 6).join(', ')}
                            {conn.destinations.length > 6 ? ', dll.' : ''}
                          </p>
                        )}
                        {conn.notes && (
                          <p
                            style={{
                              fontSize: 12,
                              color: 'var(--ink-secondary)',
                              lineHeight: 1.4,
                            }}
                          >
                            {conn.notes}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}

          {!loading && !errorMsg && accessDetail && activeTab === 'schedule' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  6 keberangkatan terdekat {timeWib ? `mulai ${timeWib} WIB` : ''}
                </span>
                <button
                  type="button"
                  id="btn-view-all-departures"
                  data-testid="sheet-view-all-schedule-btn"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onOpenSchedule(accessDetail.station.id)}
                >
                  <span>Lihat Semua Jadwal</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              </div>

              {departures.length === 0 ? (
                <div className="empty-state">
                  Tidak ada jadwal keberangkatan tersisa hari ini dari stasiun ini.
                </div>
              ) : (
                <div className="departure-group">
                  {departures.slice(0, 6).map((dep) => (
                    <div
                      key={`${dep.trainNo}-${dep.scheduledDeparture}`}
                      className="departure-row"
                      style={{ cursor: 'default' }}
                    >
                      <span
                        className="line-pill"
                        style={{ backgroundColor: dep.colorHex }}
                      >
                        {dep.lineName.replace('Commuter Line ', '')}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13.5,
                            fontWeight: 700,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                          }}
                        >
                          <TrainFront size={13} aria-hidden="true" />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {dep.headsign}
                          </span>
                        </div>
                        <div
                          className="tabular-nums"
                          style={{
                            marginTop: 2,
                            fontSize: 12,
                            color: 'var(--ink-secondary)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                          }}
                        >
                          <span>KA {dep.trainNo}</span>
                          {dep.isDelayed && dep.delayMinutes > 0 && (
                            <span className="badge badge-danger">
                              +{dep.delayMinutes} mnt
                            </span>
                          )}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="departure-time">{dep.effectiveDeparture}</div>
                        <div className="departure-countdown">
                          {dep.countdownMin <= 0
                            ? 'Segera'
                            : `${dep.countdownMin} mnt`}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {station && (
          <footer
            className="modal-footer"
            style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                id="btn-sheet-set-origin"
                data-testid="sheet-set-origin-btn"
                className="btn btn-secondary btn-sm"
                onClick={() => onSetAsOrigin(station)}
              >
                Jadikan Asal
              </button>
              <button
                type="button"
                id="btn-sheet-set-dest"
                data-testid="sheet-set-dest-btn"
                className="btn btn-primary btn-sm"
                onClick={() => onSetAsDest(station)}
              >
                Jadikan Tujuan
              </button>
            </div>
            <button
              type="button"
              id="btn-sheet-full-schedule"
              data-testid="sheet-full-schedule-btn"
              className="btn btn-ghost btn-sm"
              onClick={() => onOpenSchedule(station.id)}
            >
              Jadwal Lengkap
            </button>
          </footer>
        )}
      </aside>
    </div>
  );
};

export default StationAccessSheet;
