import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Link2, MapPin, Navigation, Search, X } from 'lucide-react';
import type { GeoSearchResult, LocationInputValue, SavedPlace } from '@shared/types';
import { parseGoogleMapsUrl, searchGeoPlaces } from '../lib/api';
import { useKept } from '../lib/navigation';
import { announce, useCombobox } from '../lib/interaction';
import { ScrollStrip } from './ScrollStrip';

export interface LocationInputProps {
  id: string;
  testId?: string;
  label: string;
  placeholder: string;
  value: LocationInputValue | null;
  onChange: (val: LocationInputValue | null) => void;
  savedPlaces: SavedPlace[];
  onOpenPinPicker: () => void;
  compact?: boolean;
}

const GMAPS_URL_PATTERN =
  /^https?:\/\/(?:maps\.app\.goo\.gl\/|(?:www\.)?google\.com\/maps|maps\.google\.com\/|goo\.gl\/maps\/)/i;

function isLikelyGoogleMapsUrl(text: string): boolean {
  const trimmed = text.trim();
  return GMAPS_URL_PATTERN.test(trimmed);
}

function sourceTagLabel(source?: LocationInputValue['source'] | GeoSearchResult['source']): string {
  switch (source) {
    case 'station':
      return 'Stasiun';
    case 'landmark':
      return 'Area';
    case 'google_maps_link':
      return 'Google Maps';
    case 'gps':
      return 'GPS';
    case 'pin':
      return 'Pin Peta';
    case 'saved':
      return 'Tersimpan';
    default:
      return 'Alamat';
  }
}

