import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { ResizableSplit } from './components/ResizableSplit';
import {
  Clock,
  Info,
  Map as MapIcon,
  Moon,
  Route,
  Sun,
  WifiOff,
} from 'lucide-react';
import type {
  JourneyPlanResponse,
  LocationInputValue,
  RailLine,
  RoutineTrip,
  SavedPlace,
  Station,
  UserPreferences,
} from '@shared/types';
import { fetchStations } from './lib/api';
import {
  cacheStationsCatalog,
  getCachedStationsCatalog,
} from './lib/offlineCache';
import {
  getPreferences,
  getRoutineTrips,
  getSavedPlaces,
} from './lib/storage';
import { useTabRoute, type AppTab } from './lib/navigation';
import { PlannerTab } from './components/PlannerTab';
import { ScheduleTab } from './components/ScheduleTab';
import { StationAccessSheet } from './components/StationAccessSheet';
import { InfoProfileTab } from './components/InfoProfileTab';
import { useAnnounce } from './lib/interaction';

const LiveMapView = React.lazy(() => import('./components/LiveMapView'));
const PinPickerModal = React.lazy(() => import('./components/PinPickerModal'));

type AppTheme = 'light' | 'dark';
type PinTarget = 'origin' | 'destination' | 'savedPlace' | null;

const THEME_STORAGE_KEY = 'keretaja.theme.v1';

function readInitialTheme(): AppTheme {
  if (typeof window === 'undefined') return 'light';
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    // ignore storage failures
  }
  return 'light';
}

