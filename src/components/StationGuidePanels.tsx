import React from 'react';
import { Banknote, ExternalLink, Info, ParkingSquare, ShoppingBasket } from 'lucide-react';
import platformsData from '../../data/station_platforms.json';
import amenitiesData from '../../data/station_amenities.json';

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
  return (
    <div className="guide-stack" data-testid="nearby-panel">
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
        Data dari OpenStreetMap, dalam radius 300 m. Bisa belum lengkap. KeretAja tidak berafiliasi dengan
        atau disponsori oleh merek mana pun yang tampil di sini.
      </p>
    </div>
  );
};
