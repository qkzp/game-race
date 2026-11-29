// Leaderboard with username + password accounts for the web build. Must load before main.bundle.js.
// The game keeps its own leaderboard screen; this sends its leaderboard requests to our rules
// (leaderboard-core.js), either in this browser or on the server named in leaderboard-config.js.
(() => {
  "use strict";
  const core = window.LeaderboardCore;
  const SERVER = String(window.LEADERBOARD_SERVER || "").trim().replace(/\/+$/, "");
  const GAME = "polytrack_v5_prod_"; // the game's own localStorage prefix
  const DB_KEY = "plb_db";
  const GUEST_KEY = "plb_guest_";

  // ---------- storage used when there is no online server ----------
  const load = () => {
    try { return JSON.parse(localStorage.getItem(DB_KEY)) || { nextId: 1, accounts: [], entries: [] }; }
    catch { return { nextId: 1, accounts: [], entries: [] }; }
  };
  const save = (db) => localStorage.setItem(DB_KEY, JSON.stringify(db));
  const faster = (a, b) => a.frames - b.frames || a.id - b.id;
  const onTrack = (db, trackId) => db.entries.filter((e) => e.trackId === trackId);

  const localStore = {
    accountByName: (nameKey) => load().accounts.find((a) => a.nameKey === nameKey) || null,
    accountByHash: (hash) => load().accounts.find((a) => a.tokenHash === hash) || null,
    createAccount(account) {
      const db = load();
      if (db.accounts.some((a) => a.nameKey === account.nameKey)) return false;
      db.accounts.push({ ...account, id: db.nextId++ });
      save(db);
      return true;
    },
    setStyle(id, carStyle, countryCode) {
      const db = load();
      Object.assign(db.accounts.find((a) => a.id === id), { carStyle, countryCode });
      save(db);
    },
    getEntry: (accountId, trackId) => onTrack(load(), trackId).find((e) => e.accountId === accountId) || null,
    saveEntry(entry) {
      const db = load();
      db.entries = db.entries.filter((e) => !(e.accountId === entry.accountId && e.trackId === entry.trackId));
      const id = db.nextId++;
      db.entries.push({ ...entry, id });
      save(db);
      return id;
    },
    count: (trackId) => onTrack(load(), trackId).length,
    list(trackId, skip, amount) {
      const db = load();
      return onTrack(db, trackId).sort(faster).slice(skip, skip + amount)
        .map((e) => ({ ...e, username: db.accounts.find((a) => a.id === e.accountId).username }));
    },
    rankOf: (entry) => 1 + onTrack(load(), entry.trackId).filter((e) => faster(e, entry) < 0).length,
    entriesById(ids) {
      const db = load();
      return ids.map((id) => db.entries.find((e) => e.id === id) || null);
    },
  };

  async function call(method, endpoint, params) {
    try {
      if (!SERVER) return await core.handle(localStore, method, endpoint, params);
      const data = new URLSearchParams(params);
      const url = SERVER + "/api/" + endpoint;
      const res = method === "GET" ? await fetch(url + "?" + data) : await fetch(url, { method, body: data });
      return { status: res.status, body: await res.json() };
    } catch (err) {
      console.error("leaderboard:", err);
      const error = SERVER ? "Can't reach the leaderboard server." : "Couldn't save in this browser (storage may be full).";
      return { status: 0, body: { error } };
    }
  }

  // ---------- take over the game's leaderboard requests (multiplayer etc. are left alone) ----------
  const GAME_API = /^https:\/\/vps\.kodub\.com\/v\d+\/(leaderboard|leaderboardUserEntry|recordings|user|verifyRecordings)(?:\?(.*))?$/;
  const { open, send } = XMLHttpRequest.prototype;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const match = GAME_API.exec(String(url));
    this.plbRequest = match ? { method: String(method).toUpperCase(), endpoint: match[1], query: match[2] || "" } : null;
    if (match && SERVER) url = SERVER + "/api/" + match[1] + (match[2] ? "?" + match[2] : "");
    return open.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (body) {
    const req = this.plbRequest;
    if (!req) return send.call(this, body);
    const isSubmit = req.method === "POST" && req.endpoint === "leaderboard";
    if (SERVER) {
      if (isSubmit) this.addEventListener("loadend", () => announce(this.status, this.responseText));
      return send.call(this, body);
    }
    // No server: answer here, the way a finished request would look to the game.
    const params = Object.fromEntries([...new URLSearchParams(req.query), ...new URLSearchParams(body || "")]);
    call(req.method, req.endpoint, params).then(({ status, body: reply }) => {
      const text = JSON.stringify(reply);
      Object.defineProperties(this, {
        readyState: { value: 4, configurable: true },
        status: { value: status, configurable: true },
        responseText: { value: text, configurable: true },
      });
      if (isSubmit) announce(status, text);
      if (this.onreadystatechange) this.onreadystatechange();
    });
  };

  let remindedGuest = false;
  function announce(status, text) {
    if (status === 401) {
      if (!remindedGuest) toast("Log in to put your times on the leaderboard");
      remindedGuest = true;
    } else if (status !== 200) {
      toast("Couldn't post that time to the leaderboard");
    } else {
      const result = JSON.parse(text);
      toast(result.uploadId ? `Time posted. You are #${result.newPosition}` : `Your best is still #${result.newPosition}`);
    }
  }

  // ---------- accounts ----------
  const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

  // The game identifies a player by a 64-character secret. For accounts that secret comes from the password,
  // so logging in anywhere gives the same identity and the password never leaves the browser.
  async function deriveToken(username, password) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const salt = enc.encode("polytrack-leaderboard:" + username.toLowerCase());
    return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, key, 256));
  }

  const slot = () => parseInt(localStorage.getItem(GAME + "user_slot"), 10) || 0;
  function readProfile() {
    try { return JSON.parse(localStorage.getItem(GAME + "user_" + slot())); } catch { return null; }
  }
  const writeProfile = (profile) => localStorage.setItem(GAME + "user_" + slot(), JSON.stringify(profile));

  async function whoAmI() {
    const profile = readProfile();
    if (!profile || !profile.token) return null;
    const res = await call("GET", "account/me", { userTokenHash: await core.sha256Hex(profile.token) });
    return res.status === 200 && res.body ? res.body.username : null;
  }

  // The game only reads its profile at startup, so switch it and reload.
  function switchTo(profile, message) {
    writeProfile(profile);
    sessionStorage.setItem("plb_message", message);
    location.reload();
  }

  async function signIn(action, username, password) {
    if (!window.crypto || !crypto.subtle) throw new Error("Accounts need an https:// address (or localhost).");
    if (!core.NAME_RE.test(username)) throw new Error("Username must be 3-20 letters, numbers, _ or -");
    if (!password) throw new Error("Enter a password");
    if (action === "register" && password.length < 6) throw new Error("Password needs at least 6 characters");

    const current = readProfile() || { countryCode: null, carStyle: "" };
    const token = await deriveToken(username, password);
    const params = { username, token };
    if (action === "register") {
      params.carStyle = current.carStyle || "";
      params.countryCode = current.countryCode || "";
    }
    const res = await call("POST", "account/" + action, params);
    if (res.status !== 200) throw new Error(res.body.error || "Something went wrong");

    if (current.token) localStorage.setItem(GUEST_KEY + slot(), JSON.stringify(current));
    switchTo({
      token,
      nickname: res.body.username,
      countryCode: res.body.countryCode || current.countryCode || null,
      carStyle: res.body.carStyle || current.carStyle || "",
      isVerifier: false,
    }, "Signed in as " + res.body.username);
  }

  function signOut() {
    const current = readProfile() || { countryCode: null, carStyle: "" };
    let guest = null;
    try { guest = JSON.parse(localStorage.getItem(GUEST_KEY + slot())); } catch { /* start fresh */ }
    if (!guest || guest.token === current.token) {
      guest = { token: hex(crypto.getRandomValues(new Uint8Array(32))), nickname: "Anonymous",
        countryCode: current.countryCode, carStyle: current.carStyle, isVerifier: false };
    }
    localStorage.removeItem(GUEST_KEY + slot());
    switchTo(guest, "Logged out");
  }

  // ---------- screen: account button, dialog, messages ----------
  const css = document.createElement("style");
  css.textContent = `
  #plb, #plb * { box-sizing: border-box; font-family: ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff); }
  #plb button { background: var(--button-color, #112052); border: 0; padding: 9px 16px; font-size: 18px; cursor: pointer; }
  #plb button:hover { background: var(--button-hover-color, #334b77); }
  #plb button:disabled { opacity: .5; cursor: wait; }
  #plb-open { position: fixed; top: 10px; right: 10px; z-index: 90; display: none; }
  #plb-modal { position: fixed; inset: 0; z-index: 95; display: none; align-items: center; justify-content: center; background: rgba(0,0,0,.6); }
  #plb-modal.show { display: flex; }
  #plb-box { width: min(340px, 92vw); max-height: 94vh; overflow: auto; padding: 20px; background: var(--surface-color, #28346a); }
  #plb h3 { margin: 0 0 6px; font-size: 26px; }
  #plb p { margin: 6px 0 12px; font-size: 16px; line-height: 1.35; }
  #plb input { display: block; width: 100%; margin: 0 0 10px; padding: 10px; font-size: 18px; border: 0; background: var(--surface-tertiary-color, #192042); }
  #plb-box .plb-row { display: flex; gap: 8px; margin-bottom: 10px; }
  #plb-box .plb-row button { flex: 1; }
  #plb-msg { color: #ffd166 !important; min-height: 1.35em; }
  #plb-toast { position: fixed; left: 50%; bottom: 120px; transform: translateX(-50%); z-index: 96; max-width: 90vw; padding: 10px 18px;
    background: var(--button-color, #112052); font-size: 18px; text-align: center; opacity: 0; pointer-events: none; transition: opacity .3s; }
  @media (max-height: 520px) { /* phones held sideways */
    #plb button { padding: 6px 12px; font-size: 15px; }
    #plb-box { padding: 12px 16px; }
    #plb h3 { font-size: 20px; }
    #plb p { margin: 3px 0 6px; font-size: 13px; }
    #plb input { margin-bottom: 6px; padding: 6px 8px; font-size: 16px; }
    #plb-box .plb-row { margin-bottom: 5px; }
  }`;

  const ui = document.createElement("div");
  ui.id = "plb";
  ui.innerHTML = `
    <button id="plb-open" type="button">Log in</button>
    <div id="plb-modal">
      <form id="plb-box">
        <h3>Leaderboard account</h3>
        <p id="plb-where"></p>
        <div id="plb-out">
          <input id="plb-name" name="username" placeholder="Username" autocomplete="username" maxlength="20" spellcheck="false">
          <input id="plb-pass" name="password" type="password" placeholder="Password" autocomplete="current-password" maxlength="100">
          <div class="plb-row"><button type="submit">Log in</button><button type="button" data-act="register">Create account</button></div>
          <p>No email needed. There is no password reset, so remember it.</p>
        </div>
        <div id="plb-in">
          <p>Signed in as <b id="plb-who"></b>. Finish a race to post your time, then open a track to see its leaderboard.</p>
          <div class="plb-row"><button type="button" data-act="logout">Log out</button></div>
        </div>
        <p id="plb-msg" role="alert"></p>
        <div class="plb-row"><button type="button" data-act="close">Close</button></div>
      </form>
    </div>
    <div id="plb-toast" role="status"></div>`;
  const $ = (id) => ui.querySelector("#" + id);

  let toastTimer = null;
  function toast(message) {
    $("plb-toast").textContent = message;
    $("plb-toast").style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($("plb-toast").style.opacity = "0"), 3500);
  }

  const isOpen = () => $("plb-modal").classList.contains("show");

  async function showAccount() {
    const name = await whoAmI();
    $("plb-open").textContent = name || "Log in";
    $("plb-who").textContent = name || "";
    $("plb-in").hidden = !name;
    $("plb-out").hidden = !!name;
  }

  async function openDialog() {
    $("plb-msg").textContent = "";
    $("plb-where").textContent = SERVER
      ? "Online leaderboard: your times are shared with everyone."
      : "Accounts and times are saved in this browser only.";
    await showAccount();
    $("plb-modal").classList.add("show");
    if (!$("plb-out").hidden) $("plb-name").focus();
  }

  function closeDialog() {
    $("plb-modal").classList.remove("show");
    $("plb-pass").value = "";
  }

  let busy = false;
  async function submit(action) {
    if (busy) return;
    busy = true;
    ui.querySelectorAll("#plb-box button").forEach((b) => (b.disabled = true));
    $("plb-msg").textContent = "Working...";
    try {
      await signIn(action, $("plb-name").value.trim(), $("plb-pass").value);
    } catch (err) {
      $("plb-msg").textContent = err.message;
    }
    busy = false;
    ui.querySelectorAll("#plb-box button").forEach((b) => (b.disabled = false));
  }

  // While the dialog is open the game must not react to typing (R restarts, Escape leaves, ...).
  for (const type of ["keydown", "keyup", "keypress"]) {
    addEventListener(type, (e) => {
      if (!isOpen()) return;
      e.stopImmediatePropagation();
      if (type === "keydown" && e.code === "Escape") closeDialog();
    }, true);
  }

  // The button shows on the main menu and on a track's leaderboard screen, never while driving.
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  let shownFor = null;
  function updateButton() {
    const here = visible(document.querySelector(".menu-ui .main-buttons-container")) ||
      visible(document.querySelector(".track-info-ui"));
    $("plb-open").style.display = here ? "block" : "none";
    const profile = readProfile();
    if (here && profile && profile.token !== shownFor) {
      shownFor = profile.token;
      showAccount();
    }
  }

  function mount() {
    document.head.appendChild(css);
    document.body.appendChild(ui);
    $("plb-open").addEventListener("click", openDialog);
    $("plb-box").addEventListener("submit", (e) => { e.preventDefault(); submit("login"); });
    ui.addEventListener("click", (e) => {
      const act = e.target.dataset.act;
      if (act === "register") submit("register");
      if (act === "logout") signOut();
      if (act === "close" || e.target === $("plb-modal")) closeDialog();
    });
    setInterval(updateButton, 400);
    const message = sessionStorage.getItem("plb_message");
    if (message) {
      sessionStorage.removeItem("plb_message");
      setTimeout(() => toast(message), 1500);
    }
  }
  document.body ? mount() : addEventListener("DOMContentLoaded", mount);
})();
