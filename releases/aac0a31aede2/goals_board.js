// The Goals board (docs/GOALS.md): a full-screen pixel-art view of the goals document, readable from across a room and editable on a phone.
// Pure functions (pace, streak, snapshots, changes, the pet's mood, edits, the TV schedule) plus a renderer. The DOM is passed in so tests can use a double.
import { normalizeGoals, habitWeek, habitProgress, habitKind, habitTally, targetProgress, weekStart, goalDay, goalDays, goalsSummary, monthTitle, goalAmount, GOAL_MONTHS, WEIGH_IN_HABIT } from "./goals.js";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const word = (n) => WORDS[n] ?? String(n);
const finite = (v) => typeof v === "number" && Number.isFinite(v);

// "met", "on-track", "behind" or "at-risk" for one habit: count days so far this week against how many days are left.
export function habitPace(h, count, today) {
  const elapsed = today - weekStart(today) + 1;
  if (count >= h.per_week) return "met";
  if (h.per_week - count > 8 - elapsed) return "at-risk";
  if (count < Math.floor((h.per_week * elapsed) / 7)) return "behind";
  return "on-track";
}

// Consecutive Monday-Sunday weeks in which every weekly habit met its per_week, counting back from last week, plus this week once it is complete.
// Streak habits (days in a row) and the weigh-in tally have no weekly count and stay out of it.
export function habitStreak(raw, entries, today) {
  const habits = normalizeGoals(raw).habits.filter((h) => habitKind(h) === "week");
  if (!habits.length) return 0;
  const complete = (day) => habits.every((h) => habitWeek(h, entries, day) >= h.per_week);
  let n = 0;
  for (let start = weekStart(today) - 7; n < 104 && complete(start + 6); start -= 7) n++;
  return complete(today) ? Math.min(104, n + 1) : n;
}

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

// Events between two snapshots, in the order the pet should care about them: milestones, bests, habits, a finished week.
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

