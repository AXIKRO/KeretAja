import {
  createReportsStore,
  applyVote,
  createHttpError,
  RATE_LIMIT_MS,
  RATE_LIMIT_MESSAGE,
  DUPLICATE_VOTE_MESSAGE,
} from './reportsCore.js';

/**
 * Community reports in Cloudflare D1. Rows are only inserted, never updated, so concurrent isolates
 * cannot overwrite each other. Each request loads them into a core store (which keeps every rule);
 * the database alone enforces one report per 10 minutes and one vote per client.
 */
const KEEP_MS = 24 * 60 * 60 * 1000;

const iso = (ms) => new Date(ms).toISOString();

export function createD1Reports(db, secretSalt) {
  let salt = secretSalt;

  // Only a keyed hash of the network address is ever stored.
  async function hashClient(clientId) {
    if (!salt) {
      await db
        .prepare("INSERT OR IGNORE INTO report_meta (key, value) VALUES ('salt', ?)")
        .bind(crypto.randomUUID())
        .run();
      salt = (await db.prepare("SELECT value FROM report_meta WHERE key = 'salt'").first()).value;
    }
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(salt),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(String(clientId || 'anonymous')));
    return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // shortcut: reads the whole day's rows on every call; cache or filter in SQL if reports get busy.
  async function loadStore(onSave) {
    const since = iso(Date.now() - KEEP_MS);
    const [reportRows, voteRows] = await db.batch([
      db.prepare('SELECT * FROM reports WHERE created_at >= ?').bind(since),
      db
        .prepare(
          `SELECT v.* FROM report_votes v JOIN reports r ON r.id = v.report_id
           WHERE r.created_at >= ? ORDER BY v.created_at`,
        )
        .bind(since),
    ]);

    const reports = reportRows.results.map((row) => ({
      id: row.id,
      clientId: row.client_hash,
      displayAuthor: row.display_author,
      lineId: row.line_id,
      stationId: row.station_id,
      category: row.category,
      estimatedDelayMin: row.delay_min,
      note: row.note,
      confirmCount: 0,
      resolvedCount: 0,
      status: 'ACTIVE',
      voters: {},
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    }));
    const byId = new Map(reports.map((r) => [r.id, r]));
    for (const v of voteRows.results) {
      const report = byId.get(v.report_id);
      if (report) applyVote(report, v.client_hash, v.vote_type, Date.parse(v.created_at));
    }

    return createReportsStore({ load: () => reports, save: onSave });
  }

  return {
    async listActiveReports(query) {
      return (await loadStore()).listActiveReports(query);
    },

    // Schedules and planning call this; a database fault must not take them down.
    async getActiveDelaysByLine() {
      try {
        return (await loadStore()).getActiveDelaysByLine();
      } catch (err) {
        console.error('REPORTS_DB read failed', err);
        return {};
      }
    },

    async createReport(input) {
      const clientId = await hashClient(input.clientId);
      let saved;
      const store = await loadStore((all) => {
        saved = all[all.length - 1];
      });
      const result = store.createReport({ ...input, clientId });

      const [insert] = await db.batch([
        db
          .prepare(
            `INSERT INTO reports (id, client_hash, display_author, line_id, station_id, category,
               delay_min, note, created_at, expires_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE NOT EXISTS (
               SELECT 1 FROM reports WHERE client_hash = ? AND line_id = ? AND created_at > ?
             )`,
          )
          .bind(
            saved.id,
            clientId,
            saved.displayAuthor,
            saved.lineId,
            saved.stationId,
            saved.category,
            saved.estimatedDelayMin,
            saved.note,
            saved.createdAt,
            saved.expiresAt,
            clientId,
            saved.lineId,
            iso(Date.parse(saved.createdAt) - RATE_LIMIT_MS),
          ),
        db
          .prepare('DELETE FROM report_votes WHERE report_id IN (SELECT id FROM reports WHERE created_at < ?)')
          .bind(iso(Date.now() - KEEP_MS)),
        db.prepare('DELETE FROM reports WHERE created_at < ?').bind(iso(Date.now() - KEEP_MS)),
      ]);
      if (!insert.meta.changes) throw createHttpError(429, RATE_LIMIT_MESSAGE);
      return result;
    },

    async voteReport(input) {
      const clientId = await hashClient(input.clientId);
      const store = await loadStore();
      const result = store.voteReport({ ...input, clientId });
      const insert = await db
        .prepare(
          `INSERT OR IGNORE INTO report_votes (report_id, client_hash, vote_type, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(result.id, clientId, String(input.voteType).trim().toUpperCase(), iso(Date.now()))
        .run();
      if (!insert.meta.changes) throw createHttpError(409, DUPLICATE_VOTE_MESSAGE);
      return result;
    },
  };
}
