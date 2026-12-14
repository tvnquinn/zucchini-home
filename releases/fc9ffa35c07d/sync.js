// Cross-device sync (docs/SYNC.md): push each committed save to the sync Worker, pull newer ones, and ask which copy to keep on a conflict.
// A home is keyed by a bearer token: a random 128-bit sync code (Crockford base32) or "n_" + a normalized name (a shared secret among friends, no password).
// The token only travels in the Authorization header and, for a code, in a link's #fragment.
import { openStorage, readSync, writeSync } from "./storage.js";
import { packVisitBackup, unpackVisitBackup } from "./outings.js";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function newSyncCode() {
  let acc = 0, bits = 0, out = "";
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
    acc = (acc << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(acc >> (bits - 5)) & 31]; bits -= 5; }
    acc &= (1 << bits) - 1;
  }
  return out + ALPHABET[(acc << 2) & 31];  // 25 characters carry 125 bits; the 26th carries 3 more and 2 zero bits
}
export function parseSyncCode(text) {
  const code = String(text ?? "").toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(code) && ALPHABET.indexOf(code[25]) % 4 === 0 ? code : null;
}
// Same name in any case, spacing or Unicode form gives the same token. 1-24 characters; the Worker allows 96 base64 characters, so 72 UTF-8 bytes.
export function normalizeName(text) {
  const name = String(text ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const length = Array.from(name).length;
  return length >= 1 && length <= 24 && !/[\x00-\x1f\x7f]/.test(name) && new TextEncoder().encode(name).length <= 72 ? name : null;
}
export function nameToken(text) {
  const name = normalizeName(text);
  if (name === null) return null;
  return "n_" + btoa(String.fromCharCode(...new TextEncoder().encode(name))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const formatSyncCode = (code) => code.match(/.{1,4}/g).join("-");

const b64 = (bytes) => { let text = ""; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
// Another pet's save carries its id, so a name that already holds a different pet's home is never overwritten; Zucchini's saves stay as they were.
export function encodeSave({ data, spent, deadline, facings, repeats }, pet = "zucchini") {
  return JSON.stringify({ v: 1, save: b64(packVisitBackup(data, spent)), deadline: deadline ?? null, facings: facings ?? {}, ...(repeats ? { repeats } : {}), ...(pet !== "zucchini" ? { pet } : {}) });
}
export function decodeSave(text) {
  const raw = JSON.parse(text);
  if (raw?.v !== 1 || typeof raw.save !== "string") throw new Error("Unknown save format.");
  const { data, spent } = unpackVisitBackup(Uint8Array.from(atob(raw.save), (c) => c.charCodeAt(0)));
  return { data, spent, deadline: raw.deadline ?? null, facings: raw.facings ?? {}, repeats: raw.repeats ?? null, pet: raw.pet ?? "zucchini" };
}
// TV browsers name themselves in many ways; these are the common markers (a guess: the household TV's agent is not on record).
const TV_AGENT = /SMART-TV|SmartTV|Tizen|Web0S|webOS|NetCast|BRAVIA|HbbTV|CrKey|GoogleTV|Android TV|AFT[A-Z]|Roku|AppleTV|tvOS/i;
export function deviceName(agent = globalThis.navigator?.userAgent ?? "") {
  return TV_AGENT.test(agent) ? "TV" : /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android" : /Macintosh/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows PC" : /Linux/.test(agent) ? "Linux" : "Browser";
}
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
export function ago(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : `${plural(Math.floor(minutes / 1440), "day")} ago`;
}

// Visits (docs/SPICE_PLAN.md): one home claims a short public name, and a signed-in home reads that home's latest save.
// The token only travels in the Authorization header.
const visitCall = (url, token, method, slug) => fetch(url.replace(/\/+$/, "") + "/visit/" + slug, { method, cache: "no-store", headers: { Authorization: `Bearer ${token}` } });
// "ok", "taken" (another home has the name) or "failed" (try again after the next push).
export async function claimVisit(url, token, slug) {
  try {
    const response = await visitCall(url, token, "PUT", slug);
    return response.ok ? "ok" : response.status === 409 || response.status === 403 ? "taken" : "failed";
  } catch { return "failed"; }
}
// { state: "ok", revision, data, updatedAt } | "none" (404) | "signin" (this home has no save of its own) | "offline" | "error".
export async function readVisit(url, token, slug) {
  try {
    const response = await visitCall(url, token, "GET", slug);
    if (response.status === 404) return { state: "none" };
    if (response.status === 401) return { state: "signin" };
    if (!response.ok) return { state: "error" };
    const body = await response.json();
    return typeof body?.data === "string" ? { state: "ok", revision: body.revision, data: body.data, updatedAt: body.updated_at } : { state: "error" };
  } catch { return { state: "offline" }; }
}
// The sync token a home's own storage holds, or null. Opening never creates a home that was not there.
export async function readHomeToken(name) {
  try {
    const known = await globalThis.indexedDB?.databases?.().catch(() => null);
    if (known && !known.some((d) => d.name === name)) return null;
    const db = await openStorage(name);
    try { return (await readSync(db))?.code ?? null; } finally { db.close?.(); }
  } catch { return null; }
}

// host: { $, display: true or false from ?display=1 / ?display=0 (or null), truecoach: show the TrueCoach block (false in play-only homes), truecoachImport(force): log the queued workouts, lessonsImport(): pay the queued lesson awards, refresh(), reveal(), url, db, device, pet: { name }, visit: slug to claim after syncing (or null), ready(), viewOnly(), canApply(), local(), pristine(data), summarize(save|null), apply(save), say(text) }
// local() is the committed generation: { revision, data, spent, deadline, facings, repeats }.
export function createSync(host) {
  const { $, url, db } = host, petId = host.pet?.id ?? "zucchini";
  const holdsOtherPet = (text) => { try { return (JSON.parse(text).pet ?? "zucchini") !== petId; } catch { return false; } };
  // Display only (docs/SYNC.md): this device pulls and shows the home but never writes to the server, so it can never cause a keep-which-copy choice.
  const display = () => !!s?.display;
  let pulled = false, s = null, status = url ? "off" : "unavailable", detail = "", conflict = null, running = null, queued = false, timer = null, muted = false, started = false, nameOpen = false;
  const endpoint = url.replace(/\/+$/, "") + "/home";
  const persist = () => writeSync(db, s);
  const note = (text) => { $("sync-message").textContent = text; };

  // Unsynced: committed since the last sync AND different from what was synced. A reload re-commits identical bytes, which is not new work.
  function unsynced(local) {
    if (s.syncedData === null) return !host.pristine(local.data);
    return local.revision > s.syncedRevision && encodeSave(local, petId) !== s.syncedData;
  }
  const request = (method, body) => fetch(endpoint, {
    method, cache: "no-store",
    headers: { Authorization: `Bearer ${s.code}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  // Friends boards (docs/GAMES_PLAN.md). Anyone can read; posting needs a name sign-in, and the token only travels in the Authorization header.
  const base = url.replace(/\/+$/, "");
  async function boardCall(path, method, body) {
    if (!url) throw Object.assign(new Error("no sync server"), { http: 0 });
    const response = await fetch(base + path, {
      method, cache: "no-store",
      headers: { ...(s?.name ? { Authorization: `Bearer ${s.code}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Object.assign(new Error("The board answered with an error."), { http: response.status });
    return response.json();
  }
  const failure = (response) => Object.assign(new Error(response.status === 401 ? (s?.name ? "That name was not accepted." : "That sync code was not accepted.") : response.status === 429 ? "Syncing too often. Trying again soon." : "The sync server had a problem. Trying again soon."), { http: response.status });

  // TrueCoach (sync/README.md): the Worker checks the owner's account daily and queues completed workouts for the linked home; the game logs them as Gym.
  // Only a name sign-in can use it, like the boards. Sends only the sync token, never TrueCoach credentials.
  let tc = null, tcBusy = false;  // tc: the last status from the Worker, or null when unknown
  async function tcCall(path, method) {
    if (!url || !s?.name) throw Object.assign(new Error("not signed in by name"), { http: 0 });
    const response = await fetch(base + path, { method, cache: "no-store", headers: { Authorization: `Bearer ${s.code}` } });
    if (!response.ok) throw Object.assign(new Error("TrueCoach request failed"), { http: response.status });
    return response.json();
  }
  // Goals (docs/GOALS.md): one private document per home, written whole. A 409 carries the server's newer copy so the caller can reapply its edit.
  async function goalsCall(method, body) {
    if (!url || !s?.name) throw Object.assign(new Error("not signed in by name"), { http: 0 });
    const response = await fetch(base + "/goals", { method, cache: "no-store", headers: { Authorization: `Bearer ${s.code}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const json = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error("Goals request failed"), { http: response.status, current: json?.current ?? null });
    return json;
  }
  // Remembers on this device whether this home holds the link, so a device that is not linked never asks about workouts on its own.
  async function setTc(body, mine) {
    if (s !== mine) return;
    tc = body;
    if (!!s.truecoach !== (body.linked === "this")) { if (body.linked === "this") s.truecoach = true; else delete s.truecoach; await persist(); }
    render();
  }
  const tcStatus = async () => { const mine = s, body = await tcCall("/truecoach", "GET"); await setTc(body, mine); return body; };
  function renderTruecoach() {
    const show = !!host.truecoach && !!s?.name && !host.viewOnly() && !display() && !!tc;
    $("truecoach").hidden = !show;
    $("truecoach-lifts").hidden = !show || tc.linked !== "this";
    if (!show) return;
    const check = tc.check ? `Last check: ${ago(Date.now() - tc.check.at)}, ${tc.check.note}` : "No check yet";
    $("truecoach-state").textContent = tc.linked === "this" ? `Connected. Checks every day at 8pm Pacific. ${check}`
      : tc.linked === "other" ? "Connected to another home"
      : tc.configured ? "Not connected" : "Not set up on the server yet";
    $("truecoach-connect").hidden = !(tc.linked === "none" && tc.configured);
    $("truecoach-check").hidden = $("truecoach-disconnect").hidden = tc.linked !== "this";
    for (const id of ["connect", "check", "disconnect"]) $(`truecoach-${id}`).disabled = tcBusy;
  }
  // One button press: run the request, show what the server says now, then let the game log what is queued.
  async function tcAct(path, method, logAfter) {
    if (tcBusy || !s?.name) return;
    tcBusy = true; renderTruecoach();
    const mine = s;
    try {
      try { await setTc(await tcCall(path, method), mine); }
      catch (error) {
        $("truecoach-state").textContent = error.http === 409 ? "Another home already holds TrueCoach." : error.http === 429 ? "Checked a moment ago. Try again in a few minutes." : error.http === 503 ? "Not set up on the server yet." : "Could not reach the sync server. Try again.";
        if (error.http === 409 || error.http === 503) await tcStatus().catch(() => {});
        return;
      }
    } finally { tcBusy = false; render(); }
    if (logAfter) await host.truecoachImport?.(true);
  }

  function render() {
    const on = !!s, ready = status !== "unavailable";
    const who = (on && s.name && !host.viewOnly() ? `Signed in as ${s.name} · ` : "") + (on && display() && !host.viewOnly() ? "Display only · " : "");
    $("sync-state").textContent = status === "unavailable" ? "Sync isn't set up yet"
      : host.viewOnly() ? "Sync runs in the other tab"
      : who + (status === "syncing" ? "Syncing…"
      : status === "offline" ? "Offline · will sync when you're back"
      : status === "conflict" ? "Needs a choice"
      : status === "error" ? detail
      : status === "empty" ? "Nothing saved under this name yet"
      : on && s.lastSyncedAt ? `${display() ? "Checked" : "Synced"} ${ago(Date.now() - s.lastSyncedAt)}` : on ? "Syncing…" : "Sync is off");
    $("sync-setup").hidden = on || !ready;
    $("sync-name-form").hidden = !ready || (on && (!!s.name || !nameOpen));
    $("sync-name-cancel").hidden = !on;
    $("sync-active").hidden = !on;
    $("sync-copy").hidden = $("sync-show").hidden = on && !!s.name;
    $("sync-use-name").hidden = on && !!s.name;
    $("sync-off").textContent = on && s.name ? "Sign out on this device" : "Turn off sync on this device";
    $("visit-state").textContent = s?.visit === "taken" ? "Another home already uses the Spice visit name." : "";
    $("sync-conflict").hidden = !conflict;
    $("sync-help").hidden = !ready;
    $("sync-display").checked = display();
    $("sync-display-row").hidden = !on;
    $("sync-display").disabled = host.viewOnly();
    $("goals-every-row").hidden = !(on && s.name && display() && !host.viewOnly());
    $("sync-help").textContent = on && display() ? "Display only: this device shows your home from the sync server every minute and never saves to it. Anything changed here is replaced by the next update from your other devices."
      : on ? (s.name ? "Anyone who types the same name opens the same home. Your saves are also stored on a sync server, under that name only." : "A private code links your devices. Your saves are also stored on a sync server, under that code only.")
      : "Sign in with your name to keep the same home on your phone and desktop. Anyone who types the same name opens the same home, so pick one your friends won't use.";
    $("sync-name-go").disabled = $("sync-join").disabled = !ready || host.viewOnly();
    if (!on || s.name) { $("sync-code-text").hidden = true; }
    $("lifts-open").hidden = !(host.truecoach && on && s.name && !host.viewOnly() && s.truecoach);  // only a device that knows this home is linked
    $("goals-open").hidden = !(host.truecoach && on && s.name && !host.viewOnly());  // name homes outside play-only homes
    renderTruecoach();
    host.refresh?.();
    if (conflict) {
      const mine = host.summarize(null), theirs = conflict.summary;
      // Counts alone often match, so name the tasks only one copy has.
      const only = (x, y) => { const names = x.titles.filter((t) => !y?.titles.includes(t)); return names.length ? ` · only on this one: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}` : ""; };
      const describe = (x, y) => x ? `${plural(x.coins, "coin")}, ${plural(x.tasks, "task")}${only(x, y)}` : "progress that could not be read";
      $("sync-conflict-mine").textContent = `This device: ${describe(mine, theirs)}`;
      $("sync-conflict-theirs").textContent = `Other device (${conflict.remote.device}, ${ago(Date.now() - conflict.remote.updated_at)}): ${describe(theirs, mine)}`;
    }
  }
  const set = (next, text = "") => { status = next; detail = text; render(); };

  function fail(error) {
    if (error?.name === "TypeError") return set("offline");  // fetch rejects with TypeError when there is no network
    set("error", error.message || "Sync could not finish.");
    if (error.http === 401) note(s.name ? "Check your name, or sign out and sign in again." : "Check the code, or turn sync off and join again.");
    else retryLater(30000);
  }
  function retryLater(ms) { clearTimeout(timer); timer = setTimeout(() => void turn(cycle), ms); }

  async function turn(job) {
    if (!s || !started || running) { if (running) queued = true; return; }
    if (!host.ready() || host.viewOnly() || conflict) return;
    running = (async () => { try { await job(); } catch (error) { if (s) fail(error); } })();
    await running; running = null;
    if (!pulled) { pulled = true; host.pulled?.(); }
    if (job === cycle && s && status === "idle" && !display()) { void host.truecoachImport?.(false); void host.lessonsImport?.(); }
    if (queued) { queued = false; await turn(cycle); }
  }
  async function finish(remoteRevision, local, data) {
    Object.assign(s, { serverRevision: remoteRevision, syncedRevision: local.revision, syncedData: data, lastSyncedAt: Date.now(), joining: false });
    await persist(); set("idle");
    void claim();
  }
  // The visit name is claimed once per device, after the first sync that worked; a network failure tries again after the next one, and a refusal after a day.
  async function claim() {
    if (!host.visit || !s || display() || s.visit === "ok" || (s.visit === "taken" && Date.now() - (s.visitAt ?? 0) < 86400000)) return;
    const mine = s, result = await claimVisit(url, mine.code, host.visit);
    if (s !== mine) return;
    if (result !== "failed") { mine.visit = result; mine.visitAt = Date.now(); await persist(); render(); }
  }
  async function push(base) {
    if (display()) return set("idle");  // never reached in display mode; a guard so no path can write
    const local = host.local(), data = encodeSave(local, petId);
    const response = await request("PUT", { base, data, device: host.device });
    if (response.ok) { await finish((await response.json()).revision, local, data); return; }
    if (response.status !== 409) throw failure(response);
    const { current } = await response.json();
    if (!current) { s.serverRevision = 0; return push(0); }  // the server lost the home: upload it again
    await reconcile(current);
  }
  async function cycle() {
    if (!s.lastSyncedAt || status !== "idle") set("syncing");
    const response = await request("GET");
    if (response.status === 404) {
      if (s.joining) { s = null; await persist(); set("off"); note("No home found for that code. Check it and try again."); return; }
      if (display()) { s.lastSyncedAt = Date.now(); return set("empty"); }  // a display never creates the home
      s.serverRevision = 0; return push(0);
    }
    if (!response.ok) throw failure(response);
    await reconcile(await response.json());
  }
  async function reconcile(remote) {
    if (holdsOtherPet(remote.data)) throw new Error("That name already holds another pet's home. Sign out and pick a different name.");
    if (display()) {  // the server's copy always wins; local changes are never sent
      if (remote.revision !== s.serverRevision) return take(remote);
      s.lastSyncedAt = Date.now(); return set("idle");
    }
    const local = host.local(), dirty = unsynced(local);
    if (remote.revision === s.serverRevision) {
      if (dirty) return push(remote.revision);
      s.lastSyncedAt = Date.now();  // nothing new either way: only a re-committed identical save moves the mark, and that is worth one write
      if (s.syncedRevision !== local.revision) { s.syncedRevision = local.revision; await persist(); }
      return set("idle");
    }
    if (!dirty) return take(remote);
    if (!host.canApply()) return retryLater(3000);  // the choice needs the game quiet: summarizing a save borrows the core
    let save = null;
    try { save = decodeSave(remote.data); } catch {}
    conflict = { remote, save, summary: save && host.summarize(save) };
    set("conflict");
    host.reveal();
  }
  // Apply a newer remote copy; the host keeps its focus deadline, so a timer started elsewhere keeps running.
  async function take(remote) {
    if (!host.canApply()) return retryLater(3000);
    let save;
    try { save = decodeSave(remote.data); } catch { throw new Error("The other device's save could not be read."); }
    muted = true;
    try { await host.apply(save); } finally { muted = false; }
    const local = host.local();
    await finish(remote.revision, local, encodeSave(local, petId));
    if (!display()) host.say(`Updated from your other device (${remote.device}).`);  // a display updates quietly every time
  }
  async function resolve(mine) {
    if (!conflict || running) return;
    const { remote, save } = conflict;
    if (!mine && !save) { note("That save can't be read here. Keep this device's instead."); return; }
    if (!mine && !host.canApply()) { note(`Finish what ${host.pet?.name ?? "Zucchini"} is doing, then choose again.`); return; }
    conflict = null; note("");
    running = (async () => { try { await (mine ? push(remote.revision) : take(remote)); } catch (error) { if (s) fail(error); } })();
    await running; running = null;
  }

  function schedulePush() {
    if (!s || !started || muted || host.viewOnly() || display()) return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (s?.joining || !s?.serverRevision) void turn(cycle); else void turn(() => { set("syncing"); return push(s.serverRevision); }); }, 2000);
  }
  const pull = () => { if (s && !document.hidden) void turn(cycle); };

  async function begin(code, joining, name) {
    tc = null;
    s = { code, ...(name ? { name } : {}), ...(host.display ? { display: true } : {}), serverRevision: 0, syncedRevision: 0, syncedData: null, lastSyncedAt: 0, joining };
    await persist(); render();
    await turn(cycle);
  }
  // A name works like joining, except an empty server is not an error: this device's save becomes the home.
  async function signIn(text) {
    const token = nameToken(text), name = String(text ?? "").trim();
    if (!token) { note("Use 1 to 24 characters for your name."); return false; }
    if (s?.name) { note(s.code === token ? "This device is already signed in with that name." : "Sign out on this device first."); return false; }
    if (running) { note("Syncing right now. Try again in a moment."); return false; }
    clearTimeout(timer); conflict = null; nameOpen = false;  // a code home on this device is replaced
    $("sync-name-input").value = "";
    note("Signing in…"); await begin(token, false, name);
    if (s) note("");
    return true;
  }
  async function join(text) {
    const code = parseSyncCode(text);
    if (!code) { note("That code doesn't look right. It has 26 letters and numbers."); return false; }
    if (s) { note(s.code === code ? "This device already uses that code." : "This device already syncs with another home. Turn sync off or sign out first."); return false; }
    $("sync-join-form").hidden = true; $("sync-code-input").value = "";
    note("Joining…"); await begin(code, true);
    if (s) note("");
    return true;
  }
  async function turnOff() {
    const named = !!s?.name;
    clearTimeout(timer); conflict = null; s = null; tc = null; nameOpen = false; await writeSync(db, null); set("off");
    $("sync-code-text").hidden = true; note(named ? "Signed out on this device. Your saved home stays on the sync server." : "Sync is off on this device. Your saved home stays on the sync server.");
  }
  // Turning display on drops any pending choice and takes the server's copy at the next pull; turning it off lets this device write again.
  async function setDisplay(on) {
    if (!s || display() === on || host.viewOnly()) return;
    clearTimeout(timer);
    if (on) { s.display = true; conflict = null; note(""); } else delete s.display;
    await persist(); render();
    if (on) await turn(cycle);
  }
  async function copyLink() {
    const home = new URLSearchParams(location.search).get("home");
    const link = `${location.origin}${location.pathname}${home && home !== "zucchini" ? `?home=${encodeURIComponent(home)}` : ""}#sync=${s.code}`;
    try { await navigator.clipboard.writeText(link); note("Link copied. Open it on your other device."); }
    catch { $("sync-code-text").hidden = false; $("sync-code-text").textContent = link; note("Copy this link and open it on your other device."); }
  }

  $("sync-name-form").addEventListener("submit", (e) => { e.preventDefault(); void signIn($("sync-name-input").value); });
  $("sync-name-cancel").addEventListener("click", () => { nameOpen = false; render(); });
  $("sync-use-name").addEventListener("click", () => { nameOpen = true; render(); $("sync-name-input").focus(); });
  $("sync-join").addEventListener("click", () => { $("sync-join-form").hidden = false; $("sync-code-input").focus(); });
  $("sync-join-cancel").addEventListener("click", () => { $("sync-join-form").hidden = true; });
  $("sync-join-form").addEventListener("submit", (e) => { e.preventDefault(); void join($("sync-code-input").value); });
  $("sync-copy").addEventListener("click", () => void copyLink());
  $("sync-show").addEventListener("click", () => {
    const hidden = !$("sync-code-text").hidden;
    $("sync-code-text").hidden = hidden; $("sync-code-text").textContent = hidden ? "" : formatSyncCode(s.code);
    $("sync-show").textContent = hidden ? "Show code" : "Hide code";
  });
  $("sync-off").addEventListener("click", () => void turnOff());
  $("sync-display").addEventListener("change", (e) => void setDisplay(!!e.target.checked));
  $("truecoach-connect").addEventListener("click", () => void tcAct("/truecoach", "PUT", true));
  $("truecoach-check").addEventListener("click", () => void tcAct("/truecoach/check", "POST", true));
  $("truecoach-disconnect").addEventListener("click", () => void tcAct("/truecoach", "DELETE", false));
  $("sync-keep-mine").addEventListener("click", () => void resolve(true));
  $("sync-keep-theirs").addEventListener("click", () => void resolve(false));
  if (url) {  // with no Worker URL the panel only says so
    addEventListener("online", pull);
    addEventListener("focus", pull);  // some browsers switch tabs or apps without a visibility change
    addEventListener("pageshow", pull);  // a page restored from the back/forward cache
    document.addEventListener("visibilitychange", pull);
    setInterval(() => { render(); pull(); }, 60000);
  }

  return {
    changed: schedulePush,
    pull,
    // Reads the saved settings, joins from a #sync= link when one is open, then does the first pull.
    async start() {
      render();
      if (!url) return;
      s = await readSync(db).catch(() => null);
      if (s && typeof host.display === "boolean" && display() !== host.display && !host.viewOnly()) { if (host.display) s.display = true; else delete s.display; await persist(); }
      started = true;
      render();
      if (s) void turn(cycle); else pulled = true;
    },
    async joinFromLink(hash) {
      const text = /^#sync=([^&]*)/.exec(hash)?.[1];
      if (text === undefined) return;
      history.replaceState(null, "", location.pathname + location.search);
      host.reveal();
      if (!url) { note("This link is for syncing devices, but sync isn't set up yet."); return; }
      if (host.viewOnly()) { note(`${host.pet?.name ?? "Zucchini"} is open in another tab. Close it, then open the link again.`); return; }
      await join(decodeURIComponent(text));
    },
    board: { configured: !!url, named: () => !!s?.name, post: (game, score) => boardCall("/score", "POST", { game, score }), list: () => boardCall("/boards", "GET") },
    truecoach: {
      status: tcStatus,
      link: () => tcAct("/truecoach", "PUT", true),
      unlink: () => tcAct("/truecoach", "DELETE", false),
      check: () => tcAct("/truecoach/check", "POST", true),
      state: () => tc,
      linkedHere: () => !!s?.truecoach,
      lifts: () => tcCall("/lifts", "GET"),
      workouts: async () => (await tcCall("/workouts", "GET")).workouts,
      drop: (id) => tcCall(`/workouts/${encodeURIComponent(id)}`, "DELETE"),
    },
    goals: { get: () => goalsCall("GET"), put: (base, goals) => goalsCall("PUT", { base, goals }) },
    lessons: { awards: async () => (await tcCall("/lesson-awards", "GET")).awards, release: (id) => tcCall(`/lesson-awards/${encodeURIComponent(id)}`, "DELETE") },
    // True once this page load's first pull has finished (or there is nothing to pull: signed out, no server, view only).
    settled: () => pulled || !s || !started || host.viewOnly(),
    state: () => ({ status, conflict: !!conflict, on: !!s, code: s?.code ?? null, name: s?.name ?? null, display: display() }),
  };
}
