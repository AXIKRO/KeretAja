import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Briefcase, Home, MoonStar, Star, X } from 'lucide-react';
import type { FavoriteRoute, FavoriteRouteKind, LastTrainInfo, NextTrainsResponse, Station } from '@shared/types';
import { fetchNextTrains } from '../lib/api';
import { deleteFavoriteRoute, FAVORITE_ROUTES_EVENT, getFavoriteRoutes, saveFavoriteRoute } from '../lib/storage';

/** Seconds since 00:00 WIB on the device clock. Before 03:00 counts as the previous service day (as in railEngine.js). */
export function wibServiceSecondsNow(): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || 0);
  const sec = (get('hour') % 24) * 3600 + get('minute') * 60 + get('second');
  return sec < 3 * 3600 ? sec + 86400 : sec;
}

export function minutesUntil(departureSec: number, nowSec = wibServiceSecondsNow()): number {
  return Math.floor((departureSec - nowSec) / 60);
}

function useNowTick(ms = 20000): number {
  const [now, setNow] = useState(() => wibServiceSecondsNow());
  useEffect(() => {
    const id = window.setInterval(() => setNow(wibServiceSecondsNow()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

function formatWait(min: number): string {
  if (min <= 0) return 'berangkat sekarang';
  if (min < 60) return `${min} mnt lagi`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} j ${m} mnt lagi` : `${h} jam lagi`;
}

/** One line about today's last train; turns into a warning once it is an hour away or less. */
export const LastTrainNote: React.FC<{ lastTrain: LastTrainInfo; destName?: string }> = ({ lastTrain, destName }) => {
  const now = useNowTick();
  const left = minutesUntil(lastTrain.departureSec, now);
  const gone = left < 0;
  const soon = !gone && left <= 60;
  return (
    <div
      className={`last-train-note${soon ? ' is-soon' : ''}${gone ? ' is-gone' : ''}`}
      data-testid="last-train-note"
      role={soon ? 'status' : undefined}
    >
      <MoonStar size={16} aria-hidden="true" />
      <div>
        <strong>
          {gone
            ? 'Kereta terakhir hari ini sudah berangkat'
            : soon
              ? `Kereta terakhir ${formatWait(left)}`
              : 'Kereta terakhir hari ini'}
        </strong>
        <span>
          {lastTrain.departureTime} dari {lastTrain.fromStationName} · KA {lastTrain.trainNo}
          {destName ? ` · tiba ${destName} ${lastTrain.arrivalTime}` : ` · tiba ${lastTrain.arrivalTime}`}
          {lastTrain.transfers > 0 ? ` · ${lastTrain.transfers}x transit` : ''}
        </span>
      </div>
    </div>
  );
};

const KIND_META: Record<FavoriteRouteKind, { label: string; icon: React.ReactNode }> = {
  home: { label: 'Pulang', icon: <Home size={16} aria-hidden="true" /> },
  work: { label: 'Ke kantor', icon: <Briefcase size={16} aria-hidden="true" /> },
  other: { label: 'Favorit', icon: <Star size={16} aria-hidden="true" /> },
};

function useFavoriteRoutes(): FavoriteRoute[] {
  const [routes, setRoutes] = useState<FavoriteRoute[]>(() => getFavoriteRoutes());
  useEffect(() => {
    const sync = () => setRoutes(getFavoriteRoutes());
    window.addEventListener(FAVORITE_ROUTES_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(FAVORITE_ROUTES_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return routes;
}

const FavoriteRouteRow: React.FC<{
  route: FavoriteRoute;
  from?: Station;
  to?: Station;
  now: number;
  onPlan: (from: Station, to: Station) => void;
}> = ({ route, from, to, now, onPlan }) => {
  const [data, setData] = useState<NextTrainsResponse | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    fetchNextTrains(route.fromStationId, route.toStationId)
      .then((r) => {
        setData(r);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [route.fromStationId, route.toStationId]);

  useEffect(() => {
    load();
    const id = window.setInterval(load, 120000);
    return () => window.clearInterval(id);
  }, [load]);

  // Drop trains that have left since the last fetch; refetch when the list runs dry.
  // A wait of a day or more means the list was fetched before the service day rolled over.
  const upcoming = useMemo(
    () => (data?.next || []).filter((t) => t.departureSec >= now - 30 && t.departureSec - now < 86400),
    [data, now],
  );
  // Keyed on the tick only, so a list that stays dry cannot refetch in a loop.
  useEffect(() => {
    if (data && data.next.length > 0 && upcoming.length === 0) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);

  if (!from || !to) return null;
  const meta = KIND_META[route.kind];
  const first = upcoming[0];
  const wait = first ? minutesUntil(first.departureSec, now) : null;
  const last = data?.lastTrain;
  const lastLeft = last ? minutesUntil(last.departureSec, now) : null;

  return (
    <li className="fav-route">
      <button type="button" className="fav-route-main" onClick={() => onPlan(from, to)}>
        <span className="fav-route-icon">{meta.icon}</span>
        <span className="fav-route-body">
          <span className="fav-route-title">
            {meta.label} · {from.name} → {to.name}
          </span>
          <span className="fav-route-sub tabular-nums">
            {failed && !data
              ? 'Jadwal belum bisa dimuat'
              : !data
                ? 'Memuat jadwal…'
                : first
                  ? `${first.departureTime} · KA ${first.trainNo} · tiba ${first.arrivalTime}${first.transfers ? ` · ${first.transfers}x transit` : ''}`
                  : data.nextDayFirstTrain
                    ? `Habis hari ini · besok ${data.nextDayFirstTrain.departureTime}`
                    : 'Tidak ada kereta langsung'}
          </span>
          {last && lastLeft !== null && lastLeft >= 0 && lastLeft <= 90 && (
            <span className="fav-route-last">Kereta terakhir {last.departureTime} ({formatWait(lastLeft)})</span>
          )}
        </span>
        {wait !== null && (
          <span className={`fav-route-wait tabular-nums${wait <= 5 ? ' is-now' : ''}`} aria-label={`Berangkat ${formatWait(wait)}`}>
            {wait <= 0 ? 'Kini' : wait < 100 ? (<>{wait}<small> mnt</small></>) : first?.departureTime}
          </span>
        )}
      </button>
      <button
        type="button"
        className="fav-route-remove"
        aria-label={`Hapus rute ${from.name} ke ${to.name}`}
        onClick={() => deleteFavoriteRoute(route.id)}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </li>
  );
};

/** Saved station-to-station routes with a live countdown to the next train. */
export const FavoriteRoutesCard: React.FC<{
  stations: Station[];
  onPlan: (from: Station, to: Station) => void;
}> = ({ stations, onPlan }) => {
  const routes = useFavoriteRoutes();
  const now = useNowTick();
  const byId = useMemo(() => new Map(stations.map((s) => [s.id, s])), [stations]);
  if (routes.length === 0 || stations.length === 0) return null;
  const order: Record<FavoriteRouteKind, number> = { home: 0, work: 1, other: 2 };
  const sorted = [...routes].sort((a, b) => order[a.kind] - order[b.kind]);
  return (
    <section className="fav-routes" aria-label="Rute favorit" data-testid="favorite-routes">
      <h2 className="fav-routes-title">Rute favorit</h2>
      <ul className="fav-route-list">
        {sorted.map((r) => (
          <FavoriteRouteRow
            key={r.id}
            route={r}
            from={byId.get(r.fromStationId)}
            to={byId.get(r.toStationId)}
            now={now}
            onPlan={onPlan}
          />
        ))}
      </ul>
    </section>
  );
};

/** Three quick chips under a result: save this station pair as home, work or a favourite. */
export const SaveRouteChips: React.FC<{ fromStationId: string; toStationId: string }> = ({ fromStationId, toStationId }) => {
  const routes = useFavoriteRoutes();
  const savedKind = routes.find((r) => r.fromStationId === fromStationId && r.toStationId === toStationId)?.kind;
  return (
    <div className="save-route-chips" data-testid="save-route-chips">
      <span className="chip-row-label">Jadikan rute favorit:</span>
      {(['home', 'work', 'other'] as FavoriteRouteKind[]).map((k) => (
        <button
          key={k}
          type="button"
          className={`ribbon-chip${savedKind === k ? ' is-active' : ''}`}
          aria-pressed={savedKind === k}
          onClick={() => saveFavoriteRoute(k, fromStationId, toStationId)}
        >
          {KIND_META[k].icon}
          <span className="ribbon-label">{KIND_META[k].label}</span>
        </button>
      ))}
    </div>
  );
};
