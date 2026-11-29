// Shared online leaderboard: a Cloudflare Worker with a D1 (SQLite) database.
// Deploy steps are in README.md. The rules are the same file the game uses offline.
import core from "../leaderboard-core.js";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL,
     name_key TEXT NOT NULL UNIQUE, token_hash TEXT NOT NULL UNIQUE, car_style TEXT NOT NULL, country_code TEXT)`,
  `CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER NOT NULL,
     track_id TEXT NOT NULL, frames INTEGER NOT NULL, recording TEXT NOT NULL, car_style TEXT NOT NULL,
     country_code TEXT, time INTEGER NOT NULL, UNIQUE (account_id, track_id))`,
  `CREATE INDEX IF NOT EXISTS entries_rank ON entries (track_id, frames, id)`,
];

const ACCOUNT = `id, username, token_hash AS tokenHash, car_style AS carStyle, country_code AS countryCode FROM accounts`;
const ENTRY = `e.id, e.account_id AS accountId, e.track_id AS trackId, e.frames, e.recording, e.car_style AS carStyle,
  e.country_code AS countryCode, e.time FROM entries e`;

function d1Store(db) {
  const sql = (query, ...values) => db.prepare(query).bind(...values);
  return {
    accountByName: (nameKey) => sql(`SELECT ${ACCOUNT} WHERE name_key = ?`, nameKey).first(),
    accountByHash: (hash) => sql(`SELECT ${ACCOUNT} WHERE token_hash = ?`, hash).first(),
    async createAccount(a) {
      const done = await sql(
        `INSERT OR IGNORE INTO accounts (username, name_key, token_hash, car_style, country_code) VALUES (?, ?, ?, ?, ?)`,
        a.username, a.nameKey, a.tokenHash, a.carStyle, a.countryCode).run();
      return done.meta.changes > 0;
    },
    setStyle: (id, carStyle, countryCode) =>
      sql(`UPDATE accounts SET car_style = ?, country_code = ? WHERE id = ?`, carStyle, countryCode, id).run(),
    getEntry: (accountId, trackId) => sql(`SELECT ${ENTRY} WHERE e.account_id = ? AND e.track_id = ?`, accountId, trackId).first(),
    async saveEntry(e) {
      const [, inserted] = await db.batch([
        sql(`DELETE FROM entries WHERE account_id = ? AND track_id = ?`, e.accountId, e.trackId),
        sql(`INSERT INTO entries (account_id, track_id, frames, recording, car_style, country_code, time)
             VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          e.accountId, e.trackId, e.frames, e.recording, e.carStyle, e.countryCode, e.time),
      ]);
      return inserted.results[0].id;
    },
    count: async (trackId) => (await sql(`SELECT COUNT(*) AS n FROM entries WHERE track_id = ?`, trackId).first()).n,
    list: async (trackId, skip, amount) =>
      (await sql(`SELECT a.username, ${ENTRY} JOIN accounts a ON a.id = e.account_id
                  WHERE e.track_id = ? ORDER BY e.frames, e.id LIMIT ? OFFSET ?`, trackId, amount, skip).all()).results,
    rankOf: async (e) =>
      (await sql(`SELECT COUNT(*) + 1 AS n FROM entries WHERE track_id = ? AND (frames < ? OR (frames = ? AND id < ?))`,
        e.trackId, e.frames, e.frames, e.id).first()).n,
    async entriesById(ids) {
      const found = (await sql(`SELECT ${ENTRY} WHERE e.id IN (${ids.map(() => "?").join(",")})`, ...ids).all()).results;
      return ids.map((id) => found.find((e) => e.id === id) || null);
    },
  };
}

// No cookies are used (players are identified by what the request carries), so any site may call this.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const reply = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

let schemaReady = false; // tables are created by the first request; repeating it is harmless

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return new Response("PolyTrack leaderboard server is running.", { headers: CORS });
    try {
      const params = Object.fromEntries(url.searchParams);
      if (request.method === "POST") {
        const text = await request.text();
        if (text.length > 20000) return reply(413, { error: "Too large" });
        Object.assign(params, Object.fromEntries(new URLSearchParams(text)));
      }
      if (!schemaReady) {
        await env.DB.batch(SCHEMA.map((statement) => env.DB.prepare(statement)));
        schemaReady = true;
      }
      const result = await core.handle(d1Store(env.DB), request.method, url.pathname.slice(5), params);
      return reply(result.status, result.body);
    } catch (err) {
      console.error(err);
      return reply(500, { error: "Server error" });
    }
  },
};