function formatWibClock(): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(min-width: 960px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(min-width: 960px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

const NAV_ITEMS: { id: AppTab; label: string; icon: React.ReactNode }[] = [
  { id: 'plan', label: 'Rencanakan', icon: <Route size={18} aria-hidden="true" /> },
  { id: 'schedule', label: 'Jadwal', icon: <Clock size={18} aria-hidden="true" /> },
  { id: 'map', label: 'Peta kereta', icon: <MapIcon size={18} aria-hidden="true" /> },
  { id: 'info', label: 'Profil', icon: <Info size={18} aria-hidden="true" /> },
];

export const App: React.FC = () => {
  const isDesktop = useIsDesktop();
  const [theme, setTheme] = useState<AppTheme>(() => readInitialTheme());
  const [activeTab, setActiveTab] = useTabRoute();
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [wibTime, setWibTime] = useState<string>(() => formatWibClock());

  // Apply theme attribute and meta theme-color
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0B0D11' : '#FFFFFF');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Catalog & local user state
  const [stations, setStations] = useState<Station[]>([]);
  const [lines, setLines] = useState<RailLine[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  useAnnounce(catalogError);

  const [savedPlaces, setSavedPlaces] = useState<SavedPlace[]>(() =>
    getSavedPlaces()
  );
  const [routineTrips, setRoutineTrips] = useState<RoutineTrip[]>(() =>
    getRoutineTrips()
  );
  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    getPreferences()
  );

  // Shared cross-tab state
  const [activePlan, setActivePlan] = useState<JourneyPlanResponse | null>(null);
  const [pendingRoutine, setPendingRoutine] = useState<RoutineTrip | null>(null);
  const [prefillOrigin, setPrefillOrigin] = useState<LocationInputValue | null>(
    null
  );
  const [prefillDest, setPrefillDest] = useState<LocationInputValue | null>(null);

  const [initialScheduleStationId, setInitialScheduleStationId] = useState<
    string | null
  >(null);

  const [selectedTrainNo, setSelectedTrainNo] = useState<string | null>(null);
  const [focusLineFilter, setFocusLineFilter] = useState<string | null>(null);
  const [focusCoords, setFocusCoords] = useState<{
    lat: number;
    lng: number;
    label: string;
  } | null>(null);
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const [sheetInitialTab, setSheetInitialTab] = useState<'platforms' | 'nearby' | null>(null);
  const handleOpenStationInfo = useCallback((stationId: string, tab: 'platforms' | 'nearby') => {
    setSheetInitialTab(tab);
    setSelectedStationId(stationId);
  }, []);

  // Pin Picker Modal state
  const [pinTarget, setPinTarget] = useState<PinTarget>(null);
  const [pickedPlaceLocation, setPickedPlaceLocation] =
    useState<LocationInputValue | null>(null);

  // Live WIB clock
  useEffect(() => {
    const id = window.setInterval(() => {
      setWibTime(formatWibClock());
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Online / Offline listeners
  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Load stations & lines catalog with offline fallback
  useEffect(() => {
    let cancelled = false;

    async function loadCatalog() {
      try {
        const res = await fetchStations();
        if (cancelled) return;
        setStations(res.stations);
        setLines(res.lines);
        setCatalogError(null);
        void cacheStationsCatalog({
          version: res.version,
          stations: res.stations,
          lines: res.lines,
        });
      } catch {
        const cached = await getCachedStationsCatalog();
        if (cancelled) return;
        if (cached && cached.stations.length > 0) {
          setStations(cached.stations);
          setLines(cached.lines);
          setCatalogError(null);
        } else {
          setCatalogError(
            'Gagal memuat daftar stasiun. Periksa koneksi internet Anda.'
          );
        }
      }
    }

    void loadCatalog();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshPlaces = useCallback(() => {
    setSavedPlaces(getSavedPlaces());
  }, []);

  const refreshRoutines = useCallback(() => {
    setRoutineTrips(getRoutineTrips());
  }, []);

  const refreshPreferences = useCallback(() => {
    setPreferences(getPreferences());
  }, []);

  const handleConsumeRoutine = useCallback(() => setPendingRoutine(null), []);

  const handleConsumePrefill = useCallback(() => {
    setPrefillOrigin(null);
    setPrefillDest(null);
  }, []);

  const handleConsumeInitialStation = useCallback(
    () => setInitialScheduleStationId(null),
    []
  );

  const handleConsumeFocusCoords = useCallback(() => setFocusCoords(null), []);

  const handleConsumePickedPlace = useCallback(
    () => setPickedPlaceLocation(null),
    []
  );

  const handleTrackTrainOnMap = useCallback((trainNo: string, lineId: string) => {
    setSelectedTrainNo(trainNo);
    setFocusLineFilter(lineId);
    setActiveTab('map');
  }, []);

  const handlePlanFromStation = useCallback((station: Station) => {
    setPrefillOrigin({
      label: `Stasiun ${station.name}`,
      lat: station.lat,
      lng: station.lng,
      stationId: station.id,
      source: 'station',
    });
    setActiveTab('plan');
  }, []);

  const handleSheetSetAsOrigin = useCallback((station: Station) => {
    setPrefillOrigin({
      label: `Stasiun ${station.name}`,
      lat: station.lat,
      lng: station.lng,
      stationId: station.id,
      source: 'station',
    });
    setSelectedStationId(null);
    setActiveTab('plan');
  }, []);

  const handleSheetSetAsDest = useCallback((station: Station) => {
    setPrefillDest({
      label: `Stasiun ${station.name}`,
      lat: station.lat,
      lng: station.lng,
      stationId: station.id,
      source: 'station',
    });
    setSelectedStationId(null);
    setActiveTab('plan');
  }, []);

  const handleSheetOpenSchedule = useCallback((stationId: string) => {
    setInitialScheduleStationId(stationId);
    setSelectedStationId(null);
    setActiveTab('schedule');
  }, []);

  const handleSheetFocusCoords = useCallback(
    (lat: number, lng: number, label: string) => {
      setFocusCoords({ lat, lng, label });
      setSelectedStationId(null);
      if (!(isDesktop && activeTab === 'plan')) {
        setActiveTab('map');
      }
    },
    [isDesktop, activeTab]
  );

  const handleLoadRoutine = useCallback((trip: RoutineTrip) => {
    setPendingRoutine(trip);
    setActiveTab('plan');
  }, []);

  const handleShowOnMap = useCallback(() => {
    setActiveTab('map');
  }, []);

  const handlePinConfirm = useCallback(
    (loc: LocationInputValue) => {
      if (pinTarget === 'origin') {
        setPrefillOrigin(loc);
      } else if (pinTarget === 'destination') {
        setPrefillDest(loc);
      } else if (pinTarget === 'savedPlace') {
        setPickedPlaceLocation(loc);
      }
      setPinTarget(null);
    },
    [pinTarget]
  );

  const pinPickerTitle =
    pinTarget === 'origin'
      ? 'Pilih Titik Asal di Peta'
      : pinTarget === 'destination'
        ? 'Pilih Titik Tujuan di Peta'
        : 'Pilih Lokasi Tempat Favorit';

  return (
    <div className={`app-shell${isDesktop ? ' has-rail' : ''}`}>
      <header className="topbar">
        <div className="brand-mark">
          <div className="brand-icon" aria-hidden="true">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2C7.6 2 4 3.5 4 7v9.5C4 18.4 5.6 20 7.5 20L6 21.5v.5h2l2-2h4l2 2h2v-.5L16.5 20c1.9 0 3.5-1.6 3.5-3.5V7c0-3.5-3.6-5-8-5zM7.5 17c-.8 0-1.5-.7-1.5-1.5S6.7 14 7.5 14s1.5.7 1.5 1.5S8.3 17 7.5 17zm3.5-6H6V7h5v4zm2 0V7h5v4h-5zm3.5 6c-.8 0-1.5-.7-1.5-1.5s.7-1.5 1.5-1.5 1.5.7 1.5 1.5-.7 1.5-1.5 1.5z" />
            </svg>
          </div>
          <div className="brand-text">
            <span className="brand-title">
              Keret<span className="brand-title-accent">Aja</span>
            </span>
            <span className="brand-sub">Jabodetabek &amp; Lokal</span>
          </div>
        </div>


        <div className="topbar-meta">
          <button
            type="button"
            id="theme-toggle-btn"
            data-testid="theme-toggle-btn"
            className="theme-toggle-btn"
            onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
            aria-label={theme === 'light' ? 'Aktifkan mode gelap' : 'Aktifkan mode terang'}
            title={theme === 'light' ? 'Mode Gelap' : 'Mode Terang'}
          >
            {theme === 'light' ? (
              <Moon size={14} aria-hidden="true" />
            ) : (
              <Sun size={14} aria-hidden="true" />
            )}
            <span>{theme === 'light' ? 'Gelap' : 'Terang'}</span>
          </button>

          <span
            className="clock-pill"
            aria-label={`Waktu saat ini ${wibTime} WIB`}
          >
            {wibTime} WIB
          </span>
        </div>
      </header>

      {isDesktop && (
        <nav className="side-rail" aria-label="Navigasi utama">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              id={`nav-${item.id}`}
              data-testid={`nav-${item.id}`}
              className={`rail-item ${activeTab === item.id ? 'active' : ''}`}
              aria-current={activeTab === item.id ? 'page' : undefined}
              onClick={() => setActiveTab(item.id)}
            >
              {item.icon}
              <span>{item.id === 'map' ? 'Peta' : item.label}</span>
            </button>
          ))}
        </nav>
      )}

      {isOffline && (
        <div className="offline-banner" role="status" data-testid="offline-banner">
          <WifiOff size={15} aria-hidden="true" />
          <span>
            Kamu sedang offline. Jadwal, peta skematik, info peron, dan rencana antar stasiun tetap jalan dari data di HP. Cari alamat butuh internet.
          </span>
        </div>
      )}

      {catalogError && (
        <div className="warning-banner delay" style={{ margin: '12px 16px 0' }}>
          {catalogError}
        </div>
      )}

      <main
        className={`main-content ${activeTab === 'map' ? 'is-map-view' : ''} ${isDesktop ? 'is-split-view' : ''}`}
      >
        {isDesktop ? (
          <ResizableSplit
            lead={activeTab === 'schedule' || activeTab === 'info' ? 'content' : 'map'}
            collapsed={activeTab === 'map'}
            onExpand={() => setActiveTab('plan')}
            panel={
              <>
                {activeTab === 'plan' && (
                  <PlannerTab
              stations={stations}
              lines={lines}
              savedPlaces={savedPlaces}
              preferences={preferences}
              activePlan={activePlan}
              onPlanChange={setActivePlan}
              pendingRoutine={pendingRoutine}
              onConsumeRoutine={handleConsumeRoutine}
              prefillOrigin={prefillOrigin}
              prefillDest={prefillDest}
              onConsumePrefill={handleConsumePrefill}
              onOpenPinPicker={(target) => setPinTarget(target)}
              onRoutineSaved={refreshRoutines}
              onShowOnMap={handleShowOnMap}
            />
                )}
                {activeTab === 'schedule' && (
                  <ScheduleTab
            stations={stations}
            lines={lines}
            isOffline={isOffline}
            initialStationId={initialScheduleStationId}
            onConsumeInitialStation={handleConsumeInitialStation}
            onTrackTrainOnMap={handleTrackTrainOnMap}
            onPlanFromStation={handlePlanFromStation}
            onOpenStationInfo={handleOpenStationInfo}
          />
                )}
                {activeTab === 'info' && (
                  <InfoProfileTab
            stations={stations}
            lines={lines}
            savedPlaces={savedPlaces}
            routineTrips={routineTrips}
            preferences={preferences}
            onPlacesChanged={refreshPlaces}
            onRoutinesChanged={refreshRoutines}
            onPrefsChanged={refreshPreferences}
            onLoadRoutine={handleLoadRoutine}
            onOpenPinPickerForPlace={() => setPinTarget('savedPlace')}
            pickedPlaceLocation={pickedPlaceLocation}
            onConsumePickedPlace={handleConsumePickedPlace}
          />
                )}
              </>
            }
            map={
              <Suspense
            fallback={
              <div className="map-frame-card" style={{ height: 'calc(100dvh - var(--topbar-height))', display: 'grid', placeItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--ink-secondary)', fontSize: 13 }}>
                  <span className="spinner" aria-hidden="true" />
                  <span>Memuat peta…</span>
                </div>
              </div>
            }
          >
            <LiveMapView
              theme={theme}
              stations={stations}
              lines={lines}
              activePlan={activePlan}
              selectedTrainNo={selectedTrainNo}
              focusLineFilter={focusLineFilter}
              focusCoords={focusCoords}
              onConsumeFocusCoords={handleConsumeFocusCoords}
              onSelectStation={setSelectedStationId}
              onSelectTrain={setSelectedTrainNo}
              isPanelMode={isDesktop && activeTab !== 'map'}
              isDesktop
            />
          </Suspense>
            }
          />
        ) : (
          <>
            {activeTab === 'plan' && (
              <div className="view-container">
                <PlannerTab
              stations={stations}
              lines={lines}
              savedPlaces={savedPlaces}
              preferences={preferences}
              activePlan={activePlan}
              onPlanChange={setActivePlan}
              pendingRoutine={pendingRoutine}
              onConsumeRoutine={handleConsumeRoutine}
              prefillOrigin={prefillOrigin}
              prefillDest={prefillDest}
              onConsumePrefill={handleConsumePrefill}
              onOpenPinPicker={(target) => setPinTarget(target)}
              onRoutineSaved={refreshRoutines}
              onShowOnMap={handleShowOnMap}
            />
              </div>
            )}
            {activeTab === 'map' && (
              <Suspense
            fallback={
              <div className="map-frame-card" style={{ height: 'calc(100dvh - var(--topbar-height))', display: 'grid', placeItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--ink-secondary)', fontSize: 13 }}>
                  <span className="spinner" aria-hidden="true" />
                  <span>Memuat peta…</span>
                </div>
              </div>
            }
          >
            <LiveMapView
              theme={theme}
              stations={stations}
              lines={lines}
              activePlan={activePlan}
              selectedTrainNo={selectedTrainNo}
              focusLineFilter={focusLineFilter}
              focusCoords={focusCoords}
              onConsumeFocusCoords={handleConsumeFocusCoords}
              onSelectStation={setSelectedStationId}
              onSelectTrain={setSelectedTrainNo}
              isPanelMode={isDesktop && activeTab !== 'map'}
            />
          </Suspense>
            )}
            {activeTab === 'schedule' && (
              <ScheduleTab
            stations={stations}
            lines={lines}
            isOffline={isOffline}
            initialStationId={initialScheduleStationId}
            onConsumeInitialStation={handleConsumeInitialStation}
            onTrackTrainOnMap={handleTrackTrainOnMap}
            onPlanFromStation={handlePlanFromStation}
            onOpenStationInfo={handleOpenStationInfo}
          />
            )}
            {activeTab === 'info' && (
              <InfoProfileTab
            stations={stations}
            lines={lines}
            savedPlaces={savedPlaces}
            routineTrips={routineTrips}
            preferences={preferences}
            onPlacesChanged={refreshPlaces}
            onRoutinesChanged={refreshRoutines}
            onPrefsChanged={refreshPreferences}
            onLoadRoutine={handleLoadRoutine}
            onOpenPinPickerForPlace={() => setPinTarget('savedPlace')}
            pickedPlaceLocation={pickedPlaceLocation}
            onConsumePickedPlace={handleConsumePickedPlace}
          />
            )}
          </>
        )}
      </main>

      {!isDesktop && (
        <nav className="bottom-nav" aria-label="Navigasi bawah">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              id={`nav-${item.id}`}
              data-testid={`nav-${item.id}`}
              className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
              aria-current={activeTab === item.id ? 'page' : undefined}
              onClick={() => setActiveTab(item.id)}
            >
              {item.icon}
              <span>{item.id === 'map' ? 'Peta' : item.id === 'info' ? 'Profil' : item.label}</span>
            </button>
          ))}
        </nav>
      )}

      <StationAccessSheet
        stationId={selectedStationId}
        onClose={() => {
          setSelectedStationId(null);
          setSheetInitialTab(null);
        }}
        onFocusCoords={handleSheetFocusCoords}
        onSetAsOrigin={handleSheetSetAsOrigin}
        onSetAsDest={handleSheetSetAsDest}
        onOpenSchedule={handleSheetOpenSchedule}
        initialTab={sheetInitialTab}
      />

      {pinTarget !== null && (
        <Suspense fallback={null}>
          <PinPickerModal
            isOpen={true}
            title={pinPickerTitle}
            onConfirm={handlePinConfirm}
            onClose={() => setPinTarget(null)}
          />
        </Suspense>
      )}
    </div>
  );
};

export default App;
