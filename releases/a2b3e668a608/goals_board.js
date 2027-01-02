// The Goals board (docs/GOALS.md): the goals document as a walk through the park, readable from across a room and editable on a phone.
// Pure functions (snapshots, changes, the pet's walk, edits, the TV schedule) plus a renderer. The DOM is passed in so tests can use a double.
import { normalizeGoals, habitProgress, habitKind, habitTally, targetProgress, weekStart, goalDay, goalDays, monthTitle, goalAmount, GOAL_MONTHS } from "./goals.js";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
// A number target with dated readings (the waist) rather than one running value.
const isMeasured = (t) => t.kind !== "lift" && (Array.isArray(t.log) || t.id === "waist");
const finite = (v) => typeof v === "number" && Number.isFinite(v);

// What the board knew at one moment, small enough to keep in localStorage and compare later.
export function goalsSnapshot(raw, entries, today) {
  const g = normalizeGoals(raw), snap = { week: goalDay(weekStart(today)), lifts: Array.isArray(entries) && entries.length > 0, habits: {}, done: [], targets: {} };
  for (const h of g.habits) { const p = habitProgress(h, entries, today); snap.habits[h.id] = { label: h.label, count: p.count, per_week: p.of, ...(p.streak ? { streak: true } : {}), ...(p.tally ? { tally: true } : {}) }; }
  for (const goal of g.goals) {
    for (const m of goal.milestones) if (m.done) snap.done.push(`${goal.id}|${m.month}|${m.text}`);
    for (const t of goal.targets) {
      const { current, pct } = targetProgress(t, entries);
      snap.targets[`${goal.id}|${t.id || t.label}`] = { label: t.label, kind: t.kind, unit: t.unit, current, target: t.target, pct };
    }
  }
  return snap;
}

// Events between two snapshots, most important first: milestones, bests, habits, a finished week.
// No earlier snapshot, no events. A new week drops the habit events but milestones and bests still count.
export function goalsChanges(prev, next) {
  if (!prev || typeof prev !== "object" || !next) return [];
  const out = [], was = new Set(Array.isArray(prev.done) ? prev.done : []);
  for (const key of next.done ?? []) if (!was.has(key)) out.push({ kind: "milestone", text: key.split("|").slice(2).join("|") });
  for (const [key, t] of Object.entries(next.targets ?? {})) {
    const p = prev.targets?.[key];
    if (t.kind === "lift" && prev.lifts === false) continue;  // lift history just arrived: the start value was a placeholder, not a result
    if (p && finite(p.current) && finite(t.current) && finite(t.target) && Math.abs(t.target - t.current) < Math.abs(t.target - p.current)) out.push({ kind: "best", label: t.label, value: t.current, unit: t.unit });
  }
  if (prev.week !== next.week) return out;
  const all = Object.entries(next.habits ?? {}), habits = all.filter(([, h]) => !h.streak && !h.tally), met = (h) => !!h && h.count >= h.per_week;
  for (const [id, h] of all) if (prev.habits?.[id] && !!prev.habits[id].tally === !!h.tally && h.count > prev.habits[id].count) out.push({ kind: "habit", label: h.label, count: h.count, per_week: h.per_week, ...(h.streak ? { streak: true } : {}), ...(h.tally ? { tally: true } : {}) });
  if (habits.length && habits.every(([, h]) => met(h)) && !habits.every(([id]) => met(prev.habits?.[id]))) out.push({ kind: "week" });
  return out;
}

// Edits take the raw document and return a new one. Anything the board does not know about stays.
// A lift's "current" is a result from a session TrueCoach does not have: it goes in the target's log for day (one per day, the last wins),
// and the target shows the higher of that and TrueCoach's best.
export function setTargetValues(raw, goalId, targetId, { current, target, day } = {}) {
  const doc = structuredClone(raw), goal = doc.goals?.find((g) => (g?.id ?? "") === goalId);
  const t = (goal?.targets ?? []).find((x) => (x?.id || x?.label || "") === targetId);
  if (!t) return doc;
  if (finite(target)) t.target = target;
  if (finite(current) && t.kind !== "lift") t.current = current;
  if (finite(current) && isMeasured(t) && DAY.test(day ?? "")) {  // a dated reading: today's entry is replaced, and current follows the latest one
    t.log = [...(Array.isArray(t.log) ? t.log : []).filter((e) => e?.day !== day), { day, value: current }].sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-120);
    t.current = t.log.at(-1).value;
  }
  if (finite(current) && current > 0 && t.kind === "lift" && DAY.test(day ?? "")) {
    const log = Array.isArray(t.log) ? t.log.filter((e) => e?.day !== day) : [];
    t.log = [...log, { day, value: current }].sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-120);
  }
  return doc;
}
export function addMilestone(raw, goalId, month, text) {
  const doc = structuredClone(raw), goal = doc.goals?.find((g) => (g?.id ?? "") === goalId), clean = typeof text === "string" ? text.trim() : "";
  if (!goal || !MONTH.test(month) || !clean || clean.length > 200) return doc;
  const list = Array.isArray(goal.milestones) ? goal.milestones : [];
  if (list.length >= 60) return doc;
  goal.milestones = [...list, { month, text: clean }];
  return doc;
}

// The TV rotation: show for forMs, once every everyMs. { show, until, start }: show is true while a show is due or running, start only at the moment a new one begins.
// A lastShownAt that is not a number counts as long ago. everyMs 0 never shows.
export function boardSchedule(now, lastShownAt, { forMs = 60000, everyMs = 600000 } = {}) {
  if (!(everyMs > 0)) return { show: false, until: 0, start: false };
  const since = finite(lastShownAt) ? now - lastShownAt : Infinity;
  if (since >= everyMs) return { show: true, until: now + forMs, start: true };
  if (since < forMs) return { show: true, until: lastShownAt + forMs, start: false };
  return { show: false, until: lastShownAt + everyMs, start: false };
}


// ---------------------------------------------------------------- the pet's walk

// What she says when she stops, in order, one per stop. Never about the goals.
export const PET_LINES = ["boof", "i smell food!", "oooh poop!", "i need to potty", "pet me!", "i want breakfast", "lets go walk!", "a-woooo!!!", "sprint time!", "mlep"];
const CHEER = "a-woooo!!!";

// Where she is after ms of strolling back and forth: rest at the left, walk right, rest, walk back.
// { x: 0..1 along the path, walking, left: heading or facing left, say: which stop this is (null while walking) }
export function petWalk(ms, { goMs = 6000, restMs = 3000 } = {}) {
  const loop = 2 * (goMs + restMs), n = Math.floor(ms / loop), t = ms - n * loop;
  if (t < restMs) return { x: 0, walking: false, left: false, say: 2 * n };
  if (t < restMs + goMs) return { x: (t - restMs) / goMs, walking: true, left: false, say: null };
  if (t < 2 * restMs + goMs) return { x: 1, walking: false, left: false, say: 2 * n + 1 };
  return { x: 1 - (t - 2 * restMs - goMs) / goMs, walking: true, left: true, say: null };
}

