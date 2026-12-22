/**
 * Station ids one leg passes, in the train's own stop order. Line kilometres cannot tell a
 * branch apart: the Nambo branch shares the Bogor line's numbering.
 */
export function legStopIds(
  stops: { stationId: string; departureTime: string }[],
  leg: { fromStationId: string; toStationId: string; scheduledDepartureTime: string },
): string[] {
  const isFrom = (s: { stationId: string }) => s.stationId === leg.fromStationId;
  // A loop train can call twice; the departure time picks the right call.
  let start = stops.findIndex((s) => isFrom(s) && s.departureTime === leg.scheduledDepartureTime);
  if (start < 0) start = stops.findIndex(isFrom);
  const end = stops.findIndex((s, i) => i > start && s.stationId === leg.toStationId);
  return start < 0 || end < 0
    ? [leg.fromStationId, leg.toStationId]
    : stops.slice(start, end + 1).map((s) => s.stationId);
}
