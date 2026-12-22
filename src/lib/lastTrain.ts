/**
 * Whether the shown departure (HH:mm) leaves within 3 h of the last train. Both service-day values
 * are in seconds. A delayed train can leave past 03:00, so the clock reading is placed at its first
 * occurrence from now on rather than by a fixed 03:00 cut.
 */
export function leavesNearLastTrain(departureHHMM: string, lastDepartureSec: number, nowSec: number): boolean {
  const [h, m] = departureHHMM.split(':').map(Number);
  const from = nowSec - 60;
  const depSec = from + ((((h * 3600 + m * 60 - from) % 86400) + 86400) % 86400);
  const gap = lastDepartureSec - depSec;
  return gap >= 0 && gap <= 3 * 3600;
}