export const LocationInput: React.FC<LocationInputProps> = ({
  id,
  testId,
  label,
  placeholder,
  value,
  onChange,
  savedPlaces,
  onOpenPinPicker,
  compact = false,
}) => {
  const baseTestId = testId || id;
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Kept so text typed but not yet picked survives a tab switch.
  const [query, setQuery] = useKept<string>(`location.${id}`, value?.label || '');
  const [open, setOpen] = useState<boolean>(false);
  const [results, setResults] = useState<GeoSearchResult[]>([]);
  const [searching, setSearching] = useState<boolean>(false);
  const [resolvingLink, setResolvingLink] = useState<boolean>(false);
  const [locatingGps, setLocatingGps] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const expanded = open && !resolvingLink;
  const combo = useCombobox(`${id}-listbox`, expanded, setOpen);
  const optionProps = (optionId: string) => ({
    id: optionId,
    role: 'option',
    tabIndex: -1,
    'aria-selected': combo.activeId === optionId,
  });

  useEffect(() => {
    if (errorMsg) announce(errorMsg);
  }, [errorMsg]);

  // Mirror a chosen value into the box. When the value is cleared because the user
  // started typing, keep their text: resetting it here wiped the first keystroke.
  const clearedByTypingRef = useRef(false);
  const hadValueRef = useRef(Boolean(value));
  useEffect(() => {
    if (value) {
      setQuery(value.label);
      setErrorMsg(null);
    } else if (hadValueRef.current && !clearedByTypingRef.current) {
      setQuery('');
    }
    hadValueRef.current = Boolean(value);
    clearedByTypingRef.current = false;
  }, [value?.label, value?.lat, value?.lng, value?.stationId]);

  useEffect(() => {
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || !trimmed || trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }

    if (value && trimmed === value.label) {
      return;
    }

    if (isLikelyGoogleMapsUrl(trimmed)) {
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await searchGeoPlaces(trimmed);
        if (!cancelled) {
          setResults(res.results || []);
          setErrorMsg(null);
          const found = res.results?.length || 0;
          announce(found ? `${found} lokasi ditemukan.` : 'Lokasi tidak ditemukan.');
        }
      } catch (err) {
        if (!cancelled) {
          setResults([]);
          setErrorMsg(err instanceof Error ? err.message : 'Pencarian lokasi gagal.');
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open, value]);

  const handleResolveGoogleMapsLink = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!isLikelyGoogleMapsUrl(trimmed)) return;

    setResolvingLink(true);
    setErrorMsg(null);
    try {
      const parsed = await parseGoogleMapsUrl(trimmed);
      onChange({
        label: parsed.label,
        lat: parsed.lat,
        lng: parsed.lng,
        source: 'google_maps_link',
      });
      setQuery(parsed.label);
      setOpen(false);
      setResults([]);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Tautan Google Maps tidak dapat dibaca. Coba salin tautan penuh atau tandai di peta.',
      );
    } finally {
      setResolvingLink(false);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextText = e.target.value;
    setQuery(nextText);
    setErrorMsg(null);
    setOpen(true);
    combo.reset();

    if (value && nextText !== value.label) {
      clearedByTypingRef.current = true;
      onChange(null);
    }

    if (isLikelyGoogleMapsUrl(nextText)) {
      void handleResolveGoogleMapsLink(nextText);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    if (pasted && isLikelyGoogleMapsUrl(pasted)) {
      e.preventDefault();
      setQuery(pasted.trim());
      setOpen(false);
      void handleResolveGoogleMapsLink(pasted.trim());
    }
  };

  const handleUseGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setErrorMsg('Peramban tidak mendukung akses lokasi GPS.');
      return;
    }
    setLocatingGps(true);
    setErrorMsg(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingGps(false);
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const nextVal: LocationInputValue = {
          label: 'Lokasi Saat Ini (GPS)',
          lat,
          lng,
          source: 'gps',
        };
        onChange(nextVal);
        setQuery(nextVal.label);
        setOpen(false);
      },
      () => {
        setLocatingGps(false);
        setErrorMsg('Izin lokasi ditolak atau GPS tidak tersedia.');
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  };

  const handleSelectGeoResult = (item: GeoSearchResult) => {
    onChange({
      label: item.label,
      lat: item.lat,
      lng: item.lng,
      stationId: item.stationId,
      source: item.source,
    });
    setQuery(item.label);
    setOpen(false);
    setErrorMsg(null);
  };

  const handleSelectSavedPlace = (place: SavedPlace) => {
    onChange({
      label: place.label,
      lat: place.lat,
      lng: place.lng,
      stationId: place.preferredStationId,
      source: 'saved',
    });
    setQuery(place.label);
    setOpen(false);
    setErrorMsg(null);
  };

  const handleClear = () => {
    setQuery('');
    onChange(null);
    setResults([]);
    setErrorMsg(null);
    setOpen(true);
  };

  return (
    <div className={`input-group location-field${compact ? ' is-compact' : ''}`} ref={containerRef}>
      {!compact && (
        <div className="input-label">
          <label htmlFor={`${id}-input`}>{label}</label>
          {value && (
            <span
              className="badge badge-neutral"
              data-testid={`${baseTestId}-source-badge`}
            >
              {value.source === 'google_maps_link' && <Link2 size={11} aria-hidden="true" />}
              {sourceTagLabel(value.source)}
            </span>
          )}
        </div>
      )}

      {compact && (
        <label htmlFor={`${id}-input`} className="sr-only">
          {label}
        </label>
      )}

      {compact && value && (value.source === 'google_maps_link' || value.source === 'gps' || value.source === 'pin') && (
        <span
          className="badge badge-info"
          data-testid={`${baseTestId}-source-badge`}
          style={{ alignSelf: 'flex-start', marginTop: 2, fontSize: 10, padding: '2px 7px' }}
        >
          {value.source === 'google_maps_link' && <Link2 size={10} aria-hidden="true" />}
          {sourceTagLabel(value.source)}
        </span>
      )}

      <div className="location-input-wrap">
        <input
          id={`${id}-input`}
          data-testid={`${baseTestId}-input`}
          type="text"
          className="input-field"
          value={query}
          placeholder={placeholder}
          autoComplete="off"
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          {...combo.inputProps}
          onChange={handleInputChange}
          onPaste={handlePaste}
        />

        <div className="location-inline-actions">
          {query && (
            <button
              type="button"
              id={`${id}-clear-btn`}
              data-testid={`${baseTestId}-clear-btn`}
              className="btn btn-ghost btn-icon"
              onClick={handleClear}
              aria-label={`Hapus ${label}`}
              title="Hapus lokasi"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            id={`${id}-pin-toolbar-btn`}
            data-testid={`${baseTestId}-pin-btn`}
            className="btn btn-ghost btn-icon"
            onClick={() => {
              setOpen(false);
              onOpenPinPicker();
            }}
            aria-label={`Tandai ${label} di peta`}
            title="Tandai di Peta"
          >
            <MapPin size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            id={`${id}-gps-btn`}
            data-testid={`${baseTestId}-gps-btn`}
            className="btn btn-ghost btn-icon"
            onClick={handleUseGps}
            disabled={locatingGps}
            aria-label={`Gunakan GPS untuk ${label}`}
            title="Gunakan Lokasi GPS"
          >
            {locatingGps ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <Crosshair size={14} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {!compact && savedPlaces.length > 0 && (
        <ScrollStrip className="scroll-chip-row">
          {savedPlaces.slice(0, 4).map((place) => {
            const isActive =
              value?.source === 'saved' &&
              value.label === place.label &&
              Math.abs(value.lat - place.lat) < 0.0001;
            return (
              <button
                key={place.id}
                type="button"
                id={`${id}-saved-${place.id}`}
                data-testid={`${baseTestId}-saved-${place.id}`}
                className={`chip${isActive ? ' active' : ''}`}
                onClick={() => handleSelectSavedPlace(place)}
              >
                {place.label}
              </button>
            );
          })}
        </ScrollStrip>
      )}

      {resolvingLink && (
        <div
          className="timeline-sub"
          style={{ display: 'flex', alignItems: 'center', gap: 8, paddingBottom: 4 }}
          data-testid={`${baseTestId}-resolving`}
        >
          <span className="spinner" aria-hidden="true" />
          Membaca koordinat dari tautan Google Maps...
        </div>
      )}

      {errorMsg && (
        <div
          className="warning-banner delay"
          style={{ padding: '7px 10px', fontSize: 12, marginBottom: 4 }}
          data-testid={`${baseTestId}-error`}
        >
          {errorMsg}
        </div>
      )}

      {expanded && (
        <div className="location-dropdown" data-testid={`${baseTestId}-dropdown`}>
          <div role="listbox" id={`${id}-listbox`} aria-label={`Pilihan lokasi untuk ${label}`}>
          {savedPlaces.length > 0 && query.trim().length < 2 && (
            <>
              <div role="presentation" className="section-title" style={{ margin: '4px 10px 4px', fontSize: 12 }}>
                Tempat Tersimpan
              </div>
              {savedPlaces.slice(0, 4).map((place) => (
                <button
                  key={`dd-${place.id}`}
                  type="button"
                  {...optionProps(`${id}-${compact ? 'saved' : 'dd-saved'}-${place.id}`)}
                  data-testid={`${baseTestId}-${compact ? 'saved' : 'dd-saved'}-${place.id}`}
                  className="location-option"
                  onClick={() => handleSelectSavedPlace(place)}
                >
                  <div>
                    <div className="location-option-title">{place.label}</div>
                    <div className="location-option-sub">{place.address}</div>
                  </div>
                  <span className="badge badge-neutral">Tersimpan</span>
                </button>
              ))}
              <div role="presentation" className="divider" style={{ margin: '6px 0' }} />
            </>
          )}

          <button
            type="button"
            {...optionProps(`${id}-dropdown-pin-btn`)}
            data-testid={`${baseTestId}-dropdown-pin-btn`}
            className="location-option"
            onClick={() => {
              setOpen(false);
              // This option disappears with the list, so the picker returns focus to the pin button.
              document.getElementById(`${id}-pin-toolbar-btn`)?.focus();
              onOpenPinPicker();
            }}
          >
            <div>
              <div className="location-option-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <MapPin size={14} aria-hidden="true" />
                Tandai di Peta
              </div>
              <div className="location-option-sub">
                Geser pin langsung ke titik lokasi yang tepat
              </div>
            </div>
            <span className="badge badge-neutral">Peta</span>
          </button>

          <button
            type="button"
            {...optionProps(`${id}-dropdown-gps-btn`)}
            data-testid={`${baseTestId}-dropdown-gps-btn`}
            className="location-option"
            onClick={handleUseGps}
          >
            <div>
              <div className="location-option-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Navigation size={14} aria-hidden="true" />
                Gunakan Lokasi Saat Ini (GPS)
              </div>
              <div className="location-option-sub">
                Deteksi posisi terdekat secara otomatis
              </div>
            </div>
            <span className="badge badge-neutral">GPS</span>
          </button>

          {!searching &&
            results.map((item, idx) => (
              <button
                key={`${item.label}-${item.lat}-${item.lng}-${idx}`}
                type="button"
                {...optionProps(`${id}-option-${idx}`)}
                data-testid={`${baseTestId}-option-${idx}`}
                className="location-option"
                onClick={() => handleSelectGeoResult(item)}
              >
                <div>
                  <div className="location-option-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Search size={13} aria-hidden="true" />
                    {item.label}
                  </div>
                  <div className="location-option-sub">{item.subtitle}</div>
                </div>
                <span className="badge badge-neutral">{sourceTagLabel(item.source)}</span>
              </button>
            ))}

          </div>

          {searching && (
            <div
              style={{
                padding: '10px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                color: 'var(--ink-secondary)',
              }}
            >
              <span className="spinner" aria-hidden="true" />
              Mencari stasiun &amp; alamat...
            </div>
          )}

          {!searching &&
            query.trim().length >= 2 &&
            results.length === 0 &&
            !(value && query.trim() === value.label) &&
            !isLikelyGoogleMapsUrl(query.trim()) && (
              <div
                style={{
                  padding: '10px 12px',
                  fontSize: 12.5,
                  color: 'var(--ink-secondary)',
                }}
              >
                Lokasi tidak ditemukan. Coba ketik nama stasiun terdekat, tempel tautan Google Maps, atau gunakan Tandai di Peta.
              </div>
            )}
        </div>
      )}
    </div>
  );
};
