import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, MapPinned } from 'lucide-react';
import type { RailLeg, Station } from '@shared/types';
import { fetchTripDetail } from '../lib/api';
import {
  requestBrowserNotificationPermission,
  sendDepartureNotification,
} from '../lib/calendarExport';
import { useAnnounce } from '../lib/interaction';

/** Ring when the rider is this close to the station before their stop. */
const ALERT_RADIUS_M = 600;

function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

function ringOnce(): void {
  try {
    navigator.vibrate?.([400, 200, 400, 200, 800]);
  } catch {
    // vibration not supported (e.g. iPhone)
  }
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.2;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 1.2);
  } catch {
    // audio blocked
  }
}

type AlarmState = 'off' | 'arming' | 'watching' | 'rang' | 'error';

interface Props {
  lastLeg: RailLeg;
  stations: Station[];
}

/**
 * Vibrates and notifies one station before the rider's stop, using the phone's GPS.
 * Works while KeretAja stays open; browsers pause GPS when the screen locks.
 */
export const AlightAlarm: React.FC<Props> = ({ lastLeg, stations }) => {
  const [state, setState] = useState<AlarmState>('off');
  const [message, setMessage] = useState<string>('');
  const [distance, setDistance] = useState<number | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  // Only a change of message is read out; the paragraph's distance updates every few seconds.
  useAnnounce(message);

  const stop = useCallback(() => {
    if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
    watchIdRef.current = null;
    void wakeLockRef.current?.release().catch(() => undefined);
    wakeLockRef.current = null;
  }, []);

  useEffect(() => () => stop(), [stop]);

  useEffect(() => {
    // A new plan means a new stop: switch the alarm off.
    stop();
    setState('off');
    setDistance(null);
  }, [lastLeg.trainNo, lastLeg.toStationId, stop]);

  const start = async () => {
    if (!('geolocation' in navigator)) {
      setState('error');
      setMessage('Ponsel ini tidak memberi akses GPS ke peramban.');
      return;
    }
    setState('arming');
    setMessage('');

    // The station before the stop is the warning point; fall back to the stop itself.
    let alertStation = stations.find((s) => s.id === lastLeg.toStationId);
    try {
      const trip = await fetchTripDetail(lastLeg.trainNo);
      const idx = trip.stops.findIndex((s) => s.stationId === lastLeg.toStationId);
      const prev = idx > 0 ? trip.stops[idx - 1] : undefined;
      const fromIdx = trip.stops.findIndex((s) => s.stationId === lastLeg.fromStationId);
      if (prev && idx - 1 > fromIdx) {
        alertStation = stations.find((s) => s.id === prev.stationId) ?? alertStation;
      }
    } catch {
      // keep the destination as the warning point
    }
    if (!alertStation) {
      setState('error');
      setMessage('Lokasi stasiun tujuan tidak ditemukan.');
      return;
    }

    await requestBrowserNotificationPermission();
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> };
      };
      wakeLockRef.current = (await nav.wakeLock?.request('screen')) ?? null;
    } catch {
      // wake lock refused; the hint below asks to keep the screen on
    }

    const target = alertStation;
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const d = distanceM(pos.coords.latitude, pos.coords.longitude, target.lat, target.lng);
        setDistance(Math.round(d));
        setState((prev) => (prev === 'rang' ? prev : 'watching'));
        if (d <= ALERT_RADIUS_M) {
          ringOnce();
          sendDepartureNotification(
            'Siap-siap turun · KeretAja',
            `Kamu dekat Stasiun ${target.name}. Turun di stasiun berikutnya: ${lastLeg.toStationName}.`,
          );
          setState('rang');
          setMessage(`Kamu sudah dekat ${target.name}. Turun di ${lastLeg.toStationName}.`);
          stop();
        }
      },
      () => {
        setState('error');
        setMessage('Izin lokasi ditolak atau GPS tidak tersedia.');
        stop();
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 },
    );
    setMessage(`Alarm bunyi saat kamu mendekati ${target.name}, satu stasiun sebelum ${lastLeg.toStationName}.`);
  };

  const active = state === 'arming' || state === 'watching';

  return (
    <div className="alight-alarm" data-testid="alight-alarm">
      <button
        type="button"
        id="alight-alarm-btn"
        data-testid="alight-alarm-btn"
        className={`btn btn-sm btn-span ${active ? 'btn-primary' : 'btn-secondary'}`}
        onClick={() => {
          if (active) {
            stop();
            setState('off');
            setMessage('');
            setDistance(null);
          } else {
            void start();
          }
        }}
      >
        {active ? <BellRing size={15} aria-hidden="true" /> : <MapPinned size={15} aria-hidden="true" />}
        {active ? 'Matikan alarm turun' : `Alarm sebelum turun di ${lastLeg.toStationName}`}
      </button>
      {message && (
        <p className={`alight-alarm-msg${state === 'error' ? ' is-error' : ''}`}>
          {message}
          {state === 'watching' && distance !== null ? ` Jarak sekarang ${(distance / 1000).toFixed(1)} km.` : ''}
          {active ? ' Biarkan layar menyala dan KeretAja tetap terbuka.' : ''}
        </p>
      )}
    </div>
  );
};

export default AlightAlarm;
