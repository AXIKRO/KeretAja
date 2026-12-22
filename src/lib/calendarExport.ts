export interface CalendarEventParams {
  title: string;
  description: string;
  location: string;
  startHHMM: string;
  endHHMM: string;
  /** What the plan was for, so the dates follow the trip rather than the moment of export. */
  plan: { arriveBy: boolean; targetHHMM: string; plannedAtHHMM: string };
}

function getWibNowParts(): {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
} {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const lookup = (type: string): number => {
    const found = parts.find((p) => p.type === type)?.value || '0';
    return Number.parseInt(found, 10);
  };
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hours: lookup('hour') % 24,
    minutes: lookup('minute'),
    seconds: lookup('second'),
  };
}

function parseHHMM(hhmm: string): { h: number; m: number } {
  const [hRaw, mRaw] = hhmm.split(':');
  const h = Math.max(0, Math.min(23, Number.parseInt(hRaw || '0', 10) || 0));
  const m = Math.max(0, Math.min(59, Number.parseInt(mRaw || '0', 10) || 0));
  return { h, m };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const DAY_MIN = 1440;
const WIB_OFFSET_MIN = 7 * 60;

const minuteOfDay = (hhmm: string): number => {
  const { h, m } = parseHHMM(hhmm);
  return h * 60 + m;
};
const mod = (n: number): number => ((n % DAY_MIN) + DAY_MIN) % DAY_MIN;
/** WIB minutes since the epoch at which the clock next reads `hhmm`, counting `from` itself. */
const atOrAfter = (hhmm: string, from: number): number => from + mod(minuteOfDay(hhmm) - from);
const atOrBefore = (hhmm: string, to: number): number => to - mod(to - minuteOfDay(hhmm));

function utcStamp(wibMinutes: number): string {
  return new Date((wibMinutes - WIB_OFFSET_MIN) * 60000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * "Arrive by" is the next time that clock reading came round after planning, and the departure is
 * the one just before it, even if it has passed since. "Leave now" counts forward from planning.
 */
function resolveStartAndEndDates({ startHHMM, endHHMM, plan }: CalendarEventParams): {
  startStamp: string;
  endStamp: string;
} {
  const now = Math.floor(Date.now() / 60000) + WIB_OFFSET_MIN;
  const planned = atOrBefore(plan.plannedAtHHMM, now);
  const start = plan.arriveBy
    ? atOrBefore(startHHMM, atOrAfter(plan.targetHHMM, planned))
    : atOrAfter(startHHMM, planned - 60); // an hour of slack for rounding
  return { startStamp: utcStamp(start), endStamp: utcStamp(atOrAfter(endHHMM, start + 1)) };
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export function formatCountdown(targetHHMM: string): {
  formatted: string;
  secondsLeft: number;
  isPast: boolean;
} {
  const now = getWibNowParts();
  const { h, m } = parseHHMM(targetHHMM);
  const nowSec = now.hours * 3600 + now.minutes * 60 + now.seconds;
  const targetSec = h * 3600 + m * 60;
  let diff = targetSec - nowSec;
  if (diff < -43200) {
    diff += 86400;
  }

  if (diff <= 0) {
    return {
      formatted: '00:00:00',
      secondsLeft: 0,
      isPast: true,
    };
  }

  const hours = Math.floor(diff / 3600);
  const minutes = Math.floor((diff % 3600) / 60);
  const seconds = diff % 60;
  return {
    formatted: `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
    secondsLeft: diff,
    isPast: false,
  };
}

export function formatIdr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
  return `Rp${new Intl.NumberFormat('id-ID').format(safe)}`;
}

export function buildIcsContent(params: CalendarEventParams): string {
  const { startStamp, endStamp } = resolveStartAndEndDates(params);
  const dtStamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const uid = `keretaja-${dtStamp}-${Math.random().toString(36).slice(2, 8)}@keretaja.id`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//KeretAja//Commuter Wayfinder//ID',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${startStamp}`,
    `DTEND:${endStamp}`,
    `SUMMARY:${escapeIcsText(params.title)}`,
    `DESCRIPTION:${escapeIcsText(params.description)}`,
    `LOCATION:${escapeIcsText(params.location)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText('10 menit lagi waktu berangkat ke stasiun')}`,
    'TRIGGER:-PT10M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  return `${lines.join('\r\n')}\r\n`;
}

export function downloadIcsFile(filename: string, content: string): void {
  const safeName = filename.endsWith('.ics') ? filename : `${filename}.ics`;
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildGoogleCalendarUrl(params: CalendarEventParams): string {
  const { startStamp, endStamp } = resolveStartAndEndDates(params);
  const query = new URLSearchParams({
    action: 'TEMPLATE',
    text: params.title,
    dates: `${startStamp}/${endStamp}`,
    details: params.description,
    location: params.location,
    ctz: 'Asia/Jakarta',
  });
  return `https://calendar.google.com/calendar/render?${query.toString()}`;
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export function sendDepartureNotification(title: string, body: string): boolean {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }
  try {
    new Notification(title, {
      body,
      icon: '/icon.svg',
      tag: 'keretaja-departure-reminder',
    });
    return true;
  } catch {
    return false;
  }
}
