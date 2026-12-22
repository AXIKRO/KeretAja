import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../../functions/api/[[path]].js';

const bad = '%E0%A4%A';

for (const [method, path] of [
  ['GET', `/api/v1/stations/${bad}/access`],
  ['GET', `/api/v1/stations/${bad}/departures`],
  ['GET', `/api/v1/trips/${bad}`],
  ['POST', `/api/v1/reports/${bad}/vote`],
]) {
  test(`malformed escape gives 400: ${method} ${path}`, async () => {
    const res = await onRequest({
      request: new Request(`http://localhost${path}`, { method, ...(method === 'POST' ? { body: '{}' } : {}) }),
      env: {},
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'Alamat permintaan tidak valid.');
  });
}
