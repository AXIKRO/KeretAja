import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Bell,
  BellRing,
  BookmarkPlus,
  Calendar,
  Car,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  Footprints,
  Home,
  Info,
  Map as MapIcon,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  TrainFront,
} from 'lucide-react';
import type {
  AccessMode,
  JourneyPlanRequest,
  JourneyPlanResponse,
  JourneyVariant,
  LocationInputValue,
  PlanTimeMode,
  RailLine,
  RoutineTrip,
  SafetyMode,
  SavedPlace,
  Station,
  UserPreferences,
} from '@shared/types';
import { postPlanJourney } from '../lib/api';
import {
  buildGoogleCalendarUrl,
  buildIcsContent,
  downloadIcsFile,
  formatCountdown,
  formatIdr,
  requestBrowserNotificationPermission,
  sendDepartureNotification,
} from '../lib/calendarExport';
import { leavesNearLastTrain } from '../lib/lastTrain';
import { addRoutineTrip } from '../lib/storage';
import { useKept } from '../lib/navigation';
import { announce, scrollBehavior, tabListKeys, useAnnounce } from '../lib/interaction';
import { LocationInput } from './LocationInput';
import { Time24Input } from './Time24Input';
import { AlightAlarm } from './AlightAlarm';
import { FavoriteRoutesCard, LastTrainNote, SaveRouteChips, wibServiceSecondsNow } from './FavoriteRoutes';
import { ScrollStrip } from './ScrollStrip';
import { underWhiteText } from '../lib/color';

export interface PlannerTabProps {
  stations: Station[];
  lines: RailLine[];
  savedPlaces: SavedPlace[];
  preferences: UserPreferences;
  activePlan: JourneyPlanResponse | null;
  onPlanChange: (plan: JourneyPlanResponse | null) => void;
  pendingRoutine: RoutineTrip | null;
  onConsumeRoutine: () => void;
  prefillOrigin: LocationInputValue | null;
  prefillDest: LocationInputValue | null;
  onConsumePrefill: () => void;
  onOpenPinPicker: (target: 'origin' | 'destination') => void;
  onRoutineSaved: () => void;
  onShowOnMap: () => void;
}

interface PresetScenario {
  id: string;
  label: string;
  origin: LocationInputValue;
  destination: LocationInputValue;
  mode: PlanTimeMode;
  targetTime: string;
}

const PRESET_SCENARIOS: PresetScenario[] = [
  {
    id: 'preset-pondok-pinang-rk',
    label: 'Pondok Pinang → Rangkasbitung',
    origin: {
      label: 'Pondok Pinang',
      lat: -6.2715,
      lng: 106.7755,
      source: 'landmark',
    },
    destination: {
      label: 'Stasiun Rangkasbitung',
      lat: -6.3526,
      lng: 106.2515,
      stationId: 'RK',
      source: 'station',
    },
    mode: 'ARRIVE_BY',
    targetTime: '10:00',
  },
  {
    id: 'preset-bogor-senopati',
    label: 'Bogor → Senopati',
    origin: {
      label: 'Stasiun Bogor',
      lat: -6.5955,
      lng: 106.7905,
      stationId: 'BOO',
      source: 'station',
    },
    destination: {
      label: 'Senopati / SCBD',
      lat: -6.23,
      lng: 106.8095,
      source: 'landmark',
    },
    mode: 'ARRIVE_BY',
    targetTime: '09:00',
  },
  {
    id: 'preset-kebayoran-cilegon',
    label: 'Kebayoran → Cilegon',
    origin: {
      label: 'Stasiun Kebayoran',
      lat: -6.2373,
      lng: 106.7825,
      stationId: 'KBY',
      source: 'station',
    },
    destination: {
      label: 'Stasiun Cilegon',
      lat: -6.0175,
      lng: 106.0537,
      stationId: 'CLG',
      source: 'station',
    },
    mode: 'ARRIVE_BY',
    targetTime: '11:30',
  },
  {
    id: 'preset-rk-krenceng',
    label: 'Rangkasbitung → Krenceng',
    origin: {
      label: 'Stasiun Rangkasbitung',
      lat: -6.3526,
      lng: 106.2515,
      stationId: 'RK',
      source: 'station',
    },
    destination: {
      label: 'Stasiun Krenceng',
      lat: -6.0022,
      lng: 106.0315,
      stationId: 'KRC',
      source: 'station',
    },
    mode: 'ARRIVE_BY',
    targetTime: '12:30',
  },
];

function getVariantTabShortLabel(mode: SafetyMode, planMode: PlanTimeMode = 'ARRIVE_BY'): string {
  if (planMode === 'DEPART_NOW') {
    switch (mode) {
      case 'N':
        return 'Tercepat';
      case 'N-1':
        return 'Berikutnya';
      case 'N-2':
        return 'Sesudahnya';
    }
  }
  switch (mode) {
    case 'N':
      return 'Mepet';
    case 'N-1':
      return 'Aman';
    case 'N-2':
      return 'Santai';
  }
}

function getSafetyBadgeLabel(mode: SafetyMode, planMode: PlanTimeMode = 'ARRIVE_BY'): string {
  if (planMode === 'DEPART_NOW') {
    switch (mode) {
      case 'N':
        return 'Berangkat Tercepat';
      case 'N-1':
        return 'Kereta Berikutnya';
      case 'N-2':
        return 'Alternatif (+2)';
    }
  }
  switch (mode) {
    case 'N':
      return 'Mepet';
    case 'N-1':
      return 'Aman';
    case 'N-2':
      return 'Santai';
  }
}

function accessModeLabel(mode: AccessMode): string {
  switch (mode) {
    case 'motorcycle':
      return 'Motor / Ojol';
    case 'walk':
      return 'Jalan Kaki';
    case 'car':
      return 'Mobil';
  }
}

/** A sensible default for "arrive by": one hour from now, rounded up to 15 minutes. */
function getDefaultArriveByHHMM(): string {
  const [h, m] = getCurrentWibHHMM().split(':').map(Number);
  const total = Math.ceil((h * 60 + m + 60) / 15) * 15;
  const wrapped = total % (24 * 60);
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
}

function getCurrentWibHHMM(): string {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
  return formatted;
}

// A shared link fills the form once per page load, not again after each tab switch.
let sharedLinkRead = false;

