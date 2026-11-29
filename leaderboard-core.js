// Accounts + leaderboard rules, used by both the browser (leaderboard.js) and the online server (server/worker.js).
// It answers the same requests as the game's own leaderboard server, so the game's leaderboard screen works as-is.
//
// An account is a username plus a secret derived from the password in the browser. The password itself is never
// sent or stored, and the store only keeps a SHA-256 hash of that secret.
//
// A "store" provides (sync or async):
//   accountByName(nameKey)  accountByHash(tokenHash)  createAccount(account) -> false if the name is taken
//   setStyle(accountId, carStyle, countryCode)
//   getEntry(accountId, trackId)  saveEntry(entry) -> new id (replaces that account's entry for the track)
//   count(trackId)  list(trackId, skip, amount)  rankOf(entry) -> 1-based  entriesById(ids)
(function () {
  "use strict";

  const NAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
  const HEX64 = /^[0-9a-f]{64}$/;
  const TRACK_RE = /^[A-Za-z0-9_-]{1,128}$/;
  const STYLE_RE = /^[A-Za-z0-9_=-]{0,100}$/;
  const RECORDING_RE = /^[A-Za-z0-9_=-]{1,10000}$/;
  const COUNTRY_RE = /^[A-Za-z]{2}$/;
  const MAX_FRAMES = 5999999; // the game's own limit; one frame is one millisecond

  async function sha256Hex(text) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  const ok = (body) => ({ status: 200, body });
  const fail = (status, error) => ({ status, body: { error } });

  function int(value, min, max) {
    const n = Number(value);
    return /^\d+$/.test(String(value)) && n >= min && n <= max ? n : null;
  }
  const style = (value) => (STYLE_RE.test(value || "") ? value || "" : "");
  const country = (value) => (COUNTRY_RE.test(value || "") ? value : null);

  const accountByToken = async (store, token) =>
    HEX64.test(token || "") ? store.accountByHash(await sha256Hex(token)) : null;

  const position = async (store, entry) =>
    entry ? { position: await store.rankOf(entry), frames: entry.frames, id: entry.id } : null;

  const routes = {
    async "POST account/register"(store, p) {
      if (!NAME_RE.test(p.username || "")) return fail(400, "Username must be 3-20 letters, numbers, _ or -");
      if (!HEX64.test(p.token || "")) return fail(400, "Bad request");
      const created = await store.createAccount({
        username: p.username,
        nameKey: p.username.toLowerCase(),
        tokenHash: await sha256Hex(p.token),
        carStyle: style(p.carStyle),
        countryCode: country(p.countryCode),
      });
      return created
        ? ok({ username: p.username, carStyle: style(p.carStyle), countryCode: country(p.countryCode) })
        : fail(409, "That username is taken");
    },

    async "POST account/login"(store, p) {
      const account = NAME_RE.test(p.username || "") ? await store.accountByName(p.username.toLowerCase()) : null;
      if (!account || !HEX64.test(p.token || "") || account.tokenHash !== (await sha256Hex(p.token))) {
        return fail(401, "Wrong username or password");
      }
      return ok({ username: account.username, carStyle: account.carStyle, countryCode: account.countryCode });
    },

    async "GET account/me"(store, p) {
      const account = HEX64.test(p.userTokenHash || "") ? await store.accountByHash(p.userTokenHash) : null;
      return ok(account ? { username: account.username } : null);
    },

    async "GET leaderboard"(store, p) {
      const skip = int(p.skip, 0, 1e9);
      const amount = int(p.amount, 1, 500);
      if (!TRACK_RE.test(p.trackId || "") || skip === null || amount === null) return fail(400, "Bad request");
      const me = HEX64.test(p.userTokenHash || "") ? await store.accountByHash(p.userTokenHash) : null;
      const rows = await store.list(p.trackId, skip, amount);
      return ok({
        total: await store.count(p.trackId),
        entries: rows.map((r) => ({
          id: r.id,
          // The game marks "(You)" when userId equals the hash it sent. Other players' hashes are never exposed.
          userId: me && r.accountId === me.id ? p.userTokenHash : "player-" + r.accountId,
          nickname: r.username,
          countryCode: r.countryCode,
          carStyle: r.carStyle,
          frames: r.frames,
          time: new Date(r.time).toISOString(),
          verifiedState: 0, // "Pending": times are not re-simulated, so nothing is claimed as verified
        })),
        userEntry: me ? await position(store, await store.getEntry(me.id, p.trackId)) : null,
      });
    },

    async "GET leaderboardUserEntry"(store, p) {
      const me = HEX64.test(p.userTokenHash || "") ? await store.accountByHash(p.userTokenHash) : null;
      if (!me || !TRACK_RE.test(p.trackId || "")) return ok(null);
      return ok(await position(store, await store.getEntry(me.id, p.trackId)));
    },

    async "POST leaderboard"(store, p) {
      const account = await accountByToken(store, p.userToken);
      if (!account) return fail(401, "Log in to post times");
      const frames = int(p.frames, 1, MAX_FRAMES);
      if (!TRACK_RE.test(p.trackId || "") || frames === null || !RECORDING_RE.test(p.recording || "")) {
        return fail(400, "Bad request");
      }
      const old = await store.getEntry(account.id, p.trackId);
      if (old && old.frames <= frames) {
        // Not an improvement. An id of 0 for a different run makes the game fetch the better one from here.
        const rank = await store.rankOf(old);
        return ok({ uploadId: old.recording === p.recording ? old.id : 0, previousPosition: rank, newPosition: rank });
      }
      const previousPosition = old ? await store.rankOf(old) : (await store.count(p.trackId)) + 1;
      const entry = {
        accountId: account.id,
        trackId: p.trackId,
        frames,
        recording: p.recording,
        carStyle: style(p.carStyle),
        countryCode: country(p.countryCode),
        time: Date.now(),
      };
      entry.id = await store.saveEntry(entry);
      return ok({ uploadId: entry.id, previousPosition, newPosition: await store.rankOf(entry) });
    },

    async "GET recordings"(store, p) {
      const ids = String(p.ids || "").split(",").map((v) => int(v, 0, Number.MAX_SAFE_INTEGER));
      if (ids.length > 50 || ids.includes(null)) return fail(400, "Bad request");
      const found = await store.entriesById(ids);
      return ok(found.map((e) => e && { recording: e.recording, frames: e.frames, carStyle: e.carStyle, verifiedState: 0 }));
    },

    async "GET user"(store, p) {
      const account = await accountByToken(store, p.userToken);
      if (!account || !account.carStyle) return ok(null);
      return ok({ nickname: account.username, countryCode: account.countryCode, carStyle: account.carStyle, isVerifier: false });
    },

    // The game saves the profile here after a car or flag change. The name on the board stays the username.
    async "POST user"(store, p) {
      const account = await accountByToken(store, p.userToken);
      if (account) await store.setStyle(account.id, style(p.carStyle), country(p.countryCode));
      return ok("");
    },

    async "POST verifyRecordings"() {
      return fail(403, "No verifiers on this server");
    },
  };

  async function handle(store, method, endpoint, params) {
    const route = routes[method + " " + endpoint];
    return route ? route(store, params) : fail(404, "Not found");
  }

  const core = { handle, sha256Hex, NAME_RE };
  if (typeof module !== "undefined" && module.exports) module.exports = core;
  else window.LeaderboardCore = core;
})();