// The TV's trail through the year, in the 1280 x 720 stage: where the twelve months sit, and her path from the trail's start to November.
const TRAIL_DY = [0, 22, 30, 14, -6, -14, 2, 22, 28, 12, -8, -12], TV_PET = 164, TV_START = { x: 24, y: 104 };
const tvMonth = (i) => ({ x: 225 + i * 92, y: 251 + TRAIL_DY[i] });
const TV_PATH = [[0, 0], ...TRAIL_DY.slice(1, 11).map((dy, i) => [225 + (i + 1) * 92 - TV_PET / 2 - TV_START.x, dy + 3])];
export function tvPathAt(x) {
  const end = TV_PATH.at(-1)[0], px = Math.max(0, Math.min(1, x)) * end, i = Math.max(1, TV_PATH.findIndex(([a]) => a >= px)), [x0, y0] = TV_PATH[i - 1], [x1, y1] = TV_PATH[i];
  return { x: px, y: y0 + ((px - x0) / (x1 - x0)) * (y1 - y0) };
}

// ---------------------------------------------------------------- drawing

const svg = (body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" ${body}`)}")`;
const PAW = svg('viewBox="0 0 28 28" shape-rendering="crispEdges"><path fill="#203653" d="M8 0h4v4H8zM16 0h4v4h-4zM4 4h4v4H4zM12 4h4v4h-4zM20 4h4v4h-4zM0 8h4v4H0zM24 8h4v4h-4zM8 12h12v4H8zM4 16h20v4H4zM4 20h8v4H4zM16 20h8v4h-8z"/></svg>');
const TICK = svg('viewBox="0 0 12 12"><path d="M2.5 6.5 5 9l4.5-6" fill="none" stroke="#fffaf3" stroke-width="2"/></svg>');
const twice = (d) => `<path d="${d}" fill="none" stroke="#c89a75" stroke-width="A"/><path d="${d}" fill="none" stroke="#eec28f" stroke-width="B"/></svg>`;
const TRAIL = svg(`width="84" height="240" viewBox="0 0 84 240">${twice("M42 -10V0C42 40 22 40 22 70S62 120 62 160S42 200 42 240V250").replace("A", "30").replace("B", "23")}`);
const TV_TRAIL = (() => {
  const pts = [[-20, 256], [110, 248], ...TRAIL_DY.map((_, i) => [tvMonth(i).x, tvMonth(i).y]), [1310, 256]];
  const d = pts.map(([x, y], i) => { if (!i) return `M${x} ${y}`; const [px, py] = pts[i - 1], m = (px + x) / 2; return `C${m} ${py} ${m} ${y} ${x} ${y}`; }).join("");
  return svg(`viewBox="0 0 1280 720">${twice(d).replace("A", "42").replace("B", "32")}`);
})();

// Lengths written as 24u are 24 design pixels: CSS pixels on a phone or laptop, and 1/1280 of the screen's width (or 1/720 of its height) on a TV.
const units = (css) => css.replace(/url\("[^"]*"\)|(-?\d*\.?\d+)u\b/g, (all, n) => (n === undefined ? all : `calc(var(--u) * ${n})`));
const boardCss = (art) => units(`${art ? `@font-face { font-family: "Goals Nunito"; font-weight: 200 1000; font-display: swap; src: url("${art("nunito.woff2")}") format("woff2"); }
@font-face { font-family: "Goals Pixel"; font-weight: 400 700; font-display: swap; src: url("${art("pixelify-sans.woff2")}") format("woff2"); }` : ""}
#goals-board { --u: 1px; --gb-ink: #3c3033; --gb-soft: #6f5e55; --gb-cream: #fffaf3; --gb-navy: #203653; --gb-gold: #e5b65b; --gb-gold-ink: #c4993e; --gb-green: #47774c; --gb-line: #a67353; --gb-empty: #e6d6c8; --gb-lip: #d5bba9; position: fixed; inset: 0; z-index: 40; overflow-x: hidden; overflow-y: auto; -webkit-overflow-scrolling: touch; background: #9cc43c; color: var(--gb-ink); font: 700 16u/1.35 "Goals Nunito", ui-rounded, system-ui, sans-serif; }
#goals-board[hidden], #goals-board [hidden] { display: none !important; } #goals-board * { box-sizing: border-box; }
#goals-board button, #goals-board input, #goals-board select { font: inherit; color: inherit; margin: 0; } #goals-board button { cursor: pointer; border: 0; background: transparent; padding: 0; text-align: left; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
#goals-board button:disabled { cursor: default; } #goals-board :focus-visible { outline: 3px solid var(--gb-navy); outline-offset: 2px; } #goals-board:focus { outline: none; }
#goals-board h2, #goals-board h3, #goals-board p, #goals-board ul { margin: 0; padding: 0; } #goals-board ul { list-style: none; }
.gb-page { position: relative; min-height: 100%; background: #9cc43c${art ? ` url("${art("grass.png")}") center top / 960u 440u repeat` : ""}; image-rendering: pixelated; padding-bottom: env(safe-area-inset-bottom); }
.gb-sign { background: #80543a; color: var(--gb-cream); font-family: "Goals Pixel", ui-monospace, monospace; font-weight: 600; box-shadow: 0 4u 0 #5c3b24; border-radius: 6u; }
.gb-card { display: block; width: 100%; background: var(--gb-cream); border-radius: 10u; box-shadow: 0 5u 0 var(--gb-lip); padding: 14u 16u 16u; }
#goals-board .gb-run { background: var(--gb-cream); padding: 14u 16u 16u; } .gb-soft { color: var(--gb-soft); font-size: 14u; font-weight: 700; } .gb-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8u; } .gb-name { font-size: 18u; line-height: 1.2; font-weight: 900; }

.gb-scene { position: relative; height: calc(350u + env(safe-area-inset-top)); overflow: hidden; }
.gb-park { position: absolute; inset: 0; background: ${art ? `url("${art("park.png")}") center top / max(720px, 100%) auto no-repeat` : "linear-gradient(#8fd0ff, #cdeaff 40%, transparent 41%)"}; image-rendering: pixelated; }
.gb-prop { position: absolute; background-size: 100% 100%; background-repeat: no-repeat; image-rendering: pixelated; } .gb-oak { left: -46u; top: 128u; width: 156u; height: 146u; ${art ? `background-image: url("${art("oak.png")}");` : ""} }
.gb-maple { display: none; ${art ? `background-image: url("${art("maple.png")}");` : ""} } .gb-bench { display: none; ${art ? `background-image: url("${art("bench.png")}");` : ""} }
.gb-head { position: absolute; left: 16u; right: 16u; top: calc(16u + env(safe-area-inset-top)); display: flex; align-items: flex-start; justify-content: space-between; gap: 12u; }
#goals-board .gb-head .gb-workout { margin-left: auto; flex: none; box-shadow: 0 4u 0 #11243d; }
.gb-head h2 { min-width: 0; overflow-wrap: anywhere; padding: 6u 16u 8u !important; font-size: 30u; line-height: 1.1; }
#goals-board .gb-close, #goals-board .gb-addbtn { flex: none; min-height: 44px; padding: 0 16u; border-radius: 6u; background: var(--gb-cream); font-weight: 800; font-size: 15u; box-shadow: 0 4u 0 var(--gb-lip); }
.gb-status { position: fixed; z-index: 2; left: 50%; bottom: calc(16u + env(safe-area-inset-bottom)); transform: translateX(-50%); width: max-content; max-width: 92%; padding: 8u 16u !important; border-radius: 8u; background: var(--gb-navy); color: var(--gb-cream); font-size: 15u; text-align: center; pointer-events: none; } .gb-status:empty { display: none; }
.gb-walker { position: absolute; left: 14u; top: calc(186u + env(safe-area-inset-top)); width: 144u; height: 144u; will-change: transform; } .gb-pet { display: block; width: 100%; height: 100%; background: transparent; image-rendering: pixelated; }
.gb-hop { animation: gb-hop .45s steps(6) 3; }
.gb-say { position: absolute; left: 50%; bottom: 138u; width: 170u; margin-left: -85u !important; display: flex; justify-content: center; } .gb-say[hidden] { display: none; }
.gb-say span { padding: 7u 13u; border-radius: 12u; background: var(--gb-cream); font-size: 15u; line-height: 1.25; font-weight: 800; white-space: nowrap; }

.gb-body { position: relative; max-width: 560px; margin: 0 auto; padding: 0 16u; display: flex; flex-direction: column; gap: 18u; } .gb-col { display: flex; flex-direction: column; gap: 18u; min-width: 0; }
.gb-days { margin-top: 12u; display: grid; gap: 2u; } .gb-days i { border-radius: 2u; background: #f6ecdf; box-shadow: inset 0 0 0 1u #cdb09c; } .gb-days i::before { content: ""; display: block; padding-top: 100%; } .gb-days i.on { background-color: var(--gb-gold); box-shadow: inset 0 0 0 1u var(--gb-line); }
.gb-week { display: flex; flex-wrap: wrap; gap: 14u; } .gb-week .gb-card { width: auto; flex: 1 1 106u; } .gb-week .gb-card.gb-many { flex: 100 1 220u; } .gb-one { padding-left: 12u; padding-right: 12u; text-align: center; } .gb-one .gb-top, .gb-one .gb-stamps { justify-content: center; }
.gb-stamps { margin-top: 10u; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8u; }
#goals-board .gb-stamp { display: block; flex: none; width: 58u; height: 58u; border-radius: 50%; border: 2u dashed var(--gb-line); } #goals-board .gb-stamp.on { border: 0; background: var(--gb-gold) ${PAW} center / 30u 30u no-repeat; }
.gb-weigh { margin-top: 10u; display: flex; align-items: center; justify-content: space-between; gap: 14u; } .gb-dots { flex: 1; display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4u; } .gb-dots i { height: 22u; border-radius: 4u; background: var(--gb-empty); } .gb-dots i.on { background: var(--gb-gold); }
#goals-board .gb-kg { min-height: 48u; display: flex; align-items: center; color: var(--gb-navy); font-weight: 900; font-size: 32u; line-height: 1; white-space: nowrap; } .gb-kg small { font-size: 17u; margin-left: 5u; }
.gb-form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10u; margin-top: 12u; } .gb-form[hidden] { display: none; } .gb-form label { flex: 1 1 90u; display: grid; gap: 3u; font-size: 14u; color: var(--gb-soft); } .gb-form p { flex-basis: 100%; } .gb-form p:empty { display: none; }
#goals-board .gb-form input, #goals-board .gb-form select { width: 100%; min-width: 0; min-height: 44px; padding: 0 10u; border: 2px solid var(--gb-line); border-radius: 6u; background: #fff; color: var(--gb-ink); font-size: 16px; font-weight: 700; -webkit-appearance: none; appearance: none; }
#goals-board .gb-btn { min-height: 44px; padding: 0 16u; border-radius: 6u; background: var(--gb-empty); font-weight: 800; font-size: 15u; } #goals-board .gb-save { background: var(--gb-navy); color: var(--gb-cream); }
.gb-goal { font-weight: 900; font-size: 21u; line-height: 1.25; } .gb-goal + * { margin-top: 6u; } .gb-target + .gb-goal { margin-top: 14u !important; }
#goals-board .gb-trow { width: 100%; min-height: 44u; padding: 7u 0; display: grid; grid-template-columns: 122u minmax(0, 1fr) 122u; align-items: center; gap: 10u; font-size: 15u; line-height: 1.25; } #goals-board .gb-trow.gb-tally { grid-template-columns: minmax(0, 1fr) auto; min-height: 36u; }
.gb-bar { display: block; height: 12u; border-radius: 3u; overflow: hidden; background: var(--gb-empty); } .gb-bar i { display: block; height: 100%; background: var(--gb-green); } .gb-bar i.gb-grow { animation: gb-grow 1.2s ease-out both; }
.gb-num { text-align: right; white-space: nowrap; font-size: 13u; color: var(--gb-soft); } .gb-num b { font-size: 18u; font-weight: 900; color: var(--gb-navy); } .gb-target .gb-form { margin: 4u 0 12u; }

.gb-year { position: relative; margin: 6u -16u 0; padding: 0 16u 0 0; } .gb-trail { position: absolute; left: 4u; top: 0; bottom: -60u; width: 84u; background: ${TRAIL} center top / 84u 240u repeat-y; }
.gb-yearhead { position: relative; display: flex; justify-content: space-between; align-items: center; gap: 10u; padding: 0 0 14u 92u; } .gb-yearhead h3 { padding: 4u 12u 6u !important; font-size: 24u; line-height: 1.3; } #goals-board .gb-addbtn { background: var(--gb-navy); color: var(--gb-cream); box-shadow: none; padding: 0 14u; }
.gb-key { position: relative; margin: 0 0 12u 92u !important; padding: 6u 12u !important; width: max-content; max-width: calc(100% - 92u); display: flex; flex-wrap: wrap; gap: 4u 16u; background: var(--gb-cream); border-radius: 6u; font-size: 14u; } .gb-key span { display: flex; align-items: center; gap: 6u; } .gb-key i { flex: none; width: 12u; height: 12u; border-radius: 3u; background: var(--c); }
.gb-addform { position: relative; margin: 0 0 16u 92u; width: auto; } .gb-addform .gb-form { margin-top: 0; }
.gb-month { position: relative; display: grid; grid-template-columns: 92u minmax(0, 1fr); padding-bottom: 16u; } .gb-month .gb-card { padding: 8u 12u; }
.gb-badge { width: 50u; height: 50u; border-radius: 50%; border: 4u solid var(--gb-cream); background: var(--gb-navy); color: var(--gb-cream); display: grid; place-items: center; font: 600 17u/1 "Goals Pixel", ui-monospace, monospace; } .gb-badge.on { background: var(--gb-gold); color: var(--gb-ink); }
#goals-board .gb-ms, #goals-board .gb-ms button { width: 100%; display: flex; gap: 9u; align-items: flex-start; font-size: 15u; line-height: 1.3; text-align: left; overflow-wrap: anywhere; } #goals-board .gb-ms:not(.gb-tap), #goals-board .gb-ms button { min-height: 36u; padding: 6u 0; }
.gb-check { flex: none; width: 18u; height: 18u; margin-top: 1u; border-radius: 4u; border: 3u solid var(--c); } .gb-done .gb-check { background: var(--c) ${TICK} center / 100% 100% no-repeat; } .gb-done .gb-text { color: var(--gb-soft); text-decoration: line-through; }
.gb-foot { position: relative; margin-top: 44u; min-height: 330u; padding: 150u 16u 20u; display: flex; flex-direction: column; justify-content: flex-end; background: ${art ? `url("${art("street.png")}") center top / cover no-repeat` : "transparent"}; image-rendering: pixelated; } .gb-foot > * { width: 100%; max-width: 528px; margin: 0 auto; }
.gb-checkin h3 { font-weight: 900; font-size: 19u; line-height: 1.3; } .gb-checkin p { margin-top: 4u !important; font-size: 14u; line-height: 1.4; } #goals-board .gb-foot .gb-close { width: auto; align-self: center; margin-top: 16u; }

.gb-banner { position: fixed; z-index: 3; left: 50%; top: 42%; transform: translate(-50%, -50%); width: max-content; max-width: 90vw; text-align: center; padding: 16u 28u; background: var(--gb-gold); border-radius: 12u; box-shadow: 0 6u 0 var(--gb-line); pointer-events: none; animation: gb-pop .5s steps(5) both, gb-settle 1ms steps(1) 2.6s forwards; }
.gb-banner strong { display: block; font: 600 30u/1.2 "Goals Pixel", ui-monospace, monospace; } .gb-banner.gb-settled { top: 12u; transform: translate(-50%, 0) scale(.6); transform-origin: top center; animation: none; }
.gb-confetti { position: fixed; inset: 0; background: transparent; z-index: 4; width: 100%; height: 100%; pointer-events: none; }
.gb-calm *, .gb-calm .gb-banner { animation: none !important; }
@keyframes gb-pop { from { transform: translate(-50%, -50%) scale(.2); } to { transform: translate(-50%, -50%) scale(1); } }
@keyframes gb-settle { to { top: 12u; transform: translate(-50%, 0) scale(.6); transform-origin: top center; } }
@keyframes gb-hop { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-18u); } } @keyframes gb-grow { from { width: var(--from); } }
@media (prefers-reduced-motion: reduce) { #goals-board * { animation: none !important; } }
@media (max-width: 540px) {
  .gb-page:not(.gb-stage) .gb-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; justify-items: start; }
  .gb-head .gb-close { grid-column: 2; grid-row: 1; }
  #goals-board .gb-head .gb-workout { grid-row: 2; grid-column: 1 / -1; justify-self: stretch; text-align: center; margin-left: 0; }
}
@media (max-width: 350px) { #goals-board .gb-trow { grid-template-columns: 108u minmax(0, 1fr) 112u; } .gb-week .gb-card.gb-many { flex-basis: 170u; } .gb-week .gb-card:not(.gb-many) { flex-basis: 82u; } #goals-board .gb-stamp { width: 44u; height: 44u; } }
@media (min-width: 900px) {
  .gb-page:not(.gb-stage) .gb-scene { height: 420u; } .gb-page:not(.gb-stage) .gb-park { background-position: center 34%; } .gb-page:not(.gb-stage) .gb-walker { top: 248u; left: 60u; } .gb-page:not(.gb-stage) .gb-oak { left: -20u; top: 130u; width: 234u; height: 219u; }
  .gb-page:not(.gb-stage) .gb-body { max-width: 1080px; margin-top: 24u; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); gap: 32u; align-items: start; } .gb-page:not(.gb-stage) .gb-year { margin-right: 0; padding-right: 0; margin-top: 0; }
}