// What the pet does and says. An event wins, then a finished week, then a week that is slipping, else the next milestone.
export function petMood(raw, entries, today, events = []) {
  const g = normalizeGoals(raw), streak = habitStreak(raw, entries, today);
  const week = g.habits.filter((h) => habitKind(h) === "week").map((h) => { const count = habitWeek(h, entries, today); return { h, count, pace: habitPace(h, count, today) }; });
  const pick = (kind) => events.find((e) => e.kind === kind);
  const event = pick("milestone") ?? pick("best") ?? pick("week") ?? pick("habit");
  const done = week.length > 0 && week.every((w) => w.pace === "met");
  if (event) {
    const line = event.kind === "milestone" ? "Milestone unlocked!"
      : event.kind === "best" ? `New best: ${event.label} ${goalAmount(event.value, event.unit)}`
      : event.kind === "week" ? `Week done. Streak ${streak}.`
      : event.streak ? (event.count >= event.per_week ? `${event.label}: ${event.count} days. You did it!` : `${event.label}: day ${event.count} of ${event.per_week}.`)
      : event.tally ? `${event.label} logged. ${event.count} of ${event.per_week} days.`
      : `${event.label} logged. ${event.count}/${event.per_week} this week.`;
    return { clip: "happy", facing: "SE", hop: true, line };
  }
  if (done) return { clip: "happy", facing: "SE", hop: false, line: `Week done. Streak ${streak}.` };
  const slipping = week.filter((w) => w.pace === "behind" || w.pace === "at-risk")
    .sort((a, b) => (b.h.per_week - b.count) - (a.h.per_week - a.count) || (a.pace === "at-risk" ? -1 : 1) - (b.pace === "at-risk" ? -1 : 1))[0];
  if (slipping) return { clip: "sit", facing: "SE", hop: false, line: `${slipping.h.label} ${slipping.count}/${slipping.h.per_week}. ${word(slipping.h.per_week - slipping.count)} more by Sunday?` };
  const next = goalsSummary(raw, entries, today).next;
  return { clip: "idle", facing: "SE", hop: false, line: next ? `Next up: ${next.text}` : "All caught up." };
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
  if (finite(current) && current > 0 && t.kind === "lift" && /^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) {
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

// ---------------------------------------------------------------- drawing

const STEP = "polygon(0 4px, 4px 4px, 4px 0, calc(100% - 4px) 0, calc(100% - 4px) 4px, 100% 4px, 100% calc(100% - 4px), calc(100% - 4px) calc(100% - 4px), calc(100% - 4px) 100%, 4px 100%, 4px calc(100% - 4px), 0 calc(100% - 4px))";
const BOARD_CSS = `#goals-board { --gb-warn: #c2471a; --gb-ok: #47774c; --gb-gold: #e5b65b; --gb-text: clamp(15px, 2.6vmin, 40px); position: fixed; inset: 0; z-index: 40; display: flex; flex-direction: column; gap: 1.6vmin; padding: 2vmin 3vmin; overflow: hidden; background: var(--bg); color: var(--ink); font: 800 var(--gb-text)/1.25 ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
#goals-board[hidden] { display: none; } #goals-board * { box-sizing: border-box; } #goals-board button, #goals-board input { border-radius: 0; font: inherit; color: var(--ink); }
.gb-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 2vmin; } .gb-head h2 { margin: 0; font-size: clamp(26px, 6vmin, 96px); line-height: 1; letter-spacing: .02em; }
.gb-close { min-height: 44px; padding: 0 2.4vmin; cursor: pointer; background: var(--frame); border: 4px solid var(--ink); clip-path: ${STEP}; }
.gb-grid { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.25fr) minmax(0, 1fr); gap: 2vmin; }
.gb-col { min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 1.6vmin; align-items: stretch; }
.gb-card { --c: var(--ink); padding: 1.2vmin 1.8vmin; background: var(--frame); border: 4px solid var(--c); clip-path: ${STEP}; flex: none; }
.gb-card h3 { margin: 0 0 .8vmin; font-size: 1em; letter-spacing: .08em; text-transform: uppercase; color: var(--coin); } .gb-card h4 { margin: 1vmin 0 .4vmin; font-size: 1em; color: var(--muted); }
.gb-muted { color: var(--muted); font-weight: 700; } .gb-row { display: flex; align-items: baseline; justify-content: space-between; gap: 1.4vmin; }
.gb-status { flex: none; min-height: 0; margin: 0; color: var(--muted); } .gb-status:empty { display: none; }
.gb-s-pet { order: 0; } .gb-s-habits { order: 1; } .gb-s-miles { order: 2; } .gb-s-targets { order: 3; } .gb-s-next { order: 4; } .gb-s-rest { order: 5; } .gb-s-checkin { order: 6; }
.gb-petbox { display: flex; flex-direction: column; align-items: center; gap: 1.4vmin; } .gb-habits { display: flex; flex-direction: column; gap: 1.6vmin; }
.gb-pet-wrap { display: flex; flex-direction: column; align-items: center; gap: 0; flex: none; width: 100%; }
.gb-bubble { width: 100%; text-align: center; padding: 1.4vmin 2vmin; font-size: 1.1em; } .gb-tail { position: relative; z-index: 1; margin-top: -4px; }
.gb-pet { display: block; background: transparent; image-rendering: pixelated; max-width: 100%; height: auto; } .gb-hopper { display: inline-block; } .gb-hop { animation: gb-hop .9s steps(6) 2; }
.gb-streak { display: flex; align-items: center; gap: 1.4vmin; width: 100%; } .gb-streak b { font-size: 1.2em; }
.gb-sprite { position: relative; display: inline-block; flex: none; } .gb-sprite i { position: absolute; left: 0; top: 0; background: transparent; }
.gb-flame { position: relative; flex: none; } .gb-flame .gb-sprite { position: absolute; left: 0; top: 0; } .gb-f1 { animation: gb-f1 .8s steps(1) infinite; } .gb-f2 { animation: gb-f2 .8s steps(1) infinite; }
.gb-habit { display: flex; flex-direction: column; gap: .8vmin; } .gb-habit.gb-met { background: var(--navy); color: var(--frame); --c: var(--navy); }
.gb-habit.gb-behind, .gb-habit.gb-at-risk { --c: var(--gb-warn); } .gb-habit .gb-name { font-size: 1.25em; } .gb-count { font-size: 1.6em; font-variant-numeric: tabular-nums; line-height: 1; }
.gb-boxes { display: flex; flex-wrap: wrap; gap: .5vmin; } .gb-box { display: grid; place-items: center; width: 1.9em; height: 1.9em; border: 3px solid currentColor; } .gb-box.on { background: var(--gb-gold); border-color: var(--ink); color: var(--ink); }
.gb-pace { font-size: .85em; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; } .gb-at-risk .gb-pace, .gb-behind .gb-pace { color: var(--gb-warn); }
.gb-log { align-self: flex-start; min-height: 44px; padding: 0 2vmin; cursor: pointer; background: var(--frame); border: 3px solid var(--ink); } .gb-log[aria-pressed="true"] { background: var(--gb-gold); }
.gb-weigh { display: flex; align-items: center; gap: 1vmin; } .gb-weigh-in { width: 6em; min-height: 44px; padding: 0 1vmin; background: var(--frame); border: 3px solid var(--ink); }
.gb-kg { font-weight: 700; font-variant-numeric: tabular-nums; } .gb-last { margin: .4vmin 0 0; font-size: .85em; } .gb-measure { margin-top: .6vmin; }
.gb-goal-title { margin: 1.6vmin 0 .6vmin; padding: .2vmin 0 .2vmin 1.2vmin; font-size: 1.05em; color: var(--ink); letter-spacing: .08em; text-transform: uppercase; border-left: 6px solid var(--gb-gold); } .gb-goal-title:first-of-type { margin-top: 0; }
.gb-month { margin: 1.2vmin 0 .2vmin; font-size: .72em; color: var(--muted); letter-spacing: .1em; text-transform: uppercase; }
.gb-add summary { min-height: 36px; font-size: .78em; font-weight: 600; color: var(--navy); text-decoration: underline; text-underline-offset: 3px; }
.gb-ms { list-style: none; margin: 0; padding: 0; display: grid; gap: .6vmin; }
.gb-ms li, .gb-ms button { display: flex; align-items: center; gap: 1.4vmin; width: 100%; min-height: 44px; padding: .4vmin 0; text-align: left; background: transparent; border: 0; }
.gb-ms button { cursor: pointer; } .gb-check { flex: none; display: grid; place-items: center; width: 1.7em; height: 1.7em; background: var(--frame); border: 4px solid var(--ink); } .gb-check.on { background: var(--gb-ok); color: var(--frame); }
.gb-ms .gb-done span:last-child { color: var(--muted); text-decoration: line-through; }
.gb-target-head { display: flex; align-items: baseline; justify-content: space-between; gap: 1.4vmin; width: 100%; min-height: 44px; padding: 0; text-align: left; background: transparent; border: 0; }
button.gb-target-head { cursor: pointer; } .gb-now { font-size: 2.1em; line-height: 1; color: var(--navy); font-variant-numeric: tabular-nums; }
.gb-seg { display: grid; grid-template-columns: repeat(20, 1fr); gap: 3px; height: 1.3em; margin: .6vmin 0; } .gb-seg i { background: var(--soft); border: 2px solid var(--ink); } .gb-seg i.on { background: var(--navy); }
.gb-seg i.grow { background: var(--navy); animation: gb-fill 1ms steps(1) both; }
.gb-days { gap: 2px; margin: .2vmin 0; } .gb-days i { border-width: 1px; } .gb-days i.on { background: var(--gb-gold); }
.gb-form { display: grid; gap: 1vmin; margin-top: 1vmin; } .gb-form[hidden] { display: none; } .gb-form label { display: grid; gap: .3vmin; } .gb-form input { min-height: 44px; width: 100%; padding: 0 1vmin; background: var(--frame); border: 3px solid var(--ink); }
.gb-form .gb-buttons { display: flex; gap: 1vmin; } .gb-form button { min-height: 44px; padding: 0 2vmin; cursor: pointer; background: var(--frame); border: 3px solid var(--ink); } .gb-form .gb-save { background: var(--navy); color: var(--frame); }
.gb-all { margin-top: 1vmin; } .gb-all summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; color: var(--muted); }
.gb-banner { position: fixed; z-index: 3; left: 50%; top: 42%; transform: translate(-50%, -50%); max-width: 90vw; text-align: center; padding: 2vmin 4vmin; background: var(--gb-gold); border: 4px solid var(--ink); clip-path: ${STEP}; pointer-events: none; animation: gb-pop .5s steps(5) both, gb-settle 1ms steps(1) 2.6s forwards; }
.gb-banner strong { display: block; font-size: 1.8em; } .gb-banner.gb-settled { top: 1.6vmin; transform: translate(-50%, 0) scale(.6); transform-origin: top center; animation: none; }
.gb-confetti { position: fixed; inset: 0; background: transparent; z-index: 4; width: 100%; height: 100%; pointer-events: none; }
.gb-calm *, .gb-calm .gb-banner { animation: none !important; }
@keyframes gb-pop { from { transform: translate(-50%, -50%) scale(.2); } to { transform: translate(-50%, -50%) scale(1); } }
@keyframes gb-settle { to { top: 1.6vmin; transform: translate(-50%, 0) scale(.6); transform-origin: top center; } }
@keyframes gb-hop { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-5vmin); } }
@keyframes gb-fill { from { background: var(--soft); } to { background: var(--navy); } }
@keyframes gb-f1 { 0% { opacity: 1; } 50% { opacity: 0; } 100% { opacity: 0; } } @keyframes gb-f2 { 0% { opacity: 0; } 50% { opacity: 1; } 100% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { #goals-board * { animation: none !important; } }
@media (max-width: 700px) {
  #goals-board { display: block; overflow-y: auto; padding: 2vmin 3vmin 4vmin; } .gb-head { position: sticky; top: 0; z-index: 2; padding: 1vmin 0; background: var(--bg); }
  .gb-grid { display: flex; flex-direction: column; gap: 2vmin; } .gb-col { display: contents; } .gb-card { margin-top: 0; } .gb-pet { max-width: 60vw; }
}`;
let boardStyled = false;
export function addBoardStyles(doc) {
  if (boardStyled || !doc.body) return;
  const style = doc.createElement("style"); style.textContent = BOARD_CSS; doc.body.append(style); boardStyled = true;
}

// Pixel art from small ASCII bitmaps, drawn as box-shadows so nothing needs an image file.
const PAW = ["..X.X..", ".X.X.X.", "X.....X", "..XXX..", ".XXXXX.", ".XX.XX."];
const TICK = [".....X.", "....XX.", "X..XX..", "XXXX...", ".XX...."];
const TAIL = ["ICCCCCCCCI", ".ICCCCCCI.", "..ICCCCI..", "...IIII..."];
const FLAME = [
  ["...r...", "..rr...", "..ror..", ".rooor.", ".rooyor", "rooyyor", "rooyyor", ".royyr.", "..rrr.."],
  ["....r..", "...rr..", "..ror..", ".rooor.", ".roooyr", "rooyyor", "rooyyor", ".royyr.", "..rrr.."],
];
const FLAME_COLORS = { r: "#c2471a", o: "#f2711f", y: "#ffa24a" };
function sprite(doc, rows, colors, size, unit = "em") {
  const box = doc.createElement("span"), dot = doc.createElement("i"), shadows = [];
  rows.forEach((row, y) => [...row].forEach((c, x) => { if (colors[c]) shadows.push(`${x * size}${unit} ${y * size}${unit} 0 ${colors[c]}`); }));
  box.setAttribute("class", "gb-sprite"); box.setAttribute("aria-hidden", "true");
  box.style.width = `${rows[0].length * size}${unit}`; box.style.height = `${rows.length * size}${unit}`;
  dot.style.width = dot.style.height = `${size}${unit}`; dot.style.boxShadow = shadows.join(",");
  box.append(dot);
  return box;
}

const live = new WeakMap();  // root -> { pet, fx, confetti, confettiAt, banner, bannerAt }: loops stop when their token is replaced

function petLoop(root, st, canvas, pet, mood, k, fps) {
  const ctx = canvas.getContext?.("2d"), clips = pet?.clips;
  if (!ctx || !pet?.image || !Array.isArray(clips) || !clips.length) return;
  const clip = clips.find((c) => c.name === mood.clip) ?? clips[0], back = mood.facing === "NE" || mood.facing === "NW";
  const slot = clip.slots?.find((s) => s.facing === mood.facing) ?? clip.slots?.find((s) => s.facing === (back ? "NE" : "SE")) ?? clip.slots?.[0];
  if (!slot?.frames?.length) return;
  const mirror = !clip.slots.some((s) => s.facing === mood.facing) && (mood.facing === "SW" || mood.facing === "NW"), mine = ++st.pet;
  const draw = (t = 0) => {
    if (st.pet !== mine || root.hidden) return;
    const r = slot.frames[Math.floor((t / 1000) * fps) % slot.frames.length];
    ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.imageSmoothingEnabled = false;
    ctx.save();
    if (mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(pet.image, r[0], r[1], r[2], r[3], 0, 0, r[2] * k, r[3] * k);
    ctx.restore();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(draw);
  };
  draw(0);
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
  if (st) { st.pet++; st.fx++; st.confetti = null; st.banner = null; }
}

// Draws the board into root and returns the snapshot it showed. editable adds the controls (actions below); display (a TV) hides Close.
// actions: { measure(goalId, targetId, value) (a dated reading on a measured target such as the waist), habit(id), weigh(id, kg|null) (the weigh-in habit: log a reading, or null to remove it), milestone(goalId, month, index), target(goalId, targetId, { current, target }), addMilestone(goalId, month, text), close() }
export function renderBoard(doc, root, { raw, entries = [], today, editable = false, display = false, busy = false, status = "", actions = {}, prevSnapshot = null, reducedMotion = false, petName = "", pet = null, fps = 8, now = Date.now() } = {}) {
  addBoardStyles(doc);
  const g = normalizeGoals(raw), day = goalDay(today), month = day.slice(0, 7);
  const snap = goalsSnapshot(raw, entries, today), events = goalsChanges(prevSnapshot, snap), mood = petMood(raw, entries, today, events);
  const make = (tag, cls, content) => { const e = doc.createElement(tag); if (cls) e.setAttribute("class", cls); if (content !== undefined) e.textContent = content; return e; };
  const card = (cls, ...kids) => { const c = make("section", `gb-card ${cls}`); c.append(...kids); return c; };
  const lock = (e) => { if (busy) e.disabled = true; return e; };
  const st = live.get(root) ?? { pet: 0, fx: 0, confetti: null, confettiAt: 0, banner: null, bannerAt: 0 };
  live.set(root, st);
  const calm = reducedMotion === true;
  root.setAttribute("class", calm ? "gb-calm" : "");
  root.setAttribute("tabindex", "-1");

  // Header
  const title = g.title ? (/goal/i.test(g.title) ? g.title : `${g.title} goals`) : "Goals", head = make("div", "gb-head");
  const h2 = make("h2", "", title); h2.setAttribute("id", "goals-heading");
  head.append(h2);
  if (!display) { const close = make("button", "gb-close", "Close"); close.setAttribute("type", "button"); close.addEventListener("click", () => actions.close?.()); head.append(close); }

  // Pet column: bubble, pet, streak, week (and the check-in on a TV)
  const wrap = make("div", "gb-pet-wrap");
  const bubble = card("gb-bubble", make("span", "", mood.line)); bubble.setAttribute("role", "status");
  if (petName) bubble.setAttribute("aria-label", `${petName} says: ${mood.line}`);
  const k = Math.max(2, Math.min(6, Math.floor(Math.min(globalThis.innerWidth || 800, globalThis.innerHeight || 800) / 180)));
  const canvas = make("canvas", "gb-pet"); canvas.width = canvas.height = 72 * k; canvas.style.width = canvas.style.height = `${72 * k}px`;
  canvas.setAttribute("aria-hidden", "true");
  const hopper = make("div", mood.hop && !calm && events.length ? "gb-hopper gb-hop" : "gb-hopper"); hopper.append(canvas);
  wrap.append(bubble, sprite(doc, TAIL, { I: "#3c3033", C: "#fffaf3" }, 4, "px"), hopper);
  const streak = habitStreak(raw, entries, today), flame = make("span", "gb-flame");
  if (streak > 0) {
    flame.style.width = `${7 * 0.28}em`; flame.style.height = `${9 * 0.28}em`;
    const a = sprite(doc, FLAME[0], FLAME_COLORS, 0.28), b = sprite(doc, FLAME[1], FLAME_COLORS, 0.28);
    a.setAttribute("class", "gb-sprite gb-f1"); b.setAttribute("class", "gb-sprite gb-f2");
    flame.append(a, b);
  } else { flame.style.width = `${7 * 0.24}em`; flame.style.height = `${6 * 0.24}em`; flame.append(sprite(doc, PAW, { X: "#80543a" }, 0.24)); }
  const streakText = streak > 0 ? `Streak ${streak} ${streak === 1 ? "week" : "weeks"}` : "Start a streak this week";
  const streakCard = card("gb-streak", flame, make("b", "", streakText));
  const weekLabel = make("p", "gb-muted", `Week of ${GOAL_MONTHS[Number(goalDay(weekStart(today)).slice(5, 7)) - 1].slice(0, 3)} ${Number(goalDay(weekStart(today)).slice(8))}`);
  weekLabel.style.margin = "0";
  const petSection = make("div", "gb-s-pet gb-petbox");
  petSection.append(wrap, streakCard, weekLabel);

  // Habits
  const habits = [];
  for (const h of g.habits) {
    if (h.streak_days) {
      // A streak habit: days in a row out of streak_days on a bar; a missed day starts it again from 0.
      const p = habitProgress(h, entries, today), broke = p.count === 0 && h.log.some((d) => goalDays(d) < today);
      const pace = p.met ? "met" : p.count === 0 && broke ? "behind" : "on-track";
      const tile = make("div", `gb-card gb-habit gb-run gb-${pace === "on-track" ? "ontrack" : pace}`);
      tile.setAttribute("role", "group"); tile.setAttribute("aria-label", `${h.label}: ${p.count} of ${p.of} days in a row`);
      const top = make("div", "gb-row"); top.append(make("span", "gb-name", h.label), make("span", "gb-count", `${p.count}/${p.of}`));
      const cells = Math.min(p.of, 30), on = Math.min(cells, Math.round((p.count / p.of) * cells)), bar = make("div", "gb-seg gb-days");
      bar.setAttribute("style", `grid-template-columns: repeat(${cells}, 1fr)`); bar.setAttribute("aria-hidden", "true");
      for (let i = 0; i < cells; i++) bar.append(make("i", i < on ? "on" : ""));
      const text = p.met ? `${p.count} days in a row. Done!`
        : p.count === 0 ? (broke ? "Streak reset. Start again today" : "Start today")
        : p.today ? `Day ${p.count} of ${p.of}` : `Day ${p.count} of ${p.of}. Log today to keep it`;
      tile.append(top, bar, make("span", "gb-pace", text));
      if (editable && actions.habit) {
        const b = make("button", "gb-log", p.today ? "Logged today" : "+ Today");
        b.setAttribute("type", "button"); b.setAttribute("aria-pressed", String(p.today)); b.setAttribute("aria-label", `${p.today ? "Remove" : "Log"} ${h.label} today`);
        b.addEventListener("click", () => actions.habit(h.id)); tile.append(lock(b));
      }
      habits.push(tile);
      continue;
    }
    const tally = habitKind(h) === "tally" ? habitTally(h, today) : null;
    const count = tally ? tally.count : habitWeek(h, entries, today), of = tally ? tally.of : h.per_week, pace = tally ? "on-track" : habitPace(h, count, today);
    const tile = make("div", `gb-card gb-habit gb-${pace === "on-track" ? "ontrack" : pace}`), top = make("div", "gb-row");
    tile.setAttribute("role", "group"); tile.setAttribute("aria-label", tally ? `${h.label}: ${count} of ${of} days` : `${h.label}: ${count} of ${of} this week`);
    top.append(make("span", "gb-name", h.label), make("span", "gb-count", tally && !tally.since ? "0" : `${count}/${of}`)); tile.append(top);
    if (tally) {
      // The weigh-in: a plain count of days logged since the first one, with no weekly pace and nothing to break.
      tile.append(make("span", "gb-muted", tally.since ? `days since ${GOAL_MONTHS[Number(tally.since.slice(5, 7)) - 1].slice(0, 3)} ${Number(tally.since.slice(8))}` : "Starts with the first one"));
    } else {
      const boxes = make("div", "gb-boxes");
      for (let i = 0; i < of; i++) { const on = i < count, box = make("span", `gb-box${on ? " on" : ""}`); if (on) box.append(sprite(doc, PAW, { X: "currentColor" }, 0.2)); boxes.append(box); }
      tile.append(boxes, make("span", "gb-pace", { met: "Done for the week", "on-track": "On track", behind: "Behind", "at-risk": "At risk" }[pace]));
    }
    const kgToday = h.id === WEIGH_IN_HABIT ? h.values[day] : undefined, kgUnit = h.unit || "kg";
    if (h.id === WEIGH_IN_HABIT && editable && actions.weigh) {
      const logged = h.log.includes(day), row = make("form", "gb-weigh");
      if (logged) {
        const b = make("button", "gb-log", "Undo");
        b.setAttribute("type", "button"); b.setAttribute("aria-pressed", "true"); b.setAttribute("aria-label", `Remove ${h.label} today`);
        b.addEventListener("click", () => actions.weigh(h.id, null));
        row.append(make("span", "gb-kg", kgToday === undefined ? "Logged today" : `${kgToday} ${kgUnit} today`), lock(b));
      } else {
        const input = make("input", "gb-weigh-in"), b = make("button", "gb-log", "Save");
        for (const [k, v] of [["type", "number"], ["inputmode", "decimal"], ["step", "0.1"], ["min", "20"], ["max", "300"], ["placeholder", kgUnit], ["aria-label", `${h.label} today (${kgUnit})`]]) input.setAttribute(k, v);
        b.setAttribute("type", "submit"); b.setAttribute("aria-label", `Log ${h.label} today`);
        const submit = () => { const n = Number(input.value); if (input.value !== "" && Number.isFinite(n) && n >= 20 && n <= 300) actions.weigh(h.id, n); else input.focus?.(); };
        row.addEventListener("submit", (ev) => { ev?.preventDefault?.(); submit(); }); b.addEventListener("click", (ev) => { ev?.preventDefault?.(); submit(); });
        row.append(lock(input), lock(b));
      }
      tile.append(row);
    } else if (kgToday !== undefined && !editable) {
      tile.append(make("span", "gb-kg", `${kgToday} ${kgUnit} today`));
    } else if (editable && actions.habit) {
      const logged = h.log.includes(day), b = make("button", "gb-log", logged ? "Logged today" : "+ Today");
      b.setAttribute("type", "button"); b.setAttribute("aria-pressed", String(logged)); b.setAttribute("aria-label", `${logged ? "Remove" : "Log"} ${h.label} today`);
      b.addEventListener("click", () => actions.habit(h.id)); tile.append(lock(b));
    }
    habits.push(tile);
  }
  const habitSection = habits.length ? make("div", "gb-s-habits gb-habits") : null;
  if (habitSection) { habitSection.setAttribute("role", "group"); habitSection.setAttribute("aria-label", "This week"); habitSection.append(...habits); }

  // Milestones (this month, next, every other month), add forms; targets
  const miles = make("section", "gb-card gb-s-miles"), targets = make("section", "gb-card gb-s-targets"), nexts = [];
  miles.append(make("h3", "", `${GOAL_MONTHS[Number(month.slice(5)) - 1]} milestones`)); targets.append(make("h3", "", "Targets"));
  let milesShown = 0, targetsShown = 0, restDone = 0, restCount = 0;
  const restBody = make("div", "gb-rest-body");
  for (const goal of g.goals) {
    const now_ = goal.milestones.filter((m) => m.month === month);
    if (now_.length || editable) {
      if (g.goals.length > 1) miles.append(make("p", "gb-goal-title", goal.title));
      if (now_.length) {
        const ul = make("ul", "gb-ms");
        now_.forEach((m, i) => {
          const box = make("span", `gb-check${m.done ? " on" : ""}`); if (m.done) box.append(sprite(doc, TICK, { X: "currentColor" }, 0.2));
          const item = [box, make("span", "", m.text)], li = make("li", m.done ? "gb-done" : "");
          if (editable && actions.milestone) {
            const b = make("button", m.done ? "gb-done" : "", undefined); b.setAttribute("type", "button"); b.setAttribute("aria-pressed", String(m.done)); b.append(...item);
            b.addEventListener("click", () => actions.milestone(goal.id, month, i)); li.append(lock(b));
          } else li.append(...item);
          ul.append(li);
        });
        miles.append(ul); milesShown++;
      }
    }
    if (editable && actions.addMilestone) {
      const more = make("details", "gb-all gb-add"), sum = make("summary", "", "+ Add milestone"), form = make("div", "gb-form"), note = make("p", "gb-muted");
      const mIn = make("input"), tIn = make("input"), save = make("button", "gb-save", "Save");
      mIn.setAttribute("type", "month"); mIn.setAttribute("aria-label", "Month"); mIn.setAttribute("placeholder", "YYYY-MM"); mIn.value = month;
      tIn.setAttribute("type", "text"); tIn.setAttribute("aria-label", "Milestone"); tIn.setAttribute("maxlength", "200"); tIn.setAttribute("placeholder", "What to finish");
      save.setAttribute("type", "button");
      save.addEventListener("click", () => {
        const text = String(tIn.value ?? "").trim(), mm = String(mIn.value ?? "").trim();
        if (!MONTH.test(mm) || !text || text.length > 200 || goal.milestones.length >= 60) { note.textContent = goal.milestones.length >= 60 ? "This goal already has 60 milestones." : "Enter a month like 2027-03 and up to 200 characters."; return; }
        actions.addMilestone(goal.id, mm, text);
      });
      form.append(mIn, tIn, save, note); more.append(sum, form); for (const c of [mIn, tIn, save]) lock(c);
      miles.append(more);
    }
    const next = goal.milestones.find((m) => m.month > month && !m.done);
    if (next) nexts.push(make("p", "gb-next", `Next: ${monthTitle(next.month)}: ${next.text}`));
    const byMonth = new Map(), seen = {};
    goal.milestones.forEach((m) => { const i = seen[m.month] ?? 0; seen[m.month] = i + 1; if (m.month !== month) byMonth.set(m.month, [...(byMonth.get(m.month) ?? []), [m, i]]); });
    if (byMonth.size && !display) {
      if (g.goals.length > 1) restBody.append(make("p", "gb-goal-title", goal.title));
      for (const mm of [...byMonth.keys()].sort()) {
        const ul = make("ul", "gb-ms");
        for (const [m, i] of byMonth.get(mm)) {
          const li = make("li", m.done ? "gb-done" : "");
          if (editable && actions.milestone) {
            const box = make("span", `gb-check${m.done ? " on" : ""}`); if (m.done) box.append(sprite(doc, TICK, { X: "currentColor" }, 0.2));
            const b = make("button", m.done ? "gb-done" : "", undefined); b.setAttribute("type", "button"); b.setAttribute("aria-pressed", String(m.done)); b.append(box, make("span", "", m.text));
            b.addEventListener("click", () => actions.milestone(goal.id, m.month, i)); li.append(lock(b));
          } else li.append(make("span", "", m.done ? "x" : "-"), make("span", "", m.text));
          ul.append(li);
        }
        restBody.append(make("p", "gb-month", monthTitle(mm)), ul);
        restCount += byMonth.get(mm).length; restDone += byMonth.get(mm).filter(([m]) => m.done).length;
      }
    }
    for (const t of goal.targets) {
      targetsShown++;
      const { current, pct } = targetProgress(t, entries), key = `${goal.id}|${t.id || t.label}`, blocks = Math.round(((pct ?? 0) / 100) * 20), was = prevSnapshot?.targets?.[key];
      const from = was && finite(was.pct) && !calm ? Math.min(blocks, Math.round((was.pct / 100) * 20)) : blocks;
      const nowText = current === null ? "-" : goalAmount(current, t.unit), tcard = make("div", "gb-target");
      if (g.goals.length > 1 && t === goal.targets[0]) targets.append(make("p", "gb-goal-title", goal.title));
      const headKids = [make("span", "", t.label), make("span", "gb-now", nowText)];
      const headEl = editable && actions.target ? make("button", "gb-target-head") : make("div", "gb-target-head");
      headEl.append(...headKids);
      const seg = make("div", "gb-seg"); seg.setAttribute("role", "img");
      seg.setAttribute("aria-label", `${t.label}: ${current === null ? "no result yet" : nowText} toward ${goalAmount(t.target, t.unit)}${pct === null ? "" : `, ${pct}%`}`);
      for (let i = 0; i < 20; i++) {
        const cell = make("i", i < from ? "on" : i < blocks ? "grow" : "");
        if (i >= from && i < blocks) cell.style.animationDelay = `${(i - from) * 60}ms`;
        seg.append(cell);
      }
      tcard.append(headEl, seg, make("p", "gb-muted", `${t.start === null ? "" : `${goalAmount(t.start, t.unit)} → `}${goalAmount(t.target, t.unit)}${pct === null ? "" : ` · ${pct}%`}${t.note ? ` · ${t.note}` : ""}`));
      tcard.children[2].style.margin = "0";
      const measured = t.kind !== "lift" && (Array.isArray(t.log) || t.id === "waist"), lastM = measured ? t.log?.at(-1) : null;
      if (lastM) tcard.append(make("p", "gb-muted gb-last", `Last: ${goalAmount(lastM.value, t.unit)}, ${GOAL_MONTHS[Number(lastM.day.slice(5, 7)) - 1].slice(0, 3)} ${Number(lastM.day.slice(8))}`));
      if (measured && editable && actions.measure) {
        const mf = make("form", "gb-weigh gb-measure"), mIn = make("input", "gb-weigh-in"), mSave = make("button", "gb-log", "Save");
        for (const [k, v] of [["type", "number"], ["inputmode", "decimal"], ["step", "0.1"], ["min", "0"], ["placeholder", t.unit || "value"], ["aria-label", `Log ${t.label} (${t.unit || "value"})`]]) mIn.setAttribute(k, v);
        mSave.setAttribute("type", "submit"); mSave.setAttribute("aria-label", `Save ${t.label}`);
        const go = () => { const n = Number(mIn.value); if (String(mIn.value ?? "").trim() !== "" && Number.isFinite(n) && n > 0) actions.measure(goal.id, t.id || t.label, n); else mIn.focus?.(); };
        mf.addEventListener("submit", (ev) => { ev?.preventDefault?.(); go(); }); mSave.addEventListener("click", (ev) => { ev?.preventDefault?.(); go(); });
        mf.append(lock(mIn), lock(mSave)); tcard.append(mf);
      }
      if (editable && actions.target) {
        headEl.setAttribute("type", "button"); headEl.setAttribute("aria-expanded", "false"); headEl.setAttribute("aria-label", `Edit ${t.label}`);
        const form = make("div", "gb-form"), cIn = make("input"), tIn = make("input"), save = make("button", "gb-save", "Save"), cancel = make("button", "", "Cancel"), buttons = make("div", "gb-buttons");
        form.hidden = true;
        for (const [input, label, value] of [[cIn, "Current", current ?? ""], [tIn, "Target", t.target]]) {
          input.setAttribute("type", "number"); input.setAttribute("inputmode", "decimal"); input.setAttribute("step", "any"); input.setAttribute("aria-label", `${t.label} ${label.toLowerCase()}`); input.value = String(value);
        }
        const fields = [];
        if (t.kind === "lift") cIn.value = "";  // a lift's box logs today's result; TrueCoach's best stays as it is
        { const l = make("label", "", t.kind === "lift" ? "Log today" : "Current"); l.append(cIn); fields.push(l); }
        const l2 = make("label", "", "Target"); l2.append(tIn); fields.push(l2);
        save.setAttribute("type", "button"); cancel.setAttribute("type", "button");
        headEl.addEventListener("click", () => { form.hidden = !form.hidden; headEl.setAttribute("aria-expanded", String(!form.hidden)); });
        cancel.addEventListener("click", () => { form.hidden = true; headEl.setAttribute("aria-expanded", "false"); });
        save.addEventListener("click", () => {
          const num = (input) => (String(input.value ?? "").trim() === "" ? NaN : Number(input.value));
          actions.target(goal.id, t.id || t.label, { current: num(cIn), target: num(tIn) });
        });
        buttons.append(save, cancel); form.append(...fields, buttons); tcard.append(form);
        for (const c of [headEl, cIn, tIn, save, cancel]) lock(c);
      }
      targets.append(tcard);
    }
  }

  const last = g.checkins.at(-1), checkin = last ? card("gb-s-checkin", make("h3", "", `Last check-in · ${GOAL_MONTHS[Number(last.day.slice(5, 7)) - 1]} ${Number(last.day.slice(8))}`), make("p", "gb-muted", last.note)) : null;
  if (checkin) checkin.children[1].style.margin = "0";
  const nextCard = nexts.length ? card("gb-s-next", ...nexts) : null;
  for (const n of nexts) n.style.margin = "0.4vmin 0";
  const restCard = restCount ? card("gb-s-rest", make("h3", "", `Other months (${restDone}/${restCount} done)`), restBody) : null;
  if (!milesShown && !editable) miles.append(make("p", "gb-muted", "Nothing planned for this month."));
  const empty = !g.goals.length && !g.habits.length;

  // Columns
  const left = make("div", "gb-col"), mid = make("div", "gb-col"), right = make("div", "gb-col");
  left.append(petSection);
  if (habitSection) mid.append(habitSection);
  if (g.goals.length) mid.append(miles);
  if (nextCard) mid.append(nextCard);
  if (restCard) mid.append(restCard);
  // The latest check-in follows the milestones. A TV cannot scroll that far, so there it stays under the pet.
  if (checkin) (display ? left : mid).append(checkin);
  if (targetsShown) right.append(targets);
  const grid = make("div", "gb-grid"); grid.append(left, mid, right);
  const statusEl = make("p", "gb-status", status || (empty ? "No goals yet. Add them with Claude through the Zucchini Home MCP server." : "")); statusEl.setAttribute("role", "status");

  // Banner and confetti for the moment a milestone, best or finished week lands
  const big = events.find((e) => e.kind === "milestone") ?? events.find((e) => e.kind === "best") ?? events.find((e) => e.kind === "week");
  if (big) {
    const [headline, sub] = big.kind === "milestone" ? ["Milestone unlocked!", big.text] : big.kind === "best" ? ["New best!", `${big.label} ${goalAmount(big.value, big.unit)}`] : ["Week done!", ""];
    st.banner = { headline, sub }; st.bannerAt = now;
    if (!calm) {
      const c = make("canvas", "gb-confetti"); c.width = globalThis.innerWidth || 800; c.height = globalThis.innerHeight || 600; c.setAttribute("aria-hidden", "true");
      st.confetti = c; st.confettiAt = now;
    } else st.confetti = null;
  }
  const kids = [head, statusEl, grid];
  if (big) { kids.push(banner(make, st, calm, false)); if (st.confetti) { kids.push(st.confetti); confettiLoop(st, st.confetti, ["#c2471a", "#47774c", "#e5b65b", "#203653", "#80543a"]); } }
  else if (st.banner && now - st.bannerAt < 8000) { kids.push(banner(make, st, calm, true)); if (st.confetti && now - st.confettiAt < 2500) kids.push(st.confetti); }
  root.replaceChildren(...kids);
  petLoop(root, st, canvas, pet, mood, k, fps);
  return snap;
}

function banner(make, st, calm, settled) {
  const b = make("div", `gb-banner${settled || calm ? " gb-settled" : ""}`); b.setAttribute("role", "status");
  b.append(make("strong", "", st.banner.headline)); if (st.banner.sub) b.append(make("span", "", st.banner.sub));
  return b;
}
