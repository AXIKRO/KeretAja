import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGoogleCalendarUrl, buildIcsContent } from '../../src/lib/calendarExport.ts';

/** Event times as WIB "DD HH:mm" when exporting at `now` (WIB, December 2026). */
function dates(t, now, [start, end], plannedAt, target) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`2026-12-${now}:00+07:00`) });
  const params = {
    title: 't', description: 'd', location: 'l', startHHMM: start, endHHMM: end,
    plan: { arriveBy: target !== null, targetHHMM: target ?? plannedAt, plannedAtHHMM: plannedAt },
  };
  const range = new URL(buildGoogleCalendarUrl(params)).searchParams.get('dates');
  assert.ok(buildIcsContent(params).includes(`DTSTART:${range.split('/')[0]}`));
  t.mock.timers.reset();
  return range.split('/').map((s) => {
    const utc = Date.parse(s.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z'));
    return new Date(utc + 7 * 3600_000).toISOString().slice(8, 16).replace('T', ' ');
  });
}

const cases = [
  // name, export at, [leave, arrive], planned at, arrive-by target (null: leave now), expected
  ['arrive by: departure still ahead', '22T07:00', ['08:50', '09:55'], '07:00', '10:00', ['22 08:50', '22 09:55']],
  ['arrive by: departure just passed stays today', '22T07:00', ['06:50', '07:55'], '07:00', '08:00', ['22 06:50', '22 07:55']],
  ['arrive by: exported after the trip', '22T08:10', ['06:50', '07:55'], '07:00', '08:00', ['22 06:50', '22 07:55']],
  ['arrive by: a time already gone when planning means tomorrow', '22T20:00', ['06:50', '07:55'], '20:00', '08:00', ['23 06:50', '23 07:55']],
  ['arrive by: trip over midnight, planned the evening before', '21T23:00', ['23:50', '00:40'], '23:00', '00:45', ['21 23:50', '22 00:40']],
  ['arrive by: after midnight, departed before it', '22T00:20', ['23:50', '00:40'], '00:20', '00:45', ['21 23:50', '22 00:40']],
  ['arrive by: daytime target planned after midnight', '22T01:00', ['08:50', '09:55'], '01:00', '10:00', ['22 08:50', '22 09:55']],
  ['arrive by: leaving before 03:00 for the first train', '22T01:00', ['02:50', '04:55'], '01:00', '05:00', ['22 02:50', '22 04:55']],
  ['leave now: exported a few minutes late', '22T14:05', ['14:02', '14:50'], '14:00', null, ['22 14:02', '22 14:50']],
  ['leave now: first train tomorrow', '22T23:50', ['04:00', '05:00'], '23:50', null, ['23 04:00', '23 05:00']],
];

for (const [name, now, times, plannedAt, target, expected] of cases) {
  test(name, (t) => assert.deepEqual(dates(t, now, times, plannedAt, target), expected));
}
