import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../../functions/api/[[path]].js';
import { getLines, getStations } from '../../server/railEngine.js';

// The few D1 methods the store uses, over node:sqlite.
function fakeD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../../migrations/0001_reports.sql', import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
    exec: () =>
      /^\s*SELECT/i.test(sql)
        ? { results: sqlite.prepare(sql).all(...args) }
        : { meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } },
  });
  return { sqlite, prepare: (sql) => statement(sql), batch: async (list) => list.map((s) => s.exec()) };
}

// Every request builds its own store, so two calls stand for two isolates sharing one database.
async function call(db, method, path, ip, body) {
  const res = await onRequest({
    env: { REPORTS_DB: db },
    request: new Request(`http://x${path}`, {
      method,
      headers: { 'cf-connecting-ip': ip },
      body: body && JSON.stringify(body),
    }),
  });
  return { status: res.status, body: await res.json() };
}

const lineId = getLines()[0].id;
const stationId = getStations()[0].id;
const report = { lineId, stationId, category: 'DELAY', estimatedDelayMin: 12, note: "'); DROP TABLE reports;--" };
const create = (db, ip) => call(db, 'POST', '/api/v1/reports', ip, report);
const vote = (db, id, ip, voteType) => call(db, 'POST', `/api/v1/reports/${id}/vote`, ip, { voteType });
const list = async (db) => (await call(db, 'GET', '/api/v1/reports', '10.0.0.99')).body.reports;

test('reports persist, rate limit and hide the address', async () => {
  const db = fakeD1();
  const created = await create(db, '10.0.0.1');
  assert.equal(created.status, 201);
  assert.equal((await list(db))[0].id, created.body.report.id);
  assert.equal((await list(db))[0].note, report.note);
  assert.equal((await create(db, '10.0.0.1')).status, 429);
  const dump = JSON.stringify(db.sqlite.prepare('SELECT * FROM reports').all());
  assert.ok(!dump.includes('10.0.0.1'));
});

test('concurrent creates from one client keep a single row', async () => {
  const db = fakeD1();
  const results = await Promise.all([create(db, '10.0.0.2'), create(db, '10.0.0.2')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 429]);
  assert.equal((await list(db)).length, 1);
});

test('concurrent votes are all counted, one per client, and three resolve', async () => {
  const db = fakeD1();
  const { id, expiresAt } = (await create(db, '10.0.0.3')).body.report;

  const twice = await Promise.all([vote(db, id, '10.0.1.1', 'CONFIRM'), vote(db, id, '10.0.1.1', 'CONFIRM')]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409]);
  await Promise.all([vote(db, id, '10.0.1.2', 'CONFIRM'), vote(db, id, '10.0.1.3', 'CONFIRM')]);
  const [now] = await list(db);
  assert.equal(now.confirmCount, 3);
  assert.equal(Date.parse(now.expiresAt) - Date.parse(expiresAt), 45 * 60 * 1000);

  await Promise.all([1, 2, 3].map((n) => vote(db, id, `10.0.2.${n}`, 'RESOLVED')));
  assert.equal((await list(db)).length, 0);
  assert.equal((await vote(db, id, '10.0.3.1', 'CONFIRM')).status, 400);
  assert.equal((await vote(db, 'missing', '10.0.3.1', 'CONFIRM')).status, 404);
});

test('rows older than a day are deleted on the next report', async () => {
  const db = fakeD1();
  await create(db, '10.0.0.4');
  db.sqlite.prepare('UPDATE reports SET created_at = ?').run('2020-01-01T00:00:00.000Z');
  await create(db, '10.0.0.5');
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM reports').get().n, 1);
});

test('a database without tables still serves departures', async (t) => {
  t.mock.method(console, 'error', () => {});
  const broken = {
    prepare: () => ({ bind() { return this; } }),
    batch: async () => {
      throw new Error('no such table');
    },
  };
  const res = await call(broken, 'GET', `/api/v1/stations/${stationId}/departures`, '10.0.0.6');
  assert.equal(res.status, 200);
});
