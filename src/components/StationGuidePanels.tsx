import React from 'react';
import { ArrowUpDown, Banknote, ExternalLink, Info, ParkingSquare, ShoppingBasket, TrainFront, Bath, Accessibility } from 'lucide-react';
import platformsData from '../../data/station_platforms.json';
import amenitiesData from '../../data/station_amenities.json';
import facilitiesData from '../../data/station_facilities.json';
import { ScrollStrip } from './ScrollStrip';

interface TrackInfo {
  track: string;
  direction: string;
}

interface TransferCarInfo {
  forDirection: string;
  car: string;
  note?: string;
  sourceUrl: string;
}

interface StationPlatformEntry {
  tracks: TrackInfo[];
  transferCars: TransferCarInfo[];
  sourceUrl: string;
}

interface AmenityItem {
  name: string | null;
  brand: string | null;
  lat: number;
  lng: number;
  distM: number;
}

type AmenityCategory = 'atm' | 'minimarket' | 'motorParking';

const PLATFORMS = (platformsData as { stations: Record<string, StationPlatformEntry> }).stations;
const AMENITIES = (amenitiesData as { stations: Record<string, Partial<Record<AmenityCategory, AmenityItem[]>>> })
  .stations;

type FacilityKey = 'elevator' | 'escalator' | 'toilets';
const FACILITIES = (facilitiesData as { stations: Record<string, Partial<Record<FacilityKey, number>>> }).stations;

export function hasPlatformInfo(stationId: string): boolean {
  return Boolean(PLATFORMS[stationId]?.tracks?.length);
}