#goals-board.gb-tv { --u: min(calc(100vw / 1280), calc(100vh / 720)); overflow: hidden; --gb-lip: #c9a98f; } .gb-tv .gb-page { min-height: 0; padding: 0; }
.gb-tv .gb-stage { position: absolute; left: 50%; top: 50%; width: 1280u; height: 720u; margin: -360u 0 0 -640u; background: #9cc43c; } .gb-tv .gb-scene { position: absolute; inset: 0; height: auto; } .gb-tv .gb-park { background-size: 1280u 853u; background-position: 0 -120u; }
.gb-tv .gb-road { position: absolute; inset: 0; background: ${TV_TRAIL} 0 0 / 100% 100% no-repeat; } .gb-tv .gb-oak { left: -58u; top: 22u; width: 195u; height: 183u; } .gb-tv .gb-maple { display: block; left: 1060u; top: 32u; width: 190u; height: 155u; } .gb-tv .gb-bench { display: block; left: 640u; top: 116u; width: 106u; height: 104u; }
.gb-tv .gb-badge { position: absolute; width: 58u; height: 58u; font-size: 20u; } .gb-tv .gb-walker { left: ${TV_START.x}u; top: ${TV_START.y}u; width: ${TV_PET}u; height: ${TV_PET}u; }
.gb-tv .gb-say { bottom: 157u; width: 250u; margin-left: -125u !important; } .gb-tv .gb-say.gb-beside { left: 160u; bottom: 112u; margin-left: 0 !important; width: auto; } .gb-tv .gb-say span { padding: 9u 17u; font-size: 20u; }
.gb-tv .gb-head { left: 24u; top: 18u; right: auto; } .gb-tv .gb-head h2 { padding: 7u 20u 9u !important; font-size: 38u; line-height: 1; border-radius: 8u; box-shadow: 0 6u 0 #5c3b24; }
.gb-tv .gb-body { position: absolute; left: 24u; right: 24u; top: 322u; height: 374u; max-width: none; margin: 0; padding: 0; gap: 16u; } .gb-tv .gb-card { box-shadow: 0 6u 0 var(--gb-lip); padding: 12u 16u; } .gb-tv .gb-name { font-size: 20u; } .gb-tv .gb-soft { font-size: 17u; white-space: nowrap; }
#goals-board.gb-tv .gb-run { flex: none; display: flex; align-items: center; gap: 18u; padding: 11u 18u; } .gb-tv .gb-run .gb-name { white-space: nowrap; } .gb-tv .gb-days { flex: 1; margin: 0; gap: 4u; } .gb-tv .gb-days i { border-radius: 5u; box-shadow: inset 0 0 0 2u var(--gb-lip); } .gb-tv .gb-days i.on { box-shadow: inset 0 0 0 2u var(--gb-line); background-image: ${PAW}; background-size: 68% 68%; background-position: center; background-repeat: no-repeat; }
.gb-tv .gb-grid { flex: 1; min-height: 0; display: grid; grid-template-columns: 350u 472u minmax(0, 1fr); gap: 16u; } .gb-tv .gb-grid > * { min-height: 0; overflow: hidden; } .gb-tv .gb-grid > .gb-col { overflow: visible; gap: 16u; } .gb-tv .gb-week { flex: 1; gap: 16u; } .gb-tv .gb-one { padding-left: 10u; padding-right: 10u; } .gb-tv .gb-week .gb-card.gb-many { flex: 100 1 200u; }
#goals-board.gb-tv .gb-stamp { width: 54u; height: 54u; } #goals-board.gb-tv .gb-stamp.on { background-size: 28u 28u; } .gb-tv .gb-tallycard { flex: 1; } .gb-tv .gb-dots { gap: 5u; } .gb-tv .gb-dots i { height: 26u; border-radius: 5u; } #goals-board.gb-tv .gb-kg { font-size: 34u; }
.gb-tv .gb-miles { display: flex; flex-direction: column; justify-content: space-between; gap: 5u; padding: 11u 18u 9u; } .gb-tv .gb-next { flex: 1; min-height: 0; display: flex; flex-flow: column wrap; align-content: flex-start; overflow: hidden; } .gb-next > * { width: 100%; max-height: 100%; overflow: hidden; } .gb-next > * + * { padding-top: 7u; }
.gb-next h3 { margin-bottom: 4u !important; font: 600 22u/1 "Goals Pixel", ui-monospace, monospace; } #goals-board.gb-tv .gb-ms { gap: 12u; min-height: 0; padding: 0; margin-top: 3u; font-size: 17u; line-height: 1.25; } .gb-tv .gb-check { width: 19u; height: 19u; margin-top: 1u; border-radius: 5u; }
.gb-tv .gb-text, .gb-tv .gb-checkin p { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; } .gb-tv .gb-checkin { flex: none; border-top: 2u solid #eee2d5; padding-top: 8u; } .gb-tv .gb-checkin h3 { font-size: 18u; line-height: 1.2; } .gb-tv .gb-checkin p { margin-top: 2u !important; font-size: 17u; line-height: 1.3; }
.gb-tv .gb-targets { padding: 10u 18u; display: flex; flex-direction: column; justify-content: space-between; } #goals-board.gb-tv .gb-trow { min-height: 0; padding: 0; grid-template-columns: 118u minmax(0, 1fr) 118u; font-size: 17u; line-height: 1.2; } .gb-tv .gb-bar { height: 10u; } .gb-tv .gb-num { font-size: 15u; } .gb-tv .gb-num b { font-size: 20u; }
.gb-tallies { border-top: 2u solid #eee2d5; padding-top: 6u; display: flex; justify-content: space-between; gap: 12u; font-size: 16u; line-height: 1.2; } .gb-tallies b { color: var(--gb-navy); white-space: nowrap; }
`);
let boardStyled = false;
// art(name) gives the address of a file in assets/goals; without it the board draws on plain colours.
export function addBoardStyles(doc, art = null) {
  if (boardStyled || !doc.body) return;
  const style = doc.createElement("style"); style.textContent = boardCss(art); doc.body.append(style); boardStyled = true;
}

const live = new WeakMap();  // root -> { pet, start, cheer, cheerNow, stopped, fx, confetti, confettiAt, banner, bannerAt }: loops stop when their token is replaced

// Moves and draws the pet until the board closes or is drawn again. Her place on the path is kept across redraws, so a tap does not send her home.
function strollLoop(st, { root, scene, walker, canvas, say, line, pet, tv, calm, cheer }) {
  const ctx = canvas.getContext?.("2d"), clips = Array.isArray(pet?.clips) ? pet.clips : [], frames = (name) => {
    const clip = clips.find((c) => c.name === name) ?? clips.find((c) => c.name === "idle") ?? clips[0];
    return (clip?.slots?.find((s) => s.facing === "SE") ?? clip?.slots?.[0])?.frames ?? [];
  };
  const walk = frames("walk"), rest = frames("happy"), mine = ++st.pet;
  if (cheer) st.cheerNow = true;
  let shown = "";
  const draw = (t) => {
    if (st.pet !== mine || root.hidden) return;
    st.start ??= t;
    if (st.cheer > 0 && st.cheer <= t) { st.start += t - st.stopped; st.cheer = 0; }  // walk on from where she stopped
    if (st.cheerNow) { if (!st.cheer) st.stopped = t; st.cheer = t + 2600; st.cheerNow = false; }
    const cheering = !calm && st.cheer > 0;
    const span = tv ? TV_PATH.at(-1)[0] : Math.max(60, Math.min(900, (scene.clientWidth || 390) - 176)), goMs = tv ? 20000 : (span / 37) * 1000;
    const at = petWalk(calm ? 0 : (cheering ? st.stopped : t) - st.start, { goMs, restMs: tv ? 6000 : 3000 }), walking = at.walking && !cheering;
    const list = walking ? walk : rest, i = calm ? 0 : Math.floor(t / (walking ? 120 : 200)) % (list.length || 1), key = `${walking}${i}`;
    if (ctx && pet?.image && list[i] && key !== shown) {
      const r = list[i]; shown = key;
      ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.imageSmoothingEnabled = false; ctx.drawImage(pet.image, r[0], r[1], r[2], r[3], 0, 0, canvas.width, canvas.height);
    }
    const p = tv ? tvPathAt(at.x) : { x: at.x * span, y: 0 };
    walker.style.transform = `translate(calc(var(--u) * ${p.x.toFixed(1)}), calc(var(--u) * ${p.y.toFixed(1)}))`;
    canvas.style.transform = at.left ? "scaleX(-1)" : "none";
    const text = cheering || cheer && calm ? CHEER : at.say === null ? "" : PET_LINES[at.say % PET_LINES.length];
    if (line.textContent !== text) line.textContent = text;
    if (say.hidden !== !text) say.hidden = !text;
    say.setAttribute("class", `gb-say${tv && at.x < 0.2 ? " gb-beside" : ""}`);
    if (!calm && typeof requestAnimationFrame === "function") requestAnimationFrame(draw);
  };
  draw(globalThis.performance?.now?.() ?? 0);
}

// Square pixel confetti for about two seconds.
function confettiLoop(st, canvas, colors) {
  const ctx = canvas.getContext?.("2d");
  if (!ctx || typeof requestAnimationFrame !== "function") return;
  const w = canvas.width, h = canvas.height, mine = ++st.fx, size = Math.max(6, Math.round(Math.min(w, h) / 70));
  const bits = Array.from({ length: 120 }, (_, i) => ({ x: Math.random() * w, y: -Math.random() * h * 0.4, vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 4, c: colors[i % colors.length] }));
  let start = null;
  const frame = (t) => {
    if (st.fx !== mine) return;
    start ??= t;
    ctx.clearRect(0, 0, w, h);
    if (t - start > 2000) return;
    for (const b of bits) { b.x += b.vx; b.y += b.vy; b.vy += 0.08; ctx.fillStyle = b.c; ctx.fillRect(Math.round(b.x / size) * size, Math.round(b.y / size) * size, size, size); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

export function stopBoard(root) {
  const st = live.get(root);
  if (st) { st.pet++; st.fx++; st.start = null; st.cheer = 0; st.cheerNow = false; st.confetti = null; st.banner = null; }
}

const GOAL_COLORS = ["var(--gb-gold-ink)", "var(--gb-navy)", "var(--gb-green)", "#b0532f"];
const shortDay = (day) => `${GOAL_MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)} ${Number(day.slice(8))}`;
const longDay = (day) => `${GOAL_MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8))}`;
// "Pro AI user and builder" is "Pro AI" in the colour key; a TV drops the detail after a bracket or semicolon.
const shortTitle = (title) => (title.length <= 16 ? title : title.split(/\s+/).slice(0, 2).join(" "));
const headline = (text) => { const cut = text.split(/\s*[;(]/)[0].trim(); return cut.length >= 12 ? cut : text; };
// A plain count from 0 ("Hard projects shipped", 0 of 4) reads better without a bar.
const isCount = (t) => t.kind !== "lift" && t.start === 0 && !t.unit && !t.lower;
// The days this week that count for a weekly habit, oldest first, whether from its log or from TrueCoach.
function weekDays(h, entries, today) {
  const from = weekStart(today), inWeek = (d) => DAY.test(d ?? "") && goalDays(d) >= from && goalDays(d) <= today;
  return [...new Set([...h.log, ...(h.source === "truecoach" && Array.isArray(entries) ? entries.map((e) => e?.day) : [])].filter(inWeek))].sort();
}

// Draws the board into root and returns the snapshot it showed. editable adds the controls (actions below); display (a TV) is one fixed screen without any.
// actions: { workout(), habit(id) (toggle today), weigh(id, kg|null) (today's reading, or null to remove it), milestone(goalId, month, index), target(goalId, targetId, { current, target }), addMilestone(goalId, month, text), close() }
export function renderBoard(doc, root, { raw, entries = [], today, editable = false, display = false, busy = false, status = "", actions = {}, prevSnapshot = null, reducedMotion = false, petName = "", pet = null, art = null, now = Date.now() } = {}) {
  addBoardStyles(doc, art);
  const g = normalizeGoals(raw), day = goalDay(today), month = day.slice(0, 7), edit = editable && !display;
  const snap = goalsSnapshot(raw, entries, today), events = goalsChanges(prevSnapshot, snap);
  const make = (tag, cls, content) => { const e = doc.createElement(tag); if (cls) e.setAttribute("class", cls); if (content !== undefined) e.textContent = content; return e; };
  const set = (e, attrs) => { for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const add = (e, ...kids) => { e.append(...kids.filter(Boolean)); return e; };
  const lock = (e) => { if (busy) e.disabled = true; return e; };
  const button = (cls, label, onClick, content) => { const b = set(make("button", cls, content), { type: "button", ...(label ? { "aria-label": label } : {}) }); b.addEventListener("click", onClick); return lock(b); };
  const field = (label, attrs, value = "") => { const l = make("label", "", label), i = lock(set(make("input"), attrs)); i.value = String(value); l.append(i); return [l, i]; };
  const numberOf = (input) => (String(input.value ?? "").trim() === "" ? NaN : Number(input.value));
  const st = live.get(root) ?? { pet: 0, start: null, cheer: 0, cheerNow: false, stopped: 0, fx: 0, confetti: null, confettiAt: 0, banner: null, bannerAt: 0 };
  live.set(root, st);
  const calm = reducedMotion === true;
  root.setAttribute("class", [calm ? "gb-calm" : "", display ? "gb-tv" : ""].filter(Boolean).join(" "));
  root.setAttribute("tabindex", "-1");
  const colorOf = new Map(g.goals.map((goal, i) => [goal.id, GOAL_COLORS[i % GOAL_COLORS.length]]));

  // The park: sign, Close, and the pet out for a stroll
  const title = g.title ? (/goal/i.test(g.title) ? g.title : `${g.title} goals`) : "Goals", head = make("div", "gb-head"), scene = make("div", "gb-scene");
  head.append(set(make("h2", "gb-sign", title), { id: "goals-heading" }));
  const closeButton = () => { const b = set(make("button", "gb-close", "Close"), { type: "button" }); b.addEventListener("click", () => actions.close?.()); return b; };
  const workoutButton = (extra = "") => button("gb-btn gb-save" + extra, "Log workout", actions.workout, "Log workout");
  if (edit && actions.workout) head.append(workoutButton(" gb-workout"));
  if (!display) head.append(closeButton());
  const empty = !g.goals.length && !g.habits.length;
  const statusEl = set(make("p", "gb-status", status || (empty ? "No goals yet. Add them with Claude through the Zucchini Home MCP server." : "")), { role: "status" });
  const walker = set(make("div", "gb-walker"), { role: "img", "aria-label": `${petName || "Your pet"} out for a walk` }), hopper = make("div", events.length && !calm ? "gb-hop" : ""), canvas = make("canvas", "gb-pet"), say = make("p", "gb-say"), line = make("span");
  canvas.width = canvas.height = 72; hopper.append(canvas); say.append(line); walker.append(hopper, say);
  const prop = (name) => set(make("div", `gb-prop gb-${name}`), { "aria-hidden": "true" });
  scene.append(set(make("div", "gb-park"), { "aria-hidden": "true" }));
  // Months: every month that has a milestone. The marked one is this month, or the next with something in it.
  const months = [...new Set(g.goals.flatMap((goal) => goal.milestones.map((m) => m.month)))].sort(), here = months.find((m) => m >= month) ?? months.at(-1);
  const badge = (mm) => set(make("div", `gb-badge${mm === here ? " on" : ""}`, GOAL_MONTHS[Number(mm.slice(5)) - 1].slice(0, 3)), { title: monthTitle(mm) });
  if (display) {
    const year = here?.slice(0, 4) ?? String(g.year ?? day.slice(0, 4));
    scene.append(set(make("div", "gb-road"), { "aria-hidden": "true" }), prop("maple"), prop("oak"), prop("bench"));
    for (let i = 0; i < 12; i++) { const b = badge(`${year}-${String(i + 1).padStart(2, "0")}`), at = tvMonth(i); b.style.left = `calc(var(--u) * ${at.x - 29})`; b.style.top = `calc(var(--u) * ${at.y - 29})`; scene.append(b); }
  } else scene.append(prop("oak"));
  scene.append(walker, head, statusEl);

  // Habits: a bar of days for a streak, stamps for this week, a tally of weigh-ins
  const runs = [], weeks = [], tallies = [];
  for (const h of g.habits) {
    const kind = habitKind(h), top = make("div", "gb-top"), name = make("h3", "gb-name", h.label);
    if (kind === "streak") {
      const p = habitProgress(h, entries, today), broke = p.count === 0 && h.log.some((d) => goalDays(d) < today), tap = edit && !!actions.habit;
      const text = p.met ? `${p.count} days in a row. Done!` : p.count === 0 ? (broke ? "Start again today" : "Start today") : `Day ${p.count} of ${p.of}${tap && !p.today ? ". Tap for today" : ""}`;
      const label = `${h.label}: ${p.count} of ${p.of} days in a row`, tile = tap ? button("gb-card gb-run", `${label}. ${p.today ? "Today is logged. Tap to undo" : "Tap to log today"}`, () => actions.habit(h.id)) : set(make("section", "gb-card gb-run"), { "aria-label": label });
      if (tap) tile.setAttribute("aria-pressed", String(p.today));
      const cells = Math.min(p.of, 30), on = Math.min(cells, p.count && Math.max(1, Math.floor((p.count / p.of) * cells))), bar = set(make("span", "gb-days"), { style: `grid-template-columns: repeat(${cells}, minmax(0, 1fr))`, "aria-hidden": "true" });
      for (let i = 0; i < cells; i++) bar.append(make("i", i < on ? "on" : ""));
      const words = make("span", "gb-soft", text), nameEl = make("span", "gb-name", h.label);
      if (display) tile.append(nameEl, bar, words); else { top.append(nameEl, words); tile.append(top, bar); }
      runs.push(tile);
    } else if (kind === "tally") {
      const tally = habitTally(h, today), logged = h.log.includes(day), unit = h.unit || "kg", tile = set(make("section", "gb-card gb-tallycard"), { "aria-label": `${h.label}: ${tally.count} of ${tally.of} days` });
      top.append(name, make("span", "gb-soft", tally.since ? `${tally.count} of ${tally.of} days since ${shortDay(tally.since)}` : "Starts with the first one"));
      // The last sixteen days at most, so the squares stay two rows however long it runs.
      const dots = set(make("div", "gb-dots"), { "aria-hidden": "true" }), days = new Set(h.log), shown = Math.min(16, tally.since ? tally.of : 16);
      for (let i = shown - 1; i >= 0; i--) dots.append(make("i", days.has(goalDay(today - i)) ? "on" : ""));
      const last = Object.keys(h.values).filter((d) => d <= day).sort().at(-1), row = make("div", "gb-weigh"), weigh = edit && !!actions.weigh;
      let form = null, input = null;
      if (weigh) {
        form = make("form", "gb-form"); form.hidden = logged;
        let l; [l, input] = field(`Today (${unit})`, { type: "number", inputmode: "decimal", step: "0.1", min: "20", max: "300", "aria-label": `${h.label} today (${unit})` });
        const submit = (ev) => { ev?.preventDefault?.(); const n = numberOf(input); if (Number.isFinite(n) && n >= 20 && n <= 300) actions.weigh(h.id, n); else input.focus?.(); };
        const save = lock(set(make("button", "gb-btn gb-save", "Save"), { type: "submit", "aria-label": `Log ${h.label} today` }));
        form.addEventListener("submit", submit); save.addEventListener("click", submit);
        add(form, l, save, logged && button("gb-btn", `Remove ${h.label} today`, () => actions.weigh(h.id, null), "Undo today"));
      }
      let kg = null;
      if (last) {
        const text = `${h.values[last]} ${unit}, ${last === day ? "today" : shortDay(last)}`;
        kg = weigh ? button("gb-kg", `${text}. Change today's weight`, () => { form.hidden = !form.hidden; kg.setAttribute("aria-expanded", String(!form.hidden)); if (!form.hidden) input.focus?.(); }) : set(make("div", "gb-kg"), { "aria-label": text });
        if (weigh) {
          kg.setAttribute("aria-expanded", String(!form.hidden));
          if (logged) kg.append(make("small", "", "Edit"));
        }
        kg.append(make("span", "", String(h.values[last])), make("small", "", unit));
      } else if (weigh && logged) kg = button("gb-btn", "", () => { form.hidden = !form.hidden; }, "Logged today");
      add(row, dots, kg); add(tile, top, row, form);
      tallies.push(tile);
    } else {
      const days = weekDays(h, entries, today), byHand = h.log.includes(day) && !(h.source === "truecoach" && entries?.some(e => e.day === day)), one = h.per_week === 1, tile = set(make("section", `gb-card ${one ? "gb-one" : "gb-many"}`), { "aria-label": `${h.label}: ${days.length} of ${h.per_week} this week` });
      add(top, name, !one && make("span", "gb-soft", `${days.length} of ${h.per_week}`));
      const stamps = make("div", "gb-stamps"), filled = Math.min(days.length, h.per_week), todayIn = days.at(-1) === day;
      for (let i = 0; i < h.per_week; i++) {
        const on = i < filled, mine = on && i === filled - 1 && todayIn && byHand, cls = `gb-stamp${on ? " on" : ""}`;
        if (edit && actions.habit && (mine || (!on && !todayIn))) { const b = button(cls, `${on ? "Remove" : "Log"} ${h.label} today`, () => actions.habit(h.id)); b.setAttribute("aria-pressed", String(on)); stamps.append(b); }
        else stamps.append(set(make("span", cls), { "aria-hidden": "true" }));
      }
      tile.append(top, stamps);
      if (h.id === "gym" && edit && actions.workout) {
        const log = workoutButton();
        log.style.marginTop = "10px"; log.style.width = "100%"; tile.append(log);
      }
      weeks.push(tile);
    }
  }
  const weekRow = weeks.length ? add(set(make("div", "gb-week"), { role: "group", "aria-label": "This week" }), ...weeks) : null;

  // Targets
  const targetRow = (goal, t) => {
    const { current, pct } = targetProgress(t, entries), key = `${goal.id}|${t.id || t.label}`, was = prevSnapshot?.targets?.[key], can = edit && !!actions.target, count = isCount(t);
    const plain = (v) => String(Math.round(v * 10) / 10), nowText = current === null ? "-" : plain(current), box = make("div", "gb-target");
    const full = `${t.label}: ${current === null ? "no result yet" : goalAmount(current, t.unit)} toward ${goalAmount(t.target, t.unit)}${pct === null ? "" : `, ${pct}%`}`;
    const num = make("span", "gb-num"); num.append(make("b", "", nowText), make("span", "", count ? ` of ${plain(t.target)}` : ` → ${t.unit === "reps" ? plain(t.target) : goalAmount(t.target, t.unit)}`));
    const bar = make("span", "gb-bar"), fill = make("i"); fill.style.width = `${pct ?? 0}%`;
    if (was && finite(was.pct) && finite(pct) && was.pct < pct && !calm) { fill.setAttribute("class", "gb-grow"); fill.setAttribute("style", `width: ${pct}%; --from: ${was.pct}%`); }
    bar.append(fill);
    const kids = count ? [make("span", "", t.label), num] : [make("span", "", t.label), bar, num], cls = `gb-trow${count ? " gb-tally" : ""}`;
    if (!can) { box.append(set(add(make("div", cls), ...kids), { role: "group", "aria-label": full })); return box; }
    const form = make("form", "gb-form"), dated = t.kind === "lift" || isMeasured(t), attrs = (what) => ({ type: "number", inputmode: "decimal", step: "any", "aria-label": `${t.label} ${what}` });
    form.hidden = true;
    // A lift's or a measurement's first box logs today's result and starts empty; a plain number shows what it is now.
    const [l1, cIn] = field(dated ? "Log today" : "Current", attrs(dated ? "today" : "current"), dated ? "" : current ?? ""), [l2, tIn] = field("Target", attrs("target"), t.target);
    const row = add(button(cls, `${full}. Edit`, () => { form.hidden = !form.hidden; row.setAttribute("aria-expanded", String(!form.hidden)); }), ...kids); row.setAttribute("aria-expanded", "false");
    const save = lock(set(make("button", "gb-btn gb-save", "Save"), { type: "submit", "aria-label": `Save ${t.label}` })), lastM = dated ? t.log?.at(-1) : null;
    const submit = (ev) => { ev?.preventDefault?.(); actions.target(goal.id, t.id || t.label, { current: numberOf(cIn), target: numberOf(tIn) }); };
    form.addEventListener("submit", submit); save.addEventListener("click", submit);
    form.append(make("p", "gb-soft", [t.note, lastM ? `Last logged: ${goalAmount(lastM.value, t.unit)}, ${shortDay(lastM.day)}` : ""].filter(Boolean).join(" · ")), l1, l2, save);
    box.append(row, form);
    return box;
  };
  const targets = make("section", "gb-card gb-targets"), withTargets = g.goals.filter((goal) => goal.targets.length);
  if (display) {
    const all = withTargets.flatMap((goal) => goal.targets.map((t) => [goal, t])), counts = all.filter(([, t]) => isCount(t)), bars = all.filter(([, t]) => !isCount(t)).slice(0, 9);
    for (const [goal, t] of bars) targets.append(targetRow(goal, t));
    if (counts.length) {
      const foot = make("div", "gb-tallies");
      for (const [, t] of counts.slice(0, 2)) { const c = make("span", "", `${t.label.replace(/^Hard projects/, "Projects").replace(/^Things others/, "Others")} `); c.append(make("b", "", `${targetProgress(t, entries).current ?? 0}/${t.target}`)); foot.append(c); }
      targets.append(foot);
    }
  } else for (const goal of withTargets) targets.append(make("h3", "gb-goal", goal.title), ...goal.targets.map((t) => targetRow(goal, t)));

  // Milestones: { goal, m, i } where i counts within the goal's own month, the way the milestone action wants it
  const inMonth = (mm) => g.goals.flatMap((goal) => goal.milestones.filter((m) => m.month === mm).map((m, i) => ({ goal, m, i })));
  const item = ({ goal, m, i }, words = m.text) => {
    const tap = edit && !!actions.milestone, li = make("li", `gb-ms${tap ? " gb-tap" : ""}${m.done ? " gb-done" : ""}`), kids = [set(make("span", "gb-check"), { style: `--c: ${colorOf.get(goal.id)}`, "aria-hidden": "true" }), make("span", "gb-text", words)];
    if (tap) { const b = add(button("", "", () => actions.milestone(goal.id, m.month, i)), ...kids); b.setAttribute("aria-pressed", String(m.done)); li.append(b); } else li.append(...kids);
    return li;
  };
  const lastCheckin = g.checkins.at(-1), checkin = lastCheckin ? make("section", `gb-checkin${display ? "" : " gb-card"}`) : null;
  if (checkin) { const h = make("h3", "", "Latest check-in "); h.append(make("span", "gb-soft", longDay(lastCheckin.day))); checkin.append(h, make("p", "", lastCheckin.note)); }

  const page = make("div", `gb-page${display ? " gb-stage" : ""}`), body = make("div", "gb-body");
  if (display) {
    // A TV cannot scroll: what is still open this month and next, as much as fits, with the check-in under it.
    const miles = make("section", "gb-card gb-miles"), next = make("div", "gb-next"), open = months.filter((mm) => mm >= month).map((mm) => [mm, inMonth(mm).filter(({ m }) => !m.done)]).filter(([, l]) => l.length).slice(0, 3);
    for (const [mm, list] of open) { const block = make("div"); block.append(make("h3", "", GOAL_MONTHS[Number(mm.slice(5)) - 1]), add(make("ul"), ...list.map((x) => item(x, headline(x.m.text))))); next.append(block); }
    if (!open.length) next.append(make("p", "gb-soft", months.length ? "Every milestone is done!" : "No milestones yet."));
    add(miles, next, checkin);
    const left = add(make("div", "gb-col"), weekRow, ...tallies), grid = make("div", "gb-grid"); grid.append(left, miles, targets);
    add(body, ...runs, !empty && grid);
    page.append(scene, body);
  } else {
    const left = add(make("div", "gb-col"), ...runs, weekRow, ...tallies, withTargets.length && targets), yearEl = make("section", "gb-year");
    if (g.goals.length) {
      const bar = make("div", "gb-yearhead"), key = make("p", "gb-key");
      yearEl.append(set(make("div", "gb-trail"), { "aria-hidden": "true" })); bar.append(make("h3", "gb-sign", "The year ahead"));
      for (const goal of g.goals) { const k = make("span"); k.append(set(make("i"), { style: `--c: ${colorOf.get(goal.id)}` }), make("span", "", shortTitle(goal.title))); key.append(k); }
      let formCard = null;
      if (edit && actions.addMilestone) {
        const form = make("form", "gb-form"), note = make("p", "gb-soft"), [lt, tIn] = field("New milestone", { type: "text", maxlength: "200", placeholder: "What to finish", "aria-label": "Milestone" }), [lm, mIn] = field("Month", { type: "month", placeholder: "YYYY-MM", "aria-label": "Month" }, here > month ? here : month);
        const lg = make("label", "", "Goal"), pick = lock(set(make("select"), { "aria-label": "Goal" })), save = lock(set(make("button", "gb-btn gb-save", "Save"), { type: "submit" }));
        for (const goal of g.goals) { const o = make("option", "", goal.title); o.value = goal.id; pick.append(o); }
        pick.value = g.goals[0].id; lg.append(pick); for (const l of [lt, lg]) l.setAttribute("style", "flex-basis: 100%");
        const submit = (ev) => {
          ev?.preventDefault?.();
          const text = String(tIn.value ?? "").trim(), mm = String(mIn.value ?? "").trim(), goal = g.goals.find((x) => x.id === pick.value) ?? g.goals[0];
          if (!MONTH.test(mm) || !text || text.length > 200 || goal.milestones.length >= 60) { note.textContent = goal.milestones.length >= 60 ? "This goal already has 60 milestones." : "Enter a month like 2027-03 and up to 200 characters."; return; }
          actions.addMilestone(goal.id, mm, text);
        };
        form.addEventListener("submit", submit); save.addEventListener("click", submit);
        add(form, lt, g.goals.length > 1 && lg, lm, save, note);
        formCard = make("div", "gb-card gb-addform"); formCard.hidden = true; formCard.append(form);
        const open = button("gb-addbtn", "Add milestone", () => { formCard.hidden = !formCard.hidden; open.setAttribute("aria-expanded", String(!formCard.hidden)); if (!formCard.hidden) tIn.focus?.(); }, "Add");
        open.setAttribute("aria-expanded", "false"); bar.append(open);
      }
      add(yearEl, bar, formCard, g.goals.length > 1 && key);
      const sway = [6, 16, 30, 20];
      months.forEach((mm, n) => {
        const row = set(make("div", "gb-month"), { role: "group", "aria-label": monthTitle(mm) }), side = make("div"), cardEl = make("div", "gb-card");
        side.style.paddingLeft = `${sway[n % 4]}px`; side.append(badge(mm)); cardEl.append(add(make("ul"), ...inMonth(mm).map((x) => item(x)))); row.append(side, cardEl); yearEl.append(row);
      });
      if (!months.length) yearEl.append(make("p", "gb-key", "No milestones yet."));
    }
    add(body, left, g.goals.length && yearEl);
    page.append(scene, body);
    if (!empty) page.append(add(make("div", "gb-foot"), checkin, closeButton()));
  }

  // Banner and confetti for the moment a milestone, best or finished week lands
  const big = events.find((e) => e.kind === "milestone") ?? events.find((e) => e.kind === "best") ?? events.find((e) => e.kind === "week");
  if (big) {
    const [first, sub] = big.kind === "milestone" ? ["Milestone unlocked!", big.text] : big.kind === "best" ? ["New best!", `${big.label} ${goalAmount(big.value, big.unit)}`] : ["Week done!", ""];
    st.banner = { headline: first, sub }; st.bannerAt = now;
    if (!calm) {
      const c = make("canvas", "gb-confetti"); c.width = globalThis.innerWidth || 800; c.height = globalThis.innerHeight || 600; c.setAttribute("aria-hidden", "true");
      st.confetti = c; st.confettiAt = now;
    } else st.confetti = null;
  }
  const kids = [page];
  if (big) { kids.push(banner(make, st, calm, false)); if (st.confetti) { kids.push(st.confetti); confettiLoop(st, st.confetti, ["#c2471a", "#47774c", "#e5b65b", "#203653", "#80543a"]); } }
  else if (st.banner && now - st.bannerAt < 8000) { kids.push(banner(make, st, calm, true)); if (st.confetti && now - st.confettiAt < 2500) kids.push(st.confetti); }
  root.replaceChildren(...kids);
  strollLoop(st, { root, scene, walker, canvas, say, line, pet, tv: display, calm, cheer: events.length > 0 });
  return snap;
}

function banner(make, st, calm, settled) {
  const b = make("div", `gb-banner${settled || calm ? " gb-settled" : ""}`); b.setAttribute("role", "status");
  b.append(make("strong", "", st.banner.headline)); if (st.banner.sub) b.append(make("span", "", st.banner.sub));
  return b;
}
