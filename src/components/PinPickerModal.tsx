import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Crosshair, LocateFixed, MapPin, X } from 'lucide-react';
import type { LocationInputValue } from '@shared/types';
import { useDialog } from '../lib/interaction';

export interface PinPickerModalProps {
  isOpen: boolean;
  title: string;
  initialCenter?: { lat: number; lng: number };
  onConfirm: (loc: LocationInputValue) => void;
  onClose: () => void;
}

const DEFAULT_CENTER = { lat: -6.2088, lng: 106.8456 };

const QUICK_ANCHORS = [
  { label: 'Bundaran HI', lat: -6.1949, lng: 106.823 },
  { label: 'SCBD Sudirman', lat: -6.225, lng: 106.8095 },
  { label: 'Manggarai', lat: -6.2099, lng: 106.8502 },
  { label: 'Tanah Abang', lat: -6.1856, lng: 106.8109 },
  { label: 'Bogor Kota', lat: -6.5957, lng: 106.7906 },
  { label: 'Bekasi Kota', lat: -6.2361, lng: 106.9993 },
];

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

export const PinPickerModal: React.FC<PinPickerModalProps> = ({
  isOpen,
  title,
  initialCenter,
  onConfirm,
  onClose,
}) => {
  const startCenter = initialCenter || DEFAULT_CENTER;
  const [coords, setCoords] = useState<{ lat: number; lng: number }>(startCenter);
  const [useFallback, setUseFallback] = useState<boolean>(false);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const center = initialCenter || DEFAULT_CENTER;
    setCoords(center);
    setGpsStatus(null);
  }, [isOpen, initialCenter]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;

    if (!hasWebGLSupport() || !navigator.onLine) {
      setUseFallback(true);
      return;
    }

    const container = mapContainerRef.current;
    if (!container) return;

    setUseFallback(false);
    let loaded = false;
    let map: maplibregl.Map | null = null;

    try {
      const center = initialCenter || DEFAULT_CENTER;
      map = new maplibregl.Map({
        container,
        style: 'https://tiles.openfreemap.org/styles/positron',
        center: [center.lng, center.lat],
        zoom: 14,
        attributionControl: { compact: true },
      });

      mapRef.current = map;

      map.on('load', () => {
        loaded = true;
      });

      map.on('move', () => {
        if (!map) return;
        const c = map.getCenter();
        setCoords({
          lat: Number(c.lat.toFixed(5)),
          lng: Number(c.lng.toFixed(5)),
        });
      });

      map.on('error', () => {
        if (!loaded) {
          setUseFallback(true);
        }
      });
    } catch {
      setUseFallback(true);
    }

    return () => {
      if (map) {
        try {
          map.remove();
        } catch {
          // ignore cleanup error
        }
      }
      mapRef.current = null;
    };
  }, [isOpen, initialCenter]);

  const dialogRef = useDialog<HTMLDivElement>(isOpen, onClose);

  if (!isOpen) return null;

  const handleMoveTo = (lat: number, lng: number) => {
    const next = { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };
    setCoords(next);
    if (mapRef.current && !useFallback) {
      mapRef.current.easeTo({ center: [next.lng, next.lat], zoom: 14, duration: 400 });
    }
  };

  const handleLocateMe = () => {
    if (!navigator.geolocation) {
      setGpsStatus('GPS tidak tersedia, gunakan Jakarta Pusat sebagai titik awal.');
      handleMoveTo(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng);
      return;
    }
    setGpsStatus('Mencari lokasi Anda...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsStatus(null);
        handleMoveTo(pos.coords.latitude, pos.coords.longitude);
      },
      () => {
        setGpsStatus('Izin lokasi tidak aktif. Geser peta atau pilih titik cepat.');
      },
      { enableHighAccuracy: true, timeout: 6000 }
    );
  };

  const handleFallbackSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const lng = 106.48 + rx * (107.18 - 106.48);
    const lat = -6.08 - ry * (6.64 - 6.08);
    handleMoveTo(lat, lng);
  };

  const handleConfirm = () => {
    const lat = Number(coords.lat.toFixed(5));
    const lng = Number(coords.lng.toFixed(5));
    onConfirm({
      label: `Pin Peta (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      lat,
      lng,
      source: 'pin',
    });
  };

  const fallbackPinX = Math.max(
    12,
    Math.min(388, ((coords.lng - 106.48) / (107.18 - 106.48)) * 400)
  );
  const fallbackPinY = Math.max(
    12,
    Math.min(228, ((-6.08 - coords.lat) / (6.64 - 6.08)) * 240)
  );

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pin-picker-title"
      data-testid="pin-picker-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" ref={dialogRef} tabIndex={-1}>
        <header className="modal-header">
          <div>
            <h2
              id="pin-picker-title"
              style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}
            >
              {title}
            </h2>
            <p style={{ marginTop: 2, fontSize: 12.5, color: 'var(--ink-secondary)' }}>
              Geser peta untuk mengarahkan pin ke titik lokasi Anda.
            </p>
          </div>
          <button
            type="button"
            id="pin-picker-close"
            data-testid="pin-picker-close"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Tutup pemilih pin"
          >
            <X size={18} />
          </button>
        </header>

        <div className="modal-body">
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: 270,
              borderRadius: 'var(--radius-md)',
              overflow: 'hidden',
              border: '1px solid var(--border)',
              background: 'var(--bg-subtle)',
            }}
          >
            {!useFallback ? (
              <>
                <div
                  ref={mapContainerRef}
                  style={{ width: '100%', height: '100%' }}
                  aria-label="Peta pemilih koordinat"
                />
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    transform: 'translate(-50%, -100%)',
                    pointerEvents: 'none',
                    color: '#D11A34',
                    filter: 'drop-shadow(0 2px 6px rgba(17,24,39,0.28))',
                    zIndex: 10,
                  }}
                >
                  <MapPin size={32} strokeWidth={2.4} />
                </div>
              </>
            ) : (
              <svg
                viewBox="0 0 400 240"
                style={{ width: '100%', height: '100%', cursor: 'crosshair' }}
                onClick={handleFallbackSvgClick}
                role="img"
                aria-label="Ketuk area Jabodetabek untuk memilih koordinat pin"
              >
                <rect x="0" y="0" width="400" height="240" fill="#f3f1ec" />
                <g stroke="#e2dfd7" strokeWidth="1">
                  <line x1="0" y1="60" x2="400" y2="60" />
                  <line x1="0" y1="120" x2="400" y2="120" />
                  <line x1="0" y1="180" x2="400" y2="180" />
                  <line x1="100" y1="0" x2="100" y2="240" />
                  <line x1="200" y1="0" x2="200" y2="240" />
                  <line x1="300" y1="0" x2="300" y2="240" />
                </g>
                {QUICK_ANCHORS.map((anchor) => {
                  const ax = ((anchor.lng - 106.48) / (107.18 - 106.48)) * 400;
                  const ay = ((-6.08 - anchor.lat) / (6.64 - 6.08)) * 240;
                  return (
                    <g key={anchor.label}>
                      <circle cx={ax} cy={ay} r={3.5} fill="#6b7280" />
                      <text
                        x={ax + 6}
                        y={ay + 3}
                        fontSize="9"
                        fill="#4b5563"
                        fontFamily="var(--font-sans)"
                      >
                        {anchor.label}
                      </text>
                    </g>
                  );
                })}
                <g transform={`translate(${fallbackPinX}, ${fallbackPinY})`}>
                  <circle r="11" fill="rgba(209, 26, 52, 0.16)" />
                  <circle r="5" fill="#D11A34" stroke="#ffffff" strokeWidth="2" />
                </g>
              </svg>
            )}

            <button
              type="button"
              id="pin-picker-gps"
              data-testid="pin-picker-gps"
              className="btn btn-secondary btn-sm"
              style={{
                position: 'absolute',
                right: 10,
                bottom: 10,
                zIndex: 12,
                boxShadow: 'var(--shadow-sm)',
              }}
              onClick={handleLocateMe}
            >
              <LocateFixed size={14} aria-hidden="true" />
              <span>Lokasi Saya</span>
            </button>
          </div>

          <div className="chip-row">
            {QUICK_ANCHORS.map((anchor) => (
              <button
                key={anchor.label}
                type="button"
                className="chip"
                onClick={() => handleMoveTo(anchor.lat, anchor.lng)}
              >
                {anchor.label}
              </button>
            ))}
          </div>

          {useFallback && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 10,
              }}
            >
              <label className="input-group">
                <span className="input-label">Latitude</span>
                <input
                  id="pin-manual-lat"
                  type="number"
                  step="0.0001"
                  className="input-field tabular-nums"
                  value={coords.lat}
                  onChange={(e) =>
                    setCoords((prev) => ({
                      ...prev,
                      lat: Number(e.target.value) || prev.lat,
                    }))
                  }
                />
              </label>
              <label className="input-group">
                <span className="input-label">Longitude</span>
                <input
                  id="pin-manual-lng"
                  type="number"
                  step="0.0001"
                  className="input-field tabular-nums"
                  value={coords.lng}
                  onChange={(e) =>
                    setCoords((prev) => ({
                      ...prev,
                      lng: Number(e.target.value) || prev.lng,
                    }))
                  }
                />
              </label>
            </div>
          )}

          {gpsStatus && (
            <p style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>{gpsStatus}</p>
          )}
        </div>

        <footer
          className="modal-footer"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}
        >
          <div
            className="tabular-nums"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontFamily: 'var(--font-mono)',
              fontSize: 12.5,
              color: 'var(--ink-secondary)',
            }}
          >
            <Crosshair size={14} aria-hidden="true" />
            <span>
              {coords.lat.toFixed(5)}, {coords.lng.toFixed(5)}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              id="pin-picker-cancel"
              className="btn btn-ghost btn-sm"
              onClick={onClose}
            >
              Batal
            </button>
            <button
              type="button"
              id="pin-picker-confirm"
              data-testid="pin-picker-confirm"
              className="btn btn-primary btn-sm"
              onClick={handleConfirm}
            >
              Gunakan Titik Ini
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};

export default PinPickerModal;
