// Browser host for the Zucchini core: clocks, Canvas drawing and dev input.
// The home and original park simulation live in WASM (core/). The browser-only
// destination outings use the independent scene controller in outings.js.
import { openStorage, readStorage, commitStorage, readPreviousStorage, hasSave } from "./storage.js";
import { createAudio, setAudioSource, setClipSounds, hasClipSound } from "./audio.js";
import { createSync, deviceName, decodeSave, readVisit, readHomeToken } from "./sync.js";
import { PLACE_FACINGS, placeLayoutKey, readPlaceLayouts, resolvePlaceLayout } from "./places_layout.js";
import { setAnticEnv, eligibleAntics, anticPrompt, anticChoose, anticState, startAntic, readFriends, writeFriends } from "./antics.js";
import { createGames } from "./games.js";
import { recorder, diff, replay } from "./paint.js";
import { mergeSolo, putSolo, soloEditor } from "./solo.js";
import { groupLifts, renderLifts, addStyles, demoEntries, RANGES } from "./lifts.js";
import { renderGoalStrip, renderGoalInputs, ACTIVITY_HABITS, demoGoals, toggleMilestone, logHabit, logWeight, logMeasurement, WEIGH_IN_HABIT, goalDay } from "./goals.js";
import { renderBoard, stopBoard, addBoardStyles, goalsSnapshot, goalsChanges, setTargetValues, addMilestone, boardSchedule } from "./goals_board.js";
import { OUTINGS, validVisitProgress, visitReady, spendVisit, packVisitBackup, unpackVisitBackup, createOuting, outingControl, outingTap, stepOuting, outingStatus, drawOuting } from "./outings.js";

const buildRelease = globalThis.zucchiniRelease;
let GEN = "";
const DESTINATIONS = buildRelease?.destinationsBase ?? "../../assets/destinations/";
// The goals board's scenery and fonts (assets/goals), as full addresses because its stylesheet names them. The one-file preview carries them itself.
const goalsArt = (name) => {
  const path = (buildRelease?.goalsBase ?? "../../assets/goals/") + name;
  if (globalThis.zucchiniGoalsArt?.[name]) return globalThis.zucchiniGoalsArt[name];
  try { return new URL(path, document.baseURI).href; } catch { return path; }
};

// New destination art is optional: an interrupted image download cannot prevent
// the existing game or its save from loading. The indexed art remains the fallback.
async function loadDestinationArt() {
  try {
    if (typeof Image !== "function") return null;
    const response = await fetch(DESTINATIONS + "destinations.json");
    if (!response.ok) return null;
    const manifest = await response.json();
    if (manifest.schema !== 1) return null;
    const loadImage = async (name) => {
      const result = await fetch(DESTINATIONS + name);
      if (!result.ok) throw new Error("Artwork unavailable");
      const url = URL.createObjectURL(new Blob([await result.arrayBuffer()], { type: "image/png" }));
      try {
        const image = new Image();
        await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = url; });
        return image;
      } finally { URL.revokeObjectURL(url); }
    };
    const [park, treat] = await Promise.all([loadImage(manifest.scenes.park.image), loadImage(manifest.treat.image)]);
    const cache = new Map();
    const getScene = async id => {
      if (!cache.has(id)) {
        const request = loadImage(manifest.scenes[id].image);
        cache.set(id, request); request.catch(() => cache.delete(id));
      }
      return cache.get(id);
    };
    return { manifest, park, getScene, treat: { ...manifest.treat.frames.SE, image: treat, id: "treat_jar", render_scale: 1 } };
  } catch { return null; }
}


// The hosted atlas is losslessly run-length encoded in small, cacheable parts.
// Standalone and source builds keep the original binary format.
async function loadAtlas() {
  if (!petRelease?.atlasParts) {
    const response = await fetch(GEN + "atlas.bin");
    if (!response.ok) fail("Could not load the artwork. Reload to try again.");
    return new Uint8Array(await response.arrayBuffer());
  }
  const parts = await Promise.all(Array.from({ length: petRelease.atlasParts }, async (_, i) => {
    const response = await fetch(GEN + `atlas-${i}.rle`);
    if (!response.ok) fail("Could not load the artwork. Reload to try again.");
    return new Uint8Array(await response.arrayBuffer());
  }));
  const indices = new Uint8Array(petRelease.atlasLength);
  let offset = 0;
  for (const part of parts) {
    if (part.length % 2) fail("The artwork download was incomplete. Reload to try again.");
    for (let i = 0; i < part.length; i += 2) {
      const count = part[i];
      if (!count || offset + count > indices.length) fail("The artwork download was incomplete. Reload to try again.");
      indices.fill(part[i + 1], offset, offset + count);
      offset += count;
    }
  }
  if (offset !== indices.length) fail("The artwork download was incomplete. Reload to try again.");
  return indices;
}
const canvas = document.getElementById("screen");
const real = canvas.getContext("2d");
let ctx = real;  // the home room draws into a recorder instead, so only the changed patch reaches the real canvas
let lastOps = null;  // the home room's drawing calls as last recorded (null after any other kind of paint)
const hud = document.getElementById("hud");
const errorBox = document.getElementById("error");
const params = new URLSearchParams(location.search);
let debug = params.has("debug");
// Read-only art review never commits or interrupts another tab’s focus session.
const artPreview = params.get("preview") === "art";

// Homes: which pet build runs, which storage holds the save, and whether a fresh save is furnished.
// A single-file build carries one pet's module, so it only opens that pet's homes.
const HOMES = {
  zucchini: { pet: "zucchini", storage: "zucchini-home", furnish: false },
  spice: { pet: "spice", storage: "spice-home", furnish: true },
  "zucchini-visit": { pet: "zucchini", storage: "zucchini-visit", furnish: true },
  "spice-visit": { pet: "spice", storage: null, furnish: false },
};
const DEFAULT_HOME_KEY = "zucchini-default-home";
const embeddedPet = globalThis.zucchiniEmbeddedPet;
const usable = (id) => Object.hasOwn(HOMES, id) && (!embeddedPet || HOMES[id].pet === embeddedPet);
const defaultHome = () => {
  let saved = null;
  try { saved = localStorage.getItem(DEFAULT_HOME_KEY); } catch {}
  return (saved === "zucchini" || saved === "spice") && usable(saved) ? saved : embeddedPet ?? "zucchini";
};
// Whether this browser already holds Zucchini's real home, found without creating it (like the legacy save check).
let zucchiniSeen = null;
const zucchiniHere = () => zucchiniSeen ??= Promise.all(["zucchini-home", "zucchini-home-dev"].map(hasSave)).then((found) => found.includes(true));
const askedHome = params.get("home");
const HOME_ID = usable(askedHome) ? askedHome : defaultHome();
// ?home=zucchini or ?home=spice makes that home this device's default, once its module has loaded; Spice does not displace a Zucchini home already here.
const makeDefault = (askedHome === "zucchini" || (askedHome === "spice" && !await zucchiniHere())) && usable(askedHome) ? askedHome : null;
const HOME = HOMES[HOME_ID], PET_ID = HOME.pet;
// Spice, and both visits, are for playing only: no focus, tasks, coins, shop, outings or games, and the core refuses every command that earns or spends.
const PLAY_ONLY = HOME_ID !== "zucchini";
const MAX_REPEATS = 12;
const VISITING = HOME_ID === "zucchini-visit" || HOME_ID === "spice-visit";
const SPICE_VISIT = HOME_ID === "spice-visit";
const ZUCCHINI_HERE = HOME_ID === "spice" && await zucchiniHere();
// Per-pet browser keys: Zucchini keeps hers, Spice gets her own, and a visit writes none.
const petKey = (name) => HOME_ID === "zucchini" ? "zucchini-" + name : HOME_ID === "spice" ? "spice-" + name : null;
const homeAvailable = (id) => usable(id) && (!buildRelease || HOMES[id].pet === "zucchini" || !!buildRelease.pets?.[HOMES[id].pet]);
const petRelease = buildRelease ? (PET_ID === "zucchini" ? buildRelease : buildRelease.pets?.[PET_ID]) : null;
if (buildRelease && !petRelease) fail(`This build has no ${PET_ID} home.`);
GEN = petRelease?.generatedBase ?? (PET_ID === "zucchini" ? "../../assets/generated/" : `../../assets/generated/${PET_ID}/`);
if (petRelease && PET_ID !== "zucchini") setAudioSource(petRelease.audioBase, petRelease.audioChunks);

async function loadModule() {
  if (globalThis.zucchiniEmbeddedModule) return globalThis.zucchiniEmbeddedModule();
  const url = petRelease?.module;
  const loaded = url ? await import(url)  // relative to this file
    : PET_ID === "spice" ? await import("../build/spice/zucchini.mjs") : await import("../build/zucchini.mjs");
  return loaded.default();
}

const KIND = { room: 0, fixture: 1, item: 2, shadow: 3, dog: 4, foreground: 5, parkGround: 6, parkProp: 7 };
const CAMERA_MS = 700;
let renderScale = 1;  // the canvas is the design viewport times this; every camera already includes it
const phone = matchMedia("(max-width: 999px)");  // phone layout: drawers and the room picker over the scene
const coarse = matchMedia("(pointer: coarse)");
// A touch device on its side: the room fills the screen and the tasks live in a sheet. The class is the one switch CSS and the canvas fit share.
const immersive = matchMedia("(pointer: coarse) and (orientation: landscape)");
document.documentElement?.classList.toggle("immersive", immersive.matches);
const forcedHour = params.get("hour") && Number.isFinite(Number(params.get("hour"))) ? Number(params.get("hour")) : null;