export const PlannerTab: React.FC<PlannerTabProps> = ({
  stations,
  savedPlaces,
  preferences,
  activePlan,
  onPlanChange,
  pendingRoutine,
  onConsumeRoutine,
  prefillOrigin,
  prefillDest,
  onConsumePrefill,
  onOpenPinPicker,
  onRoutineSaved,
  onShowOnMap,
}) => {
  // Start empty: the user picks where they go. Nothing is planned until they ask.
  const [origin, setOrigin] = useKept<LocationInputValue | null>('planner.origin', null);
  const [destination, setDestination] = useKept<LocationInputValue | null>('planner.destination', null);
  const [mode, setMode] = useKept<PlanTimeMode>('planner.mode', 'DEPART_NOW');
  const [targetTime, setTargetTime] = useKept<string>('planner.time', () => getDefaultArriveByHHMM());
  const [arrivalBufferMin, setArrivalBufferMin] = useKept<number>(
    'planner.arrivalBuffer',
    preferences.arrivalBufferMin,
  );
  const [entryBufferMin, setEntryBufferMin] = useKept<number>(
    'planner.entryBuffer',
    preferences.entryBufferMin,
  );
  const [accessMode, setAccessMode] = useKept<AccessMode>('planner.accessMode', preferences.accessMode);
  const [showBufferPanel, setShowBufferPanel] = useKept<boolean>('planner.bufferPanel', false);

  const [overrideOriginStationId, setOverrideOriginStationId] = useKept<
    string | undefined
  >('planner.originStation', undefined);
  const [overrideDestStationId, setOverrideDestStationId] = useKept<
    string | undefined
  >('planner.destStation', undefined);

  const [selectedVariantMode, setSelectedVariantMode] = useKept<SafetyMode>('planner.variant', 'N-1');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  useAnnounce(errorMsg);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  useAnnounce(toastMsg);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setFeedbackBanner(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const [reminderActive, setReminderActive] = useKept<boolean>('planner.reminder', false);
  const [countdownTick, setCountdownTick] = useState<number>(0);
  const notifiedFlagsRef = useRef<{ tenMin: boolean; leaveNow: boolean }>({
    tenMin: false,
    leaveNow: false,
  });

  // Desktop collapses the searched form to a summary (CSS hides the summary below 960px).
  const [editing, setEditing] = useKept<boolean>('planner.editing', false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const summaryRef = useRef<HTMLDivElement | null>(null);
  const editBtnRef = useRef<HTMLButtonElement | null>(null);

  const planCounterRef = useRef<number>(0);
  const heroCardRef = useRef<HTMLElement | null>(null);
  const shouldScrollToHeroRef = useRef<boolean>(false);
  
  const runPlan = useCallback(
    async (opts?: {
      orig?: LocationInputValue | null;
      dest?: LocationInputValue | null;
      planMode?: PlanTimeMode;
      time?: string;
      arrBuf?: number;
      entBuf?: number;
      accMode?: AccessMode;
      ovOrigStationId?: string;
      ovDestStationId?: string;
      preferredSafety?: SafetyMode;
      scrollToResult?: boolean;
    }) => {
      const o = opts?.orig !== undefined ? opts.orig : origin;
      const d = opts?.dest !== undefined ? opts.dest : destination;
      if (!o || !d) {
        setErrorMsg(
          !o ? 'Isi dulu lokasi asal kamu.' : 'Isi dulu tujuan kamu.',
        );
        return;
      }

      const planMode = opts?.planMode ?? mode;
      const timeVal =
        opts?.time ??
        (planMode === 'DEPART_NOW' ? getCurrentWibHHMM() : targetTime || '10:00');
      const arrBuf = opts?.arrBuf ?? arrivalBufferMin;
      const entBuf = opts?.entBuf ?? entryBufferMin;
      const accMode = opts?.accMode ?? accessMode;
      const ovOrig =
        opts && 'ovOrigStationId' in opts
          ? opts.ovOrigStationId
          : overrideOriginStationId;
      const ovDest =
        opts && 'ovDestStationId' in opts
          ? opts.ovDestStationId
          : overrideDestStationId;

      const reqId = ++planCounterRef.current;
      shouldScrollToHeroRef.current = Boolean(opts?.scrollToResult);
      setLoading(true);
      setErrorMsg(null);
      setFeedbackBanner(null);

      try {
        const payload: JourneyPlanRequest = {
          origin: o,
          destination: d,
          mode: planMode,
          targetTime: timeVal,
          arrivalBufferMin: arrBuf,
          entryBufferMin: entBuf,
          accessMode: accMode,
          overrideOriginStationId: ovOrig,
          overrideDestStationId: ovDest,
        };
        const res = await postPlanJourney(payload);
        if (reqId !== planCounterRef.current) return;
        onPlanChange(res);
        setEditing(false);
        const preferred = opts?.preferredSafety;
        if (preferred && res.variants[preferred]) {
          setSelectedVariantMode(preferred);
        } else {
          setSelectedVariantMode(res.recommendedMode);
        }
        notifiedFlagsRef.current = { tenMin: false, leaveNow: false };
        const shown = res.variants[preferred && res.variants[preferred] ? preferred : res.recommendedMode];
        if (shown) announce(`Rute siap. Berangkat ${shown.leaveOriginAt}, ${shown.totalDurationMin} menit.`);
      } catch (err) {
        if (reqId !== planCounterRef.current) return;
        shouldScrollToHeroRef.current = false;
        setErrorMsg(
          err instanceof Error ? err.message : 'Gagal menghitung rencana perjalanan.',
        );
      } finally {
        if (reqId === planCounterRef.current) {
          setLoading(false);
        }
      }
    },
    [
      origin,
      destination,
      mode,
      targetTime,
      arrivalBufferMin,
      entryBufferMin,
      accessMode,
      overrideOriginStationId,
      overrideDestStationId,
      onPlanChange,
    ],
  );

  // Smooth auto-scroll to hero result card on mobile/compact screens when user initiates plan
  useEffect(() => {
    if (!activePlan || !shouldScrollToHeroRef.current) return;
    shouldScrollToHeroRef.current = false;
    window.setTimeout(() => {
      // offsetParent is null while the summary is hidden (below 960px).
      const summary = summaryRef.current?.offsetParent ? summaryRef.current : null;
      if (summary) {
        // The control that was used is now hidden: keep keyboard focus on its replacement.
        const focused = document.activeElement;
        if (!focused || focused === document.body || formRef.current?.contains(focused) || focused.closest('.planner-presets')) {
          editBtnRef.current?.focus({ preventScroll: true });
        }
      }
      // With the form collapsed the result already fits at the top of the panel.
      if (summary) summary.closest('.split-panel')?.scrollTo({ top: 0, behavior: scrollBehavior() });
      else heroCardRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    }, 60);
  }, [activePlan]);

  // Sync preferences when changed externally. Remounting after a tab switch is not a change.
  const [seenPrefs, setSeenPrefs] = useKept<string>('planner.prefs', () =>
    [preferences.arrivalBufferMin, preferences.entryBufferMin, preferences.accessMode].join(),
  );
  useEffect(() => {
    const next = [preferences.arrivalBufferMin, preferences.entryBufferMin, preferences.accessMode].join();
    if (next === seenPrefs) return;
    setSeenPrefs(next);
    setArrivalBufferMin(preferences.arrivalBufferMin);
    setEntryBufferMin(preferences.entryBufferMin);
    setAccessMode(preferences.accessMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferences.arrivalBufferMin, preferences.entryBufferMin, preferences.accessMode]);

  // Handle prefill from pin picker or schedule station action
  useEffect(() => {
    if (!prefillOrigin && !prefillDest) return;
    setEditing(true);
    if (prefillOrigin) {
      setOrigin(prefillOrigin);
      setOverrideOriginStationId(undefined);
    }
    if (prefillDest) {
      setDestination(prefillDest);
      setOverrideDestStationId(undefined);
    }
    onConsumePrefill();
  }, [prefillOrigin, prefillDest, onConsumePrefill]);

  const handleFavoritePlan = useCallback(
    (from: Station, to: Station) => {
      const o: LocationInputValue = { label: `Stasiun ${from.name}`, lat: from.lat, lng: from.lng, stationId: from.id, source: 'station' };
      const d: LocationInputValue = { label: `Stasiun ${to.name}`, lat: to.lat, lng: to.lng, stationId: to.id, source: 'station' };
      setOrigin(o);
      setDestination(d);
      setMode('DEPART_NOW');
      setOverrideOriginStationId(undefined);
      setOverrideDestStationId(undefined);
      void runPlan({ orig: o, dest: d, planMode: 'DEPART_NOW', ovOrigStationId: from.id, ovDestStationId: to.id, scrollToResult: true });
    },
    [runPlan],
  );

  // Handle pending saved routine launch
  useEffect(() => {
    if (!pendingRoutine) return;
    const nextOrigin: LocationInputValue = {
      label: pendingRoutine.originLabel,
      lat: pendingRoutine.originLat,
      lng: pendingRoutine.originLng,
      source: 'saved',
    };
    const nextDest: LocationInputValue = {
      label: pendingRoutine.destLabel,
      lat: pendingRoutine.destLat,
      lng: pendingRoutine.destLng,
      stationId: pendingRoutine.destStationId,
      source: 'saved',
    };
    setOrigin(nextOrigin);
    setDestination(nextDest);
    setMode('ARRIVE_BY');
    setTargetTime(pendingRoutine.targetArrivalTime);
    setArrivalBufferMin(pendingRoutine.arrivalBufferMin);
    setEntryBufferMin(pendingRoutine.entryBufferMin);
    setAccessMode(pendingRoutine.accessMode);
    setOverrideOriginStationId(undefined);
    setOverrideDestStationId(undefined);
    onConsumeRoutine();
    void runPlan({
      orig: nextOrigin,
      dest: nextDest,
      planMode: 'ARRIVE_BY',
      time: pendingRoutine.targetArrivalTime,
      arrBuf: pendingRoutine.arrivalBufferMin,
      entBuf: pendingRoutine.entryBufferMin,
      accMode: pendingRoutine.accessMode,
      ovOrigStationId: undefined,
      ovDestStationId: undefined,
      preferredSafety: pendingRoutine.safetyMode,
    });
  }, [pendingRoutine, onConsumeRoutine, runPlan]);

  // Debounced live recalculation when buffers or access mode change while a plan is loaded
  const hasActivePlan = Boolean(activePlan);
  const initialBufferEffectRef = useRef<boolean>(true);
  useEffect(() => {
    if (initialBufferEffectRef.current) {
      initialBufferEffectRef.current = false;
      return;
    }
    if (!hasActivePlan || !origin || !destination) return;
    const timer = window.setTimeout(() => {
      void runPlan({
        arrBuf: arrivalBufferMin,
        entBuf: entryBufferMin,
        accMode: accessMode,
      });
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivalBufferMin, entryBufferMin, accessMode]);

  const activeVariant: JourneyVariant | undefined =
    activePlan?.variants[selectedVariantMode] ||
    activePlan?.variants[activePlan.recommendedMode] ||
    activePlan?.variants.N;

  // Last-train note only matters for a trip today that leaves within ~3 h of the last train.
  const showLastTrain = useMemo(() => {
    const last = activePlan?.lastTrain;
    if (!last || !activeVariant || activePlan?.plannedForTomorrow) return false;
    return leavesNearLastTrain(activeVariant.railDepartureAt, last.departureSec, wibServiceSecondsNow());
  }, [activePlan, activeVariant]);


  // Live countdown ticker when reminder is active
  useEffect(() => {
    if (!reminderActive || !activeVariant) return;
    const id = window.setInterval(() => {
      setCountdownTick((t) => t + 1);
      const status = formatCountdown(activeVariant.leaveOriginAt);
      if (!notifiedFlagsRef.current.tenMin && status.secondsLeft > 0 && status.secondsLeft <= 600) {
        notifiedFlagsRef.current.tenMin = true;
        sendDepartureNotification(
          '10 Menit Lagi Berangkat · KeretAja',
          `Siap-siap keluar menuju ${activePlan?.selectedOriginStation.name || 'stasiun'} pukul ${activeVariant.leaveOriginAt} WIB.`,
        );
      }
      if (!notifiedFlagsRef.current.leaveNow && status.secondsLeft === 0) {
        notifiedFlagsRef.current.leaveNow = true;
        sendDepartureNotification(
          'Waktunya Berangkat Sekarang · KeretAja',
          `Kereta pukul ${activeVariant.railDepartureAt} dari Stasiun ${activePlan?.selectedOriginStation.name || ''}.`,
        );
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [reminderActive, activeVariant, activePlan]);

  const handleSwapEndpoints = () => {
    const prevOrig = origin;
    const prevDest = destination;
    setOrigin(prevDest);
    setDestination(prevOrig);
    setOverrideOriginStationId(undefined);
    setOverrideDestStationId(undefined);
  };

  const handleApplyPreset = (preset: PresetScenario) => {
    setOrigin(preset.origin);
    setDestination(preset.destination);
    setMode(preset.mode);
    setTargetTime(preset.targetTime);
    setOverrideOriginStationId(undefined);
    setOverrideDestStationId(undefined);
    void runPlan({
      orig: preset.origin,
      dest: preset.destination,
      planMode: preset.mode,
      time: preset.targetTime,
      ovOrigStationId: undefined,
      ovDestStationId: undefined,
      scrollToResult: true,
    });
  };

  const handleSelectOriginStationChip = (stationId: string) => {
    setOverrideOriginStationId(stationId);
    void runPlan({ ovOrigStationId: stationId });
  };

  const handleSelectDestStationChip = (stationId: string) => {
    setOverrideDestStationId(stationId);
    void runPlan({ ovDestStationId: stationId });
  };

  const handleToggleReminder = async () => {
    if (reminderActive) {
      setReminderActive(false);
      setFeedbackBanner(null);
      return;
    }
    const perm = await requestBrowserNotificationPermission();
    setReminderActive(true);
    setCountdownTick((t) => t + 1);
    if (perm === 'granted') {
      setFeedbackBanner('Pengingat & notifikasi peramban aktif.');
    } else {
      setFeedbackBanner('Hitung mundur langsung diaktifkan.');
    }
  };

  const buildCalendarPayload = () => {
    if (!activePlan || !activeVariant) return null;
    const originName = activePlan.query.origin.label;
    const destName = activePlan.query.destination.label;
    const originStationName = activePlan.selectedOriginStation.name;
    const legsSummary = activeVariant.legs
      .map(
        (l) =>
          `${l.lineName} (${l.trainNo}): ${l.fromStationName} ${l.departureTime} -> ${l.toStationName} ${l.arrivalTime}`,
      )
      .join('\n');

    return {
      title: `Kereta ke ${destName} (Berangkat ${activeVariant.leaveOriginAt})`,
      description: `${
        activePlan.firstMile
          ? `Keluar dari ${originName} pukul ${activeVariant.leaveOriginAt} WIB menuju Stasiun ${originStationName}.`
          : `Naik kereta dari Stasiun ${originStationName} pukul ${activeVariant.railDepartureAt} WIB menuju ${destName}.`
      }\n\nRute kereta:\n${legsSummary}\n\nPerkiraan tiba: ${activeVariant.arriveDestinationAt} WIB\nJadwal dari GAPEKA 2026, cek ulang di stasiun.`,
      location: `Stasiun ${activePlan.selectedOriginStation.name}`,
      startHHMM: activeVariant.leaveOriginAt,
      endHHMM: activeVariant.arriveDestinationAt,
      plan: {
        arriveBy: activePlan.query.mode === 'ARRIVE_BY',
        targetHHMM: activePlan.query.targetTime,
        plannedAtHHMM: activePlan.generatedAtWib,
      },
    };
  };

  const handleDownloadIcs = () => {
    const payload = buildCalendarPayload();
    if (!payload) return;
    const content = buildIcsContent(payload);
    downloadIcsFile(`keretaja-${activeVariant?.leaveOriginAt.replace(':', '') || 'jadwal'}.ics`, content);
    showToast('File jadwal (.ics) berhasil diunduh.');
  };

  const handleSaveRoutine = () => {
    if (!activePlan || !activeVariant || !origin || !destination) return;
    addRoutineTrip({
      name: `${origin.label} → ${destination.label}`,
      originLabel: origin.label,
      originLat: origin.lat,
      originLng: origin.lng,
      destLabel: destination.label,
      destLat: destination.lat,
      destLng: destination.lng,
      destStationId: activePlan.selectedDestStation.id,
      targetArrivalTime: activePlan.query.targetTime,
      safetyMode: activeVariant.safetyMode,
      arrivalBufferMin,
      entryBufferMin,
      accessMode,
      lastPlanSummary: `Berangkat ${activeVariant.leaveOriginAt} · ${activeVariant.legs
        .map((l) => l.lineName.replace('Commuter Line ', ''))
        .join(' + ')}`,
    });
    onRoutineSaved();
    showToast('Rute rutin disimpan ke tab Info & Profil.');
  };

  const handleShareRoute = async () => {
    if (!origin || !destination) return;
    const params = new URLSearchParams();
    params.set('from_label', origin.label);
    params.set('from_lat', String(origin.lat));
    params.set('from_lng', String(origin.lng));
    if (origin.stationId) params.set('from_st', origin.stationId);
    params.set('to_label', destination.label);
    params.set('to_lat', String(destination.lat));
    params.set('to_lng', String(destination.lng));
    if (destination.stationId) params.set('to_st', destination.stationId);
    params.set('mode', mode);
    params.set('time', activePlan?.query.targetTime || targetTime);

    const shareUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        showToast('Tautan rute disalin ke clipboard.');
        return;
      }
    } catch {
      // fallback below
    }
    // No clipboard: the address bar is the only place left to copy the link from.
    window.history.replaceState(window.history.state, '', `?${params.toString()}${window.location.hash}`);
    showToast('Tautan rute siap dibagikan dari bilah alamat.');
  };

  useEffect(() => {
    if (sharedLinkRead) return;
    sharedLinkRead = true;
    const sp = new URLSearchParams(window.location.search);
    // Number(null) is 0, so a bare URL used to plan a trip from 0,0 on first load.
    const hasRoute = ['from_lat', 'from_lng', 'to_lat', 'to_lng'].every(
      (k) => (sp.get(k) ?? '').trim() !== '',
    );
    if (!hasRoute) return;
    const fLat = Number(sp.get('from_lat'));
    const fLng = Number(sp.get('from_lng'));
    const tLat = Number(sp.get('to_lat'));
    const tLng = Number(sp.get('to_lng'));
    if (!Number.isFinite(fLat) || !Number.isFinite(fLng) || !Number.isFinite(tLat) || !Number.isFinite(tLng)) {
      return;
    }
    const qOrigin: LocationInputValue = {
      label: sp.get('from_label') || 'Titik Asal',
      lat: fLat,
      lng: fLng,
      ...(sp.get('from_st') ? { stationId: sp.get('from_st')! } : {}),
      source: sp.get('from_st') ? 'station' : 'pin',
    };
    const qDest: LocationInputValue = {
      label: sp.get('to_label') || 'Titik Tujuan',
      lat: tLat,
      lng: tLng,
      ...(sp.get('to_st') ? { stationId: sp.get('to_st')! } : {}),
      source: sp.get('to_st') ? 'station' : 'pin',
    };
    const qMode: PlanTimeMode = sp.get('mode') === 'DEPART_NOW' ? 'DEPART_NOW' : 'ARRIVE_BY';
    const qTime = sp.get('time') || '10:00';
    setOrigin(qOrigin);
    setDestination(qDest);
    setMode(qMode);
    setTargetTime(qTime);
    void runPlan({
      orig: qOrigin,
      dest: qDest,
      planMode: qMode,
      time: qTime,
      ovOrigStationId: undefined,
      ovDestStationId: undefined,
    });
  }, [runPlan]);

  const commuteShortcuts = useMemo(() => {
    if (!savedPlaces || savedPlaces.length < 2) return [];
    const home =
      savedPlaces.find((p) => /rumah|home|kost|apartemen/i.test(p.label)) || savedPlaces[0];
    const work =
      savedPlaces.find((p) => p.id !== home.id && /kantor|office|kampus|kerja/i.test(p.label)) ||
      savedPlaces.find((p) => p.id !== home.id);
    if (!home || !work) return [];

    const toPlaceVal = (p: SavedPlace): LocationInputValue => ({
      label: p.address ? `${p.label} (${p.address})` : p.label,
      lat: p.lat,
      lng: p.lng,
      ...(p.preferredStationId ? { stationId: p.preferredStationId } : {}),
      source: 'saved',
    });

    const wibHour = Number(getCurrentWibHHMM().split(':')[0] || 9);
    const goWorkFirst = wibHour < 14;
    const goWork = {
      id: 'shortcut-go-work',
      label: `Pergi ke ${work.label}`,
      orig: toPlaceVal(home),
      dest: toPlaceVal(work),
    };
    const goHome = {
      id: 'shortcut-go-home',
      label: `Pulang ke ${home.label}`,
      orig: toPlaceVal(work),
      dest: toPlaceVal(home),
    };
    return goWorkFirst ? [goWork, goHome] : [goHome, goWork];
  }, [savedPlaces]);

  const countdownState =
    reminderActive && activeVariant
      ? formatCountdown(activeVariant.leaveOriginAt)
      : null;
  void countdownTick;

  const googleCalendarHref = (() => {
    const payload = buildCalendarPayload();
    return payload ? buildGoogleCalendarUrl(payload) : '#';
  })();

  const collapsed = Boolean(activePlan && origin && destination && !editing && !errorMsg);

  return (
    <section aria-labelledby="planner-heading" className={`planner-form-stack planner-view${collapsed ? ' is-collapsed' : ''}`}>
      <header className="view-header">
        <h1 id="planner-heading" className="view-title">
          Mau ke mana?
        </h1>
        <p className="view-subtitle">
          Kami hitung kapan kamu harus keluar rumah supaya tidak ketinggalan kereta.
        </p>
      </header>

      {/* 1-Tap Commuter Shortcuts & Quick Presets */}
      <ScrollStrip className="scroll-chip-row planner-presets" aria-label="Pintasan perjalanan & contoh rute populer">
        {commuteShortcuts.length === 0 && (
          <span className="chip-row-label" aria-hidden="true">Coba</span>
        )}
        {commuteShortcuts.map((sc) => (
          <button
            key={sc.id}
            type="button"
            id={sc.id}
            data-testid={sc.id}
            className="chip active"
            onClick={() => {
              setOrigin(sc.orig);
              setDestination(sc.dest);
              setMode('DEPART_NOW');
              const nowStr = getCurrentWibHHMM();
              setTargetTime(nowStr);
              setOverrideOriginStationId(undefined);
              setOverrideDestStationId(undefined);
              void runPlan({
                orig: sc.orig,
                dest: sc.dest,
                planMode: 'DEPART_NOW',
                time: nowStr,
                ovOrigStationId: undefined,
                ovDestStationId: undefined,
                scrollToResult: true,
              });
            }}
          >
            <Home size={13} aria-hidden="true" />
            <span>{sc.label}</span>
          </button>
        ))}

        {PRESET_SCENARIOS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            id={preset.id}
            data-testid={preset.id}
            className="chip"
            onClick={() => handleApplyPreset(preset)}
          >
            {preset.label}
          </button>
        ))}
      </ScrollStrip>

      {collapsed && activePlan && (
        <div ref={summaryRef} className="card card-tight planner-summary" data-testid="planner-summary">
          <div className="planner-summary-text">
            <div className="planner-summary-route">
              {activePlan.query.origin.label} → {activePlan.query.destination.label}
            </div>
            <div className="planner-summary-meta tabular-nums">
              {activePlan.query.mode === 'ARRIVE_BY'
                ? `Tiba sebelum ${activePlan.query.targetTime} WIB`
                : 'Berangkat sekarang'}
              {' · '}
              {accessModeLabel(accessMode)}
            </div>
          </div>
          <button
            ref={editBtnRef}
            type="button"
            id="edit-search-btn"
            data-testid="edit-search-btn"
            className="btn btn-secondary btn-sm"
            aria-label="Ubah pencarian"
            onClick={() => {
              setEditing(true);
              // Focus the form, not an input: focusing one would open its suggestions over the other.
              requestAnimationFrame(() => formRef.current?.focus({ preventScroll: true }));
            }}
          >
            Ubah
          </button>
        </div>
      )}

      {/* Main Planner Form Card */}
      <form
        ref={formRef}
        tabIndex={-1}
        className="card card-padded planner-form-stack planner-search"
        onSubmit={(e) => {
          e.preventDefault();
          void runPlan({ scrollToResult: true });
        }}
      >
        <div className="route-connector-card">
          <div className="route-connector-row">
            <div className="route-rail-col" aria-hidden="true">
              <span className="route-node-origin" />
            </div>
            <div className="route-field-stack">
              <span className="route-field-kicker" aria-hidden="true">Dari</span>
              <LocationInput
                id="origin-location"
                testId="origin-location"
                label="Dari Mana"
                placeholder="Stasiun atau alamat"
                value={origin}
                onChange={(val) => {
                  setOrigin(val);
                  setOverrideOriginStationId(undefined);
                }}
                savedPlaces={savedPlaces}
                onOpenPinPicker={() => onOpenPinPicker('origin')}
                compact={true}
              />
            </div>
          </div>

          <button
            type="button"
            id="swap-locations-btn"
            data-testid="swap-locations-btn"
            className="route-swap-float"
            onClick={handleSwapEndpoints}
            aria-label="Tukar lokasi asal dan tujuan"
            title="Tukar arah"
          >
            <ArrowUpDown size={14} aria-hidden="true" />
          </button>

          <div className="route-connector-row">
            <div className="route-rail-col" aria-hidden="true">
              <span className="route-node-dest" />
            </div>
            <div className="route-field-stack">
              <span className="route-field-kicker" aria-hidden="true">Ke</span>
              <LocationInput
                id="dest-location"
                testId="dest-location"
                label="Mau Ke Mana"
                placeholder="Stasiun, kantor, atau alamat"
                value={destination}
                onChange={(val) => {
                  setDestination(val);
                  setOverrideDestStationId(undefined);
                }}
                savedPlaces={savedPlaces}
                onOpenPinPicker={() => onOpenPinPicker('destination')}
                compact={true}
              />
            </div>
          </div>
        </div>

        {/* Mode & 24-Hour WIB Target Time */}
        <div className="planner-time-grid">
          <div className="segmented" role="group" aria-label="Pilih mode waktu">
            <button
              type="button"
              id="mode-arrive-by-btn"
              data-testid="mode-arrive-by-btn"
              className={`segmented-btn${mode === 'ARRIVE_BY' ? ' active' : ''}`}
              onClick={() => setMode('ARRIVE_BY')}
            >
              Tiba sebelum
            </button>
            <button
              type="button"
              id="mode-depart-now-btn"
              data-testid="mode-depart-now-btn"
              className={`segmented-btn${mode === 'DEPART_NOW' ? ' active' : ''}`}
              onClick={() => setMode('DEPART_NOW')}
            >
              Berangkat sekarang
            </button>
          </div>

          {mode === 'ARRIVE_BY' && (
            <Time24Input
              id="target-time-input"
              testId="target-time-input"
              value={targetTime}
              onChange={setTargetTime}
              ariaLabel="Target jam tiba dalam format 24 jam WIB"
              required
            />
          )}
        </div>

        {/* Collapsible Buffer & Access Mode Panel */}
        <div>
          <button
            type="button"
            id="toggle-buffer-panel-btn"
            data-testid="toggle-buffer-panel-btn"
            className="btn btn-ghost btn-sm"
            style={{ paddingLeft: 0, whiteSpace: 'normal', textAlign: 'left' }}
            onClick={() => setShowBufferPanel((v) => !v)}
            aria-expanded={showBufferPanel}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            Ke stasiun naik {accessModeLabel(accessMode).toLowerCase()} · cadangan {arrivalBufferMin} mnt
            {showBufferPanel ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </button>

          {showBufferPanel && (
            <div className="buffer-panel" data-testid="buffer-panel">
              <div className="input-group">
                <div className="input-label">
                  <label htmlFor="arrival-buffer-slider">Tiba lebih awal di tujuan</label>
                  <span className="tabular-nums">{arrivalBufferMin} mnt</span>
                </div>
                <input
                  id="arrival-buffer-slider"
                  data-testid="arrival-buffer-slider"
                  type="range"
                  min={0}
                  max={30}
                  step={1}
                  className="slider-field"
                  value={arrivalBufferMin}
                  onChange={(e) => setArrivalBufferMin(Number(e.target.value))}
                />
              </div>

              <div className="input-group">
                <div className="input-label">
                  <label htmlFor="entry-buffer-slider">Waktu masuk stasiun &amp; tap-in</label>
                  <span className="tabular-nums">{entryBufferMin} mnt</span>
                </div>
                <input
                  id="entry-buffer-slider"
                  data-testid="entry-buffer-slider"
                  type="range"
                  min={5}
                  max={25}
                  step={1}
                  className="slider-field"
                  value={entryBufferMin}
                  onChange={(e) => setEntryBufferMin(Number(e.target.value))}
                />
              </div>

              <div className="input-group">
                <span className="input-label">Ke stasiun naik apa?</span>
                <div className="chip-row" role="group" aria-label="Pilih moda ke stasiun">
                  {(['motorcycle', 'walk', 'car'] as AccessMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      id={`access-mode-${m}-btn`}
                      data-testid={`access-mode-${m}-btn`}
                      className={`chip${accessMode === m ? ' active' : ''}`}
                      onClick={() => setAccessMode(m)}
                    >
                      {m === 'walk' && <Footprints size={13} aria-hidden="true" />}
                      {m === 'car' && <Car size={13} aria-hidden="true" />}
                      {accessModeLabel(m)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="submit"
          id="plan-submit-btn"
          data-testid="plan-submit-btn"
          className="btn btn-primary btn-full"
          disabled={loading}
        >
          {loading ? (
            <>
              <span className="spinner" aria-hidden="true" />
              Mencari kereta…
            </>
          ) : (
            <>Cari kereta</>
          )}
        </button>

        {errorMsg && (
          <div className="warning-banner delay" data-testid="planner-error">
            <AlertTriangle size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{errorMsg}</span>
          </div>
        )}
      </form>

      {!activePlan && <FavoriteRoutesCard stations={stations} onPlan={handleFavoritePlan} />}

      {/* NO_SERVICE_TODAY Edge Case */}
      {activePlan && activePlan.status === 'NO_SERVICE_TODAY' && (
        <div className="card card-padded planner-form-stack" data-testid="no-service-card">
          <div className="warning-banner delay">
            <AlertTriangle size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>
                {activePlan.selectedOriginStation.noTrips || activePlan.selectedDestStation.noTrips
                  ? 'Tidak ada jadwal kereta di stasiun ini'
                  : 'Tidak ada kereta yang sampai tepat waktu hari ini'}
              </strong>
              <p style={{ marginTop: 4 }}>
                {activePlan.message ||
                  'Jadwal kereta hari ini tidak mencukupi target waktu Anda. Coba majukan jam tiba atau gunakan perjalanan langsung.'}
              </p>
            </div>
          </div>

          {activePlan.nextDayFirstTrain && (
            <div className="card-tight" style={{ background: 'var(--bg-subtle)', borderRadius: 'var(--radius-sm)' }}>
              <div className="section-title" style={{ marginBottom: 4 }}>
                Kereta pertama besok
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 700 }} className="tabular-nums">
                {activePlan.nextDayFirstTrain.lineName} ({activePlan.nextDayFirstTrain.trainNo})
              </div>
              <div className="timeline-sub tabular-nums">
                Berangkat dari {activePlan.nextDayFirstTrain.fromStationName} pukul{' '}
                <strong>{activePlan.nextDayFirstTrain.departureTime}</strong> · Tiba{' '}
                <strong>{activePlan.nextDayFirstTrain.arrivalTime}</strong>
              </div>
            </div>
          )}

          {activePlan.directFallback && (
            <div className="card-tight" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
              <div className="section-title" style={{ marginBottom: 4 }}>
                Langsung naik ojol atau mobil
              </div>
              <div style={{ fontSize: 13.5 }} className="tabular-nums">
                Estimasi <strong>{activePlan.directFallback.durationMin} mnt</strong> (
                {activePlan.directFallback.distanceKm.toFixed(1)} km) ·{' '}
                {formatIdr(activePlan.directFallback.fareMinIdr)} –{' '}
                {formatIdr(activePlan.directFallback.fareMaxIdr)}
              </div>
              <div style={{ marginTop: 8 }}>
                <a
                  id="no-service-gmaps-link"
                  data-testid="no-service-gmaps-link"
                  href={activePlan.directFallback.googleMapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary btn-sm"
                >
                  Buka di Google Maps
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Successful Journey Results */}
      {activePlan && activePlan.status === 'OK' && activeVariant && (
        <div className="planner-form-stack" data-testid="planner-results">
          {activePlan.plannedForTomorrow && (
            <div className="warning-banner" data-testid="tomorrow-banner">
              <strong>Kereta hari ini sudah habis. Rencana ini untuk besok pagi.</strong>
            </div>
          )}
          {/* Active Countdown Reminder Bar */}
          {reminderActive && countdownState && (
            <div className="countdown-bar" data-testid="countdown-reminder-bar">
              <div>
                <div style={{ fontSize: 12, opacity: 0.85, fontWeight: 600 }}>
                  {countdownState.isPast
                    ? 'Waktunya berangkat sekarang'
                    : `Hitung mundur berangkat (${activeVariant.leaveOriginAt} WIB)`}
                </div>
                <div style={{ fontSize: 12, opacity: 0.8 }}>
                  Menuju Stasiun {activePlan.selectedOriginStation.name}
                </div>
              </div>
              <div className="countdown-bar-clock" data-testid="countdown-clock">
                {countdownState.formatted}
              </div>
            </div>
          )}

          {/* Dark Wayfinding Hero Departure Card */}
          <article
            ref={heroCardRef}
            className="hero-departure-card"
            data-testid="hero-departure-card"
          >
            <div
              className="hero-accent-strip"
              style={{
                backgroundColor:
                  activeVariant.legs[0]?.colorHex || 'var(--accent-ok-bright)',
              }}
              aria-hidden="true"
            />
            <div className="hero-departure-top">
              <div>
                <div className="hero-kicker">
                  Keluar dari {activePlan.query.origin.label} pukul
                </div>
                <div className="hero-time-row">
                  <div className="hero-time" data-testid="hero-leave-time">
                    {activeVariant.leaveOriginAt}
                  </div>
                  <span className="hero-time-unit">WIB</span>
                </div>
              </div>

              <span
                className={`hero-badge ${
                  activeVariant.safetyMode === 'N-1'
                    ? 'safe'
                    : activeVariant.safetyMode === 'N-2'
                      ? 'neutral'
                      : 'warn'
                }`}
                data-testid="hero-safety-badge"
              >
                <ShieldCheck size={13} aria-hidden="true" />{' '}
                {getSafetyBadgeLabel(activeVariant.safetyMode, activePlan.query.mode)}
              </span>
            </div>

            <div className="hero-meta">
              <span>
                Kereta{' '}
                <strong data-testid="hero-rail-window">
                  {activeVariant.railDepartureAt} → {activeVariant.railArrivalAt}
                </strong>
              </span>
              <span>
                {activePlan.query.mode === 'ARRIVE_BY' ? (
                  <>
                    Tiba{' '}
                    <strong>
                      {activeVariant.marginBeforeTargetMin >= 0
                        ? `${activeVariant.marginBeforeTargetMin} mnt lebih awal`
                        : `${Math.abs(activeVariant.marginBeforeTargetMin)} mnt setelah target`}
                    </strong>
                  </>
                ) : (
                  <>
                    Estimasi tiba <strong>{activeVariant.arriveDestinationAt}</strong>
                  </>
                )}
              </span>
            </div>
          </article>

          {/* Variant Tabs: N / N-1 / N-2 */}
          <div className="variant-tabs" role="tablist" aria-label="Pilihan opsi kereta" onKeyDown={tabListKeys}>
            {(['N', 'N-1', 'N-2'] as SafetyMode[]).map((vMode) => {
              const variant = activePlan.variants[vMode];
              if (!variant) return null;
              const isSelected = activeVariant.safetyMode === vMode;
              return (
                <button
                  key={vMode}
                  type="button"
                  role="tab"
                  id={`variant-tab-${vMode}`}
                  data-testid={`variant-tab-${vMode}`}
                  aria-selected={isSelected}
                  aria-controls="variant-panel"
                  tabIndex={isSelected ? 0 : -1}
                  className={`variant-tab${isSelected ? ' active' : ''}`}
                  onClick={() => {
                    setSelectedVariantMode(vMode);
                    notifiedFlagsRef.current = { tenMin: false, leaveNow: false };
                  }}
                >
                  <span className="variant-tab-label">{getVariantTabShortLabel(vMode, activePlan.query.mode)}</span>
                  <span className="variant-tab-time">{variant.leaveOriginAt}</span>
                  <span className="variant-tab-sub">
                    KA {variant.railDepartureAt} · {variant.totalDurationMin} mnt
                  </span>
                </button>
              );
            })}
          </div>

          {showLastTrain && activePlan.lastTrain && (
            <LastTrainNote lastTrain={activePlan.lastTrain} destName={activePlan.selectedDestStation.name} />
          )}

          {/* Warning Banners */}
          {activePlan.warnings.isLastTrain && (
            <div className="warning-banner" data-testid="warning-last-train">
              <Clock size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Keberangkatan terakhir hari ini</strong>
                {activePlan.warnings.lastTrainMessage && (
                  <p style={{ marginTop: 2 }}>{activePlan.warnings.lastTrainMessage}</p>
                )}
              </div>
            </div>
          )}

          {activePlan.warnings.kaLokalTicketRequired && (
            <div className="warning-banner lokal" data-testid="warning-ka-lokal">
              <Ticket size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Tiket KA Lokal wajib dipesan terpisah di Access by KAI</strong>
                {activePlan.warnings.kaLokalMessage && (
                  <p style={{ marginTop: 2 }}>{activePlan.warnings.kaLokalMessage}</p>
                )}
              </div>
            </div>
          )}

          {activePlan.warnings.longHeadway && (
            <div className="warning-banner" data-testid="warning-long-headway">
              <AlertTriangle size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Jeda antar kereta cukup panjang (&gt;45 menit)</strong>
                {activePlan.warnings.longHeadwayMessage && (
                  <p style={{ marginTop: 2 }}>{activePlan.warnings.longHeadwayMessage}</p>
                )}
              </div>
            </div>
          )}

          {activePlan.warnings.delayDetected && (
            <div className="warning-banner delay" data-testid="warning-delay">
              <AlertTriangle size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Terdeteksi laporan keterlambatan aktif</strong>
                {activePlan.warnings.delayMessage && (
                  <p style={{ marginTop: 2 }}>{activePlan.warnings.delayMessage}</p>
                )}
              </div>
            </div>
          )}

          {/* Switchable Origin & Destination Station Chips */}
          {(activePlan.alternativeOriginStations.length > 1 ||
            activePlan.alternativeDestStations.length > 1) && (
            <div className="card card-tight planner-form-stack" data-testid="station-switch-card">
              {activePlan.alternativeOriginStations.length > 0 && (
                <div>
                  <div className="section-title" style={{ marginBottom: 6 }}>
                    Naik dari stasiun
                  </div>
                  <div className="chip-row">
                    {activePlan.alternativeOriginStations.map((st) => (
                      <button
                        key={st.stationId}
                        type="button"
                        id={`alt-origin-station-${st.stationId}`}
                        data-testid={`alt-origin-station-${st.stationId}`}
                        className={`chip${st.isSelected ? ' active' : ''}`}
                        onClick={() => handleSelectOriginStationChip(st.stationId)}
                      >
                        {st.stationName}
                        <span className="chip-meta">
                          {st.accessMinutes} mnt{st.isBest ? ' · terbaik' : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {activePlan.alternativeDestStations.length > 0 && (
                <div>
                  <div className="section-title" style={{ marginBottom: 6 }}>
                    Turun di stasiun
                  </div>
                  <div className="chip-row">
                    {activePlan.alternativeDestStations.map((st) => (
                      <button
                        key={st.stationId}
                        type="button"
                        id={`alt-dest-station-${st.stationId}`}
                        data-testid={`alt-dest-station-${st.stationId}`}
                        className={`chip${st.isSelected ? ' active' : ''}`}
                        onClick={() => handleSelectDestStationChip(st.stationId)}
                      >
                        {st.stationName}
                        <span className="chip-meta">
                          {st.accessMinutes} mnt{st.isDirect ? ' · tanpa transit' : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Vertical Multimodal Timeline */}
          <div
            className="card card-padded"
            data-testid="multimodal-timeline-card"
            id="variant-panel"
            role="tabpanel"
            aria-labelledby={`variant-tab-${activeVariant.safetyMode}`}
          >
            <div className="section-title">Rincian perjalanan</div>
            <div className="timeline">
              {/* Step 1: First-mile */}
              <div className="timeline-step">
                <div className="timeline-time">{activeVariant.leaveOriginAt}</div>
                <div className="timeline-track">
                  <span className="timeline-dot" />
                  <span className="timeline-line dashed" />
                </div>
                <div className="timeline-content">
                  <div className="timeline-title">
                    {activePlan.firstMile
                      ? `Menuju Stasiun ${activePlan.selectedOriginStation.name}`
                      : `Di Stasiun ${activePlan.selectedOriginStation.name}`}
                  </div>
                  {activePlan.firstMile ? (
                    <div className="timeline-sub">
                      {accessModeLabel(activePlan.firstMile.mode)} ·{' '}
                      {activePlan.firstMile.distanceKm.toFixed(1)} km ·{' '}
                      <strong>{activePlan.firstMile.durationMin} mnt</strong> (
                      {activePlan.firstMile.trafficLabel})
                    </div>
                  ) : (
                    <div className="timeline-sub">Kamu sudah di stasiun</div>
                  )}
                </div>
              </div>

              {/* Step 2: Station Entry & Tap-in */}
              <div className="timeline-step">
                <div className="timeline-time">{activeVariant.arriveOriginStationAt}</div>
                <div className="timeline-track">
                  <span className="timeline-dot" />
                  <span className="timeline-line dashed" />
                </div>
                <div className="timeline-content">
                  <div className="timeline-title">
                    Masuk &amp; tap-in
                  </div>
                  <div className="timeline-sub">
                    {activePlan.query.entryBufferMin} mnt untuk ke peron
                  </div>
                </div>
              </div>

              {/* Step 3+: Rail Legs */}
              {activeVariant.legs.map((leg, idx) => (
                <React.Fragment key={`${leg.trainNo}-${leg.fromStationId}-${idx}`}>
                  {idx > 0 && (
                    <div className="timeline-step">
                      <div className="timeline-time">
                        {activeVariant.legs[idx - 1]?.arrivalTime ?? leg.departureTime}
                      </div>
                      <div className="timeline-track">
                        <span
                          className="timeline-dot"
                          style={{ borderColor: leg.colorHex }}
                        />
                        <span
                          className="timeline-line dashed"
                          style={{ borderLeftColor: 'var(--border-strong)' }}
                        />
                      </div>
                      <div className="timeline-content">
                        <div className="transfer-box">
                          <span>
                            <strong>Pindah kereta di {leg.fromStationName}</strong>
                          </span>
                          <span className="badge badge-neutral tabular-nums">
                            Tunggu {leg.transferWaitBeforeMin ?? 8} mnt
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="timeline-step">
                    <div className="timeline-time">{leg.departureTime}</div>
                    <div className="timeline-track">
                      <span
                        className="timeline-dot"
                        style={{
                          borderColor: leg.colorHex,
                          backgroundColor: leg.colorHex,
                        }}
                      />
                      <span
                        className="timeline-line"
                        style={{ backgroundColor: leg.colorHex }}
                      />
                    </div>
                    <div className="timeline-content">
                      <div className="timeline-title">
                        <span
                          className="line-pill"
                          style={{ backgroundColor: underWhiteText(leg.colorHex) }}
                        >
                          <TrainFront size={12} aria-hidden="true" />
                          {leg.lineName}
                        </span>
                        <span className="tabular-nums" style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                          {leg.trainNo.startsWith('KA-') ? leg.trainNo : `KA ${leg.trainNo}`}
                        </span>
                      </div>
                      <div className="timeline-sub">
                        {leg.fromStationName} ({leg.departureTime}) → {leg.toStationName} (
                        {leg.arrivalTime}) · <strong>{leg.durationMin} mnt</strong> ·{' '}
                        {leg.stopsCount} stasiun ·{' '}
                        {leg.fareIncludedInKrlTap
                          ? leg.fareIdr > 0
                            ? `+${formatIdr(leg.fareIdr)} (tetap 1× tap KRL)`
                            : 'sudah termasuk tap KRL'
                          : formatIdr(leg.fareIdr)}
                      </div>
                      <div className="timeline-sub" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                        Arah {leg.headsign} · {leg.dataSource}
                        {leg.delayMinutes > 0 ? ` · Terlambat +${leg.delayMinutes} mnt` : ''}
                      </div>
                    </div>
                  </div>
                </React.Fragment>
              ))}

              {/* Step 4: Exit Platform */}
              <div className="timeline-step">
                <div className="timeline-time">{activeVariant.railArrivalAt}</div>
                <div className="timeline-track">
                  <span className="timeline-dot" />
                  <span className="timeline-line dashed" />
                </div>
                <div className="timeline-content">
                  <div className="timeline-title">
                    Keluar di Stasiun {activePlan.selectedDestStation.name}
                  </div>
                  <div className="timeline-sub">
                    Tap-out &amp; keluar stasiun ({activePlan.query.exitBufferMin} mnt)
                  </div>
                </div>
              </div>

              {/* Step 5: Last-mile arrival */}
              <div className="timeline-step">
                <div className="timeline-time">{activeVariant.arriveDestinationAt}</div>
                <div className="timeline-track">
                  <span
                    className="timeline-dot"
                    style={{
                      borderColor: 'var(--accent-ok)',
                      backgroundColor: 'var(--accent-ok)',
                    }}
                  />
                </div>
                <div className="timeline-content">
                  <div className="timeline-title">Tiba di {activePlan.query.destination.label}</div>
                  <div className="timeline-sub">
                    Total <strong>{activeVariant.totalDurationMin} mnt</strong> dari pintu ke pintu
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Last-Mile Comparison Cards */}
          {activePlan.lastMileOptions.length > 0 && (
            <div className="card card-padded planner-form-stack" data-testid="last-mile-section">
              <div className="section-title" style={{ marginBottom: 0 }}>
                Dari Stasiun {activePlan.selectedDestStation.name} ke tujuan
              </div>

              <div className="last-mile-grid">
                {activePlan.lastMileOptions.map((opt) => (
                  <div
                    key={opt.id}
                    className={`mode-card${opt.recommended ? ' recommended' : ''}`}
                    data-testid={`last-mile-card-${opt.id}`}
                  >
                    <div>
                      <div className="mode-card-header">
                        <div className="mode-card-title">{opt.title}</div>
                        {opt.recommended && (
                          <span className="badge badge-safe">Disarankan</span>
                        )}
                      </div>
                      <div className="mode-card-sub">{opt.subtitle}</div>
                      {opt.matchedCorridors && opt.matchedCorridors.length > 0 && (
                        <div className="chip-row" style={{ marginTop: 6 }}>
                          {opt.matchedCorridors.map((corridor) => (
                            <span key={corridor} className="badge badge-neutral">
                              Koridor {corridor}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="mode-card-stats">
                        <span>
                          {opt.durationMin} mnt · {opt.distanceKm.toFixed(1)} km
                        </span>
                        <span>{opt.fareLabel}</span>
                      </div>
                      <div className="chip-row" style={{ marginTop: 8 }}>
                        <a
                          id={`lastmile-gmaps-${opt.id}`}
                          data-testid={`lastmile-gmaps-${opt.id}`}
                          href={opt.deepLinks.googleMaps}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-secondary btn-sm"
                        >
                          Google Maps
                          <ExternalLink size={12} aria-hidden="true" />
                        </a>
                        {opt.deepLinks.gojek && (
                          <a
                            id={`lastmile-gojek-${opt.id}`}
                            data-testid={`lastmile-gojek-${opt.id}`}
                            href={opt.deepLinks.gojek}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-secondary btn-sm"
                          >
                            Gojek
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        )}
                        {opt.deepLinks.grab && (
                          <a
                            id={`lastmile-grab-${opt.id}`}
                            data-testid={`lastmile-grab-${opt.id}`}
                            href={opt.deepLinks.grab}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-secondary btn-sm"
                          >
                            Grab
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Fare Summary */}
          <div className="card card-padded planner-form-stack" data-testid="fare-summary-card">
            <div className="section-title" style={{ marginBottom: 0 }}>
              Perkiraan biaya
            </div>

            <div className="fare-summary">
              <div>
                <div className="fare-cell-label">Paling hemat</div>
                <div className="fare-cell-value" data-testid="fare-total-hemat">
                  {formatIdr(activeVariant.fareBreakdown.totalHematIdr)}
                </div>
              </div>
              <div>
                <div className="fare-cell-label">Paling cepat (pakai ojol)</div>
                <div className="fare-cell-value" data-testid="fare-total-cepat">
                  {formatIdr(activeVariant.fareBreakdown.totalCepatIdr)}
                </div>
              </div>
            </div>

            <div className="timeline-sub" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
              <span>
                Tiket KRL: <strong>{formatIdr(activeVariant.fareBreakdown.krlFareIdr)}</strong>
              </span>
              {activeVariant.fareBreakdown.kaLokalFareIdr > 0 && (
                <span>
                  Tiket KA Lokal (Access by KAI):{' '}
                  <strong>{formatIdr(activeVariant.fareBreakdown.kaLokalFareIdr)}</strong>
                </span>
              )}
              <span>
                Total kereta: <strong>{formatIdr(activeVariant.fareBreakdown.railTotalIdr)}</strong>
              </span>
            </div>
          </div>

          <SaveRouteChips
            fromStationId={activePlan.selectedOriginStation.id}
            toStationId={activePlan.selectedDestStation.id}
          />

          {/* Action Buttons */}
          <div className="planner-actions-row" data-testid="planner-actions-row">
            {activeVariant.legs.length > 0 && (
              <AlightAlarm
                lastLeg={activeVariant.legs[activeVariant.legs.length - 1]}
                stations={stations}
              />
            )}

            <button
              type="button"
              id="toggle-reminder-btn"
              data-testid="toggle-reminder-btn"
              className={`btn btn-sm btn-span ${reminderActive ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => void handleToggleReminder()}
            >
              {reminderActive ? (
                <BellRing size={15} aria-hidden="true" />
              ) : (
                <Bell size={15} aria-hidden="true" />
              )}
              {reminderActive ? 'Pengingat aktif' : 'Ingatkan saya saat harus berangkat'}
            </button>

            <a
              id="google-calendar-btn"
              data-testid="google-calendar-btn"
              href={googleCalendarHref}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary btn-sm"
            >
              <Calendar size={15} aria-hidden="true" />
              Google Calendar
            </a>

            <button
              type="button"
              id="download-ics-btn"
              data-testid="download-ics-btn"
              className="btn btn-secondary btn-sm"
              onClick={handleDownloadIcs}
            >
              <Download size={15} aria-hidden="true" />
              Unduh .ics
            </button>

            <button
              type="button"
              id="save-routine-btn"
              data-testid="save-routine-btn"
              className="btn btn-secondary btn-sm"
              onClick={handleSaveRoutine}
            >
              <BookmarkPlus size={15} aria-hidden="true" />
              Simpan rute
            </button>

            <button
              type="button"
              id="share-route-btn"
              data-testid="share-route-btn"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleShareRoute()}
            >
              <Share2 size={15} aria-hidden="true" />
              Bagikan
            </button>

            <button
              type="button"
              id="show-on-map-btn"
              data-testid="show-on-map-btn"
              className="btn btn-secondary btn-sm btn-span"
              onClick={onShowOnMap}
            >
              <MapIcon size={15} aria-hidden="true" />
              Lihat di peta
            </button>
          </div>

          {feedbackBanner && (
            <div className="badge badge-safe" style={{ alignSelf: 'flex-start', padding: '6px 12px' }}>
              {feedbackBanner}
            </div>
          )}

          <p className="data-note" data-testid="data-source-note">
            <Info size={14} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              {activePlan.dataSourceSummary}. Jam kereta bisa berbeda, jadi cek ulang papan di
              stasiun. Dihitung {activePlan.generatedAtWib} WIB.
            </span>
          </p>
        </div>
      )}

      {toastMsg && (
        <div className="toast-banner" data-testid="planner-toast">
          <Check size={15} color="#22C55E" aria-hidden="true" />
          <span>{toastMsg}</span>
        </div>
      )}
    </section>
  );
};