/** Per-track directions, so riders know which platform to stand on. */
export const PlatformPanel: React.FC<{ stationId: string }> = ({ stationId }) => {
  const entry = PLATFORMS[stationId];
  if (!entry || entry.tracks.length === 0) {
    return (
      <div className="empty-state" data-testid="platform-empty">
        Belum ada data jalur untuk stasiun ini. Ikuti papan petunjuk di stasiun.
      </div>
    );
  }
  return (
    <div className="guide-stack" data-testid="platform-panel">
      <ul className="track-list">
        {entry.tracks.map((t) => (
          <li key={`${t.track}-${t.direction}`} className="track-row">
            <span className="track-badge" aria-label={`Jalur ${t.track}`}>
              {t.track}
            </span>
            <span className="track-direction">{t.direction}</span>
          </li>
        ))}
      </ul>

      {entry.transferCars.length > 0 ? (
        <section>
          <div className="section-title">Gerbong dekat tangga transit</div>
          <ul className="track-list">
            {entry.transferCars.map((c) => (
              <li key={`${c.forDirection}-${c.car}`} className="track-row">
                <span className="track-direction">
                  <strong>{c.car}</strong> untuk {c.forDirection}
                  {c.note ? ` · ${c.note}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="data-note">
          <Info size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            Posisi gerbong terdekat tangga transit belum kami tampilkan karena belum ada sumber yang
            bisa dipercaya.
          </span>
        </p>
      )}

      <p className="guide-source">
        Sumber: tabel tata letak di{' '}
        <a href={entry.sourceUrl} target="_blank" rel="noopener noreferrer">
          Wikipedia <ExternalLink size={11} aria-hidden="true" style={{ display: 'inline' }} />
        </a>
        . Pola jalur bisa berubah; papan di stasiun yang berlaku.
      </p>
    </div>
  );
};

const CATEGORY_META: Record<AmenityCategory, { title: string; icon: React.ReactNode }> = {
  minimarket: { title: 'Minimarket', icon: <ShoppingBasket size={15} aria-hidden="true" /> },
  atm: { title: 'ATM', icon: <Banknote size={15} aria-hidden="true" /> },
  motorParking: { title: 'Parkir motor', icon: <ParkingSquare size={15} aria-hidden="true" /> },
};

function amenityLabel(item: AmenityItem, category: AmenityCategory): string {
  if (item.name && item.brand && item.name !== item.brand) return `${item.name} (${item.brand})`;
  return item.name || item.brand || CATEGORY_META[category].title;
}

/** Minimarkets, ATMs and motorcycle parking within 300 m, from OpenStreetMap. */
export const NearbyPanel: React.FC<{ stationId: string }> = ({ stationId }) => {
  const entry = AMENITIES[stationId];
  const categories = (['minimarket', 'atm', 'motorParking'] as AmenityCategory[]).filter(
    (c) => entry?.[c]?.length,
  );
  const fac = FACILITIES[stationId] || {};
  return (
    <div className="guide-stack" data-testid="nearby-panel">
      <section>
        <div className="section-title guide-cat-title">
          <Accessibility size={15} aria-hidden="true" />
          Di dalam stasiun
        </div>
        <ul className="amenity-list">
          <li className="amenity-row">
            <span>Lift</span>
            <span className={`amenity-count${fac.elevator ? '' : ' is-unknown'}`}>{fac.elevator ? `${fac.elevator} tercatat` : 'Belum terdata'}</span>
          </li>
          <li className="amenity-row">
            <span>Eskalator</span>
            <span className={`amenity-count${fac.escalator ? '' : ' is-unknown'}`}>{fac.escalator ? `${fac.escalator} tercatat` : 'Belum terdata'}</span>
          </li>
          <li className="amenity-row">
            <span>Toilet</span>
            <span className={`amenity-count${fac.toilets ? '' : ' is-unknown'}`}>{fac.toilets ? `${fac.toilets} tercatat` : 'Belum terdata'}</span>
          </li>
        </ul>
      </section>
      {categories.length === 0 ? (
        <div className="empty-state">Belum ada data fasilitas dalam 300 m dari stasiun ini.</div>
      ) : (
        categories.map((cat) => (
          <section key={cat}>
            <div className="section-title guide-cat-title">
              {CATEGORY_META[cat].icon}
              {CATEGORY_META[cat].title}
            </div>
            <ul className="amenity-list">
              {entry![cat]!.slice(0, 5).map((item) => (
                <li key={`${item.lat},${item.lng}`} className="amenity-row">
                  <span>{amenityLabel(item, cat)}</span>
                  <a
                    className="amenity-dist"
                    href={`https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lng}&travelmode=walking`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {item.distM} m
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <p className="guide-source">
        Data dari OpenStreetMap: fasilitas sekitar dalam radius 300 m, lift dan eskalator dalam 200 m. Bisa belum
        lengkap; "belum terdata" bukan berarti tidak ada. KeretAja tidak berafiliasi dengan
        atau disponsori oleh merek mana pun yang tampil di sini.
      </p>
    </div>
  );
};

export type RibbonTarget = 'platforms' | 'nearby';

function nearest(stationId: string, cat: AmenityCategory): AmenityItem | null {
  const list = AMENITIES[stationId]?.[cat];
  return list && list.length ? list[0] : null;
}

/**
 * One strip with everything a rider checks about a station: platforms, shops, cash, parking,
 * lifts. Each chip opens the matching detail.
 */
export const StationInfoRibbon: React.FC<{
  stationId: string;
  onOpen?: (target: RibbonTarget) => void;
  compact?: boolean;
}> = ({ stationId, onOpen, compact = false }) => {
  const tracks = PLATFORMS[stationId]?.tracks?.length || 0;
  const mini = nearest(stationId, 'minimarket');
  const atm = nearest(stationId, 'atm');
  const park = nearest(stationId, 'motorParking');
  const fac = FACILITIES[stationId] || {};

  const chips: { key: string; icon: React.ReactNode; label: string; value: string; target: RibbonTarget }[] = [];
  if (tracks) chips.push({ key: 'peron', icon: <TrainFront size={14} aria-hidden="true" />, label: 'Peron', value: `${tracks} jalur`, target: 'platforms' });
  if (mini) chips.push({ key: 'mini', icon: <ShoppingBasket size={14} aria-hidden="true" />, label: amenityLabel(mini, 'minimarket'), value: `${mini.distM} m`, target: 'nearby' });
  if (atm) chips.push({ key: 'atm', icon: <Banknote size={14} aria-hidden="true" />, label: 'ATM', value: `${atm.distM} m`, target: 'nearby' });
  if (park) chips.push({ key: 'park', icon: <ParkingSquare size={14} aria-hidden="true" />, label: 'Parkir motor', value: `${park.distM} m`, target: 'nearby' });
  if (fac.elevator) chips.push({ key: 'lift', icon: <ArrowUpDown size={14} aria-hidden="true" />, label: 'Lift', value: `${fac.elevator}`, target: 'nearby' });
  if (fac.escalator) chips.push({ key: 'esc', icon: <ArrowUpDown size={14} aria-hidden="true" />, label: 'Eskalator', value: `${fac.escalator}`, target: 'nearby' });
  if (fac.toilets) chips.push({ key: 'wc', icon: <Bath size={14} aria-hidden="true" />, label: 'Toilet', value: `${fac.toilets}`, target: 'nearby' });

  if (chips.length === 0) return null;
  return (
    <ScrollStrip className={`station-ribbon${compact ? ' is-compact' : ''}`} aria-label="Info stasiun" data-testid="station-ribbon">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          className="ribbon-chip"
          onClick={() => onOpen?.(c.target)}
          disabled={!onOpen}
        >
          {c.icon}
          <span className="ribbon-label">{c.label}</span>
          <span className="ribbon-value">{c.value}</span>
        </button>
      ))}
    </ScrollStrip>
  );
};