// Day and night follow the local clock (tables.daynight). Phases cross-fade over blend_minutes centred on each boundary.
function dayLook(dn, palette, homeBg, hour) {
  const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const colour = (index) => rgbOf(index == null ? homeBg : palette[index]);
  const starts = dn.phases.map((p) => { const [h, m] = p.start.split(":"); return h * 60 + Number(m); });
  const n = starts.length, now = ((hour * 60) % 1440 + 1440) % 1440, half = dn.blend_minutes / 2;
  const i = starts.reduce((best, s, k) => (s <= now ? k : best), n - 1);
  const since = (now - starts[i] + 1440) % 1440, until = (starts[(i + 1) % n] - now + 1440) % 1440;
  let a = i, b = i, t = 0;
  if (since < half) { a = (i + n - 1) % n; t = 0.5 + since / dn.blend_minutes; }
  else if (until < half) { b = (i + 1) % n; t = 0.5 - until / dn.blend_minutes; }
  const [A, B] = [dn.phases[a], dn.phases[b]];
  const mixed = (x, y) => x + (y - x) * t;
  const mixedColour = (x, y) => colour(x).map((v, k) => Math.round(mixed(v, colour(y)[k])));
  const overlay = (key) => {
    const alpha = mixed(A[key].alpha, B[key].alpha);
    return alpha < 0.004 ? null : `rgba(${mixedColour(A[key].colour, B[key].colour)},${+alpha.toFixed(3)})`;
  };
  const [r, g, bl] = mixedColour(A.outside, B.outside);
  return {
    dark: 0.3 * r + 0.59 * g + 0.11 * bl < 120,
    from: A.id, to: B.id, t, phase: (t < 0.5 ? A : B).id,
    windows: A.window === B.window || t === 0 ? [[A.window, 1]] : [[A.window, 1], [B.window, t]],
    outside: `rgb(${r},${g},${bl})`, balcony: overlay("balcony"), room: overlay("room"), lamps: mixed(A.lamps, B.lamps),
  };
}
globalThis.zucchiniDayLook = dayLook;
// Test overrides skip the network (weather) or the real date (date). Neither is ever saved.
const CONDITIONS = ["sunny", "cloudy", "rain"];
const forcedWeather = CONDITIONS.includes(params.get("weather")) ? params.get("weather") : null;
const forcedDate = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date") : null;
const WEATHER_KEY = "zucchini-weather";  // its own key: the weather is never part of the game save
// The game's day follows one clock on every device: Pacific time, with daylight saving.
const GAME_ZONE = "America/Los_Angeles";
const zoneFormat = new Intl.DateTimeFormat("en-US", { timeZone: GAME_ZONE, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
let zoneMemo = { at: -1, parts: null };
// Pacific wall-clock parts of an instant, and the zone's offset from UTC in minutes (east positive: -480 or -420).
function zoneParts(ms) {
  const sec = Math.floor(ms / 1000);
  if (zoneMemo.at === sec) return zoneMemo.parts;
  const p = {};
  for (const { type, value } of zoneFormat.formatToParts(sec * 1000)) if (type !== "literal") p[type] = Number(value);
  p.offset = (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - sec * 1000) / 60000;
  zoneMemo = { at: sec, parts: p };
  return p;
}
// Pacific day of year 1-366 and the Pacific UTC offset in minutes, passed to the core with the clock. days is the day number, weekday is 0 (Sunday) to 6.
function localDate() {
  const now = zoneParts(Date.now());
  const [y, m, day] = forcedDate ? forcedDate.split("-").map(Number) : [now.year, now.month, now.day];
  const offset = forcedDate ? zoneParts(Date.UTC(y, m - 1, day, 12)).offset : now.offset;
  const days = Date.UTC(y, m - 1, day) / 86400000;
  return { doy: Math.round((Date.UTC(y, m - 1, day) - Date.UTC(y, 0, 0)) / 86400000), offset, key: `${y}-${m}-${day}`, days, weekday: (((days + 4) % 7) + 7) % 7 };
}
function conditionOf(weather, code) {
  for (const name of weather.conditions) if ((weather.wmo[name] ?? []).some(([lo, hi]) => code >= lo && code <= hi)) return name;
  return weather.default;
}
function weatherUrl(weather) {
  const { latitude, longitude } = weather.location;
  return `${weather.provider.url}?latitude=${latitude}&longitude=${longitude}&current=${weather.request.current}`;
}
function storedWeather(weather) {
  try {
    const v = JSON.parse(localStorage.getItem(WEATHER_KEY));
    if (weather.conditions.includes(v?.condition)) return v.condition;
  } catch {}
  return weather.default;
}
const RAIN_KEY = "zucchini-rain-seen", DAMP_MS = 6 * 3600000;  // the ground stays damp for six hours after rain was last seen
let rainSeenAt = (() => { try { return Number(localStorage.getItem(RAIN_KEY)) || 0; } catch { return 0; } })();
const GOLDEN_KEY = petKey("golden");  // the day golden hour last happened, so a reload does not repeat it
const localHour = () => forcedHour ?? ((p) => p.hour + p.minute / 60)(zoneParts(Date.now()));

function fail(msg) {
  errorBox.textContent = msg;
  hud.textContent = "";
  throw new Error(msg);
}

async function load() {
  const [tables, atlas, blob, mod, destinationArt] = await Promise.all([
    fetch(GEN + "tables.json").then((r) => (r.ok ? r.json() : fail("missing tables.json: run `make`"))),
    fetch(GEN + "atlas.json").then((r) => (r.ok ? r.json() : fail("missing atlas.json: run `make`"))),
    loadAtlas(),
    loadModule(),
    loadDestinationArt(),
  ]);
  const wasmHash = (mod._zz_content_hash() >>> 0).toString(16).toUpperCase().padStart(8, "0");
  if (tables.content_hash !== wasmHash || atlas.content_hash !== wasmHash) {
    fail(`content mismatch: wasm ${wasmHash}, tables ${tables.content_hash}, atlas ${atlas.content_hash}. Run \`make\`.`);
  }
  const indices = blob;
  if (indices.length !== atlas.w * atlas.h) fail("Artwork size does not match this build. Reload to try again.");
  if (destinationArt) {
    const treatItem = tables.items.find((item) => item.id === "treat_jar");
    if (treatItem) {
      treatItem.title = "Treat bowl";
      treatItem.description = "Tap the bowl for a treat. Free, with a short wait between treats.";
    }
  }
  return { tables, atlas, image: atlasImage(atlas, indices), indices, mod, destinationArt, inlays: loadInlays(atlas), home: HOME_ID, pet: (({ pets, ...pet }) => pet)(tables.pet) };  // the cats are tables.pets
}

// Photo inlays are finer images over a frame's photo area; each shows once loaded, and the frame's own low-res photo is the fallback.
function loadInlays(atlas) {
  const loaded = {};
  if (typeof Image === "function") for (const it of atlas.items) if (it.inlay) {
    const image = new Image();
    image.onload = () => { loaded[it.id] = image; };
    image.src = GEN + "inlays/" + it.inlay.file;
  }
  return loaded;
}

// Indexed atlas -> RGBA canvas once. Index 0 is transparent. A future global
// palette change (day/night) would rebuild this canvas, per the plan's note on
// RGB565/RGBA caches.
function atlasImage(atlas, indices) {
  const rgb = atlas.palette.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  const img = new ImageData(atlas.w, atlas.h);
  for (let i = 0; i < indices.length; i++) {
    const k = indices[i];
    if (k === 0) continue;
    const [r, g, b] = rgb[k];
    const offset = i * 4;
    img.data[offset] = r; img.data[offset + 1] = g; img.data[offset + 2] = b; img.data[offset + 3] = 255;
  }
  const c = document.createElement("canvas");
  c.width = atlas.w;
  c.height = atlas.h;
  c.getContext("2d").putImageData(img, 0, 0);
  return c;
}

let pixelScale = 1;
// The part of the canvas that shows, in canvas pixels: all of it, except where the room covers a screen wider than its picture.
let visible = { x0: 0, y0: 0, x1: 1, y1: 1 };
let fitCover = true;
// Writes a DOM property only when it changes, so an idle frame does not make the page lay itself out again.
const put = (el, key, value) => { if (el[key] !== value) el[key] = value; };
const putStyle = (el, key, value) => { if (el.style[key] !== value) el.style[key] = value; };
// On a touch device on its side the picture covers the whole screen (a wide screen crops its top and bottom), unless the owned rooms
// (box: their size in canvas pixels) are too tall for that, and then the picture shrinks until they fit and the scene's backdrop shows
// beside it. Without cover (the park and outings) the picture fits whole. The pixel count is that of the whole picture either way.
function fitCanvas(tables, cover = true, box = null) {
  const { w, h } = tables.viewport;
  const column = document.getElementById("home-column");
  const scene = document.getElementById("scene");
  const split = innerWidth >= 1000;
  let width, left = "", top = "";
  let whole;
  if (immersive.matches) {
    const vw = Math.max(1, innerWidth), vh = Math.max(1, innerHeight);
    const cw = tables.canvas.w, ch = tables.canvas.h;
    const contain = Math.min(vw / cw, vh / ch), covering = Math.max(vw / cw, vh / ch);
    whole = Math.floor(contain * cw);
    const fits = box ? Math.min(vw / box.w, vh / box.h) : covering;
    width = Math.round((cover ? Math.max(contain, Math.min(covering, fits)) : contain) * cw * 100) / 100;
    left = `${(vw - width) / 2}px`; top = `${(vh - width * h / w) / 2}px`;
    const k = cw / width, height = width * h / w;
    visible = { x0: Math.max(0, -(vw - width) / 2 * k), y0: Math.max(0, -(vh - height) / 2 * k), x1: Math.min(cw, (vw + width) / 2 * k), y1: Math.min(ch, (vh + height) / 2 * k) };
    fitCover = cover;
  } else {
    // Measure the actual safe-area-aware column, not the viewport's full width.
    const available = column.clientWidth || (split ? Math.floor((innerWidth - 50) * 0.62) : innerWidth - 24);
    const maxHeight = split ? Math.max(160, innerHeight - 130) : Infinity;
    width = whole = Math.max(1, Math.floor(Math.min(available, maxHeight * w / h)));
    visible = { x0: 0, y0: 0, x1: tables.canvas.w, y1: tables.canvas.h };
    fitCover = true;
  }
  pixelScale = Math.max(0.5, Math.min(3, whole * (globalThis.devicePixelRatio || 1) / tables.canvas.w));
  const bw = Math.round(tables.canvas.w * pixelScale), bh = Math.round(tables.canvas.h * pixelScale);
  if (canvas.width !== bw) canvas.width = bw;  // assigning clears the canvas
  if (canvas.height !== bh) canvas.height = bh;
  putStyle(canvas, "width", `${width}px`);
  putStyle(canvas, "height", `${width * h / w}px`);
  putStyle(canvas, "left", left);
  putStyle(canvas, "top", top);
  putStyle(scene, "width", immersive.matches ? "" : `${width}px`);  // the immersive scene is the whole screen
  scene.style.setProperty("--scale", width / w);
  return Math.round(width / w * 100) / 100;
}

const STEP_MS = 50;
const FRAME_GAP_MS = 29;    // about 30 frames a second: every other refresh at 60 Hz, every one at 30 Hz (Low Power Mode) or 120 Hz / 4
const PAINT_EVERY_FRAME = !!globalThis.zucchiniPaintEveryFrame;  // set only by the web tests, which read single frames
const QUIET_REPAINT_MS = 500;  // a still room is still repainted this often, for anything the paint key does not see
// What the room picture depends on, so a frame where none of it changed can keep the last picture.
function paintKey(app, snap, cam, view) {
  let key = `${canvas.width}x${canvas.height}|${view.x},${view.y},${view.z}|${visible.x0},${visible.y0},${visible.x1},${visible.y1}|${JSON.stringify(cam)}|${app.look?.dark}`;
  for (const d of snap.items) {
    key += `|${d.kind},${d.index},${d.slot},${d.frame},${d.flip},${d.placement},${Math.round(d.x * 4)},${Math.round(d.y * 4)}`;
    if (d.kind === KIND.dog) {  // a hop lifts the sprite on the clip clock; a dream fades on its own clock
      const pet = d.placement ? snap.pets?.[d.placement] : snap;
      key += `,${Math.round(hopOf(app, d.index, d.placement ? pet?.clipMs : snap.clipMs))}`;
      if (pet?.dream && app.atlas.dreams) key += `,${pet.dream},${Math.round(dreamAlpha(pet.dreamMs, pet.dreamLen, app.atlas.dreams.fade_ms) * 20)}`;
    }
  }
  return key;
}
// Draws moving things between the last two simulation steps; the logic snapshot is left alone.
function smoothSnapshot(snap, prev, acc) {
  if (!prev) return snap;
  const alpha = Math.min(1, Math.max(0, acc / STEP_MS)), pi = prev.items;
  const items = snap.items.map((it, i) => {
    if (it.kind !== KIND.dog && it.kind !== KIND.shadow && it.kind !== KIND.item) return it;
    const same = (q) => q.kind === it.kind && (it.kind !== KIND.item || (q.index === it.index && q.placement === it.placement && q.slot === it.slot)) && (it.kind !== KIND.dog || q.placement === it.placement);  // a cat's placement is her index
    const q = pi[i] && same(pi[i]) ? pi[i] : pi.find(same);
    if (!q || Math.abs(it.x - q.x) + Math.abs(it.y - q.y) > 24 || (it.x === q.x && it.y === q.y)) return it;
    return { ...it, x: q.x + (it.x - q.x) * alpha, y: q.y + (it.y - q.y) * alpha };
  });
  return { ...snap, items };
}

function readSnapshot(mod, L) {
  const base = mod._zz_snapshot();
  const u8 = mod.HEAPU8, view = new DataView(u8.buffer);
  const count = view.getUint32(base, true);
  const items = [];
  for (let i = 0; i < count; i++) {
    const p = base + L.items + i * L.size;
    items.push({
      kind: u8[p], index: u8[p + 1], slot: u8[p + 2], frame: u8[p + 3], flip: u8[p + 4], placement: u8[p + 5],
      x: view.getInt16(p + L.x, true), y: view.getInt16(p + L.y, true),
    });
  }
  return {
    items,
    sequence: mod._zz_info(11),
    sequenceStep: mod._zz_info(30),
    clipMs: mod._zz_info(31),
    home: u8[base + L.home],
    activity: u8[base + L.activity],
    choice: view.getInt8(base + L.choice),
    errors: view.getUint32(base + L.errors, true),
    dogX: view.getInt32(base + L.dogX, true) / 256,
    dogY: view.getInt32(base + L.dogX + 4, true) / 256,
    dream: u8[base + L.dream],  // 0 none, else 1 + index into the atlas's dream icons
    dreamMs: view.getUint32(base + L.dreamMs, true),
    dreamLen: view.getUint32(base + L.dreamLen, true),
    pair: { kind: mod._zz_pair(0), lead: mod._zz_pair(1), phase: mod._zz_pair(2), act: mod._zz_pair(3), variant: mod._zz_pair(4) },
    pets: Array.from({ length: mod._zz_info(37) || 1 }, (_, i) => ({ sequence: mod._zz_pet(i, 1), step: mod._zz_pet(i, 9), clipMs: mod._zz_pet(i, 2), clip: mod._zz_pet(i, 3), dream: mod._zz_pet(i, 5), dreamMs: mod._zz_pet(i, 6), dreamLen: mod._zz_pet(i, 7) })),
  };
}

function blit(image, rect, x, y, anchor, flip, scale = 1) {
  const [sx, sy, w, h] = rect;
  if (!flip) {
    ctx.drawImage(image, sx, sy, w, h, x - anchor[0] * scale, y - anchor[1] * scale, w * scale, h * scale);
    return;
  }
  ctx.save();
  ctx.translate(x, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(image, sx, sy, w, h, -(w - anchor[0]) * scale, y - anchor[1] * scale, w * scale, h * scale);
  ctx.restore();
}

// True when the piece's own art covers the point (within a pixel), so a tap on floor showing around a sprite is not the piece. Wall-plane art falls back to its box.
function artAt(app, placed, pt) {
  const g = placed.region;
  if (g.image || g.projection || !app.indices) { const b = placed.box; return pt[0] >= b[0] && pt[0] <= b[2] && pt[1] >= b[1] && pt[1] <= b[3]; }
  const s = g.render_scale ?? 1, [sx, sy, w, h] = g.rect;
  const u = Math.floor((pt[0] - (placed.x - g.anchor[0] * s)) / s), v = Math.floor((pt[1] - (placed.y - g.anchor[1] * s)) / s);
  for (let dv = -1; dv <= 1; dv++) for (let du = -1; du <= 1; du++) {
    const a = u + du, b = v + dv;
    if (a >= 0 && b >= 0 && a < w && b < h && app.indices[(sy + b) * app.atlas.w + sx + a]) return true;
  }
  return false;
}
// The inlay follows its frame: the same wall projection and mirroring, so item offsets, depth order and the light passes over the scene tint it alike.
function drawInlay(region,image,x,y,scale=1) {
  const {rect:[ix,iy,w,h],scale:k,skew}=region.inlay,p=region.projection;
  ctx.save();
  if(p){ctx.transform(...p.matrix);if(p.flip){ctx.translate(region.rect[2],0);ctx.scale(-1,1);}}
  else{ctx.translate(x-region.anchor[0]*scale,y-region.anchor[1]*scale);ctx.scale(scale,scale);}
  ctx.translate(ix,iy);ctx.transform(1,skew,0,1,0,0);
  ctx.drawImage(image,0,0,w*k,h*k,0,0,w,h);ctx.restore();
}

function drawRegion(image,region,x,y,flip=false,scale=1) {
  if (!region.projection) { blit(region.image ?? image,region.rect,x,y,region.anchor,flip,scale); return; }
  const [sx,sy,w,h]=region.rect;
  ctx.save();ctx.transform(...region.projection.matrix);
  if(region.projection.flip){ctx.translate(w,0);ctx.scale(-1,1);}
  ctx.drawImage(image,sx,sy,w,h,0,0,w,h);ctx.restore();
}

// Glides to the newly purchased footprint; otherwise sits exactly on the background's own camera.
function glide(c, now) {
  const t = Math.min(1, (now - c.start) / CAMERA_MS), e = 1 - (1 - t) ** 3;
  return {
    scale: c.from.scale + (c.target.scale - c.from.scale) * e,
    offset: [0, 1].map((i) => c.from.offset[i] + (c.target.offset[i] - c.from.offset[i]) * e),
  };
}
function cameraFor(app, mask, now) {  // mask is an ownership mask, or "park" for the outing
  const target = mask === "park" ? app.destinationArt?.manifest.parkCamera ?? app.atlas.park.camera : app.atlas.homes[mask].camera;
  // The new full-bleed landscape is registered to this exact camera and the core grid.
  if (mask === "park" && app.destinationArt && app.cam?.mask !== mask)
    app.cam = { mask, from: target, target, start: now - CAMERA_MS };
  if (!app.cam) app.cam = { mask, from: target, target, start: now - CAMERA_MS };
  else if (app.cam.mask !== mask) app.cam = { mask, from: glide(app.cam, now), target, start: now };
  return { target, ...glide(app.cam, now) };
}

// Backgrounds, foregrounds and sprites all live in world-screen space under one camera.
function applyWorld(origin, cam) {
  ctx.translate(origin[0] * renderScale + cam.offset[0], origin[1] * renderScale + cam.offset[1]);
  ctx.scale(cam.scale, cam.scale);
  ctx.translate(-origin[0], -origin[1]);
}

// Screen bounds [x0, y0, x1, y1] of a drawn region in world-screen pixels (wall pieces are sheared, so use their corners).
function boundsOf(region, x, y) {
  const [, , w, h] = region.rect, s = region.render_scale ?? 1;
  if (!region.projection) return [x - region.anchor[0] * s, y - region.anchor[1] * s, x - region.anchor[0] * s + w * s, y - region.anchor[1] * s + h * s];
  const [a, b, c, d, e, f] = region.projection.matrix;
  const pts = [[0, 0], [w, 0], [w, h], [0, h]].map(([u, v]) => [a * u + c * v + e, b * u + d * v + f]);
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

// A wall mount with its span moved along the wall by the piece's current offset.
function slid(app, placement) {
  const wm = app.tables.placements[placement].wall_mount;
  if (!wm) return wm;
  const along = app.offset(placement, wm.wall === "x" ? 1 : 0);
  return { ...wm, span: wm.span.map((v) => v + along) };
}

// Bird perches on a railing feeder: world-screen point on top of the wall mount.
function feederTop(app, wm) {
  const { origin, tile_w, tile_h } = app.tables.floor, u = (wm.span[0] + wm.span[1]) / 2;
  const [gx, gy] = wm.wall === "x" ? [wm.plane, u] : [u, wm.plane];
  return [origin[0] + (gx - gy) * tile_w / 2, origin[1] + (gx + gy) * tile_h / 2 - wm.top_px];
}

// Furniture states and composite poses are presentation only. Every composite
// contains one dog and the furniture, registered to its floor contact. A second pet's states are named <id>_<state>.
function furnitureRegion(entry, state, facing = entry.default_facing ?? "SE") {
  const view = state ? entry.states?.[state]?.[facing] : facing !== entry.default_facing ? entry.rotations?.[facing] : null;
  return view ? { ...view, id: entry.id } : entry;
}
const petDog = (snap, pet) => snap.items.find((d) => d.kind === KIND.dog && (d.placement || 0) === pet);
function compositePose(atlas, snap, review, sequenceName, pet = 0) {
  const dog = petDog(snap, pet), own = pet ? atlas.pets?.[pet - 1] : null, prefix = own ? `${own.id}_` : "";
  const clip = dog && (own?.clips ?? atlas.clips)[dog.index]?.name;
  const coversReview = review?.kind.startsWith("covers-");
  const coversStep = coversReview ? { "covers-tuck": 1, "covers-sleep": 2, "covers-emerge": 3 }[review.kind] : sequenceName === "under_covers" ? snap.sequenceStep : -1;
  if (!pet && dog && coversStep >= 1 && coversStep <= 3) {
    const bed = snap.items.find((d) => d.kind === KIND.item && atlas.items[d.index]?.id === "bedroom_bedding")
      ?? snap.items.find((d) => d.kind === KIND.fixture && atlas.fixtures[d.index]?.id === "bedroom_basic_bed");
    const state = coversStep === 1 ? (coversReview || (snap.clipMs ?? 0) < 950 ? "covers_tuck" : "covers_sleep")
      : coversStep === 3 ? "covers_emerge" : dog.frame % 2 ? "covers_breathe" : "covers_sleep";
    const region = bed && (bed.kind === KIND.item ? atlas.items : atlas.fixtures)[bed.index];
    if (region?.states?.[state]) return { kind: bed.kind, index: bed.index, state, facing: review?.facing };
  }
  const hammock = review?.kind === "balcony_hammock" || (clip === "outdoor_lounge" && sequenceName === "hammock_nap");
  const id = clip === "couch_nap" ? "couch" : clip === "bath_time" ? "bathtub" : hammock ? "balcony_hammock" : null;
  if (!id) return null;
  const index = atlas.items.findIndex((it) => it.id === id);
  const state = id === "couch" ? (review?.kind === "couch-sit" ? "sit" : dog.frame % 2 ? "nap_breathe" : "nap") : id === "balcony_hammock" ? (dog.frame % 2 ? "nap_breathe" : "nap") : ["wet", "soap", "rinse", "clean"][dog.frame % 4];
  return index >= 0 && atlas.items[index].states?.[prefix + state] && snap.items.some((d) => d.kind === KIND.item && d.index === index)
    ? { kind: KIND.item, index, state: prefix + state, facing: review?.facing } : null;
}

// One picture for each dog on a piece; pose review is Zucchini's alone, and two dogs never share a picture's piece.
function composites(app, snap) {
  const found = [];
  for (let pet = 0; pet <= (app.atlas.pets?.length ?? 0); pet++) {
    const c = compositePose(app.atlas, snap, pet ? null : app.poseReview, app.tables.sequences[pet ? snap.pets?.[pet]?.sequence : snap.sequence]?.id, pet);
    if (c && !found.some((o) => o.kind === c.kind && o.index === c.index)) found.push({ ...c, pet });
  }
  return found;
}

function compositeMatches(composite, d) {
  return !!composite && d.kind === composite.kind && d.index === composite.index;
}

function poseReviewSnapshot(app, snap, now) {
  const review = app.poseReview;
  if (!review?.kind || ["tv", "balcony_grill"].includes(review.kind)) return snap;
  const name = review.kind.startsWith("covers-") ? "sleep" : review.kind.startsWith("couch") ? "couch_nap" : review.kind === "bathtub" ? "bath_time" : review.kind === "balcony_hammock" ? "outdoor_lounge" : "sploot";
  const index = app.atlas.clips.findIndex((clip) => clip.name === name), clip = app.atlas.clips[index];
  const source = clip.slots.find((slot) => slot.facing === review.facing) ? review.facing : { NW: "NE", SW: "SE" }[review.facing] ?? "SE";
  const slot = Math.max(0, clip.slots.findIndex((s) => s.facing === source));
  const [fx, fy] = app.tables.spawn, floor = app.tables.floor;
  const ground = review.kind === "sploot" ? { x: floor.origin[0] + (fx - fy) * floor.tile_w / 2, y: floor.origin[1] + (fx + fy) * floor.tile_h / 2 } : {};
  return { ...snap, items: snap.items.map((d) => d.kind === KIND.dog && !d.placement ? { ...d, ...ground, index, slot, flip: source !== review.facing, frame: Math.floor(now / 450) % clip.slots[slot].frames.length } : d.kind === KIND.shadow && !d.placement ? { ...d, ...ground } : d) };
}
globalThis.zucchiniFurnitureRegion = furnitureRegion;
globalThis.zucchiniCompositePose = compositePose;

function grillSteam(region, x, y, now) {
  const scale = region.render_scale ?? 1;
  for (let i = 0; i < 3; i++) {
    const t = (now / 1800 + i / 3) % 1;
    const px = x + (i - 1) * 6 * scale + Math.sin(t * 6 + i) * 2;
    const py = y - region.rect[3] * .43 * scale - t * 23 * scale;
    ctx.globalAlpha = (1 - t) * .65;
    ctx.fillStyle = "#fdfaf5";
    ctx.fillRect(Math.round(px), Math.round(py), 2 * scale, 4 * scale);
    ctx.fillRect(Math.round(px + 1), Math.round(py - 3 * scale), 2 * scale, 3 * scale);
  }
  ctx.globalAlpha = 1;
}

// Opacity of the dream bubble: it fades in at the start of its slot and out at the end, so a change crosses through nothing.
function dreamAlpha(ms, length, fade) {
  if (!length) return 0;
  const t = Math.min(ms, length - ms) / fade;
  return Math.max(0, Math.min(1, t)) * 0.92;
}

// A quiet thought bubble above her head while she sleeps through focus. Silent and still; the icon is the core's choice.
function drawDream(app, snap, dog) {  // snap: anything carrying dream, dreamMs and dreamLen (the world snapshot is cat 0's)
  const dreams = app.atlas.dreams;
  if (!snap.dream || !dog || !dreams?.icons[snap.dream - 1]) return;
  const alpha = dreamAlpha(snap.dreamMs, snap.dreamLen, dreams.fade_ms);
  if (alpha <= 0) return;
  const sc = app.atlas.dog_scale ?? 1, side = dog.flip ? -1 : 1;
  const tipX = Math.round(dog.x + side * 15 * sc), tipY = Math.round(dog.y - 33 * sc);  // the tail tip rests just behind her ear
  const bubble = dreams.bubble, at = dreams.icon_at;
  const left = tipX - bubble.anchor[0], top = tipY - bubble.anchor[1];
  ctx.save();
  ctx.globalAlpha = alpha;
  blit(app.image, bubble.rect, tipX, tipY, bubble.anchor, false);
  ctx.drawImage(app.image, ...dreams.icons[snap.dream - 1].rect, left + at[0], top + at[1], 16, 16);
  ctx.restore();
  app.dreamShown ??= { id: snap.dream, alpha, box: [left, top, left + bubble.rect[2], top + bubble.rect[3]] };
}

function hopOf(app, clip, clipMs) {
  const hop = app.tables.clips[clip]?.hop;
  return hop ? hop.height_px * Math.sin(Math.PI * ((clipMs ?? 0) % hop.period_ms) / hop.period_ms) : 0;
}
function hopLift(app, snap) {  // a clip's hop lifts the dog sprite, not her shadow
  const dog = petDog(snap, 0);
  return dog ? hopOf(app, dog.index, snap.clipMs) : 0;
}

function draw(app, snap, cam, now = 0) {
  const { atlas, image } = app;
  const origin = app.tables.floor.origin;
  ctx.imageSmoothingEnabled = false;
  const look = app.look, glows = [];
  app.nowMs = now;
  const regions = app.regions = { dog: null, dogs: [], note: null, items: {}, placed: [], fixtures: [], birds: [] };
  snap = poseReviewSnapshot(app, snap, now);
  const painted = composites(app, snap), pictured = (d) => painted.find((c) => compositeMatches(c, d));
  // Composite furniture already contains the dog's pixels, but dreams still need
  // the simulation's head anchor during a normal focus nap.
  const dogDraws = [], pictures = [];  // dogDraws by pet
  for (const c of painted) if (c.pet || !app.poseReview) dogDraws[c.pet] = petDog(snap, c.pet);
  const tappable = (c, box) => { pictures.push({ pet: c.pet, box }); if (!c.pet) regions.dog = box; };
  app.dreamShown = null; app.laserDot = null;
  const lift = app.hopLift = hopLift(app, snap);
  for (const d of snap.items) {
    if (((d.kind === KIND.dog || d.kind === KIND.shadow) && painted.some((c) => c.pet === (d.placement || 0))) || (d.slot === 2 && pictured(d))) continue;
    ctx.save();
    applyWorld(origin, cam);
    if (app.laser && d.kind === KIND.item && app.tables.items[d.index].id === "ball") { drawLaser(app, d.x, d.y, now); ctx.restore(); continue; }
    if (d.kind === KIND.room) {
      const { rect: r, offset } = atlas.homes[d.index];
      ctx.drawImage(image, r[0], r[1], r[2], r[3], offset[0], offset[1], r[2], r[3]);
      balconyPuddles(app, snap, now);
    } else if (d.kind === KIND.foreground) {
      const front = atlas.home_fronts[d.index];
      if (front) ctx.drawImage(image, front.rect[0], front.rect[1], front.rect[2], front.rect[3], front.offset[0], front.offset[1], front.rect[2], front.rect[3]);
    } else if (d.kind === KIND.fixture) {
      const source = atlas.fixtures[d.index];
      const composite = pictured(d), f = composite ? furnitureRegion(source, composite.state, composite.facing) : source;
      drawGlass(app, f, d.x, d.y);
      if (composite) tappable(composite, boundsOf(f, d.x, d.y));
      else regions.fixtures.push({ id: source.id, box: boundsOf(f, d.x, d.y), region: f, x: d.x, y: d.y });
    } else if (d.kind === KIND.item) {
      const source = atlas.items[d.index], row = app.tables.items[d.index], base = app.tables.placements[d.placement];
      const composite = pictured(d);
      const state = composite ? composite.state : row.id === "tv" ? (app.tvOn ? "on" : "off") : row.id === "balcony_grill" ? (app.grillOpen ? "open" : "closed") : null;
      const reviewFacing = composite ? composite.facing : app.poseReview?.kind === row.id ? app.poseReview.facing : undefined;
      const facing = reviewFacing ?? app.facings?.[row.id];
      const it = row.id === "treat_jar" && app.destinationArt ? app.destinationArt.treat : state || facing ? furnitureRegion(source, state, facing) : source;
      // Wall pieces are drawn from baked wall-plane matrices, so a moved piece shifts by how far the core moved its anchor.
      const sh = it.projection && base ? [d.x - base.anchor_x, d.y - base.anchor_y] : [0, 0];
      const bounds = () => { const b = boundsOf(it, d.x, d.y); return [b[0] + sh[0], b[1] + sh[1], b[2] + sh[0], b[3] + sh[1]]; };
      if (sh[0] || sh[1]) ctx.translate(sh[0], sh[1]);
      drawGlass(app, d.slot > 0 && !state && it.parts ? it.parts[d.slot] : it, d.x, d.y);
      if (it === source && source.inlay && app.inlays[source.id]) drawInlay(source, app.inlays[source.id], d.x, d.y, source.render_scale ?? 1);
      if (row.id === "balcony_grill" && app.grillOpen) grillSteam(it, d.x, d.y, now);
      if (composite) tappable(composite, bounds());
      if (d.slot === 0) regions.placed.push({ placement: d.placement, index: d.index, box: bounds(), region: it, x: d.x, y: d.y, sh });
      if (d.slot === 0 && (app.tapItems.has(d.index) || ["record_player", "tv", "balcony_grill"].includes(row.id))) regions.items[row.id] = { index: d.index, box: bounds() };
      if (row.id === "bird_feeder") regions.feeder = slid(app, row.placement);
      if (row.ambient === "lamp_glow") glows.push([d.x, d.y - it.rect[3] * 0.68, 34, 24]);
      if (app.tables.daynight.string_lights.items.includes(row.id)) stringGlows(app, slid(app, row.placement), glows);
    } else if (d.kind === KIND.shadow) {
      blit(image, atlas.shadow.rect, d.x, d.y, atlas.shadow.anchor, false, atlas.dog_scale ?? 1);
    } else if (d.kind === KIND.dog) {
      const pet = d.placement, clips = (pet && atlas.pets?.[pet - 1]?.clips) || atlas.clips;  // each pet has their own coat
      const slot = clips[d.index].slots[d.slot];
      const sc = (atlas.dog_scale ?? 1) * (clips[d.index].scale ?? 1);  // a clip drawn smaller than her other art carries its own scale
      // A short muzzle stops short of the bowl, so some of a pet's clips are drawn further toward the side they face.
      const x = d.x + (clips[d.index].shift ?? 0) * sc * (["SE", "NE"].includes(slot.facing) !== !!d.flip ? 1 : -1);
      blit(image, slot.frames[d.frame], x, d.y - (pet ? hopOf(app, d.index, snap.pets?.[pet]?.clipMs) : lift), atlas.dog_anchor, d.flip, sc);
      const box = [x - 20 * sc, d.y - 42 * sc, x + 20 * sc, d.y + 3 * sc];
      regions.dogs.push({ pet, box });
      if (!pet) regions.dog = box;
      dogDraws[pet] = d;
    }
    ctx.restore();
  }
  regions.dogs.unshift(...pictures);  // under the loose sprites, so a dog in front of a picture takes the tap
  ctx.save();
  applyWorld(origin, cam);
  if (regions.feeder && app.birds > 0 && atlas.bird) {  // one or two small birds on the feeder roof, hopping now and then
    const [fx, fy] = feederTop(app, regions.feeder), { bird_shoo_ms: total, bird_shoo_rise_px: rise, bird_shoo_drift_px: drift } = app.tables.interactions;
    const t = app.shoo ? 1 - app.shoo / total : 0;  // 0 perched, 1 gone: shooed birds rise, drift away and fade
    ctx.globalAlpha = 1 - t;
    for (let i = 0; i < app.birds; i++) {
      const x = fx + (i ? 7 : -5) + (i ? 1 : -1) * t * drift, y = fy + 4 - t * rise;
      blit(image, atlas.bird.frames[Math.floor(now / (app.shoo ? 110 : 450) + i) % 2], x, y, atlas.bird.anchor, i === 1);
      if (!app.shoo) regions.birds.push([x - atlas.bird.anchor[0], y - atlas.bird.anchor[1], x - atlas.bird.anchor[0] + atlas.bird.frames[0][2], y - atlas.bird.anchor[1] + atlas.bird.frames[0][3]]);
    }
    ctx.globalAlpha = 1;
  }
  const player = regions.items.record_player;
  if (player) {  // a small music note above the player: tap it to play or pause the room music
    const cx = (player.box[0] + player.box[2]) / 2, cy = player.box[1] - 9 - (app.musicOn ? Math.sin(now / 280) * 1.5 : 0);
    regions.note = [cx - 9, cy - 9, cx + 9, cy + 9];
    ctx.fillStyle = "#fffaf3"; ctx.strokeStyle = "#c7ab8a"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = app.musicOn ? "#203653" : "#88756c";
    ctx.fillRect(cx - 3, cy - 4, 1, 7); ctx.fillRect(cx - 3, cy - 4, 5, 1); ctx.fillRect(cx + 1, cy - 4, 1, 5);
    ctx.fillRect(cx - 5, cy + 2, 3, 2); ctx.fillRect(cx - 1, cy + 1, 3, 2);
    if (!app.musicOn) { ctx.strokeStyle = "#88756c"; ctx.beginPath(); ctx.moveTo(cx - 6, cy + 6); ctx.lineTo(cx + 6, cy - 6); ctx.stroke(); }
  }
  dogDraws.forEach((dg, i) => drawDream(app, i && snap.pets?.[i] ? snap.pets[i] : snap, dg));
  for (const t of app.tufts) {  // fur tufts from the brush fade as they drift down
    ctx.globalAlpha = Math.max(0, t.life / 900);
    ctx.fillStyle = t.colour; ctx.fillRect(t.x, t.y, 2, 2);
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  // Evening light goes over the finished scene: balcony dimming first, then the lamps' glow, then a faint warm room tint.
  ctx.save();
  applyWorld(origin, cam);
  const balcony = app.tables.rooms.findIndex((r) => r.id === "balcony");
  if (atlas.balcony_overlay && balcony >= 0 && snap.home >> balcony & 1) {
    if (look.balcony) {
      ctx.fillStyle = look.balcony;
      pathOf(atlas.balcony_overlay); ctx.fill();
    }
    skyOnBalcony(app, atlas.balcony_overlay);
  }
  if (look.lamps > 0.01) {
    for (const [x, y, rx, ry] of glows)
      for (const [k, alpha] of [[1, 0.05], [0.7, 0.07], [0.4, 0.09]]) {
        ctx.fillStyle = `rgba(255,206,109,${+(alpha * look.lamps).toFixed(3)})`;
        ctx.beginPath(); ctx.ellipse(x, y, rx * k, ry * k, 0, 0, Math.PI * 2); ctx.fill();
      }
  }
  ctx.restore();
  if (look.room) { ctx.fillStyle = look.room; ctx.fillRect(0, 0, app.tables.canvas.w, app.tables.canvas.h); }
}

// The park outing: ground, props, her and the ball under the park camera. Outside light dims all of it; no room lights or lamp glow.
function drawPark(app, snap, cam) {
  const { atlas, image } = app, park = atlas.park, origin = app.tables.floor.origin;
  ctx.imageSmoothingEnabled = false;
  const regions = app.regions = { dog: null, note: null, items: {}, placed: [], props: [] };
  const art = app.destinationArt, scene = art?.manifest.scenes.park;
  if (scene) {
    ctx.drawImage(art.park, ...scene.background, 0, 0, app.tables.canvas.w, app.tables.canvas.h);
    for (const p of (app.parkPlacements ?? scene.placements).filter(p => p.decorative)) {
      const f = scene.objects[p.object].frames[p.facing], sc = p.scale * renderScale;
      blit(art.park, f.rect, p.x * renderScale, p.y * renderScale, f.anchor, false, sc);
    }
  }
  for (const d of snap.items) {
    ctx.save();
    applyWorld(origin, cam);
    if (d.kind === KIND.parkGround) {
      if (!scene) {
        const [x, y, w, h] = park.ground.rect;
        ctx.drawImage(image, x, y, w, h, park.ground.offset[0], park.ground.offset[1], w, h);
      }
    } else if (d.kind === KIND.parkProp) {
      const old = park.props[d.index];
      const object = scene?.objects[art.manifest.parkProps[old.id]];
      const placement = app.parkPlacements?.find(p => p.nativeId === old.id);
      const p = object?.frames[placement?.facing ?? "SE"] ?? old;
      blit(object ? art.park : image, p.rect, d.x, d.y, p.anchor);
      regions.props.push({ index: d.index, box: [d.x - p.anchor[0], d.y - p.anchor[1], d.x - p.anchor[0] + p.rect[2], d.y - p.anchor[1] + p.rect[3]] });
    } else if (d.kind === KIND.item) {
      const it = atlas.items[d.index];
      blit(image, it.rect, d.x, d.y, it.anchor, false, it.render_scale ?? 1);
    } else if (d.kind === KIND.dog) {
      const sc = (atlas.dog_scale ?? 1) * (atlas.clips[d.index].scale ?? 1);
      blit(image, atlas.clips[d.index].slots[d.slot].frames[d.frame], d.x, d.y, atlas.dog_anchor, d.flip, sc);
      regions.dog = [d.x - 20 * sc, d.y - 42 * sc, d.x + 20 * sc, d.y + 3 * sc];
    }
    ctx.restore();
  }
}
// Dims what the park drew (source-atop touches only painted pixels), then paints the sky behind it.
function finishPark(app) {
  ctx.save();
  ctx.setTransform(pixelScale, 0, 0, pixelScale, 0, 0);
  if (app.look.balcony) { ctx.globalCompositeOperation = "source-atop"; ctx.fillStyle = app.look.balcony; ctx.fillRect(0, 0, app.tables.canvas.w, app.tables.canvas.h); }
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = outsideFill(app); ctx.fillRect(0, 0, app.tables.canvas.w, app.tables.canvas.h);
  ctx.restore();
}

// A window or bay window swaps its glass for the dusk or night sky, cross-fading between phases.
function drawGlass(app, region, x, y) {
  const variants = app.atlas.window_variants?.[region.id];
  for (const [name, alpha] of variants ? app.look.windows : [["day", 1]]) {
    ctx.globalAlpha = alpha;
    drawRegion(app.image, name === "day" || !variants[name] ? region : { ...region, rect: variants[name] }, x, y, false, region.render_scale ?? 1);
  }
  ctx.globalAlpha = 1;
  if (variants) skyOnGlass(app, region, x, y);
}

// Weather and golden hour are drawn in code with palette colours, over the glass and the balcony only.
const rgba = (app, colour, alpha) => `rgba(${[1, 3, 5].map((i) => parseInt(app.atlas.palette[colour].slice(i, i + 2), 16))},${+alpha.toFixed(3)})`;
function pathOf(points) { ctx.beginPath(); points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath(); }
// Raindrops sliding slowly down the glass, drawn in the window's own pixels; each drop's place is fixed by its number, so the rain is steady frame to frame.
function glassDrops(app, c, w, h, scale, now) {
  const st = app.tables.weather.visual.rain.drops;
  const count = Math.max(4, Math.round(st.per_1000_px2 * w * h * scale * scale / 1000));
  for (let i = 0; i < count; i++) {
    const u = (i * 0.6180339 + 0.13) % 1, v = (i * 0.7548776 + 0.31) % 1, speed = st.speed_px_s * (0.6 + 0.8 * ((i * 0.381966) % 1)) / scale;
    const px = Math.floor(u * w), py = Math.round(-3 + ((v * (h + 3) + now * speed / 1000) % (h + 3)));
    c.fillStyle = rgba(app, st.colour, st.alpha * 0.4); c.fillRect(px, py - 2, 1, 2);  // a faint wet trail above
    c.fillStyle = rgba(app, st.colour, st.alpha); c.fillRect(px, py, 1, 2);
  }
}
// Puddles on the open balcony floor with rings spreading out of them, drawn before the furniture so pieces stand over them.
function balconyPuddles(app, snap, now) {
  const sky = app.sky, rain = app.tables.weather.visual.rain;
  const room = app.tables.rooms.find((r) => r.id === "balcony");
  if (!sky || sky.condition !== "rain" || !room || !(snap.home >> app.tables.rooms.indexOf(room) & 1)) return;
  const { origin, tile_w, tile_h } = app.tables.floor, [bx, by, bw, bh] = room.bounds;
  const blocked = new Set(app.tables.static_blocked.map(([cx, cy]) => `${cx},${cy}`)), free = [];
  for (const d of snap.items) {  // keep puddles on open floor, out from under furniture
    if (d.kind !== KIND.item || d.slot !== 0) continue;
    const pl = app.tables.placements[d.placement];
    if (!pl || pl.wall_mount || pl.mount) continue;
    const ox = app.offset(d.placement, 0), oy = app.offset(d.placement, 1);
    for (let cy = pl.y + oy - 1; cy < pl.y + oy + pl.h; cy++) for (let cx = pl.x + ox - 1; cx < pl.x + ox + pl.w; cx++) blocked.add(`${cx},${cy}`);
  }
  for (let cy = by; cy < by + bh; cy++) for (let cx = bx; cx < bx + bw; cx++) if (!blocked.has(`${cx},${cy}`)) free.push([cx, cy]);
  const { puddles: pd, ripples: rp } = rain;
  for (let i = 0; i < Math.min(pd.count, free.length); i++) {
    const [cx, cy] = free[Math.floor(((i * 0.6180339 + 0.21) % 1) * free.length)];
    const x = origin[0] + (cx - cy) * tile_w / 2, y = origin[1] + (cx + cy + 1) * tile_h / 2;
    ctx.fillStyle = rgba(app, pd.colour, pd.alpha);
    ctx.beginPath(); ctx.ellipse(x, y, pd.rx, pd.ry, 0, 0, Math.PI * 2); ctx.fill();
    const t = ((now + i * rp.period_ms * 0.37) % rp.period_ms) / rp.period_ms;  // each puddle's ring is out of step with the others
    ctx.strokeStyle = rgba(app, rp.colour, rp.alpha * (1 - t)); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(x, y, 1 + rp.radius * t, (1 + rp.radius * t) / 2, 0, 0, Math.PI * 2); ctx.stroke();
  }
}
// The glass is where a window's day and night pictures differ, so weather tints and rain stay on it and off the wall around it.
const glassCache = new Map();
function glassOf(app, region) {
  const night = app.atlas.window_variants?.[region.id]?.night, [sx, sy, w, h] = region.rect;
  if (!night || !app.indices || night[2] !== w || night[3] !== h) return null;
  const key = `${region.id}:${region.rect}`;
  if (!glassCache.has(key)) {
    const img = new ImageData(w, h), W = app.atlas.w, idx = app.indices;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = idx[(sy + y) * W + sx + x];
      if (a && a !== idx[(night[1] + y) * W + night[0] + x]) img.data[(y * w + x) * 4 + 3] = 255;
    }
    const mask = document.createElement("canvas"), paint = document.createElement("canvas");
    mask.width = paint.width = w; mask.height = paint.height = h;
    mask.getContext("2d").putImageData(img, 0, 0);
    glassCache.set(key, { mask, paint });
  }
  return glassCache.get(key);
}
function skyOnGlass(app, region, x, y) {
  const sky = app.sky, vis = app.tables.weather.visual, glass = sky && app.look && glassOf(app, region);
  if (!glass) return;
  const [, , w, h] = region.rect, scale = region.render_scale ?? 1, day = (app.look.windows.find(([n]) => n === "day") ?? [0, 0])[1];
  const c = glass.paint.getContext("2d");
  c.globalCompositeOperation = "source-over"; c.clearRect(0, 0, w, h);
  const tint = (o, k = 1) => { if (o.alpha * k < 0.004) return; c.fillStyle = rgba(app, o.colour, o.alpha * k); c.fillRect(0, 0, w, h); };
  if (sky.condition === "rain") { tint(vis.rain.window); glassDrops(app, c, w, h, scale, app.nowMs ?? 0); }
  else if (sky.condition === "sunny") tint(vis.sunny.window, day);
  if (sky.golden > 0) tint(vis.golden.window, sky.golden);
  c.globalCompositeOperation = "destination-in"; c.drawImage(glass.mask, 0, 0);
  c.globalCompositeOperation = "source-over";
  // Everything the offscreen picture depends on, so the recorder sees it change exactly when it does.
  glass.paint.stamp = `${sky.condition}|${day}|${sky.golden}|${sky.condition === "rain" ? app.nowMs ?? 0 : ""}`;
  drawRegion(glass.paint, { ...region, rect: [0, 0, w, h], image: glass.paint }, x, y, false, scale);
}
// The background around the house follows the weather: warmer when sunny, greyer when cloudy, blue-grey in rain, amber at golden hour.
function outsideFill(app) {
  const sky = app.sky, base = app.look.outside;
  if (!sky || !app.tables.weather) return base;
  const vis = app.tables.weather.visual, day = (app.look.windows.find(([n]) => n === "day") ?? [0, 0])[1];
  let rgb = base.match(/\d+/g).map(Number);
  const mix = (o, k) => { if (!o) return; const a = o.alpha * k, c = [1, 3, 5].map((i) => parseInt(app.atlas.palette[o.colour].slice(i, i + 2), 16)); rgb = rgb.map((v, i) => Math.round(v + (c[i] - v) * a)); };
  mix(vis[sky.condition]?.outside, 0.4 + 0.6 * day);
  if (sky.golden > 0) mix(vis.golden.outside, sky.golden);
  return `rgb(${rgb.join(",")})`;
}
// The balcony floor, railings and slab: a cool wash in rain, amber at golden hour.
function skyOnBalcony(app, outline) {
  const sky = app.sky, vis = app.tables.weather.visual;
  if (!sky) return;
  const tint = (o, k = 1) => { if (o.alpha * k < 0.004) return; ctx.fillStyle = rgba(app, o.colour, o.alpha * k); pathOf(outline); ctx.fill(); };
  if (sky.condition === "rain") tint(vis.rain.balcony);
  if (sky.golden > 0) tint(vis.golden.balcony, sky.golden);
}

// String lights: a few small glows along the wall mount, hanging in a gentle sag.
function stringGlows(app, wm, glows) {
  if (!wm) return;
  const { origin, tile_w, tile_h } = app.tables.floor, [a, b] = wm.span, bulbs = 7;
  for (let k = 0; k < bulbs; k++) {
    const s = (k + 0.5) / bulbs, u = a + (b - a) * s, z = wm.top_px - (wm.top_px - wm.bottom_px) * 0.75 * Math.sin(Math.PI * s);
    const [gx, gy] = wm.wall === "x" ? [wm.plane, u] : [u, wm.plane];
    glows.push([origin[0] + (gx - gy) * tile_w / 2, origin[1] + (gx + gy) * tile_h / 2 - z, 13, 10]);
  }
}

// A cat plays with a laser dot where a dog plays with a ball: code-drawn, a few pixels with a soft halo.
function drawLaser(app, x, y, now) {
  const pulse = 1 + 0.12 * Math.sin(now / 90), cy = y - 1;
  app.laserDot = { x, y: cy };
  ctx.fillStyle = "#ff2a1a";
  for (const [r, a] of [[7, 0.1], [5, 0.18], [3.2, 0.3]]) { ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(x, cy, r * pulse, 0, Math.PI * 2); ctx.fill(); }
  ctx.globalAlpha = 1;
  ctx.beginPath(); ctx.arc(x, cy, 1.7, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#ffd9d2"; ctx.fillRect(x - 0.5, cy - 0.5, 1, 1);
}

// The pets-together scripts, in the core's PairKind order (core/include/zucchini/zucchini.h). `lead` is the pet doing the first half of the act. "play", "ball" and "doze" are the dogs' ones.
const PAIR_KINDS = ["boop", "window", "meal", "tree", "chase", "groom", "nap", "tail", "fight", "box", "play", "ball", "doze"];
// The ball game by act, in the order of the core's script. The lead changes each time the ball is taken.
const BALL_LINES = [
  (L) => `${L} is picking up the ball`, (L) => `${L} has the ball`, (L, F) => `${L} is putting the ball down for ${F}`, (L, F) => `${L} is daring ${F} to grab the ball`,
  (L) => `${L} is after the ball`, (L) => `${L} has grabbed the ball`, (L, F) => `${L} stole the ball, ${F} is chasing`, (L, F) => `${L} stole the ball, ${F} is chasing`,
  (L, F) => `${L} is putting the ball down for ${F}`, (L, F) => `${L} is daring ${F} to grab the ball`, (L) => `${L} is after the ball`, (L) => `${L} has the ball back`,
  (L) => `${L} is bringing the ball back`, (L) => `${L} is putting the ball away`, (L, F) => `${L} and ${F} are catching their breath`, (L, F) => `${L} and ${F} are catching their breath`,
];
function pairStatus({ kind, lead, act }, names) {
  const L = names[lead] ?? names[0], F = names[1 - lead] ?? names[1];
  switch (PAIR_KINDS[kind - 1]) {
    case "boop": return `${L} and ${F} are touching noses`;
    case "window": return act === 1 ? `${L} and ${F} are chattering at the birds` : `${L} and ${F} are watching the birds`;
    case "meal": return act === 0 ? `${L} is eating, ${F} is waiting for her turn at the bowl` : act === 1 || act === 3 ? `${L} is making room at the bowl for ${F}` : act === 2 ? `${L} is eating, ${F} is watching` : act === 4 ? `${L} is sniffing the bowl` : `${L} and ${F} are sitting by the bowl`;
    case "tree": return act === 1 || act === 3 ? `${L} is batting down at ${F}` : `${L} is watching ${F} from the top of the cat tree`;
    case "chase": return act === 3 ? `${F} is pouncing on ${L}` : act > 3 ? `${L} and ${F} are catching their breath` : `${F} is chasing ${L}`;
    case "groom": return act === 0 || act === 3 ? `${L} and ${F} are sitting side by side` : `${L} is grooming ${F}`;
    case "nap": return `${L} and ${F} are napping together`;
    case "tail": return act % 2 ? `${F} is batting ${L}'s tail` : `${F} is watching ${L}'s tail`;
    case "fight": return act === 6 ? `${L} and ${F} are bouncing apart` : `${L} and ${F} are play fighting`;
    case "box": return `${F} is reaching into the box while ${L} peeks out`;
    case "play": return act === 0 ? `${L} wants to play with ${F}` : act === 1 ? `${L} and ${F} are play bowing` : act < 5 ? `${F} is chasing ${L}` : `${L} and ${F} are catching their breath`;
    case "ball": return BALL_LINES[act]?.(L, F) ?? null;
    case "doze": return `${names.join(" and ")} are ${act === 0 ? "settling down" : act === 1 ? "napping side by side" : "waking up"}`;
    default: return null;
  }
}

// The status line under the room is painted with the room, so a kept picture keeps it too.
function paintStatus(app) {
  ctx.fillStyle = app.look.dark ? "#efe8de" : "#5c3b24";
  ctx.font = `${11 * renderScale}px ui-monospace, Menlo, monospace`;
  ctx.textAlign = "left";
  ctx.fillText(app.statusLine ?? "", visible.x0 + 10 * renderScale, visible.y1 - 12 * renderScale);
}
function statusOf(app, snap) {
  const { id: petId, species } = app.pet;
  const names = app.tables.pets?.length > 1 ? app.tables.pets.map((p) => p.name) : [app.pet.name], many = names.length > 1;
  const dogs = snap.items.filter((d) => d.kind === KIND.dog);
  const state = (i) => {  // what cat i is doing: her clip, routine and step
    const dog = dogs.find((d) => d.placement === i) ?? dogs[0], pet = snap.pets?.[i];
    return { name: dog ? app.tables.clips[dog.index].name : "idle", sequence: i && pet ? pet.sequence : snap.sequence, step: i && pet ? pet.step : snap.sequenceStep };
  };
  const here = many && dogs.length > 1;  // in the park only pet 0 is out
  const shown = here ? Math.min(app.lastPet ?? 0, names.length - 1) : 0, who = names[shown];
  const her = petId === "zucchini" && !shown, my = her ? "her" : "the";  // only Zucchini is "her"; a second pet has their name
  const { name, sequence: seqIndex, step: seqStep } = state(shown);
  let activity = { idle:"settling in", idle_back:"watching the room", walk:"exploring", run:"having a little zoom",
    sleep:"sleeping", nap_lean:"sleeping", couch_enter:"hopping up", couch_exit:"hopping down", couch_nap:`napping on ${my} couch`,
    sit:"sitting quietly", sniff:"sniffing around", wake:"stretching", drink:"drinking water", eat:"eating",
    happy:"feeling happy", fetch:`playing with ${my} ball`, sniff_plant:`sniffing ${my} plant`, watch_tv:"watching TV",
    pick_toy:"choosing a toy", deluxe_sleep:`enjoying ${my} cozy bed`, bath_time:"having a bath", window_watch:"watching outside",
    outdoor_lounge:"lounging outside", treat_reaction:"delighted", sneeze:"having a tiny sneeze", listen:"perking up",
    sploot:"in a sploot", sploot_enter:"flopping down", sploot_exit:"getting up", stairs_up:"climbing up", stairs_down:"climbing down",
    groom_lean:"enjoying the brush", boof:"boofing", potty_circle:"circling the grass", potty_squat:"taking a moment", grass_kick:"kicking the grass",
    lie_listen:"listening to the music", loaf:"loafing", sleep_belly:"sleeping belly up", groom:"grooming", knead:"kneading", scratch:"scratching",
    jump_up:"jumping up", jump_down:"jumping down", stretch:"stretching", purr:"purring", slow_blink:"slow blinking", chatter:"chattering at the birds",
    meow:"meowing", pounce:"pouncing", bat:"batting at a toy", peek:"peeking out", litter:"digging in the litter" }[name] || "resting";
  const sequence = app.tables.sequences[seqIndex]?.id, covers = sequence === "under_covers" && !(species === "dog" && shown);  // the covers picture holds only Zucchini
  if (sequence === "treat_jar" && (name === "eat" || name === "treat_reaction")) activity = "getting treats";
  if (name === "sniff" && !app.laser && app.mod._zz_info(15)) activity = "picking up the ball";  // fetch
  const chasing = app.laser && ["fetch", "run", "pounce"].includes(name);
  if (chasing) activity = "chasing the laser dot";
  const coversActivity = covers ? { 1: her ? "tucking herself in" : "getting under the covers", 2: "sleeping under the covers", 3: "peeking out from the covers" }[seqStep] : null;
  const reviewName = { "covers-tuck": "getting under the covers", "covers-sleep": "sleeping under the covers", "covers-emerge": "coming out of the covers", "couch-sit": `sitting on ${my} couch`, "couch-nap": `sleeping on ${my} couch`, bathtub: `in ${my} bathtub`, balcony_hammock: `in ${my} hammock`, sploot: "sploot", tv: "TV", balcony_grill: "grill" }[app.poseReview?.kind];
  // Another species names what it is doing from the content's own sequence titles.
  const title = species !== "dog" && !covers && !chasing ? app.tables.sequences[seqIndex]?.title : null;
  const others = names.map((_, i) => i).filter((i) => i !== shown && (() => { const o = state(i); return o.name === name && o.sequence === seqIndex; })());
  const together = here && !reviewName && !covers && others.length === names.length - 1;  // every cat in the same state: one line names them all
  const togetherLine = together ? `${names.join(" and ")} are ${species !== "dog" && ["sleep", "sleep_belly", "couch_nap", "loaf"].includes(name) ? "napping" : activity.replace(" her ", " the ")}` : null;
  const pairLine = many && !reviewName && snap.pair?.kind && snap.pair.phase === 2 ? pairStatus(snap.pair, names) : null;  // two pets playing their halves of a script
  app.statusLine = reviewName ? `Pose review · ${reviewName}` : pairLine ?? togetherLine ?? (title ? `${who} · ${title}` : `${who} is ${coversActivity ?? activity}`);
  if (app.poseReview) return null;
  const voice = (clip) => clip === "nap_lean" ? "sleep" : clip;  // the nap side by side sounds like any sleep
  const heard = coversActivity ? (seqStep === 3 ? "wake" : "sleep") : voice(name);
  // One clip sound at a time: the shown dog's, else another dog's.
  if (here && species === "dog" && !hasClipSound(heard))
    for (let i = 0; i < names.length; i++) if (i !== shown && hasClipSound(voice(state(i).name))) return voice(state(i).name);
  return heard;
}

// Arrange mode overlay: the floor grid, the selected piece's outline and a ghost of the drag target tinted by the core's verdict.
function drawEdit(app, snap, cam, edit, hostOf) {
  const { floor, rooms, placements } = app.tables, { origin, tile_w, tile_h } = floor;
  const iso = (x, y) => [origin[0] + (x - y) * tile_w / 2, origin[1] + (x + y) * tile_h / 2];
  const poly = (cells, fill, stroke) => {
    for (const [x, y] of cells) {
      ctx.beginPath();
      [iso(x, y), iso(x + 1, y), iso(x + 1, y + 1), iso(x, y + 1)].forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
      ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 0.6; ctx.stroke(); }
    }
  };
  ctx.save();
  applyWorld(origin, cam);
  const grid = [];
  rooms.forEach((r, i) => { if (snap.home >> i & 1) { const [bx, by, bw, bh] = r.bounds; for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) grid.push([x, y]); } });
  poly(grid, null, "rgba(60,48,51,0.2)");
  const pieces = (app.regions?.placed ?? []).filter((r) => hostOf(r.placement) === edit.sel);
  if (edit.sel != null) {
    ctx.strokeStyle = "#203653"; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
    for (const r of pieces) ctx.strokeRect(r.box[0] - 1, r.box[1] - 1, r.box[2] - r.box[0] + 2, r.box[3] - r.box[1] + 2);
    ctx.setLineDash([]);
  }
  const d = edit.drag;
  if (d) {
    const pl = placements[d.placement], ddx = d.to[0] - d.from[0], ddy = d.to[1] - d.from[1];
    const [sx, sy] = [(ddx - ddy) * tile_w / 2, (ddx + ddy) * tile_h / 2];
    const tint = d.valid ? "rgba(46,160,67,0.4)" : "rgba(214,69,65,0.45)";
    if (!pl.wall_mount) {
      const cells = [];
      for (let y = 0; y < pl.h; y++) for (let x = 0; x < pl.w; x++) cells.push([pl.x + d.to[0] + x, pl.y + d.to[1] + y]);
      poly(cells, tint, null);
    }
    ctx.globalAlpha = 0.6;
    for (const r of pieces) {
      ctx.save();
      if (r.region.projection) { ctx.translate(r.sh[0] + sx, r.sh[1] + sy); drawRegion(app.image, r.region, r.x, r.y); }
      else drawRegion(app.image, r.region, r.x + sx, r.y + sy, false, r.region.render_scale ?? 1);
      ctx.restore();
      if (pl.wall_mount) { ctx.fillStyle = tint; ctx.fillRect(r.box[0] + sx, r.box[1] + sy, r.box[2] - r.box[0], r.box[3] - r.box[1]); }
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function drawDebug(app, snap, cam) {
  const { floor, static_blocked, points } = app.tables;
  ctx.save();
  applyWorld(floor.origin, cam);
  const iso = (x, y) => [floor.origin[0] + (x - y) * floor.tile_w / 2, floor.origin[1] + (x + y) * floor.tile_h / 2];
  const cell = (x, y, fill) => {
    const pts = [iso(x, y), iso(x + 1, y), iso(x + 1, y + 1), iso(x, y + 1)];
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  for (const [x, y] of static_blocked) cell(x, y, "rgba(255,80,80,0.35)");
  ctx.fillStyle = "#7fe0ff";
  for (const p of points.filter((p) => snap.home >> p.room & 1)) {
    const [px, py] = iso(p.at[0], p.at[1]);
    ctx.fillRect(px - 1, py - 1, 3 / ctx.getTransform().a, 3 / ctx.getTransform().a);
  }
  const [dx, dy] = iso(snap.dogX, snap.dogY);
  ctx.fillStyle = "#ffe066";
  ctx.fillRect(dx - 1, dy - 1, 3 / ctx.getTransform().a, 3 / ctx.getTransform().a);
  ctx.restore();
}

const $ = (id) => document.getElementById(id);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const K = { start: 0, cancel: 1, finish: 2, buy: 3, add: 4, edit: 5, complete: 6, remove: 7, activity: 8, place: 9, store: 10, interact: 12, move: 13, reset: 14, goPark: 15, leavePark: 16, workout: 17, pin: 18, dreaded: 19, reward: 20, sniff: 21, board: 22, clear: 23, lessons: 24, habit: 25 };
const LONG_PRESS_MS = 300;
const TAP_RING = 14;  // CSS px: how far a tap may miss a piece and still hit it
const moveTarget = (item, dx, dy) => (item | ((dx & 255) << 8) | ((dy & 255) << 16)) >>> 0;
// Workout files: one JSON object per line with a stable external id, a type and a local end time. The limits keep one import bounded.
const WORKOUT_FILE = { bytes: 256 * 1024, lines: 1000, line: 512, id: 100 };
const WORKOUT_TEMPLATE = { run: "run", pickleball: "pickleball_tennis", tennis: "pickleball_tennis", gym: "gym" };
const WORKOUT_NAME = { run: ["run", "runs"], pickleball_tennis: ["pickleball/tennis", "pickleball/tennis"], gym: ["gym", "gym"] };
// "2026-11-23T07:45[:00]" read as a wall clock (anything after the seconds is ignored) -> minutes since 1970, or 0 when it is not a real date and time.
function localMinutes(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(text);
  if (!m) return 0;
  const [y, mo, d, h, mi] = m.slice(1).map(Number), day = new Date(Date.UTC(y, mo - 1, d));
  if (y < 2000 || y > 2200 || h > 23 || mi > 59 || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return 0;
  return day.getTime() / 60000 + h * 60 + mi;
}
function parseWorkouts(text) {
  const entries = [], skipped = [], lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    const skip = (reason) => skipped.push({ line: i + 1, reason });
    if (encoder.encode(raw).length > WORKOUT_FILE.line) return skip(`longer than ${WORKOUT_FILE.line} bytes`);
    let row;
    try { row = JSON.parse(raw); } catch { return skip("not valid JSON"); }
    if (!row || typeof row !== "object" || Array.isArray(row)) return skip("not a JSON object");
    const id = String(row.external_id ?? row.id ?? "").trim(), type = String(row.type ?? "").trim().toLowerCase();
    if (!id || id.length > WORKOUT_FILE.id || /[\x00-\x1f\x7f]/.test(id)) return skip("missing or invalid id");
    if (encoder.encode(id).length > 160) return skip("id longer than 160 bytes");
    if (!Object.prototype.hasOwnProperty.call(WORKOUT_TEMPLATE, type)) return skip(`unknown type "${type.slice(0, 20)}"`);
    const at = localMinutes(String(row.local_end ?? row.ended_at ?? ""));
    if (!at) return skip("missing or invalid local end time");
    entries.push({ id, at, template: WORKOUT_TEMPLATE[type] });
  });
  entries.sort((a, b) => a.at - b.at);  // oldest first, so the ledger bound gives the same result for any line order
  return { entries, skipped, lines: lines.length };
}
const loadErrors = ["", "This save is corrupt or incomplete.", "This save uses an unsupported version.", "This save belongs to a different content version. Keep it for a compatible build."];

async function main() {
  const app = await load();
  setClipSounds(app.pet.species);
  if (makeDefault) try { localStorage.setItem(DEFAULT_HOME_KEY, makeDefault); } catch {}
  const { mod } = app;
  const NAME = app.pet.name, HER = app.pet.id === "zucchini", LASER = app.pet.species === "cat";
  const pr = (withPronoun, plain) => (HER ? withPronoun : plain), my = pr("her", "the");
  const FETCH_HINT = LASER ? "Tap the floor to move the laser dot." : "Tap the floor to throw the ball.";
  const HOME_TITLE = app.pet.home_title || `${NAME} Home`;  // the header and tab name; Spice's home names both cats
  if (NAME !== "Zucchini") {
    if (typeof document.title === "string") document.title = HOME_TITLE;
    const meta = document.querySelector?.('meta[name="apple-mobile-web-app-title"]');
    if (meta) meta.setAttribute("content", String(meta.getAttribute("content")).replace("Zucchini", NAME));
  }
  $("home-title").textContent = HOME_TITLE;
  canvas.setAttribute("aria-label", `${NAME}'s apartment`);
  if (PLAY_ONLY) {
    for (const id of ["task-column", "focus-card", "tasks", "activities", "coins", "coins-side", "games-open", "scene-games", "more-games", "book-open", "places-link", "workouts-section"]) $(id).hidden = true;
    document.body.classList.add("play-only");
    $("shop-label").textContent = "Furniture";
    for (const id of ["shop", "scene-shop"]) $(id).setAttribute("aria-label", "Open furniture");
    $("shop-note").textContent = "Place a piece to put it in the home, or store it to clear some space.";
    $("close-shop").textContent = "Close";
    $("save-help").textContent = `Saved on this browser. Export a copy to keep or move ${NAME}'s home.`;
  }
  $("visit-bar").hidden = !VISITING;
  if (VISITING) $("save-details").hidden = true;
  if (SPICE_VISIT) for (const id of ["arrange", "arrange-drawer", "shop", "scene-shop"]) $(id).hidden = true;
  $("visit-back").addEventListener("click", () => goHome(defaultHome())());
  renderScale = app.tables.render_scale ?? 1;
  const L = {
    size: mod._zz_layout(0), items: mod._zz_layout(1), x: mod._zz_layout(2), y: mod._zz_layout(3),
    activity: mod._zz_layout(4), choice: mod._zz_layout(5), errors: mod._zz_layout(6), dogX: mod._zz_layout(7), home: mod._zz_layout(8),
    dream: mod._zz_layout(9), dreamMs: mod._zz_layout(10), dreamLen: mod._zz_layout(11),
  };
  Promise.resolve(globalThis.navigator?.storage?.persist?.()).catch(() => {});
  const seed = Number(params.get("seed") ?? Math.floor(Math.random() * 2 ** 31));
  mod._zz_init(seed >>> 0, 0);
  let db, revision = 0, durable = null, busy = false, blocked = true, retry = null, pendingImport = null;
  let focusDeadline = null, durableDeadline = null, updateVersion = null, durableFacings = {}, durableRepeats = { list: [], day: 0 }, sync = null;
  let visitProgress = {}, durableVisitProgress = {}, visit = null, loadingVisit = false, visitArt = null, pendingVisitProgress = {};
  app.facings = {};
  app.repeats = { list: [], day: 0 };
  let viewOnly = artPreview;
  const items = app.tables.items, itemIndex = (id) => items.findIndex((it) => it.id === id);
  const ballIndex = itemIndex("ball"), brushIndex = itemIndex("brush"), playerIndex = itemIndex("record_player");
  app.tapItems = new Set(app.tables.sequences.filter((q) => q.trigger === 1).map((q) => q.required_item));
  app.tufts = []; app.birds = 0; app.musicOn = false;
  app.tvOn = false; app.grillOpen = false;
  app.poseReview = null;
  $("pose-review").value = "";
  $("pose-review-banner").hidden = true;
  const updatePoseReview = () => {
    app.poseReview = development && $("pose-review").value ? { kind: $("pose-review").value, facing: $("pose-facing").value || "SE" } : null;
    $("pose-review-banner").hidden = !app.poseReview;
    $("pose-hint").textContent = app.poseReview ? "Movement is paused for pose review. Choose Resume play, tap the scene, or start a routine to continue." : "Furnish everything first, then choose a pose. The review does not change saved progress.";
  };
  const stopPoseReview = () => { $("pose-review").value = ""; updatePoseReview(); };
  $("resume-play").addEventListener("click", stopPoseReview);
  app.offset = (placement, axis) => mod._zz_offset(placement, axis);
  const interactions = app.tables.interactions;
  let clock = performance.now(), last = clock;
  const info = (n) => mod._zz_info(n) >>> 0;
  const development = info(6) === 1;
  const refreshParkLayout = () => {
    const park = app.destinationArt?.manifest.scenes.park;
    if (park) app.parkPlacements = resolvePlaceLayout(park, readPlaceLayouts(localStorage, development).park);
  };
  refreshParkLayout();
  addEventListener("storage", e => { if (e.key === placeLayoutKey(development)) refreshParkLayout(); });
  $("pose-review").addEventListener("change", updatePoseReview);
  $("pose-facing").addEventListener("change", updatePoseReview);
  const active = () => info(2) === 1;
  const nativeOut = () => info(21) === 1;
  const out = () => nativeOut() || !!visit;
  const completionCount = id => { const i = app.tables.task_types.findIndex(t => t.id === id); return i < 0 ? 0 : Math.max(0, mod._zz_stat(0, i)); };
  const availableVisit = id => !!app.destinationArt?.manifest.scenes[id] && visitReady(id, completionCount, visitProgress);
  const visitUnavailable = () => PLAY_ONLY || active() || out() || edit.on || loadingVisit;
  const hopUnavailable = () => PLAY_ONLY || active() || edit.on || loadingVisit;
  // Where she is when she is not home: "park" or an outing id.
  const currentPlace = () => visit ? visit.id : nativeOut() ? "park" : null;
  const goHome = (id) => () => location.assign("?home=" + id);
  const homeChoices = () => {
    if (HOME_ID === "spice") return [
      ...(ZUCCHINI_HERE && homeAvailable("zucchini") ? [{ key: "home:zucchini", title: "Zucchini's home", tab: "Zucchini's home", enter: goHome("zucchini") }] : []),
      ...(homeAvailable("zucchini-visit") ? [{ key: "home:zucchini-visit", title: "Visit Zucchini's home", tab: "Zucchini's home (visit)", enter: goHome("zucchini-visit") }] : []),
    ];
    if (HOME_ID === "zucchini" && sync?.state().on && homeAvailable("spice-visit")) return [{ key: "home:spice-visit", title: "Visit Spice's home", tab: "Spice's home", enter: goHome("spice-visit") }];
    if (VISITING) return [{ key: "home:back", title: "Back home", tab: "Back home", enter: goHome(defaultHome()) }];
    return [];
  };
  let homesKey = "", activitiesLinked = false;
  const placeChoices = () => [
    { key: "park", title: "Park", hint: "log a Run", ready: () => !!info(24), enter: () => goPark() },
    ...Object.entries(OUTINGS).map(([id, def]) => ({
      key: id, title: def.title, ready: () => availableVisit(id), enter: () => goVisit(id),
      hint: def.activity ? `log ${app.tables.task_types.find((t) => t.id === def.activity)?.title ?? def.activity}` : "locked",
    })),
  ];
  // Hopping: while out, another earned place ends this outing the way Head home does (EndOuting, or leaving the visit, which spends that
  // outing's invitation) and then starts the next one the normal way. No outing is free, and none is spent twice.
  async function hopTo(place) {
    if (busy || blocked || pendingImport || viewOnly || hopUnavailable() || !out() || currentPlace() === place.key || !place.ready()) return;
    if (!(visit ? await leaveVisit("") : await run(K.leavePark, 0, "", ""))) return;
    await place.enter();
  }
  const goPlace = (place) => out() ? hopTo(place) : place.enter();
  const visitSpent = () => visit && !visit.practice ? spendVisit(visit.id, completionCount, visitProgress) : visitProgress;
  function clearVisit() {
    visit = null; visitArt = null;
    canvas.setAttribute("aria-label", `${NAME}'s apartment`);
    viewAnim = null; fitted = true; Object.assign(view, base()); syncView();
  }
  async function goVisit(id, practice = false) {
    if (busy || blocked || pendingImport || viewOnly || visitUnavailable() || !(practice && development || availableVisit(id))) return;
    if (!app.destinationArt?.manifest.scenes[id]) return;
    loadingVisit = true; refresh();
    try {
      const image = await app.destinationArt.getScene(id);
      if (busy || blocked || pendingImport || viewOnly || out() || active() || edit.on || !(practice && development || availableVisit(id))) return;
      const scene = app.destinationArt.manifest.scenes[id], props = readPlaceLayouts(localStorage, development)[id];
      visit = createOuting(id, scene, props, completionCount(OUTINGS[id].activity), performance.now(), practice);
      visit.finds = { n: 0 }; visit.onSniff = (v) => rollFind(placeIndex(v.id), v.finds);
      if (visit.antics) {  // dog friends she has met are remembered on this device, not in the save
        visit.antics.friends = new Set(readFriends(localStorage)); visit.antics.onMeet = (id, all) => writeFriends(localStorage, all);
      }
      visitArt = image; stopPoseReview(); closeShop(); closeMore(false); syncRoomButtons();
      viewAnim = null; fitted = true; Object.assign(view, base()); syncView();
      canvas.setAttribute("aria-label", `${NAME} at the ` + scene.title.toLowerCase());
      say(OUTINGS[id].hint); renderTasks();
      $("scene").scrollIntoView({behavior:"smooth",block:"start"});
    } catch (error) { say("Could not open this destination. Try again; your invitation is safe."); }
    finally { loadingVisit = false; refresh(); }
  }
  async function leaveVisit(text = `Back home. ${NAME} had a lovely time.`) {
    if (!visit || busy || blocked || pendingImport || viewOnly) return false;
    if (visit.practice || visit.id === "beach") { clearVisit(); say(text); renderTasks(); return true; }
    const next = visitSpent();
    busy = true; refresh();
    try {
      await commit(bytes(), focusDeadline, app.facings, next);
      clearVisit(); errorBox.textContent = ""; say(text); renderTasks(); return true;
    } catch (e) {
      saveFailure(e, async () => { blocked = false; $("recovery").hidden = true; await leaveVisit(text); });
      return false;
    } finally { busy = false; refresh(); }
  }
  // A session is as long as the save says; between sessions it is the length last picked on the wheel (kept in this browser, not in the save).
  const FOCUS_UI = false;  // the focus timer is off the home; true brings back its card and the Start focus button over the room
  const FOCUS = app.tables.focus, FOCUS_KEY = "zucchini-focus-minutes";
  const focusSteps = Array.from({ length: (FOCUS.max - FOCUS.min) / FOCUS.step + 1 }, (_, i) => FOCUS.min + i * FOCUS.step);
  let focusMinutes = (() => { try { const m = Number(localStorage.getItem(FOCUS_KEY)); return focusSteps.includes(m) ? m : FOCUS.default; } catch { return FOCUS.default; } })();
  const duration = () => (active() ? info(40) : focusMinutes) * 60000;
  const counting = () => active() && info(40) === FOCUS.open;  // a count-up session: no length, stopped by hand, pays for the full periods reached
  const coinsAt = (ms) => Math.floor(ms / 60000 / FOCUS.per) * FOCUS.coins;
  const validDeadline = (value) => Number.isSafeInteger(value) && value > 0;
  // The deadline travels with the save's generation. Older saves without it
  // retain their historical interruption behaviour; imported backups do too.
  const catchUpFocus = () => {
    if (!active() || !validDeadline(focusDeadline)) return;
    const length = duration(), elapsed = Math.min(length, Math.max(0, length - (focusDeadline - Date.now())));
    const delta = elapsed - info(3);
    if (delta > 0) mod._zz_elapse_focus(delta);
  };
  const bytes = () => {
    const n = mod._zz_save();
    if (!n) throw new Error("Could not encode this save.");
    return mod.HEAPU8.slice(mod._zz_buffer(), mod._zz_buffer() + n);
  };
  if (HOME.furnish) mod._zz_furnish();  // a furnished home is still new until it changes
  const pristine = bytes();  // a new home, before any saved progress loads: a device with only this has nothing to lose in a sync
  const restore = (data, interrupt = false) => {
    const input = new Uint8Array(data);
    if (input.length > 16384) return 1;
    mod.HEAPU8.set(input, mod._zz_buffer());
    return mod._zz_load(input.length, interrupt ? 1 : 0);
  };
  const titleOf = (i) => {
    const p = mod._zz_task(i, 3);
    let end = p;
    while (mod.HEAPU8[end] && end < p + 160) end++;
    return decoder.decode(mod.HEAPU8.subarray(p, end));
  };
  const tasks = () => Array.from({ length: info(5) }, (_, i) => ({
    id: mod._zz_task(i, 0), done: !!mod._zz_task(i, 1), linked: mod._zz_task(i, 2), title: titleOf(i), reward: mod._zz_task(i, 4), type: mod._zz_task(i, 5), dreaded: !!mod._zz_task(i, 6), coins: mod._zz_task(i, 7), added: mod._zz_task(i, 8), doneDay: mod._zz_task(i, 9),
  }));
  // Coins for a plain task: a whole number from 1 to the table's max, or null.
  const coinsOf = (text) => { const n = /^\s*\d{1,3}\s*$/.test(text) ? Number(text) : 0; return n >= 1 && n <= app.tables.max_reward ? n : null; };
  const coinsError = () => { errorBox.textContent = `Coins are a whole number from 1 to ${app.tables.max_reward}.`; return false; };
  let homeControls = [], shopControls = [], shopRoom = 0;
  // Arrange mode: pieces are selected and dragged on the real scene; the core decides what is legal.
  const edit = { on: false, sel: null, drag: null, undo: [] };
  const arrangeBtn = $("arrange");
  const focusDone = (earned) => info(40) !== FOCUS.open ? `Focus complete · +${earned} coins`
    : earned ? `Focus done: ${Math.floor(info(3) / 60000)} minutes, ${earned} ${earned === 1 ? "coin" : "coins"}.` : `Focus done: ${Math.floor(info(3) / 60000)} minutes. ${FOCUS.per} minutes earns a coin.`;
  const say = (text) => { $("message").textContent = text; };
  const sceneHint = () => { const tap = coarse.matches || phone.matches ? "Tap" : "Click"; return (app.tables?.pets?.length ?? 1) > 1 ? `${tap} furniture or a ${app.pet.species} to do things together. ${tap} the floor and a ${app.pet.species} walks there.` : `${tap} furniture or ${NAME} to do things together. ${tap} the floor and ${pr("she", NAME)} walks there.`; };
  // Sniff treasures. The core rolls (the Sniff command, one per sniff, saved like any command); the host shows the result.
  // At most kFindLimit rolls per visit: a roll that finds nothing counts too.
  const treasures = app.tables.treasures, placeIndex = (id) => treasures.places.findIndex((p) => p.id === id);
  const entries = [...treasures.items, { id: "poop", place: "other", rarity: "common", title: "poop", line: treasures.poop.line }];
  const poopSlot = entries.length - 1, treasureCount = (i) => mod._zz_stat(5, i);
  const bareTitle = (t) => { const b = t.replace(/^(a|an) /, ""); return b[0].toUpperCase() + b.slice(1); };
  let sheetUrl = null, toastTimer = null, rolling = false, lastFind = null, bookPlace = 0, bookOpener = null;
  const parkTally = { n: 0 };
  for (const id of ["book-panel", "book-backdrop", "find-toast", "lifts-panel", "lifts-backdrop", "goals-board", "goals-strip"]) $(id).hidden = true;
  (async () => {  // the icon sheet is optional art: without it the book still lists names and counts
    try {
      const response = await fetch(DESTINATIONS + "treasures.png");
      if (!response.ok) return;
      sheetUrl = URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: "image/png" }));
      if (!$("book-panel").hidden) renderBook();
    } catch {}
  })();
  function paintIcon(el, i, scale, silhouette) {
    el.className = "treasure-icon" + (silhouette ? " sil" : "");
    Object.assign(el.style, { width: 16 * scale + "px", height: 16 * scale + "px", backgroundImage: sheetUrl ? `url(${sheetUrl})` : "none",
      backgroundSize: `${128 * scale}px ${64 * scale}px`, backgroundPosition: `-${(i % 8) * 16 * scale}px -${Math.floor(i / 8) * 16 * scale}px` });
    el.dataset.slot = String(i);
  }
  function findToast(i, text, line = "") {
    $("find-toast").hidden = false; $("find-icon").hidden = i < 0;
    if (i >= 0) paintIcon($("find-icon"), i, 3, false);
    $("find-text").textContent = text; $("find-line").textContent = line;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("find-toast").hidden = true; }, 5000);
  }
  // Returns false when no roll could start (so the caller may try again), true when it was handled.
  function rollFind(place, tally) {
    if (PLAY_ONLY || place < 0 || busy || blocked || viewOnly || pendingImport || rolling) return false;
    if (tally.n >= treasures.limit) { findToast(-1, pr("She's sniffed all she can on this walk.", `${NAME} has sniffed all there is on this walk.`)); return true; }
    rolling = true; tally.n++;
    (async () => {
      try {
        if (!await run(K.sniff, place, "", () => $("message").textContent, 0, true)) { tally.n--; return; }
        const { code, isNew } = lastFind, mark = isNew ? "New! " : "";
        if (code < 2) findToast(-1, "Just interesting smells.");
        else if (code - 2 === poopSlot) findToast(poopSlot, mark + entries[poopSlot].line);
        else findToast(code - 2, `${mark}${NAME} found ${entries[code - 2].title}!`, entries[code - 2].line);
        if (!$("book-panel").hidden) renderBook();
      } finally { rolling = false; }
    })();
    return true;
  }
  const bookTabs = () => [...treasures.places, { id: "other", title: "Other" }];
  function renderBook() {
    const tabs = bookTabs(), mine = (id) => entries.map((t, i) => ({ t, i })).filter(({ t }) => t.place === id);
    const found = (list) => list.filter(({ i }) => treasureCount(i) > 0).length;
    $("book-summary").textContent = `${entries.filter((_, i) => treasureCount(i) > 0).length} of ${entries.length} found`;
    $("book-tabs").replaceChildren(...tabs.map((tab, k) => {
      const b = document.createElement("button"); b.className = "book-tab"; b.textContent = tab.title; b.dataset.place = tab.id;
      b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(k === bookPlace));
      b.addEventListener("click", () => { bookPlace = k; $("book-detail").textContent = ""; renderBook(); });
      return b;
    }));
    const tab = tabs[bookPlace], list = mine(tab.id);
    $("book-place-count").textContent = `${tab.title}: ${found(list)} of ${list.length} found`;
    $("book-grid").replaceChildren(...list.map(({ t, i }) => {
      const n = treasureCount(i), cell = document.createElement("button"), icon = document.createElement("span"), name = document.createElement("span");
      cell.className = "book-cell" + (n ? "" : " unfound"); cell.dataset.id = t.id;
      paintIcon(icon, i, 4, !n);
      name.className = "book-name"; name.textContent = n ? bareTitle(t.title) : "???";
      cell.append(icon, name);
      if (n > 1) { const x = document.createElement("span"); x.className = "book-count"; x.textContent = "x" + n; cell.append(x); }
      cell.setAttribute("aria-label", n ? `${bareTitle(t.title)}, found ${n} time${n > 1 ? "s" : ""}` : "Not found yet");
      cell.addEventListener("click", () => { $("book-detail").textContent = n ? t.line : "Not found yet. Keep sniffing."; });
      return cell;
    }));
  }
  function openBook(opener) {
    if (PLAY_ONLY) return;
    closeShop(false); closeMore(false);
    bookOpener = opener ?? null;
    const here = visit ? placeIndex(visit.id) : nativeOut() ? placeIndex("park") : -1;
    if (here >= 0) bookPlace = here;
    $("book-detail").textContent = ""; $("book-panel").hidden = false; $("book-backdrop").hidden = false;
    renderBook(); $("close-book").focus();
  }
  function closeBook() {
    if ($("book-panel").hidden) return;
    $("book-panel").hidden = true; $("book-backdrop").hidden = true;
    (bookOpener ?? $("menu-toggle")).focus();
  }
  // Lift progress (TrueCoach results by exercise): fetched when opened, the last answer kept for offline.
  const LIFT_CACHE = "zucchini-lifts", LIFT_UNIT = "zucchini-lift-units", LIFT_RANGE = "zucchini-lift-range";
  let liftsOpener = null, liftsData = null, liftsLoad = 0, liftsNote = "";
  const liftPref = () => { try { const u = localStorage.getItem(LIFT_UNIT); return u === "kg" || u === "lb" ? u : null; } catch { return null; } };
  const liftCache = () => { try { const v = JSON.parse(localStorage.getItem(LIFT_CACHE)); return v && Array.isArray(v.entries) ? v : null; } catch { return null; } };
  const liftRange = () => { try { const r = localStorage.getItem(LIFT_RANGE); return RANGES.some(([id]) => id === r) ? r : "all"; } catch { return "all"; } };
  function renderLiftsPanel() {
    const unit = liftPref() ?? (liftsData?.units === "kg" ? "kg" : "lb"), range = liftRange();
    for (const u of ["lb", "kg"]) $(`lifts-unit-${u}`).setAttribute("aria-pressed", String(u === unit));
    for (const [r] of RANGES) $(`lifts-range-${r}`).setAttribute("aria-pressed", String(r === range));
    const logged = liftsData ? groupLifts(liftsData.entries).length : 0;
    const shown = liftsData ? renderLifts(document, $("lifts-list"), liftsData.entries, unit, range, localDate().days) : ($("lifts-list").replaceChildren(), 0);
    $("lifts-status").textContent = liftsNote || (liftsData && !liftsData.entries.length ? "No lifts yet. They appear after your next TrueCoach check." : liftsData && !logged ? "No weights or times logged yet." : liftsData && !shown ? "Nothing logged in this range." : "");
  }
  const LIFT_DEMO = params.get("lifts") === "demo";  // ?lifts=demo: the view with sample data, never fetched or saved
  function workoutMode(open) {
    $("lifts-heading").textContent = open ? "Log workout" : "Lift progress";
    $("lifts-controls").hidden = $("lifts-list").hidden = open;
    $("lifts-status").hidden = open && !!liftsData && (!liftsNote || liftsNote.startsWith("Saved "));
    $("lifts-panel").classList.toggle("logging", open);
    $("lifts-panel").scrollTop = 0;
  }
  function setupSoloEditor(mine, doc, expanded = false) {
    const root = $("solo-log"), home = sync.state().name;
    if (!doc || !home || viewOnly || goalsDisplay() || GOALS_DEMO || visit) return;
    const activeEditor = () => mine === liftsLoad && !viewOnly && sync.state().name === home && !visit && !goalsDisplay();
    soloEditor(document, root, doc, goalDay(goalsToday()), async (day, rows, before) => {
      if (!activeEditor()) throw Error("Reopen Lift progress.");
      let snapshot;
      try { snapshot = await sync.goals.get(); } catch { throw Error("Offline. Keep this form open and try again."); }
      for (let i = 0; i < 2; i++) {
        if (!activeEditor()) throw Error("Reopen Lift progress.");
        const goals = putSolo(snapshot.goals, day, rows, before, goalDay(goalsToday()));
        let revision = snapshot.revision;
        if (goals !== snapshot.goals) {
          try { revision = (await sync.goals.put(revision, goals)).revision; }
          catch (e) {
            if (i === 0 && e.http === 409 && e.current) { snapshot = e.current; continue; }
            throw Error(e.http === 409 ? "Another edit just landed. Review and retry." : "Save not confirmed. Keep this form open and retry.");
          }
        }
        if (!activeEditor()) return;
        goalsData = { revision, goals };
        goalsLifts = mergeSolo(liftsData.entries, goals);
        liftsData.entries = goalsLifts;
        try { localStorage.setItem(GOALS_CACHE, JSON.stringify(goalsData)); localStorage.setItem(LIFT_CACHE, JSON.stringify(liftsData)); } catch {}
        liftsNote = "Saved " + rows.length + " lifts for " + day + ".";
        renderLiftsPanel(); refreshGoalStrip(); setupSoloEditor(mine, goals);
        $("lifts-panel").scrollTop = 0;
        return;
      }
    }, expanded, liftsData?.entries, workoutMode);
  }
  async function openLifts(opener, logging = false) {
    if (PLAY_ONLY || (!LIFT_DEMO && (logging ? !sync?.state().name || viewOnly || visit || goalsDisplay() : !sync?.truecoach.linkedHere()))) return;
    workoutMode(logging && !LIFT_DEMO);
    if (LIFT_DEMO) {
      closeShop(false); closeMore(false); closeBook(); closeGoals(false); liftsOpener = opener ?? null; addStyles(document);
      liftsData = { units: "lb", entries: demoEntries(new Date(localDate().days * 86400000).toISOString().slice(0, 10)) }; liftsNote = "Sample data (?lifts=demo).";
      $("lifts-panel").hidden = false; $("lifts-backdrop").hidden = false; renderLiftsPanel(); $("close-lifts").focus();
      return;
    }
    closeShop(false); closeMore(false); closeBook(); closeGoals(false);
    liftsOpener = opener ?? null; addStyles(document);
    liftsData = logging ? null : liftCache(); liftsNote = liftsData ? "Updating…" : "Loading…";
    $("lifts-panel").hidden = false; $("lifts-backdrop").hidden = false;
    renderLiftsPanel(); $("close-lifts").focus();
    const mine = ++liftsLoad, home = sync.state().name;
    $("solo-log").replaceChildren();
    try {
      const [body, solo] = await Promise.all([
        sync.truecoach.lifts().catch(e => {
          if (!logging) throw e;
          return { entries: [], soloOnly: true, offline: e?.http !== 403 };
        }), sync.goals.get().catch(() => null)
      ]);
      if (home !== sync.state().name) return;
      if (mine !== liftsLoad) return;
      if (!Array.isArray(body?.entries)) throw new Error("shape");
      liftsData = { units: body.units === "kg" ? "kg" : "lb", entries: mergeSolo(body.entries, solo?.goals) };
      liftsNote = solo ? "" : "Could not load solo sessions. Reopen to retry.";
      if (logging && solo && !solo.goals) liftsNote = "This home has no goals. Sign in with the name of your existing home.";
      if (solo?.goals && body.offline) liftsNote = "TrueCoach history is unavailable. You can still log a solo workout.";
      if (!solo?.goals) workoutMode(false);
      setupSoloEditor(mine, solo?.goals, logging);
      if (logging) $("lifts-panel").scrollTop = 0;
      if (body.soloOnly) { renderLiftsPanel(); return; }
      try { localStorage.setItem(LIFT_CACHE, JSON.stringify(liftsData)); } catch {}
    } catch (error) {
      if (mine !== liftsLoad) return;
      workoutMode(false);
      liftsNote = error?.http === 403 ? "Lift progress needs TrueCoach connected to this home."
        : liftsData ? "Offline. Showing your last saved lifts." : "Could not load your lifts. Try again.";
      if (error?.http === 403) liftsData = null;
    }
    renderLiftsPanel();
  }
  function closeLifts() {
    if ($("lifts-panel").hidden) return;
    liftsLoad++;
    $("solo-log").replaceChildren();
    $("lifts-panel").hidden = true; $("lifts-backdrop").hidden = true;
    (liftsOpener ?? $("menu-toggle")).focus();
  }
  // Goals (docs/GOALS.md): the goals document from the sync server; lift targets and the TrueCoach habit read the lift history.
  // The board (goals_board.js) edits through editGoals: the whole document is written back with compare-and-swap, and on a 409 the edit is reapplied once to the newer copy.
  // A display-only device (a TV) never writes: it reloads quietly every minute and shows the board for a while every few minutes, or at once when something changed.
  const GOALS_CACHE = "zucchini-goals", GOALS_SEEN = "zucchini-goals-seen", GOALS_EVERY = "zucchini-goals-every", GOALS_DEMO = params.get("goals") === "demo";  // ?goals=demo: sample goals, never fetched or saved
  let goalsOpener = null, goalsData = null, goalsLifts = [], goalsLoad = 0, goalsNote = "", goalsBusy = false, goalsRotateUntil = 0, goalsShownAt = Date.now(), goalsMemSeen = null;
  const goalsCache = () => { try { const v = JSON.parse(localStorage.getItem(GOALS_CACHE)); return v && Number.isInteger(v.revision) ? v : null; } catch { return null; } };
  const goalsToday = () => localDate().days;
  const goalsSeen = () => { if (GOALS_DEMO) return goalsMemSeen; try { const v = JSON.parse(localStorage.getItem(GOALS_SEEN)); return v && typeof v === "object" ? v : null; } catch { return null; } };
  const goalsSaveSeen = (snap) => { if (GOALS_DEMO) { goalsMemSeen = snap; return; } try { localStorage.setItem(GOALS_SEEN, JSON.stringify(snap)); } catch {} };
  const goalsEveryMinutes = () => {  // the URL wins over the setting; 0 turns the rotation off
    const q = params.get("goals-every");
    if (q !== null && q.trim() !== "" && Number(q) >= 0 && Number.isFinite(Number(q))) return Number(q);
    try { const v = localStorage.getItem(GOALS_EVERY); if (v !== null && [0, 5, 10, 15, 30].includes(Number(v))) return Number(v); } catch {}
    return 10;
  };
  const goalsForMs = () => { const q = Number(params.get("goals-for")); return (Number.isFinite(q) && q >= 1 ? Math.min(q, 600) : 60) * 1000; };
  const goalsDisplay = () => !!sync?.state().display || (GOALS_DEMO && params.get("display") === "1");  // ?goals=demo&display=1 previews the TV board
  // A display never checks TrueCoach itself, so it may not know the home is linked; /lifts answers 403 when it is not.
  const goalsWantLifts = () => sync.truecoach.linkedHere() || goalsDisplay();
  // The strip under the room: shown with the Goals button (name sign-in, not play-only, not view-only) once there are goals to show.
  let goalStripKey = "", goalsQuietAt = 0, goalsGate = true;
  // The card's inputs show only where the board would be editable: signed in, goals loaded, not a display, a visit or play-only.
  const goalsCanEdit = () => !PLAY_ONLY && !visit && !goalsDisplay() && (GOALS_DEMO || !!sync?.state().name) && !!goalsData?.goals;
  // Taps on the card's inputs drop focus first, so the card may redraw once the edit lands.
  const stripActions = Object.fromEntries(["weigh", "measure", "habit"].map((k) => [k, (...a) => { document.activeElement?.blur?.(); return goalsActions[k](...a); }]));
  function refreshGoalStrip() {
    const data = goalsData?.goals ?? null, show = !!data && (GOALS_DEMO || !$("goals-open").hidden) && !visit, canEdit = show && goalsCanEdit();
    const key = show ? JSON.stringify([goalsToday(), goalsLifts.length, goalsLifts.at(-1)?.day ?? "", goalsData, canEdit, goalsBusy]) : "";
    if (key === goalStripKey && $("goals-strip").hidden === !show) return;
    const focused = document.activeElement;
    if (show && focused?.tagName?.toLowerCase() === "input" && $("goals-strip").contains?.(focused)) return;  // never redraw under someone typing; the next refresh catches up
    goalStripKey = key;
    const shown = show && renderGoalStrip(document, $("goals-open-strip"), data, goalsLifts, goalsToday());
    $("goals-strip").hidden = !shown;
    const rows = shown && canEdit ? renderGoalInputs(document, $("goals-inputs"), data, goalsToday(), stripActions, { busy: goalsBusy }) : ($("goals-inputs").replaceChildren(), 0);
    $("goals-inputs").hidden = !rows;
  }
  // Nothing else is going on: no focus session, arranging, game, outing, visit or open panel.
  const goalsIdle = () => !PLAY_ONLY && !document.hidden && !!goalsData?.goals && $("goals-board").hidden && !active() && !edit.on && !out() && !visit && !loadingVisit
    && !document.body.classList.contains("games-open") && !sheetOpen && !$("shop-panel").classList.contains("open") && !$("more-panel").classList.contains("open") && $("book-panel").hidden && $("lifts-panel").hidden;
  function showGoalsOnDisplay() {
    goalsShownAt = Date.now();
    void openGoals(null, goalsShownAt + goalsForMs());
  }
  // Fetches goals and lifts in the background for the strip (every ten minutes, every minute on a display), never over an edit or the open board's own load.
  async function loadGoalsQuietly(force = false) {
    if (GOALS_DEMO || PLAY_ONLY || !sync?.state().name || $("goals-open").hidden || goalsBusy || !$("goals-board").hidden) return;
    if (!force && Date.now() - goalsQuietAt < (goalsDisplay() ? 60000 : 600000)) return;
    goalsQuietAt = Date.now();
    if (!goalsData) { goalsData = goalsCache(); goalsLifts = mergeSolo(liftCache()?.entries, goalsData?.goals); refreshGoalStrip(); }
    const [g, l] = await Promise.allSettled([sync.goals.get(), goalsWantLifts() ? sync.truecoach.lifts() : Promise.resolve(null)]);
    if (goalsBusy || !$("goals-board").hidden) return;
    if (l.status === "fulfilled" && Array.isArray(l.value?.entries)) goalsLifts = l.value.entries;
    if (g.status === "fulfilled" && Number.isInteger(g.value?.revision)) {
      goalsData = { revision: g.value.revision, goals: g.value.goals ?? null };
      try { localStorage.setItem(GOALS_CACHE, JSON.stringify(goalsData)); } catch {}
    }
    goalsLifts = mergeSolo(goalsLifts, goalsData?.goals);
    refreshGoalStrip();
    if (goalsDisplay() && goalsEveryMinutes() > 0 && goalsIdle() && goalsChanges(goalsSeen(), goalsSnapshot(goalsData.goals, goalsLifts, goalsToday())).length) showGoalsOnDisplay();
  }
  // Every few seconds: close a rotation show when its time is up, or start one when it is due.
  function goalsRotationTick() {
    const now = Date.now();
    if (!$("goals-board").hidden) { if (goalsRotateUntil && now >= goalsRotateUntil) closeGoals(false); return; }
    if (!goalsDisplay() || !goalsIdle()) return;
    if (boardSchedule(now, goalsShownAt, { everyMs: goalsEveryMinutes() * 60000, forMs: goalsForMs() }).start) showGoalsOnDisplay();
  }
  function payWeighIn(day) {
    const p = zoneParts(Date.now());
    return run(K.habit, 0, `${WEIGH_IN_HABIT}-${day}`, "Weigh-in logged: +1 coin.", localDate().days * 1440 + p.hour * 60 + p.minute, true);  // a repeat the same day answers Duplicate, quietly
  }
  const goalsActions = {
    get workout() { return GOALS_DEMO || viewOnly || visit ? null : () => void openLifts($("goals-top"), true); },
    habit: async (id) => {
      const day = goalDay(goalsToday()), logged = () => goalsData?.goals?.habits?.find((h) => h?.id === id)?.log?.includes(day) === true, had = logged();
      if (await editGoals((raw) => logHabit(raw, id, day)) && id === WEIGH_IN_HABIT && !PLAY_ONLY && !had && logged()) await payWeighIn(day);
    },
    weigh: async (id, kg) => {
      const day = goalDay(goalsToday()), logged = () => goalsData?.goals?.habits?.find((h) => h?.id === id)?.log?.includes(day) === true, had = logged();
      if (await editGoals((raw) => logWeight(raw, id, day, kg, goalsToday())) && id === WEIGH_IN_HABIT && !PLAY_ONLY && !had && logged()) await payWeighIn(day);
    },
    measure: (goalId, targetId, value) => void editGoals((raw) => logMeasurement(raw, goalId, targetId, goalDay(goalsToday()), value)),
    milestone: (id, month, i) => void editGoals((raw) => toggleMilestone(raw, id, month, i)),
    target: (goalId, targetId, values) => void editGoals((raw) => setTargetValues(raw, goalId, targetId, { ...values, day: goalDay(goalsToday()) })),
    addMilestone: (goalId, month, text) => void editGoals((raw) => addMilestone(raw, goalId, month, text)),
    close: () => closeGoals(),
  };
  function renderGoalsBoard() {
    if ($("goals-board").hidden) return;
    const display = goalsDisplay();
    const snap = renderBoard(document, $("goals-board"), {
      raw: goalsData?.goals ?? null, entries: goalsLifts, today: goalsToday(), editable: !display && !!goalsData?.goals, display, busy: goalsBusy,
      status: display ? "" : goalsNote, actions: goalsActions, prevSnapshot: goalsSeen(), petName: NAME, art: goalsArt,
      reducedMotion: typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches, pet: { clips: app.atlas.clips, image: app.image },
    });
    if (goalsData?.goals) goalsSaveSeen(snap);
    refreshGoalStrip();
  }
  async function editGoals(change) {
    if (!goalsData?.goals || goalsBusy || goalsDisplay()) return false;
    const before = goalsData, next0 = change(before.goals);
    if (JSON.stringify(next0) === JSON.stringify(before.goals)) return false;
    goalsData = { revision: before.revision, goals: next0 };
    if (GOALS_DEMO) { renderGoalsBoard(); refreshGoalStrip(); return false; }
    goalsBusy = true; goalsNote = "Saving..."; renderGoalsBoard(); refreshGoalStrip();
    try {
      let base = before.revision, next = goalsData.goals;
      for (let attempt = 0; ; attempt++) {
        try { const r = await sync.goals.put(base, next); goalsData = { revision: r.revision, goals: next }; break; }
        catch (error) {
          if (error?.http !== 409 || attempt || !error.current) throw error;
          base = error.current.revision; next = change(error.current.goals ?? { goals: [] });  // someone (often Claude) updated it meanwhile
        }
      }
      goalsNote = "";
      try { localStorage.setItem(GOALS_CACHE, JSON.stringify(goalsData)); } catch {}
    } catch { goalsData = before; goalsNote = "Could not save that change. Try again."; goalsBusy = false; renderGoalsBoard(); refreshGoalStrip(); return false; }
    goalsBusy = false; renderGoalsBoard(); refreshGoalStrip();
    return true;
  }
  async function openGoals(opener, rotateUntil = 0) {
    if (PLAY_ONLY || (!GOALS_DEMO && !sync?.state().name)) return;
    closeShop(false); closeMore(false); closeBook(); closeLifts();
    goalsOpener = opener ?? null; goalsRotateUntil = rotateUntil; addBoardStyles(document, goalsArt);
    $("goals-board").hidden = false;
    if (GOALS_DEMO) {
      goalsData = { revision: 0, goals: demoGoals(goalsToday()) }; goalsLifts = demoEntries(goalDay(goalsToday())); goalsNote = "Sample goals (?goals=demo).";
      renderGoalsBoard(); $("goals-board").focus();
      return;
    }
    goalsData = goalsCache(); goalsLifts = mergeSolo(liftCache()?.entries, goalsData?.goals); goalsNote = goalsData ? "Updating..." : "Loading...";
    renderGoalsBoard(); $("goals-board").focus();
    const mine = ++goalsLoad;
    const [g, l] = await Promise.allSettled([sync.goals.get(), goalsWantLifts() ? sync.truecoach.lifts() : Promise.resolve(null)]);
    if (mine !== goalsLoad || goalsBusy) return;
    if (l.status === "fulfilled" && Array.isArray(l.value?.entries)) {
      goalsLifts = l.value.entries;
      try { localStorage.setItem(LIFT_CACHE, JSON.stringify({ units: l.value.units === "kg" ? "kg" : "lb", entries: l.value.entries })); } catch {}
    }
    if (g.status === "fulfilled" && Number.isInteger(g.value?.revision)) {
      goalsData = { revision: g.value.revision, goals: g.value.goals ?? null }; goalsNote = "";
      try { localStorage.setItem(GOALS_CACHE, JSON.stringify(goalsData)); } catch {}
    } else goalsNote = goalsData ? "Offline. Showing your last saved goals." : "Could not load your goals. Try again.";
    goalsLifts = mergeSolo(goalsLifts, goalsData?.goals);
    renderGoalsBoard();
  }
  function closeGoals(refocus = true) {
    if ($("goals-board").hidden) return;
    goalsLoad++; goalsRotateUntil = 0;
    stopBoard($("goals-board")); $("goals-board").hidden = true; $("goals-board").replaceChildren();
    if (refocus && !goalsDisplay()) (goalsOpener ?? $("menu-toggle")).focus();
  }
  // Mini games never touch coins or the save themselves. The one exception is a friends-board award: first place taken from another home pays through the core's BoardReward command, once per award id.
  // A focus session or arrange mode keeps them closed.
  const games = createGames({
    board: () => sync?.board ?? null,
    applyAwards: async (list) => {
      if (PLAY_ONLY) return;
      for (const a of Array.isArray(list) ? list : []) {
        if (Number.isInteger(a?.n) && a.n > 0 && Number.isFinite(a.at) && a.at > 0)
          await run(K.board, 0, `board-${a.n}`, (coins) => `First place on a game board: +${coins} coins.`, Math.floor(a.at / 60000), true);  // a Duplicate is normal
      }
    },
    atlas: app.atlas, image: app.image, destinationArt: app.destinationArt, storage: globalThis.localStorage,
    placeLayouts: () => readPlaceLayouts(localStorage, development),
    blocked: () => active() ? "Games open after your focus session." : edit.on ? "Games open after you finish arranging." : null,
  });
  const openGames = (opener, drawerOpener) => {
    if (PLAY_ONLY) return;
    closeShop(false); closeMore(false); closeBook();
    games.openShelf(drawerOpener ?? opener);
  };
  // The invitation is spent when she comes home, by any route; the outing itself is never saved.
  const goPark = async () => {
    if (!info(24) || visitUnavailable()) return;
    refreshParkLayout();
    if (await run(K.goPark, 0, "", `Off to the park. Tap the grass to throw the ball, or a tree to have ${pr("her", NAME)} sniff it.`)) { parkTally.n = 0; syncRoomButtons(); goBase(); }
  };
  const comeHome = async (text) => { if (await run(K.leavePark, 0, "", text)) { if (!LASER) app.lastPet = 0; goBase(); } };  // the dog who was out is the one at the door
  const leavePark = () => visit ? leaveVisit() : comeHome(`Back home. ${NAME} is waiting by the door.`);
  function syncClock(now = performance.now()) {
    // Only monotonic host time advances focus. Animation catch-up stays capped.
    if (busy) return;
    const elapsed = Math.max(0, Math.floor(now - clock));
    clock += elapsed;
    if (!blocked && !pendingImport && active()) {
      mod._zz_elapse_focus(Math.min(elapsed, duration()));
      catchUpFocus();
    }
  }
  function refresh() {
    if (homesKey !== homeChoices().map((h) => h.key).join() || (!PLAY_ONLY && activitiesLinked !== !!sync?.truecoach.linkedHere())) renderHome();
    const locked = busy || blocked || !!pendingImport || viewOnly;
    const signedIn = !viewOnly && sync?.state().name;  // the sync name shows while the save details are collapsed
    $("save-state").textContent = (viewOnly ? "View only" : busy ? "Saving…" : blocked ? "Save needs attention" : "Saved on this device") + (signedIn ? ` · Signed in as ${signedIn}` : "");
    $("update-build").disabled = busy || !!pendingImport;
    $("focus").disabled = locked;
    $("focus").textContent = active() ? (counting() ? "Stop focus" : "Cancel focus") : info(2) === 4 ? "Restart focus" : "Start focus";
    put($("room-focus"), "hidden", PLAY_ONLY || !FOCUS_UI || active()); put($("room-focus"), "disabled", locked);
    put($("focus-card"), "hidden", PLAY_ONLY || (!FOCUS_UI && !active()));  // a session resumed from storage still shows its card, so it can be stopped
    put($("room-focus-label"), "textContent", `${info(2) === 4 ? "Restart" : "Start"} focus`);
    put($("focus-wheel"), "hidden", active()); put($("timer"), "hidden", !active());  // the wheel picks a length; while focus runs the countdown takes its place
    put($("coins"), "textContent", String(info(1)));
    put($("coins"), "ariaLabel", `${info(1)} coins`); put($("coins"), "title", `${info(1)} coins`);
    put($("coins-side"), "textContent", `${info(1)} coins`);
    $("shop").disabled = $("scene-shop").disabled = busy || out();
    for (const [el, unavailable] of homeControls) el.disabled = locked || unavailable();
    for (const [el, unavailable] of shopControls) el.disabled = locked || out() || unavailable();
    $("furnish").disabled = locked || out();
    arrangeBtn.disabled = (locked || out()) && !edit.on;
    $("arrange-drawer").disabled = locked || out();
    syncRoomButtons();
    $("park-home").hidden = !out();
    $("park-home").disabled = locked;
    $("outing-actions").hidden = !visit;
    if (!visit) $("antic-prompt").hidden = true;
    $("outing-primary").disabled = locked || !visit || visit.action?.kind === "traverse" || visit.action?.kind === "obstacle";
    $("outing-secondary").disabled = locked || !visit;
    $("outing-secondary").hidden = !visit || !OUTINGS[visit.id].secondary;
    $("trial-outings").hidden = PLAY_ONLY || !development || !app.destinationArt || out();
    $("trial-visit").disabled = locked || visitUnavailable();
    const turns = rotationChoices(edit.sel);
    $("arrange-rotate").disabled = locked || active() || out() || !edit.on || !!edit.drag || turns.length < 2 || (edit.sel != null && !mod._zz_item(app.tables.placements[edit.sel].item,1));
    $("arrange-rotate").textContent = turns.length === 2 ? "Rotate 180°" : "Rotate 90°";
    $("arrange-undo").disabled = locked || !edit.undo.length;
    $("arrange-reset").disabled = locked || active();  // the core refuses a reset that would move her rest spot mid-focus
    $("add-task").disabled = locked || info(5) >= 64;
    $("task-title").disabled = $("task-coins").disabled = locked;
    $("repeat-title").disabled = $("repeat-coins").disabled = $("repeat-add").disabled = locked || app.repeats.list.length >= MAX_REPEATS;
    $("focus-task").disabled = locked || active();
    $("import").disabled = viewOnly || busy || !!pendingImport || !db;
    $("import-workouts").disabled = locked || !db;
    $("export").disabled = viewOnly || !durable;
    $("fast-forward").disabled = locked || !active();
    document.querySelectorAll(".task button, .task input").forEach((el) => { el.disabled = locked || el.dataset.locked === "true"; });
    // Signing in or out shows or hides the Goals button (sync.js); the strip follows it, and a fresh sign-in loads the goals.
    put($("solo-open"), "hidden", $("goals-open").hidden || goalsDisplay() || viewOnly || !!visit || GOALS_DEMO);
    put($("goals-top"), "hidden", $("goals-open").hidden && !(GOALS_DEMO && !PLAY_ONLY));  // Goals sits beside Games in the header
    if (goalsGate !== $("goals-open").hidden) { goalsGate = $("goals-open").hidden; if (goalsGate && !GOALS_DEMO) goalsData = null; refreshGoalStrip(); if (!goalsGate) void loadGoalsQuietly(true); }
  }
  let renderedDay = 0;  // the local day the lists were last drawn for: sections and age tags change at midnight
  let openStrip = null;  // the task whose Edit/Dreaded/Remove strip is open; it survives a re-render
  function renderTasks() {
    renderHome();
    const list = tasks(), day = renderedDay = localDate().days;
    const carried = list.filter((t) => t.added < day), todays = list.filter((t) => t.added >= day);  // an unknown add day (0) is carried over
    $("task-list").replaceChildren(); $("carried-list").replaceChildren();
    $("carried-head").hidden = $("carried-list").hidden = !carried.length;
    $("carried-count").textContent = `${carried.filter((t) => !t.done).length} left`;
    $("task-count").textContent = `${todays.filter((t) => t.done).length} of ${todays.length} done`;
    $("empty-tasks").hidden = list.length > 0;
    const selected = $("focus-task").value;
    $("focus-task").replaceChildren(new Option("Just focus", "0"));
    const running = active();
    for (const t of [...carried, ...todays]) {
      const old = t.added < day;
      const picked = !t.done && !t.linked && String(t.id) === selected;
      const li = document.createElement("li"); li.className = `task${t.done ? " done" : ""}${picked || t.linked ? " selected" : ""}`;
      const complete = document.createElement("button"); complete.className = "complete";
      complete.setAttribute("aria-label", t.done ? `Completed: ${t.title}` : `Complete: ${t.title}`);
      complete.dataset.locked = String(t.done || !!t.linked);
      complete.addEventListener("click", () => run(K.complete, t.id, "", `Task complete · +${t.reward} coins`));
      const title = document.createElement("button"); title.className = "title"; title.textContent = t.title;
      title.dataset.locked = String(t.done || !!t.linked || running);  // choosing what to focus on is not possible mid-focus
      title.addEventListener("click", () => {
        if (t.done || t.linked || active()) return;
        $("focus-task").value = String(t.id); renderTasks();
      });
      const tag = document.createElement("span");
      if (picked || t.linked) { tag.className = "tag"; tag.textContent = "focus"; }
      else { tag.className = "reward"; tag.textContent = `+${t.reward}`; }
      const more = document.createElement("button"); more.className = "more"; more.textContent = "⋯";
      more.setAttribute("aria-label", `More: ${t.title}`); more.setAttribute("aria-expanded", String(openStrip === t.id));
      const strip = document.createElement("div"); strip.className = "strip"; strip.hidden = openStrip !== t.id;
      more.addEventListener("click", () => {
        strip.hidden = !strip.hidden; openStrip = strip.hidden ? null : t.id;
        more.setAttribute("aria-expanded", String(!strip.hidden));
      });
      const note = document.createElement("small");
      const pays = t.type !== 0 ? "activity" : t.dreaded ? "dreaded" : "";  // a linked activity or dreaded task adds its reward to the session's
      const status = t.linked
        ? (t.done ? (pays ? `Completed with focus · ${pays} reward included` : "Completed with focus")
          : pays ? `Linked to this focus · +${t.reward} coins ${pays} reward included` : "Linked to this focus · completes with the timer")
        : t.done ? "Completed" : `+${t.reward} coins on completion`;
      note.textContent = t.dreaded ? `${status} · dreaded` : status;
      const dread = document.createElement("button"); dread.className = "dreaded-toggle"; dread.textContent = "Dreaded";
      dread.setAttribute("aria-pressed", String(t.dreaded)); dread.setAttribute("aria-label", `Dreaded: ${t.title}`);
      dread.addEventListener("click", () => run(K.dreaded, t.id, "", t.dreaded ? "No longer dreaded." : "Marked as dreaded.", t.dreaded ? 0 : 1));
      const edit = document.createElement("button"); edit.textContent = "Edit"; edit.setAttribute("aria-label", `Edit: ${t.title}`);
      const remove = document.createElement("button"); remove.textContent = "Remove"; remove.setAttribute("aria-label", `Remove: ${t.title}`);
      remove.addEventListener("click", () => { if (openStrip === t.id) openStrip = null; run(K.remove, t.id, "", "Task removed."); });
      edit.addEventListener("click", () => {
        const input = document.createElement("input"); input.className = "edit-input"; input.value = t.title; input.setAttribute("aria-label", "Edit task title");
        const coins = document.createElement("input"); coins.className = "edit-coins"; coins.value = String(t.coins); coins.setAttribute("aria-label", "Coins");
        coins.type = "number"; coins.min = "1"; coins.max = String(app.tables.max_reward); coins.setAttribute("inputmode", "numeric");
        const plain = t.type === 0 && !t.done;  // an activity owns its reward
        const save = document.createElement("button"); save.textContent = "Save";
        const cancel = document.createElement("button"); cancel.textContent = "Cancel";
        const submit = async () => {
          const n = coinsOf(coins.value);
          if (plain && n === null) return coinsError();
          if (await run(K.edit, t.id, input.value, "Task updated.") && (!plain || n === t.coins || await run(K.reward, t.id, "", "Task updated.", n))) renderTasks();
        };
        save.addEventListener("click", submit);
        cancel.addEventListener("click", renderTasks);
        for (const el of [input, coins]) el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } if (e.key === "Escape") renderTasks(); });
        li.replaceChildren(input, ...(plain ? [coins] : []), save, cancel); input.focus(); input.select();
      });
      strip.append(note, edit, ...(t.done ? [] : [dread]), remove);
      const age = document.createElement("span");
      if (old && t.added) { const n = day - t.added; age.className = "tag age"; age.textContent = n === 1 ? "1 day" : `${n} days`; }
      li.append(complete, title, ...(age.className ? [age] : []), tag, more, strip); $(old ? "carried-list" : "task-list").append(li);
      if (!t.done && !t.linked) $("focus-task").add(new Option(t.title, String(t.id)));
    }
    if ([...$("focus-task").options].some((o) => o.value === selected)) $("focus-task").value = selected;
    renderRepeats();
    refresh();
  }
  // Pinned activities are one-tap chips. Under More, every activity has a card: its add button, the unlock it earns ("???" until revealed) and a pin toggle.
  // Adding an activity ticks its goal habit for today (once; never unticks). The goals load first if this home has not seen them yet.
  async function tickActivityHabit(templateId) {
    const habitId = ACTIVITY_HABITS[templateId];
    if (!habitId || PLAY_ONLY || visit || goalsDisplay() || (!GOALS_DEMO && !sync?.state().name)) return;
    try {
      if (!goalsData?.goals && !GOALS_DEMO) {
        const g = await sync.goals.get();
        if (!goalsData?.goals && Number.isInteger(g?.revision) && g.goals) goalsData = { revision: g.revision, goals: g.goals };
      }
      const day = goalDay(goalsToday()), habit = goalsData?.goals?.habits?.find((h) => h?.id === habitId);
      if (!habit || (Array.isArray(habit.log) && habit.log.includes(day))) return;
      await editGoals((raw) => logHabit(raw, habitId, day));
    } catch {}  // a failed load or save just leaves the habit unticked
  }
  const addActivity = async (t, index) => { if (await run(K.activity, index, "", `${t.title} added.`)) await tickActivityHabit(t.id); };
  function renderActivities(button) {
    activitiesLinked = !!sync?.truecoach.linkedHere();  // TrueCoach logs the gym, so its chip leaves the home row
    const pinned = mod._zz_stat(1, 0) >>> 0, max = app.tables.pinned_max, unlocks = app.tables.unlocks;
    $("activity-templates").replaceChildren(); $("activity-more-list").replaceChildren();
    app.tables.task_types.forEach((t, index) => {
      if (!index) return;
      const isPinned = !!(pinned & (1 << index));
      if (isPinned && !(t.id === "gym" && activitiesLinked)) {
        const chip = button(t.title, () => addActivity(t, index), () => info(5) >= 64);
        chip.className = "chip"; chip.dataset.chip = t.id; chip.setAttribute("aria-label", `${t.title} +${t.reward}`);
        const reward = document.createElement("span"); reward.className = "reward"; reward.textContent = `+${t.reward}`; chip.append(reward);
        $("activity-templates").append(chip);
      }
      const card = document.createElement("div"); card.className = "activity"; card.dataset.template = t.id;
      const add = button(`${t.title} · +${t.reward}`, () => addActivity(t, index), () => info(5) >= 64);
      const unlock = document.createElement("small"); unlock.className = "unlock";
      const u = unlocks.findIndex((e) => e.activity === index);
      if (u >= 0) {
        const destination = Object.keys(OUTINGS).find(id => OUTINGS[id].unlock === unlocks[u].id && app.destinationArt?.manifest.scenes[id]);
        unlock.textContent = mod._zz_unlock(u, 3) ? (destination ? OUTINGS[destination].title : unlocks[u].title) : "???";
        if (destination && mod._zz_unlock(u, 3)) {
          if (availableVisit(destination)) {
            const enter = button("Visit", () => goVisit(destination), visitUnavailable);
            enter.className = "outing-visit"; enter.setAttribute("aria-label", "Visit " + OUTINGS[destination].title); unlock.append(enter);
          } else {
            const tag = document.createElement("span"); tag.className = "soon"; tag.textContent = "visited"; unlock.append(tag);
          }
        } else if (mod._zz_unlock(u, 0) && mod._zz_unlock(u, 3)) {
          const tag = document.createElement("span"); tag.className = "soon"; tag.textContent = unlocks[u].scene ? "ready" : "coming soon";
          unlock.append(tag);
        }
      }
      const pin = button(isPinned ? "Unpin" : "Pin", () => pinActivity(index, !isPinned, max));
      pin.className = "pin"; pin.setAttribute("aria-label", `${isPinned ? "Unpin" : "Pin"}: ${t.title}`);
      if (t.id === "gym" && activitiesLinked) { const note = document.createElement("small"); note.className = "muted"; note.textContent = "TrueCoach logs these. Tap to add one by hand."; card.append(add, note, unlock, pin); }
      else card.append(add, unlock, pin);
      $("activity-more-list").append(card);
    });
  }
  function setMoreActivities(open) {
    $("activity-more").hidden = !open;
    $("activity-more-toggle").setAttribute("aria-expanded", String(open));
  }
  async function pinActivity(index, on, max) {
    const title = app.tables.task_types[index].title;
    $("pin-note").textContent = "";
    if (await run(K.pin, index, "", on ? `${title} pinned.` : `${title} unpinned.`, on ? 1 : 0, true)) return;
    $("pin-note").textContent = lastResult === 4 ? `You can pin up to ${max} activities. Unpin one first.` : "That change is no longer available.";
  }
  function renderHome() {
    homeControls = [];
    const button = (text, fn, unavailable = () => false) => {
      const b = document.createElement("button"); b.textContent = text; b.addEventListener("click", fn);
      homeControls.push([b, unavailable]); return b;
    };
    $("outing-list").replaceChildren();
    if (!PLAY_ONLY) {
      renderActivities(button);
      if (info(24)) $("outing-list").append(button("Go to the park", goPark, visitUnavailable));
      for (const [id, def] of Object.entries(OUTINGS)) if (availableVisit(id)) {
        $("outing-list").append(button(def.title, () => goVisit(id), visitUnavailable));
      }
    }
    $("outing-panel").hidden = out() || !$("outing-list").children.length;
    if (visit) {
      $("outing-primary").textContent = OUTINGS[visit.id].action;
      $("outing-secondary").textContent = OUTINGS[visit.id].secondary ?? "";
      $("outing-title").textContent = OUTINGS[visit.id].title + (visit.practice ? " · Trial" : "");
      $("outing-hint").textContent = OUTINGS[visit.id].hint;
    }
    $("room-view").replaceChildren();
    const wholeOption = new Option("Home", "all");
    $("room-select").replaceChildren(wholeOption);
    const whole = button("Home", () => out() ? leavePark() : goBase());  // while she is out this brings her home
    whole.dataset.room = "all";
    $("room-view").append(whole);
    $("shop-rooms").replaceChildren();
    const option = (text, value, unavailable) => { const o = new Option(text, value); homeControls.push([o, unavailable]); return o; };
    homeControls.push([wholeOption, () => false]);
    app.tables.rooms.forEach((room, index) => {
      if (PLAY_ONLY && !(info(10) & (1 << index))) return;  // a room nobody owns is not there to buy
      const shopTab = document.createElement("button");
      shopTab.textContent = room.title;
      shopTab.dataset.room = String(index);
      shopTab.addEventListener("click", () => openShop(index));
      $("shop-rooms").append(shopTab);
    });
    // Outing places follow Home: greyed out with a hint until earned, and the current one stays selectable while she is out.
    const places = document.createElement("optgroup");
    places.label = "Places";
    (PLAY_ONLY ? [] : placeChoices()).forEach((place, n) => {
      const ready = place.ready() || currentPlace() === place.key;
      const text = ready ? place.title : `${place.title} · ${place.hint}`;
      const unavailable = () => !(currentPlace() === place.key || (place.ready() && !hopUnavailable()));
      // Tabs keep the short title so the bar stays one row on desktop; the unlock hint shows on hover.
      const b = button(place.title.replace(/ (walk|course|visit|day)$/, ""), () => goPlace(place), unavailable);
      b.dataset.room = place.key; b.classList.add("place"); if (n === 0) b.classList.add("place-first");
      b.setAttribute("aria-label", ready ? `Go to the ${place.title}` : text);
      if (!ready) b.setAttribute("title", `Locked: ${place.hint}`);
      $("room-view").append(b);
      places.append(option(text, place.key, unavailable));
    });
    if (places.children.length) $("room-select").append(places);
    // Homes: look at the other home. These never wait for the game to be free, so a view-only visit can always go back.
    const homes = document.createElement("optgroup");
    homes.label = "Homes";
    homeChoices().forEach((home, n) => {
      const b = document.createElement("button"); b.textContent = home.tab; b.addEventListener("click", home.enter);
      b.dataset.room = home.key; b.classList.add("place"); if (n === 0 && !places.children.length) b.classList.add("place-first");
      b.setAttribute("aria-label", home.title);
      $("room-view").append(b);
      homes.append(new Option(home.title, home.key));
    });
    if (homes.children.length) $("room-select").append(homes);
    homesKey = homeChoices().map((h) => h.key).join();
    syncRoomButtons();
    renderShop();
  }
  // Shop and More share one backdrop and the drawer pattern: slid in on phones, a panel on desktop.
  const SHOP_OPENERS = ["shop", "scene-shop"], MORE_OPENERS = ["menu-toggle", "scene-more"];
  let drawerOpener = null;
  function setDrawer(panel, open, focus = true) {
    const [el, close, openers] = panel === "more" ? [$("more-panel"), "close-more", MORE_OPENERS] : [$("shop-panel"), "close-shop", SHOP_OPENERS];
    el.classList.toggle("open", open);
    el.setAttribute("role", open ? "dialog" : "region");
    el.setAttribute("aria-modal", String(open));
    $("shop-backdrop").hidden = !open;
    for (const id of openers) $(id).setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("drawer-open", open);
    if (focus) (open ? $(close) : drawerOpener ?? $(openers[0])).focus();
  }
  function closeShop(focus = true) {
    $("shop-panel").hidden = true;
    if ($("shop-panel").classList.contains("open")) setDrawer("shop", false, focus);
  }
  function closeMore(focus = true) {
    $("more-panel").hidden = true;
    if ($("more-panel").classList.contains("open")) setDrawer("more", false, focus);
  }
  function openShop(room = shopRoom, opener = $("shop")) {
    if (out()) return;
    closeMore(false);
    shopRoom = room;
    drawerOpener = opener;
    $("shop-panel").hidden = false;
    renderShop();
    refresh();
    if (phone.matches || immersive.matches) setDrawer("shop", true);
    else $("shop-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function openMore(opener = $("menu-toggle")) {
    closeShop(false);
    drawerOpener = opener;
    $("more-panel").hidden = false;
    setDrawer("more", true);
  }
  // Buys everything affordable, rooms first, repeating as purchases satisfy requirements.
  async function furnish() {
    if (PLAY_ONLY) return;
    const items = app.tables.items;
    const order = [...items.keys()].sort((a, b) => (items[b].unlock_room >= 0) - (items[a].unlock_room >= 0));
    for (let changed = true; changed;) {
      changed = false;
      for (const i of order) {
        if (!items[i].active || mod._zz_item(i, 0) || !mod._zz_item(i, 2) || info(1) < items[i].price) continue;
        if (!await run(K.buy, i, "", "")) return;
        changed = true;
      }
    }
    say("Furnished with everything the sample coins allow.");
  }
  // Storing a piece also stores whatever is mounted on it; say which, read before the command runs.
  function storedNote(index) {
    const items = app.tables.items, group = [index];
    for (let i = 0; i < group.length; i++)
      items.forEach((it, j) => { if (it.requires_item === group[i] && mod._zz_item(j, 1) && !group.includes(j)) group.push(j); });
    const names = group.slice(1).map((j) => items[j].title.toLowerCase());
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    return names.length ? `${items[index].title} stored, with the ${list}.` : `${items[index].title} stored safely.`;
  }
  // A room card previews the home with that room added.
  function itemArt(item, index) {
    const art = document.createElement("canvas"); art.width = 80; art.height = 64;
    art.setAttribute("aria-label", item.title); art.setAttribute("role", "img");
    const region = item.id === "treat_jar" && app.destinationArt ? app.destinationArt.treat : item.unlock_room >= 0 ? app.atlas.homes[1 | (1 << item.unlock_room)] : app.atlas.items[index];
    if (region.rect) {
      const [x,y,w,h] = region.rect, scale = Math.min(76/w,60/h);
      const ac = art.getContext("2d"); ac.imageSmoothingEnabled = false;
      ac.drawImage(region.image ?? app.image,x,y,w,h,(80-w*scale)/2,(64-h*scale)/2,w*scale,h*scale);
    }
    return art;
  }
  // Play-only homes own every piece already: the drawer lists them by room with Place and Store, and no prices.
  function renderFurniture() {
    shopControls = [];
    const button = (text, fn, unavailable = () => false) => {
      const b = document.createElement("button"); b.textContent = text; b.addEventListener("click", fn);
      shopControls.push([b, unavailable]); return b;
    };
    $("shop-heading").textContent = "Furniture";
    for (const tab of $("shop-rooms").children)
      tab.setAttribute("aria-pressed", String(Number(tab.dataset.room) === shopRoom));
    $("shop-grid").replaceChildren();
    app.tables.items.forEach((item, index) => {
      if (!item.active || item.unlock_room >= 0 || item.required_room !== shopRoom || !mod._zz_item(index, 0)) return;
      const placed = !!mod._zz_item(index, 1), available = !!mod._zz_item(index, 2), roomOpen = !!mod._zz_item(index, 3);
      const blocker = available ? "" : roomOpen ? `Place the ${app.tables.items[item.requires_item].title.toLowerCase()} first` : `Unlock the ${app.tables.rooms[item.required_room].title.toLowerCase()} first`;
      const card = document.createElement("article"); card.className = "shop-card"; card.dataset.item = item.id;
      const title = document.createElement("strong"); title.textContent = item.title;
      const note = document.createElement("small");
      note.textContent = placed ? `At home · ${app.tables.rooms[item.required_room].title}` : `Stored${blocker ? ` · ${blocker}` : ""}`;
      const description = document.createElement("p"); description.textContent = item.description;
      const actions = document.createElement("div"); actions.className = "shop-actions";
      actions.append(button(placed ? "Store" : "Place", () => run(placed ? K.store : K.place, index, "", placed ? storedNote(index) : `${item.title} placed at home.`), () => !placed && !available));
      const seq = app.tables.sequences.findIndex((q, n) => q.required_item === index && q.free && !!mod._zz_sequence(n));
      if (seq >= 0) actions.append(button("Enjoy", () => run(K.interact, seq, "", `Enjoying ${item.title.toLowerCase()}.`), active));
      card.append(itemArt(item, index), title, note, description, actions); $("shop-grid").append(card);
    });
  }
  function renderShop() {
    if (PLAY_ONLY) return renderFurniture();
    shopControls = [];
    const button = (text, fn, unavailable = () => false) => {
      const b = document.createElement("button"); b.textContent = text; b.addEventListener("click", fn);
      shopControls.push([b, unavailable]); return b;
    };
    $("shop-heading").textContent = `${app.tables.rooms[shopRoom].title} shop`;
    for (const tab of $("shop-rooms").children)
      tab.setAttribute("aria-pressed", String(Number(tab.dataset.room) === shopRoom));
    $("shop-grid").replaceChildren();
    app.tables.items.forEach((item, index) => {
      if (!item.active) return;
      if ((item.unlock_room >= 0 ? item.unlock_room : item.required_room) !== shopRoom) return;
      const owned = !!mod._zz_item(index, 0), placed = !!mod._zz_item(index, 1), available = !!mod._zz_item(index, 2), roomOpen = !!mod._zz_item(index, 3);
      const blocker = available ? "" : roomOpen ? `Place the ${app.tables.items[item.requires_item].title.toLowerCase()} first` : `Unlock the ${app.tables.rooms[item.required_room].title.toLowerCase()} first`;
      const card = document.createElement("article"); card.className = "shop-card"; card.dataset.item = item.id;
      const art = itemArt(item, index);
      const title = document.createElement("strong"); title.textContent = item.title;
      const note = document.createElement("small");
      const roomName = app.tables.rooms[item.required_room].title;
      note.textContent = owned ? (item.unlock_room >= 0 ? "Part of your home" : placed ? `At home · ${roomName}` : `Owned · stored${blocker ? ` · ${blocker}` : ""}`) : `${item.price} coins${blocker ? ` · ${blocker}` : ""}`;
      const description = document.createElement("p"); description.textContent = item.description;
      const actions = document.createElement("div"); actions.className = "shop-actions";
      if (!owned) actions.append(button(`Buy · ${item.price}`, () => run(K.buy,index,"",`${item.title} is home.`), () => !available || info(1)<item.price));
      else if (item.unlock_room < 0) {
        actions.append(button(placed ? "Store" : "Place", () => run(placed ? K.store : K.place,index,"", placed ? storedNote(index) : `${item.title} placed at home.`), () => !placed && !available));
        const seq = app.tables.sequences.findIndex((q) => q.required_item === index && q.free && !!mod._zz_sequence(app.tables.sequences.indexOf(q)));
        if (seq >= 0) actions.append(button("Enjoy", () => run(K.interact,seq,"",`Enjoying ${item.title.toLowerCase()}.`), active));
      }
      card.append(art,title,note,description,actions); $("shop-grid").append(card);
    });
  }
  function saveFailure(error, action) {
    errorBox.textContent = error.message || String(error);
    blocked = true;
    const conflict = error.name === "SaveConflict";
    retry = conflict ? () => location.reload() : action;
    $("recovery").textContent = conflict ? "Reload saved progress" : "Retry save";
    $("recovery").hidden = false;
    say(conflict ? "Another tab has newer progress. Reload to use it." : "Progress has not been saved. Retry to continue.");
  }
  async function commit(data, deadline = focusDeadline, facings = app.facings, nextVisits = visitProgress, repeats = app.repeats) {
    revision = await commitStorage(db, revision, data, durable, deadline, durableDeadline, facings, durableFacings, nextVisits, durableVisitProgress, repeats, durableRepeats);
    visitProgress = durableVisitProgress = {...nextVisits};
    durable = data;
    app.facings = durableFacings = {...facings};
    app.repeats = durableRepeats = { list: repeats.list.map((r) => ({ ...r, days: [...r.days] })), day: repeats.day };
    durableDeadline = focusDeadline = deadline;
    sync?.changed();
  }
  // Sync: coins and tasks of a save (null: the one on screen), read without changing the game.
  const summary = () => ({ coins: info(1), tasks: info(5), titles: Array.from({ length: info(5) }, (_, i) => titleOf(i)) });
  function summarize(save) {
    if (!save) return summary();
    const current = bytes(), result = restore(save.data, true);
    const found = result ? null : summary();
    restore(current);
    return found;
  }
  // Sync: take another device's save like a confirmed import, but keep its focus deadline so a running timer continues.
  async function applyRemote(save) {
    syncClock();
    const current = bytes(), interrupt = !validDeadline(save.deadline), result = restore(save.data, interrupt);
    restore(current);
    if (result) throw new Error(loadErrors[result]);
    busy = true; refresh();
    try {
      await commit(save.data, interrupt ? null : save.deadline, validFacings(save.facings), save.spent, save.repeats == null ? app.repeats : validRepeats(save.repeats));  // a save from an older device or a file has no repeats: keep ours
      restore(save.data, interrupt);
      focusDeadline = active() && validDeadline(save.deadline) ? save.deadline : null;
      catchUpFocus();
      errorBox.textContent = ""; renderTasks();
    } finally { busy = false; clock = performance.now(); refresh(); }
    void sweepDone();
  }
  // A staged state that cannot be read back blocks input, so no command can run twice.
  function reload(data) {
    if (!restore(data)) return true;
    blocked = true; $("recovery").hidden = true;
    errorBox.textContent = "This progress could not be reloaded. Reload the page; your last saved progress is kept.";
    return false;
  }
  // Finished tasks go the day after (local midnight): the core drops them, quietly, whenever the host sees one from an earlier day.
  let sweeping = false;
  async function sweepDone() {
    const day = localDate().days;
    if (sweeping || busy || blocked || pendingImport || viewOnly || !tasks().some((t) => t.done && t.doneDay < day)) return;
    sweeping = true;
    try { await run(K.clear, day, "", "", 0, true); } finally { sweeping = false; }
  }
  let lastResult = 0;  // the core's answer to the last command that it refused, 0 when none was
  const PLAY_COMMANDS = [K.interact, K.place, K.store, K.move, K.reset];
  async function run(kind, target = 0, title = "", success = "", at = 0, quiet = false) {
    lastResult = 0;
    if (busy || blocked || pendingImport || (viewOnly && (!canTouch() || kind !== K.interact))) return false;
    if (PLAY_ONLY && !PLAY_COMMANDS.includes(kind)) return false;  // no focus, task, coin, outing or workout command by any path
    if (visit && [K.goPark,K.interact,K.buy,K.place,K.store,K.move,K.reset].includes(kind)) return false;
    if ([K.start, K.cancel, K.interact, K.place, K.store, K.move, K.reset, K.goPark, K.leavePark].includes(kind)) stopPoseReview();
    const text = title.trim(), titleBytes = encoder.encode(text);
    if ([K.add, K.edit].includes(kind) && (!text || titleBytes.length > 160 || /[\x00-\x1f\x7f]/.test(text))) {
      errorBox.textContent = "Use a short task title on one line."; return false;
    }
    if (titleBytes.length > 160) { errorBox.textContent = "That title is too long."; return false; }  // the WASM title buffer holds 160 bytes
    syncClock(); play(19, localDate().days);
    const coinsBefore = info(1);
    // Completion wins if a cancel or another input arrives at the deadline.
    if (active() && info(3) >= duration() && kind !== K.finish) {
      if (!await run(K.finish, 0, "", focusDone)) return false;
      if (kind === K.cancel) return true;
    }
    const before = bytes();
    const leavingVisit = kind === K.start && !!visit, nextVisits = leavingVisit ? visitSpent() : visitProgress;
    mod.HEAPU8.fill(0, mod._zz_title(), mod._zz_title() + 161);
    mod.HEAPU8.set(titleBytes, mod._zz_title());
    const result = mod._zz_command(info(0) + 1, kind, target, at);
    if (result !== 0) {
      lastResult = result;
      if (!quiet) errorBox.textContent = ["", "Already saved.", "This action is no longer available.", "A few more coins for this purchase.", "This list is full. Remove a task to add another.", `That workout is older than the history ${NAME} keeps.`][result];
      return false;
    }
    if (kind === K.sniff) lastFind = { code: info(34), isNew: info(36) === 1 };  // read before the reloads below, which keep it but need not
    if (viewOnly) { errorBox.textContent = ""; say(typeof success === "function" ? success(0) : success); return true; }  // the routine plays here; the tab reloads from storage before it ever saves
    const next = bytes();
    const nextDeadline = active() ? (kind === K.start ? Date.now() + duration() - info(3) : focusDeadline) : null;
    // Freeze staged state while storage commits. No success is exposed early.
    if (!reload(next) || !reload(before)) return false;
    busy = true; refresh();
    try {
      await commit(next, nextDeadline, kind === K.reset ? {} : app.facings, nextVisits);
      if (!reload(next)) return false;
      if (leavingVisit) clearVisit();
      if (kind === K.buy && app.tables.items[target].unlock_room >= 0) { syncRoomButtons(); goBase(); }
      if (kind !== K.clear) { errorBox.textContent = ""; say(typeof success === "function" ? success(info(1) - coinsBefore) : success); }
      renderTasks(); return true;
    } catch (e) {
      if (!reload(before)) return false;
      saveFailure(e, async () => {
        blocked = false; $("recovery").hidden = true;
        await run(kind, target, title, success, at, quiet);
      });
      return false;
    } finally { busy = false; refresh(); }
  }
  $("task-help").textContent = `Focus earns ${FOCUS.coins} coin${FOCUS.coins === 1 ? "" : "s"} for every ${FOCUS.per} minutes; a small task earns ${app.tables.task_reward} unless you set its coins (up to ${app.tables.max_reward}), and a dreaded one earns at least ${app.tables.dreaded_reward}. Activities have their own rewards, with no daily limit. Link a task to focus: it completes with the timer, and a linked activity adds its reward to the session reward.`;
  const startFocus = (minutes = focusMinutes) => run(K.start, Number($("focus-task").value), "", `A little quiet time. ${app.tables.pets?.length > 1 && !LASER ? `${app.tables.pets.map((p) => p.name).join(" and ")} are` : `${NAME} is`} sleeping while you focus.`, minutes);
  // The wheel: native scroll with snapping does the moving. The pick is read once the scrolling settles (a debounced scroll, never per frame);
  // keys, a click on a tick and a restored choice move the wheel in the other direction. It is rebuilt in place whenever it comes back into view.
  const wheel = $("focus-wheel"), ticks = focusSteps.map((m) => { const t = document.createElement("div"); t.className = "tick"; t.textContent = `${m} min`; t.addEventListener("click", () => choose(m, true)); return t; });
  let lit = -1, settling = 0;
  const tickH = () => ticks[0].offsetHeight || 0;
  const placeWheel = (smooth) => {
    const h = tickH(), top = focusSteps.indexOf(focusMinutes) * h;
    if (!h || wheel.scrollTop === top) return;
    if (smooth && wheel.scrollTo && !matchMedia("(prefers-reduced-motion: reduce)").matches) wheel.scrollTo({ top, behavior: "smooth" }); else wheel.scrollTop = top;
  };
  function showChoice() {
    const i = focusSteps.indexOf(focusMinutes), coins = Math.floor(focusMinutes / FOCUS.per) * FOCUS.coins;
    if (lit !== i) { ticks[lit]?.classList.remove("on"); ticks[i].classList.add("on"); lit = i; }
    wheel.setAttribute("aria-valuenow", String(focusMinutes)); wheel.setAttribute("aria-valuetext", `${focusMinutes} minutes`);
    put($("focus-coins"), "textContent", `${coins} ${coins === 1 ? "coin" : "coins"}`);
  }
  function choose(m, move) {
    if (!focusSteps.includes(m) || active()) return;  // a running session keeps its length
    if (m !== focusMinutes) { focusMinutes = m; try { localStorage.setItem(FOCUS_KEY, String(m)); } catch {} }
    showChoice(); if (move) placeWheel(true);
  }
  if (!PLAY_ONLY) {
    wheel.replaceChildren(...ticks);
    wheel.setAttribute("aria-valuemin", String(FOCUS.min)); wheel.setAttribute("aria-valuemax", String(FOCUS.max));
    showChoice(); placeWheel(false);
    wheel.addEventListener("scroll", () => {
      clearTimeout(settling);
      settling = setTimeout(() => { const h = tickH(); if (h) choose(focusSteps[Math.min(focusSteps.length - 1, Math.max(0, Math.round(wheel.scrollTop / h)))], false); }, 120);
    });
    wheel.addEventListener("keydown", (e) => {
      const i = focusSteps.indexOf(focusMinutes), to = { ArrowUp: i - 1, ArrowDown: i + 1, PageUp: i - 6, PageDown: i + 6, Home: 0, End: focusSteps.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault(); choose(focusSteps[Math.min(focusSteps.length - 1, Math.max(0, to))], true);
    });
    if (typeof ResizeObserver === "function") new ResizeObserver(() => placeWheel(false)).observe(wheel);  // a wheel that was hidden restarts at the top
  }
  const stopFocus = () => run(K.finish, 0, "", focusDone);
  $("focus").addEventListener("click", () => active() ? (counting() ? stopFocus() : run(K.cancel, 0, "", "Focus cancelled · no coins awarded.")) : startFocus());
  // Over the room on its side: starts an open count-up session, with the task picked in the sheet. While it runs the pill below stops it and pays what was earned.
  $("room-focus").addEventListener("click", () => { if (!active() && !$("focus").disabled) startFocus(FOCUS.open); });
  $("focus-pill").addEventListener("click", () => { if (counting()) stopFocus(); });  // a fixed session ignores taps here; cancelling stays in the sheet
  // Up to two big buttons over the walk while an antic asks for a tap; they hide by themselves after about 8 seconds.
  let promptKey = "";
  const syncAnticPrompt = () => {
    const prompt = visit && anticPrompt(visit), key = prompt ? prompt.labels.join("|") : "";
    $("antic-prompt").hidden = !prompt;
    if (key === promptKey) return;
    promptKey = key;
    ["antic-0", "antic-1"].forEach((id, i) => { $(id).hidden = !prompt?.labels[i]; $(id).textContent = prompt?.labels[i] ?? ""; });
  };
  ["antic-0", "antic-1"].forEach((id, i) => $(id).addEventListener("click", () => { if (visit && canPlay()) anticChoose(visit, i); }));
  $("outing-primary").addEventListener("click", () => { if (visit && canPlay()) outingControl(visit, 1); });
  $("outing-secondary").addEventListener("click", () => { if (visit && canPlay()) outingControl(visit, 2); });
  $("trial-visit").addEventListener("click", () => goVisit($("trial-destination").value, true));
  // Immersive layout: the focus, tasks and activities live in a sheet over the room, opened from the hamburger. The sheet is <main> restyled
  // by CSS (html.sheet-open), so every control keeps its node and handler. While it covers the room the frame loop does not paint.
  let sheetOpen = false, sheetPushed = false;
  function setSheet(open) {
    if (sheetOpen === open) return;
    sheetOpen = open;
    document.documentElement?.classList.toggle("sheet-open", open);
    $("sheet-open").setAttribute("aria-expanded", String(open));
    if (open) {
      closeShop(false);
      $("app").scrollTop = 0;
      $("sheet-close").focus();
      if (!sheetPushed && history.pushState) { try { history.pushState({ sheet: 1 }, ""); sheetPushed = true; } catch {} }  // Android back closes it
    } else {
      lastOps = null; lastKey = "";  // the room paints in full once when it shows again
      rouse();
      if (sheetPushed) { sheetPushed = false; try { history.back(); } catch {} }
    }
  }
  $("sheet-open").addEventListener("click", () => { if (immersive.matches) setSheet(true); });
  // Full screen: the only way to hide a tablet browser's address bar and tabs, since the full-screen room does not scroll. Hidden where unsupported (iPhone Safari).
  const root = document.documentElement, fullNow = () => !!(document.fullscreenElement ?? document.webkitFullscreenElement);
  const syncFull = () => { const on = fullNow(); $("full-screen").setAttribute("aria-pressed", String(on)); $("full-screen").setAttribute("aria-label", on ? "Leave full screen" : "Full screen"); };
  $("full-screen").hidden = !(document.fullscreenEnabled || document.webkitFullscreenEnabled) || !(root?.requestFullscreen || root?.webkitRequestFullscreen);
  $("full-screen").addEventListener("click", () => {
    try {
      const p = fullNow() ? (document.exitFullscreen ?? document.webkitExitFullscreen).call(document)
        : (root.requestFullscreen ?? root.webkitRequestFullscreen).call(root, { navigationUI: "hide" });
      p?.catch?.(() => {});
    } catch {}
  });
  for (const type of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(type, () => { syncFull(); refit(); });
  $("sheet-close").addEventListener("click", () => { setSheet(false); $("sheet-open").focus(); });
  addEventListener("popstate", () => { if (sheetOpen) { sheetPushed = false; setSheet(false); } });
  // Everything that opens a screen of its own closes the sheet first.
  for (const id of ["shop", "games-open", "more-games", "book-open", "solo-open", "lifts-open", "truecoach-lifts", "goals-open", "goals-top", "arrange", "arrange-drawer"]) $(id).addEventListener("click", () => setSheet(false));
  $("room-view").addEventListener("click", () => setSheet(false), true);
  $("shop").addEventListener("click", () => openShop());
  $("scene-shop").addEventListener("click", () => openShop(shopRoom, $("scene-shop")));
  $("menu-toggle").addEventListener("click", () => openMore());
  $("scene-more").addEventListener("click", () => openMore($("scene-more")));
  $("close-shop").addEventListener("click", () => closeShop());
  $("close-more").addEventListener("click", () => closeMore());
  $("shop-backdrop").addEventListener("click", () => { closeShop(); closeMore(); });
  $("book-backdrop").addEventListener("click", closeBook);
  $("close-book").addEventListener("click", closeBook);
  $("book-open").addEventListener("click", () => openBook($("menu-toggle")));
  $("solo-open").addEventListener("click", () => void openLifts($("menu-toggle"), true));
  $("lifts-open").addEventListener("click", () => void openLifts($("menu-toggle")));
  $("truecoach-lifts").addEventListener("click", () => void openLifts($("menu-toggle")));
  $("lifts-backdrop").addEventListener("click", closeLifts);
  $("close-lifts").addEventListener("click", closeLifts);
  $("goals-open").addEventListener("click", () => void openGoals($("menu-toggle")));
  $("goals-open-strip").addEventListener("click", () => void openGoals($("goals-open-strip")));
  $("goals-top").addEventListener("click", () => void openGoals($("goals-top")));
  $("goals-board").addEventListener("click", () => { if (goalsDisplay()) closeGoals(false); });  // a display returns to the room on any tap
  $("goals-every").value = String(goalsEveryMinutes());
  $("goals-every").addEventListener("change", () => { try { localStorage.setItem(GOALS_EVERY, $("goals-every").value); } catch {} });
  for (const u of ["lb", "kg"]) $(`lifts-unit-${u}`).addEventListener("click", () => { try { localStorage.setItem(LIFT_UNIT, u); } catch {} renderLiftsPanel(); });
  for (const [r] of RANGES) $(`lifts-range-${r}`).addEventListener("click", () => { try { localStorage.setItem(LIFT_RANGE, r); } catch {} renderLiftsPanel(); });
  for (const id of ["games-open", "scene-games", "outing-games"]) $(id).addEventListener("click", () => openGames($(id)));
  $("more-games").addEventListener("click", () => openGames($("menu-toggle")));
  $("outing-book").addEventListener("click", () => openBook($("outing-book")));
  $("activity-more-toggle").addEventListener("click", () => setMoreActivities($("activity-more").hidden));
  $("focus-task").addEventListener("change", () => renderTasks());
  $("room-select").addEventListener("change", () => {
    const pick = $("room-select").value, home = homeChoices().find((h) => h.key === pick);
    if (home) home.enter();
    else if (pick === "all") out() ? leavePark() : goBase();
    else { const place = placeChoices().find((p) => p.key === pick); if (place && currentPlace() !== pick) goPlace(place); }
    syncRoomButtons();  // a locked place does nothing; the picker returns to the current view
  });
  $("furnish").addEventListener("click", furnish);
  $("edit-pins").addEventListener("click", () => {  // pin buttons stay hidden until the owner edits pins
    const on = $("edit-pins").getAttribute("aria-pressed") !== "true";
    $("edit-pins").setAttribute("aria-pressed", String(on)); $("edit-pins").textContent = on ? "Done" : "Edit pins";
    $("app").classList.toggle("editing-pins", on); if (on) setMoreActivities(true);
  });
  $("task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const n = coinsOf($("task-coins").value);
    if (n === null) return void coinsError();
    if (await run(K.add, n === app.tables.task_reward ? 0 : n, $("task-title").value, "Task added.")) { $("task-title").value = ""; $("task-coins").value = String(app.tables.task_reward); }
  });
  $("recovery").addEventListener("click", async () => { if (!busy && retry) await retry(); });
  function download(data, name) {
    const url = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
    const a = document.createElement("a"); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  $("export").addEventListener("click", () => download(packVisitBackup(durable, visitProgress), PLAY_ONLY ? `${HOME_ID}-home-save.zucchini` : "zucchini-home-save.zucchini"));
  $("import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async (e) => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file || busy || pendingImport) return;
    if (file.size > 17500) { errorBox.textContent = "Save file is too large."; return; }
    syncClock();
    let backup;
    try { backup = unpackVisitBackup(new Uint8Array(await file.arrayBuffer())); }
    catch { errorBox.textContent = "This browser backup is corrupt or incomplete."; return; }
    const {data, spent} = backup;
    // Recheck after reading: a timer completion may have started saving.
    if (busy) { errorBox.textContent = "Please choose the save again after saving finishes."; return; }
    syncClock();
    const current = bytes();
    const result = restore(data, true);
    if (result) { errorBox.textContent = loadErrors[result]; return; }
    pendingImport = bytes();
    pendingVisitProgress = spent;
    $("import-preview").textContent = PLAY_ONLY ? `Restore this saved home? This replaces ${NAME}'s current home. A previous copy is retained.`
      : `Restore ${info(1)} coins, ${info(5)} tasks, and ${info(4) ? "the navy couch" : "no purchased couch"}? This replaces current progress. A previous copy is retained.`;
    restore(current);
    $("confirm-import").hidden = $("cancel-import").hidden = false;
    refresh();
  });
  $("cancel-import").addEventListener("click", () => {
    pendingImport = null; pendingVisitProgress = {}; $("confirm-import").hidden = $("cancel-import").hidden = true;
    $("import-preview").textContent = "Current progress kept."; refresh();
  });
  $("confirm-import").addEventListener("click", async () => {
    if (!pendingImport || busy) return;
    const data = pendingImport;
    busy = true; refresh();
    try {
      await commit(data, null, {}, pendingVisitProgress); restore(data);
      if (visit) clearVisit();
      pendingVisitProgress = {}; pendingImport = null; blocked = false; retry = null; $("recovery").hidden = true;
      $("confirm-import").hidden = $("cancel-import").hidden = true;
      $("import-preview").textContent = "Progress restored.";
      errorBox.textContent = ""; say("Welcome home. Your progress is restored."); renderTasks();
    } catch (e) { errorBox.textContent = e.message; }
    finally { busy = false; clock = performance.now(); refresh(); }
    void sweepDone();
  });
  // TrueCoach workouts the Worker queued for this home (sync/README.md): each is logged once as a Gym workout through the same exactly-once import as a workout file.
  // Rule (Quinn, 2026-12-01): a Gym already logged for that Pacific day means the TrueCoach one pays nothing and is dropped. The core has no read-only "already counted" check,
  // so the day check is on done Gym tasks; that also matches a workout this home already logged, and dropping that one is harmless (the ledger still holds its id).
  // Checked at most every 5 minutes after a pull, and right away after Connect or Check now.
  let tcLast = 0, tcRunning = false;
  async function importTruecoach(force = false) {
    const tcApi = sync?.truecoach;
    if (!tcApi || PLAY_ONLY || tcRunning || !sync.state().name || !sync.state().on || sync.state().display) return;
    if (!force && (!tcApi.linkedHere() || Date.now() - tcLast < 300000)) return;  // a device that never linked or saw the link asks nothing
    if (busy || blocked || pendingImport || viewOnly) return;
    tcRunning = true;
    try {
      if ((await tcApi.status()).linked !== "this") { tcLast = Date.now(); return; }
      const list = await tcApi.workouts();
      tcLast = Date.now();
      const gym = app.tables.task_types.findIndex((t) => t.id === "gym");
      if (gym < 0) return;
      const release = (id) => tcApi.drop(id).catch(() => {});  // best effort: a failed drop is retried at the next check
      const coinsBefore = info(1);
      let logged = 0;
      for (const w of list) {  // oldest first
        const at = w.type === "gym" ? localMinutes(String(w.local_end ?? "")) : 0;
        if (!at) continue;
        if (busy || blocked || pendingImport || viewOnly) break;
        if (tasks().some((t) => t.done && t.type === gym && t.doneDay === Math.floor(at / 1440))) { await release(w.id); continue; }
        if (await run(K.workout, gym, w.id, "", at, true)) { logged++; await release(w.id); }
        else if (lastResult === 1 || lastResult === 5) await release(w.id);  // already counted, or older than the history she keeps
        else break;  // no room in the task list, or a save problem: try again later
      }
      if (logged) say(`TrueCoach: ${logged === 1 ? "gym workout" : `${logged} gym workouts`} logged, +${info(1) - coinsBefore} coins.`);
    } catch {} finally { tcRunning = false; }
  }
  // Context Window lessons the Worker queued for this home (sync/README.md): one award a day, paid once through the core's ledger, then released.
  // Checked at most every 5 minutes after a pull; any name home may have awards, so there is no link to look for.
  let lessonsLast = 0, lessonsRunning = false;
  async function importLessons() {
    const api = sync?.lessons;
    if (!api || PLAY_ONLY || lessonsRunning || !sync.state().name || !sync.state().on || sync.state().display || Date.now() - lessonsLast < 300000) return;
    if (busy || blocked || pendingImport || viewOnly) return;
    lessonsRunning = true;
    try {
      const list = await api.awards();
      lessonsLast = Date.now();
      const release = (id) => api.release(id).catch(() => {});  // best effort: a failed release is retried at the next check
      let lessons = 0;
      const coinsBefore = info(1);
      for (const a of list) {  // oldest first
        const at = localMinutes(String(a.local_end ?? ""));
        if (!at || !Number.isInteger(a.count)) continue;
        if (busy || blocked || pendingImport || viewOnly) break;
        if (await run(K.lessons, a.count, a.id, "", at, true)) { lessons += a.count; await release(a.id); }
        else if (lastResult === 1 || lastResult === 5) await release(a.id);  // already counted, or older than the history she keeps
        else break;  // no room in the task list, or a save problem: try again later
      }
      if (lessons) say(`AI learning: ${lessons === 1 ? "1 lesson" : `${lessons} lessons`}, +${info(1) - coinsBefore} coins.`);
    } catch {} finally { lessonsRunning = false; }
  }
  $("import-workouts").addEventListener("click", () => $("workouts-file").click());
  $("workouts-file").addEventListener("change", async (e) => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file || busy || blocked || pendingImport || viewOnly || PLAY_ONLY) return;
    const fail = (text) => { $("workout-summary").textContent = text; $("workout-detail").textContent = ""; };
    if (file.size > WORKOUT_FILE.bytes) return fail("Workout files must be at most 256 KiB.");
    const { entries, skipped, lines } = parseWorkouts(decoder.decode(await file.arrayBuffer()));
    if (lines > WORKOUT_FILE.lines) return fail(`A workout file can have at most ${WORKOUT_FILE.lines} lines. Split it and import the parts.`);
    const types = app.tables.task_types, counts = {}, held = { counted: 0, old: 0, full: 0 };
    let stopped = false;
    for (const entry of entries) {
      if (await run(K.workout, types.findIndex((t) => t.id === entry.template), entry.id, "", entry.at, true)) counts[entry.template] = (counts[entry.template] ?? 0) + 1;
      else if (lastResult === 1) held.counted++;
      else if (lastResult === 5) held.old++;
      else if (lastResult === 4) held.full++;
      else { stopped = true; break; }
    }
    errorBox.textContent = stopped ? errorBox.textContent : "";
    const done = Object.values(counts).reduce((a, b) => a + b, 0);
    const kinds = Object.entries(counts).map(([id, n]) => `${n} ${WORKOUT_NAME[id][n === 1 ? 0 : 1]}`).join(", ");
    const skippedAll = skipped.length + held.old;
    $("workout-summary").textContent = `Imported ${done} workout${done === 1 ? "" : "s"}${kinds ? `: ${kinds}` : ""}. ${held.counted} already counted, ${skippedAll} skipped.${held.full ? ` ${held.full} not imported: no room in the task list.` : ""}`
      + (stopped ? " Stopped early because progress could not be saved; choose the file again to finish. Nothing is counted twice." : "");
    const why = skipped.slice(0, 5).map((q) => `line ${q.line}: ${q.reason}`);
    if (skipped.length > 5) why.push(`and ${skipped.length - 5} more`);
    if (held.old) why.push(`${held.old} older than the history ${NAME} keeps`);
    if (held.full) why.push(`${held.full} with no room in the task list`);
    $("workout-detail").textContent = why.length ? `Skipped: ${why.join("; ")}.` : "";
    say($("workout-summary").textContent);
  });
  $("park-home").addEventListener("click", leavePark);
  $("fast-forward").addEventListener("click", () => {
    if (!development || busy || blocked || !active()) return;
    mod._zz_dev_advance();
  });
  $("dev").hidden = PLAY_ONLY || !development;
  $("arrange-bar").hidden = true;
  setMoreActivities(false);
  $("hud").hidden = !debug;
  let scale = fitCanvas(app.tables);
  let fitMask = -1;
  const refit = () => { fitMask = info(10); scale = fitCanvas(app.tables, !out(), immersive.matches ? roomsSize() : null); };
  const watchDpr = () => matchMedia(`(resolution: ${globalThis.devicePixelRatio || 1}dppx)`).addEventListener?.("change", () => { refit(); watchDpr(); }, { once: true });
  watchDpr();
  if (typeof ResizeObserver !== "undefined") {
    // Only a width change refits, and on the next frame, so resizing the canvas inside the callback cannot loop the observer.
    let observedWidth = -1;
    new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width !== observedWidth) { observedWidth = width; requestAnimationFrame(refit); }
    }).observe($("app"));
  }  // the page, not the room column, which the room itself sizes on a touch device on its side
  // Turning the device flips the layout live: one refit, and the room paints in full at its new size.
  immersive.addEventListener?.("change", () => {
    document.documentElement?.classList.toggle("immersive", immersive.matches);
    if (!immersive.matches) setSheet(false);
    refit(); lastOps = null; lastKey = "";
  });
  addEventListener("resize", () => {
    refit(); setTimeout(refit, 300);  // iOS can report the old size during a rotation; measure again once it settles
    if (!$("shop-panel").hidden) setDrawer("shop", phone.matches || immersive.matches, false);
  });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sheetOpen) { setSheet(false); $("sheet-open").focus(); return; }
    if (e.key === "Escape" && app.poseReview) { stopPoseReview(); return; }
    if (e.key === "Escape" && edit.on) { setEdit(false); return; }
    if (e.key === "Escape" && !$("lifts-panel").hidden) { closeLifts(); return; }
    if (!$("goals-board").hidden && (e.key === "Escape" || goalsDisplay())) { closeGoals(!goalsDisplay()); return; }
    if (e.key === "Escape" && !$("book-panel").hidden) { closeBook(); return; }
    if (e.key === "Escape" && $("more-panel").classList.contains("open")) { closeMore(); return; }
    if (e.key === "Escape" && $("shop-panel").classList.contains("open")) { closeShop(); return; }
    if (e.target.matches("input, select, textarea")) return;
    if (e.key === "d") { debug = !debug; $("hud").hidden = !debug; }
  });
  // The viewer's zoom (up to 3x) and pan sit on top of the camera, in canvas pixels. Nothing persists.
  const view = { z: 1, x: 0, y: 0 }, pointers = new Map();
  let viewAnim = null, lastCam = null, pinch = null, multi = false, lastTap = null, downType = "mouse";
  let fitted = true;  // the view follows base() until the viewer zooms or pans
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  // The view that fits these rooms (walls included) to the canvas.
  function roomsBox(indices) {
    const { origin: [ox, oy], tile_w, tile_h } = app.tables.floor;
    const cam = app.atlas.homes[info(10)].camera;
    let loX = Infinity, hiX = -Infinity, loY = Infinity, hiY = -Infinity;
    for (const index of indices) {
      const [x, y, rw, rh] = app.tables.rooms[index].bounds, wall = index === 3 ? 18 : 80;
      for (const [tx, ty] of [[x,y],[x+rw,y],[x,y+rh],[x+rw,y+rh]]) {
        const px = ox * renderScale + cam.offset[0] + (tx-ty) * tile_w / 2 * cam.scale, py = oy * renderScale + cam.offset[1] + (tx+ty) * tile_h / 2 * cam.scale;
        loX = Math.min(loX, px); hiX = Math.max(hiX, px); loY = Math.min(loY, py - wall * cam.scale); hiY = Math.max(hiY, py);
      }
    }
    return { loX, hiX, loY, hiY };
  }
  const ownedRooms = () => { const mask = info(10); return app.tables.rooms.map((_, r) => r).filter((r) => mask & (1 << r)); };
  // The size the owned rooms take at the camera's own zoom, margin included, or null when the home is not shown (the park, outings).
  const roomsSize = () => {
    if (out() || !app.atlas?.homes) return null;
    const { loX, hiX, loY, hiY } = roomsBox(ownedRooms());
    return { w: hiX - loX + 40, h: hiY - loY + 40 };
  };
  function fitRooms(indices) {
    const { loX, hiX, loY, hiY } = roomsBox(indices);
    const vw = visible.x1 - visible.x0, vh = visible.y1 - visible.y0;
    const z = clamp(Math.min(vw / (hiX-loX+40), vh / (hiY-loY+40)), 1, 3);
    return { z, x: (visible.x0+visible.x1)/2 - (loX+hiX)/2*z, y: (visible.y0+visible.y1)/2 - (loY+hiY)/2*z };
  }
  // On a phone or tablet on its side the owned rooms fill the screen; elsewhere the camera's own framing.
  function base() {
    if (!immersive.matches || !fitCover || out() || !app.atlas?.homes) return { z: 1, x: 0, y: 0 };
    return fitRooms(ownedRooms());
  }
  const atBase = (b = base()) => Math.abs(view.z - b.z) < 1e-3 && Math.abs(view.x - b.x) < 0.5 && Math.abs(view.y - b.y) < 0.5;
  function syncRoomButtons() {
    const current = currentPlace() ?? "all";
    for (const button of $("room-view").children) button.setAttribute("aria-pressed", String(button.dataset.room === current));
    $("room-select").value = current;
  }
    const syncView = () => {
    const b = base();
    view.z = clamp(view.z, viewAnim ? 1 : b.z, 3);
    view.x = clamp(view.x, visible.x1 - app.tables.canvas.w * view.z, visible.x0);  // the picture always covers what shows
    view.y = clamp(view.y, visible.y1 - app.tables.canvas.h * view.z, visible.y0);
    $("reset-view").hidden = atBase(b);
    canvas.classList.toggle("zoomed", view.z > b.z + 1e-3);
  };
  const canvasPoint = (clientX, clientY) => {
    const r = canvas.getBoundingClientRect();
    return [(clientX - r.left) * app.tables.canvas.w / r.width, (clientY - r.top) * app.tables.canvas.h / r.height];
  };
  // Client point -> world-screen point (the space sprites and backgrounds are placed in), and back.
  const toWorld = (clientX, clientY) => {
    if (!lastCam) return null;
    const [cx, cy] = canvasPoint(clientX, clientY), [ox, oy] = app.tables.floor.origin;
    return [ox + ((cx - view.x) / view.z - ox * renderScale - lastCam.offset[0]) / lastCam.scale,
      oy + ((cy - view.y) / view.z - oy * renderScale - lastCam.offset[1]) / lastCam.scale];
  };
  const toClient = (wx, wy) => {
    const r = canvas.getBoundingClientRect(), [ox, oy] = app.tables.floor.origin;
    const cx = (ox * renderScale + lastCam.offset[0] + lastCam.scale * (wx - ox)) * view.z + view.x;
    const cy = (oy * renderScale + lastCam.offset[1] + lastCam.scale * (wy - oy)) * view.z + view.y;
    return [r.left + cx * r.width / app.tables.canvas.w, r.top + cy * r.height / app.tables.canvas.h];
  };
  // Dev check: the pixels that differ between the patched canvas and a full drawing of the last recorded frame (0 means the patches are exact; -1 when the last paint was not recorded).
  const paintCheck = (where = false, fresh = false) => {  // fresh: repaint the screen in full first, to tell canvas differences from stale patches
    if (!lastOps) return -1;
    const w = canvas.width, h = canvas.height, off = document.createElement("canvas");
    if (fresh) replay(real, lastOps, [[0, 0, w, h]]);
    off.width = w; off.height = h;
    const full = off.getContext("2d");
    replay(full, lastOps, [[0, 0, w, h]]);
    const a = full.getImageData(0, 0, w, h).data, b = real.getImageData(0, 0, w, h).data;
    let n = 0, delta = 0; const box = [w, h, 0, 0];
    for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) { n++; delta = Math.max(delta, Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])); const x = (i / 4) % w, y = Math.floor(i / 4 / w); box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
    return where ? { n, box, delta } : n;
  };
  globalThis.zucchiniView = { paintCheck, motion: () => lastMotion, paintOps: (box) => (lastOps ?? []).filter((o) => o.box && o.box[0] < box[2] && o.box[2] > box[0] && o.box[1] < box[3] && o.box[3] > box[1]).map((o) => ({ k: o.k, box: o.box, sig: o.sig.slice(0, 160) })), pair: (spec) => startPair(spec), cats: () => Array.from({ length: mod._zz_info(37) || 1 }, (_, i) => ({ activity: mod._zz_pet(i, 0), sequence: mod._zz_pet(i, 1), clip: app.tables.clips[mod._zz_pet(i, 3)]?.name, facing: mod._zz_pet(i, 4), x: mod._zz_pet(i, 11) / 256, y: mod._zz_pet(i, 12) / 256, surface: mod._zz_pet(i, 10) })), pairState: () => ({ kind: PAIR_KINDS[mod._zz_pair(0) - 1] ?? null, lead: mod._zz_pair(1), phase: mod._zz_pair(2), act: mod._zz_pair(3) }), home: () => ({ id: HOME_ID, pet: { ...app.pet } }), laser: () => app.laserDot && { ...app.laserDot }, startAntic: (id) => !!visit?.antics && startAntic(visit, id, performance.now()), state: () => ({ ...view }), toWorld, toClient, regions: () => app.regions, hop: () => app.hopLift, outing: () => visit && ({ id:visit.id, pos:[...visit.pos], index:visit.index, count:visit.order.length, status:outingStatus(visit), action:visit.action?.kind, seen:visit.seen.size, clip:visit.clip, frame:visit.frame, lift:visit.lift, obstacle:visit.action?.p?.object, practice:visit.practice, antic:anticState(visit), antics:visit.antics&&{ eligible:eligibleAntics(visit), last:visit.antics.last, nextAt:visit.antics.nextAt, history:visit.antics.history.map(h=>({...h})), friends:[...visit.antics.friends] } }), dream: () => app.dreamShown && { ...app.dreamShown }, edit: () => ({ on: edit.on, sel: edit.sel, undo: edit.undo.length, drag: edit.drag && { ...edit.drag } }) };
  const zoomAt = (cx, cy, z) => {
    fitted = false;
    const k = clamp(z, 1, 3) / view.z;
    view.x = cx - (cx - view.x) * k; view.y = cy - (cy - view.y) * k; view.z *= k;
    syncView();
  };
  const animateTo = (to) => { viewAnim = { from: { ...view }, to, start: performance.now() }; };
  const goBase = () => { fitted = true; animateTo(base()); };
  const stepView = (now) => {
    if (!viewAnim) { if (fitted && !pointers.size && !atBase()) { Object.assign(view, base()); syncView(); } return; }
    const { from, to, start } = viewAnim, t = Math.min(1, (now - start) / 250), e = 1 - (1 - t) ** 3;
    for (const k of ["z", "x", "y"]) view[k] = from[k] + (to[k] - from[k]) * e;
    if (t === 1) viewAnim = null;
    syncView();
  };
  const toggleZoom = (cx, cy) => {
    syncRoomButtons();
    const b = base();
    if (view.z > b.z + 1e-3) { goBase(); return; }
    const z = Math.min(3, b.z * 2); fitted = false;
    animateTo({ z, x: cx - (cx - view.x) * z / view.z, y: cy - (cy - view.y) * z / view.z });
  };
  const pinchState = () => {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };
  $("reset-view").addEventListener("click", () => { syncRoomButtons(); goBase(); });
  canvas.addEventListener("wheel", (e) => {
    if (view.z <= base().z + 1e-3 && e.deltaY > 0 && !e.ctrlKey) return;  // already fully out: let the page scroll
    e.preventDefault(); viewAnim = null; syncRoomButtons();
    const [cx, cy] = canvasPoint(e.clientX, e.clientY);
    zoomAt(cx, cy, view.z * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.01 : 0.0015)));
  }, { passive: false });
  // ---- play: taps and gestures on things in the scene. Taps never fight panning: a tap is a short press with no movement.
  const inBox = (pt, box, pad = 0) => !!box && !!pt && pt[0] >= box[0] - pad && pt[0] <= box[2] + pad && pt[1] >= box[1] - pad && pt[1] <= box[3] + pad;
  const canPlay = () => !busy && !blocked && !pendingImport && !viewOnly;
  // Play that changes only what she is doing now. A second tab plays in memory and never saves, so it needs no lock.
  const canTouch = () => !busy && !blocked && !pendingImport && !artPreview && !!HOME.storage;
  const brushed = () => brushIndex >= 0 && !!mod._zz_item(brushIndex, 1);
  const petName = (i) => (app.tables.pets?.length > 1 && app.tables.pets[i]?.name) || NAME;
  const noteRouted = () => { const r = info(38); if (r !== 255) app.lastPet = r; };  // the cat the core just sent: the status line follows her
  const named = (text) => app.lastPet ? text.replaceAll(NAME, petName(app.lastPet)).replaceAll(" her ", " the ") : text;
  const twoDogs = () => !LASER && app.tables.pets?.length > 1;
  const noWay = () => (twoDogs() ? "Neither dog can get there." : pr("She can't get there.", `${NAME} can't get there.`));
  const play = (what, a = 0, b = 0) => { const ok = mod._zz_play(what, a, b); if (ok && [1, 3, 15, 16, 18].includes(what)) noteRouted(); return ok; };
  const taken = (title) => { const t = info(39); if (t === 255 || t >= (app.tables.pets?.length ?? 1)) return false; say(`${petName(t)} is already ${/box|hamper|tub|sink|bed/.test(title) ? "in" : "on"} the ${title}.`); return true; };
  function toFloor(wx, wy) {  // world-screen point -> floor tile coordinates
    const { origin, tile_w, tile_h } = app.tables.floor, u = (wx - origin[0]) / (tile_w / 2), v = (wy - origin[1]) / (tile_h / 2);
    return [(u + v) / 2, (v - u) / 2];
  }
  function tufts(wx, wy) {
    for (let i = 0; i < 3; i++)
      app.tufts.push({ x: wx + (Math.random() - 0.5) * 18, y: wy + (Math.random() - 0.5) * 10, vx: (Math.random() - 0.5) * 22, vy: 6 + Math.random() * 10, life: 900, colour: ["#efe8de", "#d6a066", "#fdfaf5"][i % 3] });
  }
  function stroke(wx, wy, pet = 0) { if (canTouch() && !active() && play(2, pet)) { app.lastPet = pet; tufts(wx, wy); } }
  function dogAt(pt, pad) {  // the cat drawn on top at the point, else -1
    const dogs = app.regions?.dogs ?? [];
    for (let i = dogs.length - 1; i >= 0; i--) if (inBox(pt, dogs[i].box, pad)) return dogs[i].pet;
    return inBox(pt, app.regions?.dog, pad) ? 0 : -1;
  }
  async function toggleMusic() {
    await audio.toggleMusic(); syncMusic();
    if (audio.musicPlaying) audio.play("needle_drop");
  }
  // ---- one tap, one action. tapAction maps a tapped piece (item index or fixture id) to the single thing she does there.
  const seqIndex = (id) => app.tables.sequences.findIndex((q) => q.id === id);
  const seqReady = (id) => { const i = seqIndex(id); return i >= 0 && !!mod._zz_sequence(i); };
  const routineAction = (id, message) => seqReady(id) ? { go: true, run: () => run(K.interact, seqIndex(id), "", () => { noteRouted(); return named(message); }) } : null;
  const firstRoutine = (ids, message) => { for (const id of ids) { const a = routineAction(id, message); if (a) return a; } return null; };
  // The stairs, the bedding and the basic bed all mean the human bed, which she can only climb with the pet stairs.
  const bedAction = () => firstRoutine(["under_covers", "bedroom_nap"], `${NAME} climbs up for a nap.`)
    ?? { go: false, run: () => {
      // With two dogs the routine can also be off because one is up there already.
      const up = twoDogs() ? app.tables.pets.findIndex((_, i) => ["under_covers", "bedroom_nap"].includes(app.tables.sequences[mod._zz_pet(i, 1)]?.id)) : -1;
      say(up >= 0 ? `${petName(up)} is already on the bed.` : pr("She needs the pet stairs to get up on the bed.", `${NAME} needs the pet stairs to get up on the bed.`));
    } };
  function tapAction(target) {
    if (target.fixture) {
      if (active()) return null;
      switch (target.fixture) {
        case "dog_bed": return routineAction("bed_nap", `${NAME} heads to ${my} bed.`);
        case "food_bowl": return routineAction("eat", `${NAME} has a bite.`);
        case "water_bowl": return routineAction("drink", `${NAME} goes for a drink.`);
        case "front_door": return routineAction("door_wait", `${NAME} waits by the door.`);
        case "bedroom_basic_bed": return bedAction();
        default: return null;
      }
    }
    const index = target.item, item = items[index], name = item.title.toLowerCase();
    if (item.id === "record_player") {
      return { go: false, run: async () => {
        await toggleMusic();
        if (audio.musicPlaying && !active()) routineAction("lie_listen", `${NAME} lies down to listen.`)?.run();
      } };
    }
    if (active()) return null;
    // The TV and the grill are switches. Switching one on calls the pet over once if it is free; off leaves the pet alone.
    if (item.id === "tv" || item.id === "balcony_grill") {
      const tv = item.id === "tv", key = tv ? "tvOn" : "grillOpen";
      if (app[key]) return { go: false, run: () => { app[key] = false; say(tv ? "TV off." : "Grill closed."); } };
      const a = tv ? routineAction("tv", `TV on. ${NAME} comes over to watch.`) : routineAction("grill_sniff", `Grill open. ${NAME} comes over to sniff.`);
      return { go: false, run: () => { app[key] = true; if (a) a.run(); else say(tv ? "TV on." : "Grill open."); } };
    }
    if (app.tapItems.has(index)) return { go: false, run: () => { if (play(1, index)) say(item.id === "treat_jar" ? "Treat time." : "Walk time."); else taken(name); } };
    switch (item.id) {
      case "couch": return { go: true, run: () => { if (play(18)) say(named(`${NAME} heads for the couch.`)); else taken("couch"); } };
      case "bedroom_bedding": case "pet_stairs": return bedAction();
      case "bathtub": return routineAction("bath", `${NAME} hops in for a bath.`);
      case "luxury_bed": return routineAction("deluxe_nap", `${NAME} settles into the big bed.`);
      case "balcony_hammock": return routineAction("hammock_nap", `${NAME} climbs into the hammock.`);
      case "ball": return { go: true, run: () => { if (play(6)) say(FETCH_HINT); else routineAction("fetch", LASER ? `Enjoying the ${name}.` : "Enjoying the ball.")?.run(); } };
    }
    const i = app.tables.sequences.findIndex((q, n) => q.required_item === index && q.free && mod._zz_sequence(n));
    return i < 0 ? null : { go: true, run: () => run(K.interact, i, "", `Enjoying ${name}.`) };
  }
  // The actionable piece or fixture whose art covers the point (nearest centre wins). A mounted piece acts for itself, else for its host.
  function actionAt(pt) {
    let best = null, near = Infinity;
    // In a cat home, a wall piece behind a floor piece (curtains behind the window perch) loses the tie. Layer 2 is the wall.
    const consider = (r, ...targets) => {
      const wall = app.pet.species === "cat" && r.placement !== undefined && app.tables.placements[r.placement]?.layer === 2 ? 1e6 : 0;
      const action = targets.map(tapAction).find(Boolean), d = wall + Math.hypot(pt[0] - (r.box[0] + r.box[2]) / 2, pt[1] - (r.box[1] + r.box[3]) / 2);
      if (action && d <= near) { near = d; best = action; }
    };
    for (const r of app.regions?.placed ?? []) {
      const host = hostOf(r.placement);
      if (host >= 0 && artAt(app, r, pt)) consider(r, { item: itemOfPlacement(r.placement) }, { item: itemOfPlacement(host) });
    }
    for (const f of app.regions?.fixtures ?? []) if (artAt(app, f, pt)) consider(f, { fixture: f.id });
    return best;
  }
  // A tap that just misses the pixels still counts: try a ring a fingertip wide before giving up.
  function actionNear(clientX, clientY, pt) {
    const hit = actionAt(pt);
    if (hit) return hit;
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, p = toWorld(clientX + Math.cos(a) * TAP_RING, clientY + Math.sin(a) * TAP_RING), hit2 = p && actionAt(p);
      if (hit2) return hit2;
    }
    return null;
  }
  // Returns true when the tap did something a second tap should not turn into a zoom (a pat, the TV),
  // "go" when it only sent her somewhere (a quick second tap then zooms), and false when nothing happened.
  function handleTap(clientX, clientY) {
    if (edit.on || !canTouch()) return false;
    if (visit) {
      const [cx,cy] = canvasPoint(clientX,clientY);
      outingTap(visit,(cx-view.x)/view.z/renderScale,(cy-view.y)/view.z/renderScale);
      return true;
    }
    if (!app.regions) return false;
    const pt = toWorld(clientX, clientY);
    if (!pt) return false;
    if (app.poseReview && !["tv", "balcony_grill"].includes(app.poseReview.kind)) { stopPoseReview(); return true; }
    if (out()) {  // park: a tree or bush sends her to sniff it, any other ground is where the ball goes
      const { props, grid } = app.tables.park, hit = [...(app.regions.props ?? [])].reverse().find((r) => props[r.index].sniff && inBox(pt, r.box, 2));
      if (hit) { if (play(11, hit.index)) { say(`${NAME} goes to sniff the ${props[hit.index].kind}.`); rollFind(placeIndex("park"), parkTally); } return true; }
      const [fx, fy] = toFloor(...pt);
      if (fx < 0 || fy < 0 || fx >= grid.w || fy >= grid.h) return false;
      if (play(10, Math.round(fx * 256), Math.round(fy * 256))) say("Fetch!");
      return "go";
    }
    if (play(4)) return true;  // the first tap after a welcome home
    if (info(15)) {  // fetch game: a floor tap throws the ball there
      const [fx, fy] = toFloor(...pt);
      if (play(8, Math.round(fx * 256), Math.round(fy * 256))) { if (twoDogs()) app.lastPet = info(41); say(LASER ? "Laser!" : "Fetch!"); }  // the status line follows the dog after the ball
      return "go";
    }
    if (inBox(pt, app.regions.note, 3)) { toggleMusic(); return true; }
    if (!active()) {
      const pet = dogAt(pt, 3);
      if (pet >= 0) { app.lastPet = pet; play(0, pet); return true; }
      if (app.regions.birds?.some((box) => inBox(pt, box, 4))) { if (play(17)) say("The birds fly off."); return true; }
    }
    const action = actionNear(clientX, clientY, pt);
    if (action) { action.run(); return action.go ? "go" : true; }
    if (!active()) {
      const piece = pieceAt(pt, (p) => app.tables.placements[p].layer !== 0, (r) => artAt(app, r, pt));  // rugs are floor
      if (piece != null) {  // nothing to do there, so she goes to sniff it
        const title = app.tables.items[itemOfPlacement(piece)].title.toLowerCase();
        if (play(16, piece)) { say(named(`${NAME} goes to sniff the ${title}.`)); return "go"; }
        if (taken(title)) return false;
        say(noWay()); return false;
      }
      const [fx, fy] = toFloor(...pt);
      if (play(15, Math.round(fx * 256), Math.round(fy * 256))) { say(named(`${NAME} trots over.`)); return "go"; }
      if (fx >= 0 && fy >= 0 && fx < app.tables.floor.w && fy < app.tables.floor.h) say(noWay());
    }
    return false;
  }
  // ---- arrange mode
  const hostOf = (placement) => {
    const pl = app.tables.placements[placement];
    return pl.mount ? app.tables.placements.findIndex((q) => q.room === pl.room && q.id === pl.mount.on) : placement;
  };
  const movablePlacement = (placement) => placement >= 0 && app.tables.placements[placement].movable;
  function pieceAt(pt, accept = movablePlacement, hit = (r) => inBox(pt, r.box, 2)) {  // the accepted piece whose sprite centre is nearest the point, standing in for its host when mounted
    let best = null, near = Infinity;
    for (const r of app.regions?.placed ?? []) {
      const target = hostOf(r.placement);
      if (target < 0 || !accept(target) || !hit(r)) continue;
      const d = Math.hypot(pt[0] - (r.box[0] + r.box[2]) / 2, pt[1] - (r.box[1] + r.box[3]) / 2);
      if (d <= near) { near = d; best = target; }
    }
    return best;
  }
  const itemOfPlacement = (placement) => app.tables.placements[placement].item;
  const nameOf = (placement) => app.tables.items[itemOfPlacement(placement)].title.toLowerCase();
  function rotationChoices(placement) {
    if (placement == null || placement < 0) return [];
    const pl = app.tables.placements[placement];
    if (!pl?.movable || pl.wall_mount || pl.mount || pl.layer === 2) return [];
    const entry = app.atlas.items[pl.item];
    if (!entry?.rotations || entry.projection || entry.parts) return [];
    const base = entry.default_facing ?? "SE";
    const allowed = pl.w === pl.h ? PLACE_FACINGS : [base, PLACE_FACINGS[(PLACE_FACINGS.indexOf(base)+2)%4]];
    return allowed.filter(f => entry.rotations[f]);
  }
  function validFacings(value) {
    const out = {};
    if (!value || typeof value !== "object") return out;
    for (const item of app.tables.items) {
      const facing = value[item.id];
      if (facing && rotationChoices(item.placement).includes(facing)) out[item.id]=facing;
    }
    return out;
  }
  // Repeating tasks: { list: [{ title, coins, days }], day } with days 0 (Sunday) to 6 and day the Pacific day last processed.
  function validRepeats(value) {
    const out = { list: [], day: Number.isInteger(value?.day) && value.day > 0 ? value.day : 0 };
    if (!Array.isArray(value?.list)) return out;
    for (const r of value.list) {
      const title = typeof r?.title === "string" ? r.title.trim() : "";
      const days = Array.isArray(r?.days) ? [...new Set(r.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort() : [];
      const coins = r?.coins;
      if (!title || encoder.encode(title).length > 160 || /[\x00-\x1f\x7f]/.test(title) || !days.length || !Number.isInteger(coins) || coins < 1 || coins > app.tables.max_reward) continue;
      if (out.list.length < MAX_REPEATS) out.list.push({ title, coins, days });
    }
    return out;
  }
  async function saveRepeats(next, onSuccess) {
    if (PLAY_ONLY || busy || blocked || pendingImport || viewOnly) return false;
    syncClock(); busy = true; refresh();
    try {
      await commit(bytes(), focusDeadline, app.facings, visitProgress, next);
      errorBox.textContent = ""; renderRepeats(); onSuccess?.(); return true;
    } catch (e) {
      saveFailure(e, async () => { blocked = false; $("recovery").hidden = true; await saveRepeats(next, onSuccess); });
      return false;
    } finally { busy = false; refresh(); }
  }
  const sameTitle = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  // Adds each due repeat as a task, unless an unfinished task with that title is on the list or one with it was added today. Returns the titles added.
  async function addDue(entries, today) {
    const added = [];
    for (const r of entries) {
      if (!r.days.includes(today.weekday)) continue;
      if (tasks().some((t) => sameTitle(t.title, r.title) && (!t.done || t.added >= today.days))) continue;
      if (info(5) >= 64) break;
      if (await run(K.add, r.coins === app.tables.task_reward ? 0 : r.coins, r.title, "", 0, true)) added.push(r.title);
    }
    if (added.length) say(`Added today's repeating tasks: ${added.join(", ")}.`);
    return added;
  }
  let repeating = false;
  // Once per Pacific day: put the day's repeating tasks on the list. A synced home waits for its first pull, so another device's additions arrive first.
  async function addRepeats() {
    if (PLAY_ONLY || repeating || busy || blocked || pendingImport || viewOnly || !durable || !app.repeats.list.length) return;
    if (sync && !sync.settled()) return;
    if (sync?.state().display) return;  // a display shows the home as the server has it; the devices that write add the day's repeats
    const today = localDate();
    if (today.days <= app.repeats.day) return;
    repeating = true;
    try {
      await addDue(app.repeats.list, today);
      if (!busy && !blocked) await saveRepeats({ ...app.repeats, day: today.days });
    } finally { repeating = false; }
  }
  const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"], DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const daysText = (days) => days.length === 7 ? "Every day" : days.map((d) => DAY_NAMES[d]).join(", ");
  const dayOn = DAY_LETTERS.map(() => false);  // no day is picked until the owner picks one (Quinn, 2026-11-29)
  const repeatDays = DAY_LETTERS.map((letter, d) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = letter;
    b.setAttribute("aria-label", DAY_NAMES[d]); b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => { dayOn[d] = !dayOn[d]; b.setAttribute("aria-pressed", String(dayOn[d])); });
    $("repeat-days").append(b);
    return b;
  });
  $("repeat-coins").value = String(app.tables.task_reward);
  function renderRepeats() {
    $("repeat-box").hidden = PLAY_ONLY;
    if (PLAY_ONLY) return;
    $("repeat-empty").hidden = app.repeats.list.length > 0;
    $("repeat-list").replaceChildren(...app.repeats.list.map((r, i) => {
      const li = document.createElement("li"), text = document.createElement("span"), remove = document.createElement("button");
      text.textContent = `${r.title} · ${daysText(r.days)} · ${r.coins} ${r.coins === 1 ? "coin" : "coins"}`;
      remove.textContent = "Remove"; remove.setAttribute("aria-label", `Remove repeat: ${r.title}`);
      remove.addEventListener("click", () => void saveRepeats({ ...app.repeats, list: app.repeats.list.filter((_, j) => j !== i) }, () => say("Repeat removed.")));
      li.append(text, remove);
      return li;
    }));
  }
  $("repeat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("repeat-title").value.trim(), n = coinsOf($("repeat-coins").value);
    const days = dayOn.map((on, d) => on ? d : -1).filter((d) => d >= 0);
    if (n === null) return void coinsError();
    if (!days.length) { errorBox.textContent = "Pick at least one day."; return; }
    const entry = validRepeats({ list: [{ title, coins: n, days }] }).list[0];
    if (!entry) { errorBox.textContent = "Use a short title on one line."; return; }
    if (app.repeats.list.length >= MAX_REPEATS) { errorBox.textContent = `Up to ${MAX_REPEATS} repeating tasks.`; return; }
    const today = localDate();
    if (await saveRepeats({ ...app.repeats, list: [...app.repeats.list, entry] }, () => { $("repeat-title").value = ""; $("repeat-coins").value = String(app.tables.task_reward); repeatDays.forEach((b, d) => { dayOn[d] = false; b.setAttribute("aria-pressed", "false"); }); say("Repeat added."); })) {
      // Already processed today: this one is due now too. Otherwise the day's first run adds it.
      if (today.days <= app.repeats.day) await addDue([entry], today); else await addRepeats();
      renderTasks();
    }
  });
  async function saveFacings(facings, onSuccess) {
    if (!canPlay() || active() || out()) return false;
    syncClock();busy=true;refresh();
    try {
      await commit(bytes(), focusDeadline, facings);
      errorBox.textContent="";onSuccess?.();return true;
    } catch(e) {
      saveFailure(e, async()=>{blocked=false;$("recovery").hidden=true;await saveFacings(facings,onSuccess);});
      return false;
    } finally {busy=false;refresh();}
  }
  async function saveFacing(placement, next, onSuccess) {
    if (!rotationChoices(placement).includes(next) || !mod._zz_item(itemOfPlacement(placement),1)) return false;
    const item=app.tables.items[itemOfPlacement(placement)], base=app.atlas.items[itemOfPlacement(placement)].default_facing ?? "SE";
    const facings={...app.facings};
    if(next===base)delete facings[item.id];else facings[item.id]=next;
    return saveFacings(facings,()=>{onSuccess?.();say(`Turned the ${nameOf(placement)}.`);});
  }
  async function rotateSelection() {
    const placement=edit.sel, choices=rotationChoices(placement);
    if(!edit.on||choices.length<2)return;
    const index=itemOfPlacement(placement), item=app.tables.items[index], previous=app.facings[item.id]??app.atlas.items[index].default_facing??"SE";
    const next=choices[(choices.indexOf(previous)+1)%choices.length];
    await saveFacing(placement,next,()=>edit.undo.push({rotation:true,placement,previous}));
  }
  function select(placement) {
    edit.sel = placement;
    say(placement == null ? "Arrange mode · tap a piece, then drag or rotate it." : `${app.tables.items[itemOfPlacement(placement)].title} selected · drag it to a new spot${rotationChoices(placement).length>1?" or rotate it":""}.`);
    refresh();
  }
  function startDrag(p) {
    const start = toWorld(p.cx0, p.cy0);
    if (!start || p.hit == null || !canPlay()) return;
    p.dragging = true; edit.sel = p.hit;
    const from = [app.offset(p.hit, 0), app.offset(p.hit, 1)];
    edit.drag = { placement: p.hit, start, from, to: from, valid: true };
    updateDrag(p);refresh();
  }
  function cancelDrag() { if (edit.drag) { for (const q of pointers.values()) q.dragging = false; edit.drag = null; } }
  function updateDrag(p) {
    const d = edit.drag, wp = toWorld(p.cx, p.cy);
    if (!d || !wp) return;
    const [ax, ay] = toFloor(...d.start), [bx, by] = toFloor(...wp);
    let dx = Math.round(bx - ax), dy = Math.round(by - ay);
    const wm = app.tables.placements[d.placement].wall_mount;
    if (wm) { if (wm.wall === "x") dx = 0; else dy = 0; }  // wall pieces only slide along their wall
    d.to = [d.from[0] + dx, d.from[1] + dy];
    d.valid = !!mod._zz_can_move(itemOfPlacement(d.placement), d.to[0], d.to[1]);
  }
  async function finishDrag(cancelled) {
    const d = edit.drag; edit.drag = null;refresh();
    if (!d || cancelled || (d.to[0] === d.from[0] && d.to[1] === d.from[1])) return;
    if (!d.valid) { say("That spot is blocked or would trap a path."); return; }
    const item = itemOfPlacement(d.placement);
    await run(K.move, moveTarget(item, ...d.to), "", () => {
      edit.undo.push({ item, placement: d.placement, from: d.from });
      return `Moved the ${nameOf(d.placement)}.`;
    });
  }
  async function undoMove() {
    const last = edit.undo.at(-1);
    if (!last) return;
    if(last.rotation){await saveFacing(last.placement,last.previous,()=>edit.undo.pop());return;}
    await run(K.move, moveTarget(last.item, ...last.from), "", () => {
      edit.undo.pop(); return `Put the ${nameOf(last.placement)} back.`;
    });
  }
  function setEdit(on) {
    if (edit.on === on) return;
    if (on) stopPoseReview();
    edit.on = on; edit.sel = null; cancelDrag(); edit.undo = [];
    canvas.classList.toggle("arranging", on);
    $("arrange-bar").hidden = !on;
    $("arrange-label").textContent = on ? "Done arranging" : "Arrange";
    arrangeBtn.setAttribute("aria-pressed", String(on));
    if (on) { closeShop(false); closeMore(false); say("Arrange mode · tap a piece, then drag or rotate it. On touch, press and hold to drag."); }
    else say("Layout saved.");
    refresh();
  }
  arrangeBtn.addEventListener("click", () => setEdit(!edit.on));
  $("arrange-drawer").addEventListener("click", () => setEdit(true));  // setEdit closes the More drawer
  $("arrange-done").addEventListener("click", () => setEdit(false));
  $("arrange-rotate").addEventListener("click", rotateSelection);
  $("arrange-undo").addEventListener("click", undoMove);
  $("arrange-reset").addEventListener("click", async () => {
    const resetDone=()=>{edit.undo=[];edit.sel=null;return "Every piece is back in its first spot.";};
    const moved=app.tables.placements.some((p,i)=>p.movable&&(app.offset(i,0)||app.offset(i,1)));
    if(moved)await run(K.reset,0,"",resetDone);
    else if(Object.keys(app.facings).length)await saveFacings({},()=>say(resetDone()));
    else {say(resetDone());refresh();}
  });
  let brushHold = null;  // a touch that began on her with a brush at home: stop the page scrolling under the strokes
  canvas.addEventListener("touchmove", (e) => { if ((brushHold && performance.now() - brushHold > 250) || edit.drag || e.touches.length > 1) e.preventDefault(); }, { passive: false });
  // Two fingers on the scene zoom the scene, never the page (Safari otherwise starts its own page zoom or scroll and cancels the pinch).
  for (const type of ["gesturestart", "gesturechange"]) canvas.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  canvas.addEventListener("pointerdown", (e) => {
    downType = e.pointerType;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    viewAnim = null;
    const [x, y] = canvasPoint(e.clientX, e.clientY);
    const wp = toWorld(e.clientX, e.clientY);
    const onDog = !out() && !edit.on && brushed() && !active() && !!wp && dogAt(wp, 6) >= 0;
    const hit = edit.on && wp ? pieceAt(wp) : null;
    const p = { x, y, sx: x, sy: y, cx: e.clientX, cy: e.clientY, cx0: e.clientX, cy0: e.clientY, moved: false, onDog, travel: 0, hit, t0: performance.now(), dragging: false, noDrag: false };
    pointers.set(e.pointerId, p);
    if (hit != null && e.pointerType !== "mouse") setTimeout(() => { if (pointers.get(e.pointerId) === p && !p.noDrag && !p.dragging && !multi) startDrag(p); }, LONG_PRESS_MS);
    brushHold = onDog && e.pointerType !== "mouse" ? performance.now() : null;
    canvas.setPointerCapture?.(e.pointerId);
    if (pointers.size >= 2) { multi = true; pinch = pinchState(); cancelDrag(); syncRoomButtons(); }
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const [x, y] = canvasPoint(e.clientX, e.clientY), dx = x - p.x, dy = y - p.y;
    p.x = x; p.y = y; p.cx = e.clientX; p.cy = e.clientY;
    if (edit.on && p.hit != null && !p.dragging && !p.noDrag && !multi) {
      const far = Math.hypot(x - p.sx, y - p.sy);
      if (e.pointerType === "mouse") { if (far > 4) startDrag(p); }
      else if (performance.now() - p.t0 >= LONG_PRESS_MS) startDrag(p);
      else if (far > 10) p.noDrag = true;  // the finger moved first: it is a scroll or a pan, not a drag
    }
    if (p.dragging) { updateDrag(p); p.moved = true; return; }
    if (Math.hypot(x - p.sx, y - p.sy) > 10) { p.moved = true; }
    if (!out() && !edit.on && !multi && p.moved && pointers.size === 1 && brushed() && !active()) {  // dragging across her brushes her
      const wp = toWorld(e.clientX, e.clientY);
      p.travel += Math.hypot(dx, dy);
      const pet = wp ? dogAt(wp, 4) : -1;  // the cat under the finger now
      if (pet >= 0 && p.travel >= 24) { p.travel = 0; stroke(wp[0], wp[1], pet); }
    }
    if (pointers.size >= 2) {
      const n = pinchState();
      view.x += n.x - pinch.x; view.y += n.y - pinch.y;
      zoomAt(n.x, n.y, view.z * n.d / pinch.d); pinch = n;
    } else if (view.z > base().z + 1e-3 && !p.onDog && !multi) { if (p.moved) { syncRoomButtons(); fitted = false; } view.x += dx; view.y += dy; syncView(); }
  });
  const release = (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (pointers.size >= 2) pinch = pinchState();
    else pinch = null;
    if (p.dragging) { finishDrag(e.type === "pointercancel"); if (!pointers.size) multi = false; return; }
    const tapped = !multi && !p.moved && e.type !== "pointercancel";
    if (edit.on && tapped && p.hit != null) { select(p.hit); if (!pointers.size) multi = false; return; }
    if (edit.on && tapped && p.hit == null && edit.sel != null) select(null);
    const single = tapped && e.pointerType !== "mouse";
    if (multi && !pointers.size) { const b = base(); if (view.z < b.z * 1.15 && view.z > b.z) goBase(); }  // a pinch that ends barely zoomed settles back, so the page scrolls again
    if (!pointers.size) { multi = false; brushHold = null; }
    if (!tapped) return;
    const now = performance.now();
    if (single && lastTap && now - lastTap.t < 300 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) { lastTap = null; toggleZoom(p.x, p.y); return; }
    lastTap = handleTap(p.cx, p.cy) !== true && single ? { t: now, x: p.x, y: p.y } : null;
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("dblclick", (e) => {
    if (downType !== "mouse") return;  // Android browsers also send dblclick for two finger taps, which the pointer handlers already judged
    toggleZoom(...canvasPoint(e.clientX, e.clientY));
  });
  syncView();
  async function initializeStorage() {
    busy = true; refresh();
    try {
      if (!HOME.storage) {  // spice-visit: memory only, nothing to open or save
        blocked = false; viewOnly = true; renderTasks();
        errorBox.textContent = ""; $("recovery").hidden = true;
        return;
      }
      db = await openStorage(HOME.storage + (development ? "-dev" : ""));
      let saved = await readStorage(db); revision = saved.revision;
      let previousName = false;
      if (!saved.current && HOME_ID === "zucchini") {
        const previous = await readPreviousStorage(development);
        if (previous.current) { saved = previous; previousName = true; }
      }
      if (saved.current) {
        let data = saved.current, deadline = saved.focusDeadline, facings = saved.facings, savedVisits = saved.visitProgress, repeats = saved.repeats;
        let result = restore(data, !viewOnly && !validDeadline(deadline));
        let recovered = false;
        if (result === 1 && saved.previous) {
          data = saved.previous; deadline = saved.previousFocusDeadline; facings = saved.previousFacings; savedVisits = saved.previousVisitProgress; repeats = saved.previousRepeats;
          result = restore(data, !viewOnly && !validDeadline(deadline));
          recovered = !result;
        }
        if (result) {
          // Preserve unsupported/corrupt saves and allow raw export. Never reset.
          durable = saved.current; durableDeadline = saved.focusDeadline ?? null;
          throw new Error(loadErrors[result] + " Export this copy before restoring another save.");
        }
        durable = data; durableDeadline = validDeadline(deadline) ? deadline : null;
        app.facings = durableFacings = validFacings(facings);
        app.repeats = durableRepeats = validRepeats(repeats);
        visitProgress = durableVisitProgress = validVisitProgress(savedVisits);
        focusDeadline = active() && validDeadline(deadline) ? deadline : null;
        catchUpFocus();
        say(recovered ? "Recovered the previous save. The newest copy was damaged."
          : active() ? "Welcome back. Your focus is still running."
          : info(2) === 4 ? "Your older focus was interrupted · no coins awarded. Restart whenever you’re ready."
          : sceneHint());
      } else { durable = null; durableDeadline = focusDeadline = null; app.facings = durableFacings = {}; app.repeats = durableRepeats = { list: [], day: 0 }; visitProgress = durableVisitProgress = {}; }
      blocked = false;
      renderTasks();
      if (viewOnly) {
        $("view-only-note").hidden = artPreview;
        $("view-only-note").textContent = "Also open in another tab. You can still play here; tasks, focus and the shop are in that tab, and this one takes over when it closes.";
        say(artPreview ? "Art preview · your focus keeps running in the original tab. Controls are paused here." : sceneHint());
      } else if (!saved.current) {
        if (HOME.furnish) { mod._zz_furnish(); renderTasks(); }
        await commit(bytes()); say(development && !PLAY_ONLY ? "Trial home · sample coins are ready. Open the shop and explore." : sceneHint());
      } else {
        // A furnished play-only home gets the pieces added since its save (an existing save never ran zz_furnish); the commit below stores them.
        if (HOME.furnish && PLAY_ONLY && !VISITING && mod._zz_furnish_new()) renderTasks();
        // Persist the recovered state and its deadline before enabling input.
        await commit(bytes());
      }
      if (previousName && !viewOnly) say(info(2) === 4
        ? `Welcome to ${HOME_TITLE}. Your progress is restored; unfinished focus was interrupted without coins.`
        : `Welcome to ${HOME_TITLE}. Your saved progress has been restored.`);
      errorBox.textContent = ""; $("recovery").hidden = true;
    } catch (e) {
      saveFailure(e, initializeStorage);
      // A valid import can recover a save that this build cannot decode.
      $("import").disabled = !db;
    } finally { busy = false; clock = performance.now(); refresh(); if (blocked && db && !viewOnly) $("import").disabled = false; }
    if (!blocked && !viewOnly && active() && info(3) >= duration()) await run(K.finish, 0, "", focusDone);
  }
  // One tab owns the save. Without this, opening a second tab interrupts the first tab's focus session.
  const lockName = `${HOME.storage}${development ? "-dev" : ""}-owner`;
  if (!artPreview && HOME.storage && globalThis.navigator?.locks) {
    viewOnly = !await new Promise((resolve) => navigator.locks.request(lockName, { ifAvailable: true }, (lock) => {
      resolve(!!lock);
      return lock ? new Promise(() => {}) : undefined;
    }).catch(() => resolve(true)));
    if (viewOnly) navigator.locks.request(lockName, () => { location.reload(); return new Promise(() => {}); });
  }
  await initializeStorage();
  await sweepDone();
  const localHost = /^(localhost|127\.0\.0\.1)$/.test(location.hostname ?? "");  // ?sync=http://127.0.0.1:8787 tries a local Worker
  const syncURL = buildRelease?.syncURL || (localHost && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(params.get("sync") ?? "") ? params.get("sync") : "");
  sync = createSync({
    $, db, device: deviceName(), pet: app.pet, display: params.get("display") === "1" ? true : params.get("display") === "0" ? false : null, visit: HOME_ID === "spice" ? "spice" : null,
    url: HOME_ID === "zucchini" || HOME_ID === "spice" ? syncURL : "",
    ready: () => !!db && !blocked && !!durable,
    viewOnly: () => viewOnly,
    canApply: () => !busy && !blocked && !pendingImport && !viewOnly && !visit && !edit.on,
    local: () => ({ revision, data: durable, spent: durableVisitProgress, deadline: durableDeadline, facings: durableFacings, repeats: durableRepeats }),
    pristine: (data) => data.length === pristine.length && data.every((byte, i) => byte === pristine[i]),
    summarize, apply: applyRemote, say,
    pulled: () => void addRepeats(),
    truecoach: !PLAY_ONLY,
    truecoachImport: (force) => importTruecoach(force),
    lessonsImport: () => importLessons(),
    refresh: () => refresh(),
    reveal: () => { openMore(); $("save-details").setAttribute("open", ""); },
  });
  await sync.start();
  $("save-details").addEventListener("toggle", () => { if (!PLAY_ONLY && sync.state().name) void sync.truecoach.status().catch(() => {}); });  // opening the save panel shows the TrueCoach status
  await addRepeats();
  void sync.joinFromLink(location.hash ?? "");
  refresh();  // signed in or out decides whether the Homes group lists a visit
  if (SPICE_VISIT) void visitSpice(syncURL);
  if (LIFT_DEMO && !PLAY_ONLY) void openLifts();
  else if (params.get("workout") === "1" && !PLAY_ONLY && !VISITING && !GOALS_DEMO && !goalsDisplay()) {
    if (viewOnly) say("Open Log workout in your active Zucchini Home tab.");
    else if (sync.state().name) void openLifts($("menu-toggle"), true);
    else {
      if (immersive.matches) setSheet(true); else openMore();
      $("save-details").open = true;
      $("sync-name-input").scrollIntoView?.({ block: "center" });
      say("Sign in with your existing home name, then choose Log workout.");
    }
  }
  else if (VISITING) { $("visit-bar").hidden = false; $("visit-line").textContent = `Visiting ${NAME}'s home`; $("visit-back").hidden = false; }
  if (GOALS_DEMO && !PLAY_ONLY) void openGoals();
  else void loadGoalsQuietly(true);
  if (syncURL && !PLAY_ONLY && !GOALS_DEMO) {
    setInterval(() => { if (!document.hidden) void loadGoalsQuietly(); }, 60000);  // a TV left on keeps the board current; elsewhere the ten-minute rule in loadGoalsQuietly holds
    setInterval(goalsRotationTick, 5000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void loadGoalsQuietly(); });
  }
  // Welcome home: after a long enough break she waits at the door. The time of the last visit lives in this browser only, never in the save.
  const SEEN = petKey("last-seen");
  const readSeen = () => { if (!SEEN) return 0; try { return Number(localStorage.getItem(SEEN)) || 0; } catch { return 0; } };
  const markSeen = () => { if (SEEN) try { localStorage.setItem(SEEN, String(Date.now())); } catch {} };
  const maybeWelcome = () => {
    const away = Date.now() - readSeen();
    if (readSeen() && away > interactions.welcome_gap_minutes * 60000 && canPlay() && !active() && !out()) play(3);
  };
  maybeWelcome(); markSeen();
  addEventListener("pagehide", markSeen);
  $("build-version").textContent = buildRelease ? `Build ${buildRelease.version}` : "Local build";
  async function checkForUpdate() {
    if (!buildRelease) return;
    try {
      const response = await fetch(`${buildRelease.updateURL}?check=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) return;
      const latest = (await response.json()).version;
      if (typeof latest === "string" && /^[a-f0-9]{12}$/.test(latest) && latest !== buildRelease.version) {
        updateVersion = latest;
        $("update-build").hidden = false;
        refresh();
      }
    } catch { /* Offline users keep the last working build. */ }
  }
  $("update-build").addEventListener("click", () => {
    if (!updateVersion || busy || pendingImport) return;
    const next = new URL(location.href);
    next.searchParams.set("revision", updateVersion);
    location.href = next.href;
  });
  void checkForUpdate();
  if (buildRelease) setInterval(checkForUpdate, 5 * 60000);
  // The offline worker starts after load so it never competes with the first frame.
  if (buildRelease?.worker && "serviceWorker" in navigator) {
    const start = () => { navigator.serviceWorker.register(buildRelease.worker).catch(() => {}); navigator.storage?.persist?.(); };
    if (document.readyState === "complete") start(); else addEventListener("load", start);
  }
  // The Spice visit: the home's latest save is pulled from the sync server with this device's Zucchini sign-in and shown view only. Nothing is stored.
  async function visitSpice(url) {
    let loaded = -1, pulling = false, shown = false, token = null;
    const showLine = (text) => { $("visit-bar").hidden = false; $("visit-line").textContent = text; $("visit-back").hidden = false; };
    const pull = async () => {
      if (pulling) return;
      pulling = true;
      try {
        token ??= await readHomeToken("zucchini-home" + (development ? "-dev" : ""));
        if (!token) showLine("Sign in to Zucchini's home to visit");
        else if (!url) showLine("Visits need the sync server, which isn't set up here.");
        else {
          const got = await readVisit(url, token, "spice");
          if (got.state === "signin") { token = null; showLine("Sign in to Zucchini's home to visit"); }
          else if (got.state === "none") showLine(`${NAME} hasn't saved a home yet`);
          else if (got.state !== "ok") { if (!shown) showLine("Could not reach the sync server. Trying again soon."); }
          else {
            if (got.revision !== loaded) {
              const before = bytes();
              let save = null;
              try { save = decodeSave(got.data); } catch {}
              if (!save || restore(save.data)) { restore(before); if (!shown) showLine(`${NAME}'s home can't be shown in this version.`); }
              else { loaded = got.revision; shown = true; app.facings = validFacings(save.facings); renderTasks(); say(`View only · ${NAME} is at home.`); }
            }
            if (shown) showLine(`Visiting ${NAME}'s home`);
          }
        }
      } finally { pulling = false; $("scene").hidden = !shown; }
    };
    const again = () => { void pull(); };
    addEventListener("focus", again); addEventListener("pageshow", again);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) again(); });
    setInterval(() => { if (!document.hidden) again(); }, 60000);
    $("scene").hidden = true;
    await pull();
  }
  let ending = false, soundSerial = info(12), wasFetching = false, wasPlaying = null, lastFrame = performance.now(), lastSeenAt = lastFrame, clockSentAt = -Infinity;
  // Her hidden inclinations follow the local time of day; the core keeps no clock, so the host passes the minute.
  // The weather and the date go in with it. Core weather numbers follow tables.weather.conditions.
  const sendClock = (now) => {
    if (now - clockSentAt <= 5000) return;
    clockSentAt = now;
    const date = localDate();
    rememberGolden();
    play(9, Math.round(localHour() * 60) % 1440);
    play(13, date.doy, date.offset);
    play(19, date.days);
    if (date.days !== renderedDay) renderTasks();
    void sweepDone(); void addRepeats();
    play(12, Math.max(0, weather.conditions.indexOf(app.weatherNow)));
  };
  // Weather: fetched on load and about hourly; a failure keeps the last known condition. ?weather= skips the network.
  const readGolden = () => { if (!GOLDEN_KEY) return 0; try { const v = JSON.parse(localStorage.getItem(GOLDEN_KEY)); return v?.key === localDate().key && Number.isInteger(v.doy) ? v.doy : 0; } catch { return 0; } };
  play(14, readGolden());
  const rememberGolden = () => {
    const doy = info(29);
    if (GOLDEN_KEY && doy && doy !== readGolden()) try { localStorage.setItem(GOLDEN_KEY, JSON.stringify({ key: localDate().key, doy })); } catch {}
  };
  const weather = app.tables.weather;
  app.weatherNow = forcedWeather ?? storedWeather(weather);
  let weatherAt = -Infinity, weatherBusy = false;
  const refreshWeather = (now) => {
    if (forcedWeather || weatherBusy || now - weatherAt < weather.refresh_minutes * 60000) return;
    weatherBusy = true; weatherAt = now;
    Promise.resolve().then(() => fetch(weatherUrl(weather))).then((r) => (r.ok ? r.json() : Promise.reject(new Error("weather " + r.status)))).then((j) => {
      const code = j?.current?.weather_code;
      if (!Number.isInteger(code)) throw new Error("weather response has no weather_code");
      app.weatherNow = conditionOf(weather, code);
      play(12, weather.conditions.indexOf(app.weatherNow));
      try { localStorage.setItem(WEATHER_KEY, JSON.stringify({ condition: app.weatherNow, fetchedAt: Date.now() })); } catch {}
    }).catch(() => { weatherAt = now - (weather.refresh_minutes - 5) * 60000; }).finally(() => { weatherBusy = false; });
  };
  sendClock(lastFrame);
  if (development && params.has("furnished") && !blocked && !viewOnly) await furnish();
  // Dev only: ?pair=<script>[-<variant>] starts a pets-together script (cats: boop, window, meal, tree, chase, groom, nap, tail, fight, box, with nap variants couch, bed, sun; dogs: play, ball, doze).
  const startPair = (spec) => {
    const [name, variant] = String(spec).split("-"), kind = PAIR_KINDS.indexOf(name);
    if (!development || kind < 0 || !mod._zz_pair) return false;
    const v = variant ? ["couch", "bed", "sun"].indexOf(variant) : -1;
    return !!mod._zz_pair_start(kind, v);
  };
  if (params.has("pair") && !blocked && !viewOnly) setTimeout(() => startPair(params.get("pair")), 600);
  const motion = { prev: null, cur: null, acc: 0 };
  const focusPill = $("focus-pill"), messageEl = $("message");
  let shownMessage = "", messageUntil = 0, messageOn = false;
  let lastSnapPets = null, lastTick = -Infinity, lastCall = -Infinity, lastPaint = -Infinity, lastKey = "", lastSize = "", lastFull = -Infinity, motionAt = -Infinity, lastMotion = "", heartbeat = 0;
  // A calm room sleeps between frames: a timer set to the next sprite frame keeps the sim, the clock and sprite changes going, and input wakes it.
  // A hidden page always waits on animation frames, which the browser pauses, so the sim and its sounds stop as they did before.
  // Sprites change frame on the art clock (art_fps), and the sim moves in 50 ms steps, so a calm room wakes at the first step
  // that shows a new frame of any pet, and at least every 250 ms for everything else (a routine starting, the clock).
  const nextArtFrame = () => {
    if (sheetOpen) return 250;  // the sheet covers the room: only the clock and the sim need to run
    const per = 1000 / (app.tables.art_fps || 8);
    let wait = 250;
    for (const p of lastSnapPets ?? []) { const ms = p.clipMs ?? 0; wait = Math.min(wait, Math.ceil((Math.floor(ms / per) + 1) * per / STEP_MS) * STEP_MS - ms); }
    return Math.max(STEP_MS, wait - motion.acc + 2);
  };
  const beat = () => { heartbeat = 0; if (document.hidden) requestAnimationFrame(frame); else frame(performance.now()); };
  beat.heartbeat = true;  // the web tests find the heartbeat timer by this mark
  const later = (calm) => {
    if (calm && !document.hidden) heartbeat = setTimeout(beat, nextArtFrame());
    else requestAnimationFrame(frame);
  };
  const rouse = (e) => {
    if ((e?.type === "pointermove" && !e.buttons) || (e?.type === "visibilitychange" && document.hidden)) return;
    motionAt = performance.now();
    if (e?.type === "visibilitychange") lastOps = null;  // a page that comes back may have lost its canvas pixels: paint it all
    if (!heartbeat) return;
    clearTimeout(heartbeat); heartbeat = 0;
    requestAnimationFrame(frame);
  };
  for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown", "click", "visibilitychange"]) document.addEventListener(type, rouse, { capture: true, passive: true });
  addEventListener("resize", rouse, { capture: true, passive: true });
  canvas.addEventListener?.("contextrestored", () => { lastOps = null; });
  function frame(now) {
    // Drawing at 30 frames a second instead of 60 halves the work, and the room changes no faster than that.
    // Only a fast screen (60 Hz and up) skips: a 30 Hz one (Low Power Mode) draws every refresh, even when one arrives a little early.
    const sinceCall = now - lastCall; lastCall = now;
    if (!PAINT_EVERY_FRAME && sinceCall < 25 && now - lastTick < FRAME_GAP_MS) { requestAnimationFrame(frame); return; }
    lastTick = now;
    if (immersive.matches && (!out() !== fitCover || info(10) !== fitMask)) refit();  // the park and outings fit whole; the home covers the screen, framed to the rooms owned
    syncClock(now);
    refreshWeather(now);
    sendClock(now);
    const elapsed = Math.max(0, Math.round(now - last)); last = now;
    const steps = (!busy && !app.poseReview && !visit) ? mod._zz_advance(elapsed) : 0;
    if (!busy && !app.poseReview && !visit) motion.acc += Math.min(elapsed, 250) - steps * STEP_MS;
    if (!busy && !blocked && !pendingImport && active() && info(3) >= duration())
      void run(K.finish, 0, "", focusDone);
    const snap = readSnapshot(mod, L);
    lastSnapPets = snap.pets;
    if (steps === 1) { motion.prev = motion.cur; motion.cur = snap; }
    else if (steps > 1) { motion.prev = null; motion.cur = snap; }
    else if (!motion.cur) motion.cur = snap;
    const shown = smoothSnapshot(snap, motion.prev, motion.acc);
    app.birds = info(17); app.shoo = info(32);
    app.sky = { condition: weather.conditions[info(26)] ?? weather.default, golden: info(27) / 1000 };
    audio.setRain(app.sky.condition === "rain");
    if (info(12) !== soundSerial) {  // a routine step or event asked for a sound
      soundSerial = info(12);
      const name = app.tables.sounds[info(13) - 1];
      if (name) audio.play(name);
    }
    const playerPlaced = playerIndex >= 0 && !!mod._zz_item(playerIndex, 1);
    put($("music-toggle"), "hidden", playerPlaced);  // the record player's note replaces the button; volume stays
    const fetching = info(15) === 1, offer = info(14) > 0 && ballIndex >= 0 && !!mod._zz_item(ballIndex, 1) && !active();
    put($("fetch"), "hidden", !!visit || (!fetching && !offer));
    put($("fetch"), "textContent", LASER ? (fetching ? "End laser" : "Play laser") : fetching ? "End fetch" : "Play fetch");
    app.laser = LASER && fetching;
    // Fetch, the laser and outings use drags on the room, so there a swipe never scrolls the page (sideways layout, index.html).
    const playing = fetching || !!visit || out();
    if (playing !== wasPlaying) { wasPlaying = playing; canvas.classList.toggle("playing", playing); }
    put($("fetch"), "disabled", !canTouch());
    if (fetching !== wasFetching) { wasFetching = fetching; if (!fetching && !active() && !out()) say("That was fun."); }
    const dt = Math.min(100, now - lastFrame); lastFrame = now;
    for (const t of app.tufts) { t.life -= dt; t.x += t.vx * dt / 1000; t.y += t.vy * dt / 1000; }
    app.tufts = app.tufts.filter((t) => t.life > 0);
    if (now - lastSeenAt > 20000) { lastSeenAt = now; markSeen(); }
    if (!app.look || now - app.lookAt >= 1000) {
      app.look = dayLook(app.tables.daynight, app.atlas.palette, app.atlas.home_bg, localHour());
      app.lookAt = now;
      $("scene").classList.toggle("dark", app.look.dark);
      putStyle($("scene"), "background", immersive.matches ? outsideFill(app) : "");  // beside a picture that does not cover the screen, the scene's own backdrop shows
    }
    stepView(now);
    const outing = nativeOut();
    // Park, visits, arranging, debug and pose review repaint everything each frame. The home room is recorded and only its changed patch is painted.
    const moving = PAINT_EVERY_FRAME || visit || outing || edit.on || debug || app.poseReview;
    // Things that animate on their own clock are recorded every frame; a still room only when its paint key changes (or twice a second).
    const animated = app.laser || app.tufts.length || app.birds > 0 || app.musicOn || app.grillOpen || app.sky.condition === "rain";
    const clipNow = visit ? null : statusOf(app, snap);
    // Smooth motion (a pet moving, the view or camera gliding, the laser, brush tufts) runs on animation frames; a sprite only changing
    // frame, like a sleeping pet breathing, is caught by the 50 ms heartbeat and lets the page sleep in between.
    const moved = `${shown.items.filter((d) => d.kind === KIND.dog).map((d) => `${d.x},${d.y},${Math.round(hopOf(app, d.index, d.placement ? shown.pets?.[d.placement]?.clipMs : shown.clipMs))}`)}|${view.x},${view.y},${view.z}|${JSON.stringify(cameraFor(app, snap.home, now))}|${app.laser}|${app.tufts.length}`;
    if (moved !== lastMotion) { lastMotion = moved; motionAt = now; }
    const key = moving ? "" : paintKey(app, shown, cameraFor(app, snap.home, now), view)
      + `|${app.statusLine}|${app.tvOn}|${app.grillOpen}|${snap.sequence},${snap.sequenceStep},${(snap.clipMs ?? 0) < 950}|${snap.pets?.map((q) => `${q.sequence},${q.step}`)}`
      + `|${JSON.stringify(app.facings)}|${Object.keys(app.inlays ?? {}).length}`;
    if (!sheetOpen && (moving || animated || key !== lastKey || now - lastPaint >= QUIET_REPAINT_MS)) {
      lastKey = key; lastPaint = now;
      const rec = moving ? null : recorder(real, canvas.width, canvas.height);
      if (rec) ctx = rec;
      ctx.setTransform(pixelScale, 0, 0, pixelScale, 0, 0);
      ctx.imageSmoothingEnabled = false;
      if (outing || visit) ctx.clearRect(0, 0, app.tables.canvas.w, app.tables.canvas.h);  // the sky is painted behind the park once it has been dimmed
      else { ctx.fillStyle = outsideFill(app); ctx.fillRect(0, 0, app.tables.canvas.w, app.tables.canvas.h); }
      const cam = lastCam = cameraFor(app, outing ? "park" : snap.home, now);
      ctx.save();
      if (view.z !== 1) { ctx.translate(view.x, view.y); ctx.scale(view.z, view.z); }
      if (visit) {
        if (!busy && !blocked) stepOuting(visit,dt,now);
        ctx.scale(renderScale,renderScale);
        drawOuting(ctx,visit,visitArt,app.atlas,app.image,now,app.look);
        if (visit.antics) {
          // The antics need the real weather, the month, whether it is dark, and whether the ground is still damp from rain.
          if (app.weatherNow === "rain" && Date.now() - rainSeenAt > 60000) { rainSeenAt = Date.now(); try { localStorage.setItem(RAIN_KEY, String(rainSeenAt)); } catch {} }
          setAnticEnv(visit, { weather: app.weatherNow, month: Number(localDate().key.split("-")[1]), dark: !!app.look.dark, damp: Date.now() - rainSeenAt < DAMP_MS });
          syncAnticPrompt();
        }
        const status=outingStatus(visit);
        if ($("outing-progress").textContent!==status) $("outing-progress").textContent=status;
        if (visit.id==="agility") {  // each finished round of the course rolls one find (within the visit limit)
          if (visit.index>=visit.order.length) { if (!visit.roundRolled&&rollFind(placeIndex("agility"),visit.finds)) visit.roundRolled=true; }
          else visit.roundRolled=false;
        }
        if (!busy && !blocked && visit.notice && $("message").textContent!==visit.notice) say(visit.notice);
        $("outing-primary").textContent=visit.id==="agility"&&visit.index>=visit.order.length?"Run course again":OUTINGS[visit.id].action;
        $("outing-primary").disabled=busy||blocked||visit.action?.kind==="traverse"||visit.action?.kind==="obstacle";
        if (now>=visit.until&&!ending&&!busy&&!blocked&&!pendingImport&&!viewOnly) {
          ending=true;leaveVisit("Outing finished. Welcome home!").finally(()=>{ending=false;});
        }
      } else if (outing) drawPark(app, shown, cam);
      else {
        draw(app, shown, cam, now);
        if (edit.on) drawEdit(app, shown, cam, edit, hostOf);
        if (debug) drawDebug(app, shown, cam);
      }
      ctx.restore();
      if (outing) finishPark(app);
      if (!visit) paintStatus(app);
      if (rec) {
        ctx = real;
        const size = `${canvas.width}x${canvas.height}`;  // a resized canvas is blank, so everything is painted
        // A patch edge through a scaled or slanted image can round a pixel differently from a full paint, so every 10 s the whole room is painted.
        const whole = size !== lastSize || now - lastFull >= 10000;
        if (whole) lastFull = now;
        const rects = diff(whole ? null : lastOps, rec.ops, canvas.width, canvas.height);
        if (rects.length) replay(real, rec.ops, rects);
        lastOps = rec.ops; lastSize = size;
      } else lastOps = null;
    }
    if (outing && info(22) && !ending && !busy && !blocked && !pendingImport && !viewOnly) {  // the time is up: coming home is a command, so the invitation is spent durably
      ending = true;
      comeHome(`The walk is over. ${NAME} is home.`).finally(() => { ending = false; });
    }
    audio.onClip(visit ? visit.clip : clipNow);
    const length = duration(), up = counting(), remaining = !active() ? length / 1000 : up ? Math.floor(info(3) / 1000) : Math.ceil((length - info(3)) / 1000);
    const two = (n) => String(n).padStart(2, "0");
    const clock = up && remaining >= 3600 ? `${Math.floor(remaining / 3600)}:${two(Math.floor(remaining / 60) % 60)}:${two(remaining % 60)}` : `${two(Math.floor(remaining / 60))}:${two(remaining % 60)}`;  // an open session counts up
    put($("timer"), "textContent", clock);
    if (immersive.matches) {  // the overlays on the full-screen room: a countdown while focus runs, and the status line for a few seconds after it changes
      put(focusPill, "hidden", !active());
      const earned = up ? coinsAt(info(3)) : 0;
      put(focusPill, "textContent", up ? `${clock} · ${earned} ${earned === 1 ? "coin" : "coins"}` : clock);
      const text = messageEl.textContent;
      if (text !== shownMessage) { shownMessage = text; messageUntil = now + 5000; messageOn = true; messageEl.classList.add("show"); }
      else if (messageOn && now > messageUntil) { messageOn = false; messageEl.classList.remove("show"); }
    }
    if (debug) put(hud, "textContent", `seed ${seed} · content ${app.tables.content_hash} · ${scale}× · ${app.atlas.clips.some((clip) => clip.slots.some((slot) => slot.source === "real")) ? "art pass 1" : "placeholder art"}` + (snap.errors ? ` · snapshot errors ${snap.errors}` : ""));
    later(sheetOpen || !(moving || app.laser || now - motionAt < 500));
  }
  document.addEventListener("visibilitychange", () => { syncClock(); if (document.hidden) markSeen(); else { void addRepeats(); maybeWelcome(); void checkForUpdate(); void holdScreen(); } });
  // Keep screen on: a per-browser choice, never part of the save. The browser drops the lock when the page hides, so ask again on return.
  const KEEP = "zucchini-keep-awake", keepBox = $("keep-awake"), keepNote = $("keep-awake-note");
  let wake = null, asking = false;
  const noteKeep = (text) => { keepNote.textContent = text; keepNote.hidden = !text; };
  async function holdScreen() {
    if (!keepBox.checked || document.hidden || wake || asking) return;
    asking = true;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (keepBox.checked) { wake = lock; noteKeep(""); lock.addEventListener?.("release", () => { if (wake === lock) wake = null; }); }
      else await lock.release();
    } catch { noteKeep("Couldn't keep the screen on just now."); }
    asking = false;
  }
  if (!globalThis.navigator?.wakeLock) {
    keepBox.disabled = true;
    noteKeep("This browser can't keep the screen on. Use the device's own display setting instead.");
  } else {
    try { keepBox.checked = localStorage.getItem(KEEP) === "1"; } catch {}
    keepBox.addEventListener("change", () => {
      try { if (keepBox.checked) localStorage.setItem(KEEP, "1"); else localStorage.removeItem(KEEP); } catch {}
      if (keepBox.checked) void holdScreen();
      else { noteKeep(""); const lock = wake; wake = null; void lock?.release().catch(() => {}); }
    });
    void holdScreen();
  }
  const audio = createAudio();
  const syncMusic = () => {
    $("music-toggle").textContent = audio.musicPlaying ? "Pause music" : "Play music";
    app.musicOn = audio.musicPlaying; play(5, app.musicOn ? 1 : 0);  // her record-player routine joins free mode only while music plays
  };
  $("music-volume").value = audio.musicVolume;
  $("effects-volume").value = audio.effectsVolume;
  $("music-volume").addEventListener("input", (e) => audio.setMusicVolume(e.target.value));
  $("effects-volume").addEventListener("input", (e) => audio.setEffectsVolume(e.target.value));
  $("music-toggle").addEventListener("click", async () => { await audio.toggleMusic(); syncMusic(); });
  $("fetch").addEventListener("click", () => {
    if (!canTouch() || visit) return;
    if (info(15)) { play(7); say(LASER ? "Laser play is over for now." : "Fetch is over for now."); }
    else if (play(6)) say(FETCH_HINT);
  });
  for (const type of ["pointerdown", "keydown"]) document.addEventListener(type, () => audio.unlock());
  requestAnimationFrame(frame);
}

main().catch((e) => {
  if (!errorBox.textContent) errorBox.textContent = String(e);
  const status = document.getElementById("save-state");
  if (status) status.textContent = "Could not start";
  const restart = document.getElementById("recovery");
  if (restart) { restart.hidden = false; restart.textContent = "Reload app"; restart.addEventListener("click", () => location.reload()); }
});
