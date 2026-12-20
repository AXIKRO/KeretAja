import React, { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  Info,
  Map as MapIcon,
  Route,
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
import { PlannerTab } from './components/PlannerTab';
import { ScheduleTab } from './components/ScheduleTab';
import { LiveMapView } from './components/LiveMapView';
import { StationAccessSheet } from './components/StationAccessSheet';
import { InfoProfileTab } from './components/InfoProfileTab';
import { PinPickerModal } from './components/PinPickerModal';

type AppTab = 'plan' | 'map' | 'schedule' | 'info';
type PinTarget = 'origin' | 'destination' | 'savedPlace' | null;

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
  { id: 'map', label: 'Peta Live', icon: <MapIcon size={18} aria-hidden="true" /> },
  { id: 'schedule', label: 'Jadwal', icon: <Clock size={18} aria-hidden="true" /> },
  { id: 'info', label: 'Info & Profil', icon: <Info size={18} aria-hidden="true" /> },
];

export const App: React.FC = () => {
  const isDesktop = useIsDesktop();
  const [activeTab, setActiveTab] = useState<AppTab>('plan');
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [wibTime, setWibTime] = useState<string>(() => formatWibClock());

  // Catalog & local user state
  const [stations, setStations] = useState<Station[]>([]);
  const [lines, setLines] = useState<RailLine[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);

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
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-mark">
          <div className="brand-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 192 192" fill="none">
              <path
                d="M52 132L76 60H116L140 132"
                stroke="#F8F7F4"
                strokeWidth="15"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M62 108H130"
                stroke="#F8F7F4"
                strokeWidth="12"
                strokeLinecap="round"
              />
              <circle cx="96" cy="44" r="12" fill="#1F9957" />
              <circle cx="64" cy="148" r="12" fill="#D11A34" />
              <circle cx="128" cy="148" r="12" fill="#1476CB" />
            </svg>
          </div>
          <div className="brand-text">
            <span className="brand-title">KeretAja</span>
            <span className="brand-sub">Jabodetabek &amp; Lokal</span>
          </div>
        </div>

        {isDesktop && (
          <nav className="desktop-nav" aria-label="Navigasi utama">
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
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        )}

        <div className="topbar-meta">
          <span
            className="clock-pill"
            aria-label={`Waktu saat ini ${wibTime} WIB`}
          >
            {wibTime} WIB
          </span>
        </div>
      </header>

      {isOffline && (
        <div className="offline-banner" role="status" data-testid="offline-banner">
          <WifiOff size={15} aria-hidden="true" />
          <span>
            Mode Offline — Menampilkan jadwal &amp; katalog stasiun tersimpan
          </span>
        </div>
      )}

      {catalogError && (
        <div className="warning-banner delay" style={{ margin: '12px 16px 0' }} role="alert">
          {catalogError}
        </div>
      )}

      <main
        className={`main-content ${activeTab === 'map' ? 'is-map-view' : ''} ${
          activeTab === 'plan' && isDesktop ? 'is-split-view' : ''
        }`}
      >
        {activeTab === 'plan' && isDesktop && (
          <div className="split-layout">
            <div className="split-panel">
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
            <div className="split-map">
              <LiveMapView
                stations={stations}
                lines={lines}
                activePlan={activePlan}
                selectedTrainNo={selectedTrainNo}
                focusLineFilter={focusLineFilter}
                focusCoords={focusCoords}
                onConsumeFocusCoords={handleConsumeFocusCoords}
                onSelectStation={setSelectedStationId}
                onSelectTrain={setSelectedTrainNo}
                isPanelMode={true}
              />
            </div>
          </div>
        )}

        {activeTab === 'plan' && !isDesktop && (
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
          <LiveMapView
            stations={stations}
            lines={lines}
            activePlan={activePlan}
            selectedTrainNo={selectedTrainNo}
            focusLineFilter={focusLineFilter}
            focusCoords={focusCoords}
            onConsumeFocusCoords={handleConsumeFocusCoords}
            onSelectStation={setSelectedStationId}
            onSelectTrain={setSelectedTrainNo}
            isPanelMode={false}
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
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}

      <StationAccessSheet
        stationId={selectedStationId}
        onClose={() => setSelectedStationId(null)}
        onFocusCoords={handleSheetFocusCoords}
        onSetAsOrigin={handleSheetSetAsOrigin}
        onSetAsDest={handleSheetSetAsDest}
        onOpenSchedule={handleSheetOpenSchedule}
      />

      <PinPickerModal
        isOpen={pinTarget !== null}
        title={pinPickerTitle}
        onConfirm={handlePinConfirm}
        onClose={() => setPinTarget(null)}
      />
    </div>
  );
};

export default App;
