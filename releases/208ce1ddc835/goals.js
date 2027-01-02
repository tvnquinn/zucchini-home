// Goals (docs/GOALS.md): yearly goals with numeric targets, weekly habits and monthly milestones, stored on the sync server as one JSON document.
// Lift targets read their current value from the TrueCoach lift history; the "truecoach" habit counts this week's workout days from it too.
// Pure functions plus the home-screen strip; goals_board.js draws the board, main.js owns fetching and saving. The DOM is passed in so tests can use a double.
import { groupLifts, liftName, KG_PER_LB } from "./lifts.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/, MONTH = /^\d{4}-\d{2}$/;
export const GOAL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const WEIGH_IN_HABIT = "weigh-in";  // the habit id that earns the daily coin and takes a kg entry
export const ACTIVITY_HABITS = { pickleball_tennis: "tennis", gym: "gym" };  // an activity template id ticks this habit for the day
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

// Pacific day numbers (days since 1970-01-01) and their YYYY-MM-DD text.
export const goalDay = (days) => new Date(days * 86400000).toISOString().slice(0, 10);
export const goalDays = (day) => Math.round(Date.parse(day + "T00:00:00Z") / 86400000);
// Weeks start on Monday. Day 0 was a Thursday.
export const weekStart = (days) => days - ((days + 3) % 7);

// Per-day readings (a weigh-in's kg): DAY keys with a sane positive number, at most 400.
const dayValues = (v) => Object.fromEntries(Object.entries(v && typeof v === "object" && !Array.isArray(v) ? v : {}).filter(([d, n]) => DAY.test(d) && num(n) !== null && n > 0 && n < 500).slice(0, 400));

// A target's dated measurements (a waist): valid day and finite number, one per day (the last wins), sorted, newest 120.
const measurements = (v) => [...new Map(v.filter((e) => e && DAY.test(e.day) && num(e.value) !== null).map((e) => [e.day, { day: e.day, value: e.value }])).values()].sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-120);

// Whatever the server holds (written by the app or by an MCP server) becomes a safe, bounded shape. Unknown fields are kept on save, not shown.
export function normalizeGoals(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const target = (t) => {
    const kind = t?.kind === "lift" ? "lift" : "number";
    const out = { id: text(t?.id, 40), label: text(t?.label, 60), kind, start: num(t?.start), target: num(t?.target), unit: text(t?.unit, 12), lower: t?.lower === true, note: text(t?.note, 140) };
    if (kind === "lift") out.match = list(t?.match, 8).map((m) => text(m, 60).toLowerCase()).filter(Boolean);
    else out.current = num(t?.current);
    if (Array.isArray(t?.log)) out.log = measurements(t.log);  // number: dated measurements; lift: results logged outside TrueCoach
    return out;
  };
  const goals = list(src.goals, 12).filter((g) => g && typeof g === "object").map((g, i) => ({
    id: text(g.id, 40) || `goal-${i + 1}`, title: text(g.title, 80) || "Untitled goal", why: text(g.why, 280),
    targets: list(g.targets, 12).map(target).filter((t) => t.label && t.target !== null),
    milestones: list(g.milestones, 60).filter((m) => m && MONTH.test(m.month) && text(m.text, 200)).map((m) => ({ month: m.month, text: text(m.text, 200), done: m.done === true })),
  }));
  const habits = list(src.habits, 8).filter((h) => h && text(h.label, 40)).map((h, i) => ({
    id: text(h.id, 40) || `habit-${i + 1}`, label: text(h.label, 40), per_week: Math.max(1, Math.min(14, Math.round(num(h.per_week) ?? 1))),
    source: h.source === "truecoach" ? "truecoach" : "log", log: [...new Set(list(h.log, 400).filter((d) => DAY.test(d)))].sort(),
    unit: text(h.unit, 8) || null, values: dayValues(h.values),
    streak_days: Number.isInteger(h.streak_days) && h.streak_days >= 2 && h.streak_days <= 365 ? h.streak_days : null,
  }));
  const checkins = list(src.checkins, 60).filter((c) => c && DAY.test(c.day) && text(c.note, 600)).map((c) => ({ day: c.day, note: text(c.note, 600) })).sort((a, b) => (a.day < b.day ? -1 : 1));
  return { year: Number.isInteger(src.year) ? src.year : null, title: text(src.title, 60), goals, habits, checkins };
}

// The best weight ever logged for a lift target, in the target's unit, or null when nothing matches.
export function liftBest(t, entries) {
  const names = (t.match?.length ? t.match : [t.label]).map(n => liftName(n).toLowerCase());
  const points = groupLifts(entries).filter(g => g.kind === "weight" && names.includes(g.key)).flatMap(g => g.points);
  if (!points.length) return null;
  const kg = (t.lower ? Math.min : Math.max)(...points.map(p => p.kg));
  return Math.round((/^lbs?$/i.test(t.unit) ? kg / KG_PER_LB : kg) * 10) / 10;
}

// The best result logged by hand for a lift target (a session TrueCoach does not have), in the target's unit, or null.
export function manualBest(t) {
  const values = (Array.isArray(t.log) ? t.log : []).map((e) => e?.value).filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0);
  return values.length ? Math.max(...values) : null;
}

// A lift target's best: the higher of TrueCoach's best and any result logged by hand, or null when there is neither.
export function liftCurrent(t, entries) {
  const tc = liftBest(t, entries), hand = manualBest(t);
  return tc === null ? hand : hand === null ? tc : Math.max(tc, hand);
}

// { current, pct } for any target: pct is 0..100 of the way from start to target (either direction), null without a start.
export function targetProgress(t, entries) {
  let current = t.kind === "lift" ? (liftCurrent(t, entries) ?? t.start) : (t.current ?? t.start);
  if (t.id === "pullup-assist" || t.id === "pullups") {
    for (const e of entries || []) {
      if (e.source !== "solo" || !(e.assisted || /^strict pull[- ]?ups?$/i.test(e.name))) continue;
      for (const s of e.sets) {
        if (t.id === "pullup-assist") {
          const v = s.weight * (e.unit === "kg" ? 1 : KG_PER_LB) / (t.unit === "kg" ? 1 : KG_PER_LB);
          current = Math.min(current ?? Infinity, Math.round(v * 10) / 10);
        } else if (s.weight === 0) current = Math.max(current ?? 0, s.reps);
      }
    }
  }
  if (current === null || t.start === null || t.start === t.target) return { current, pct: current !== null && t.start === t.target ? 100 : null };
  const pct = ((current - t.start) / (t.target - t.start)) * 100;
  return { current, pct: Math.max(0, Math.min(100, Math.round(pct))) };
}

// Days counted this week (Monday to today) for each habit: logged days, plus TrueCoach workout days for a "truecoach" habit.
export function habitWeek(h, entries, today) {
  const from = weekStart(today), days = new Set(h.log.filter((d) => { const n = goalDays(d); return n >= from && n <= today; }));
  if (h.source === "truecoach") for (const e of Array.isArray(entries) ? entries : []) {
    if (e && DAY.test(e.day)) { const n = goalDays(e.day); if (n >= from && n <= today) days.add(e.day); }
  }
  return days.size;
}

// Days in a row for a streak habit: the unbroken run of logged days that ends today, or yesterday while today is not logged yet.
// A missed day breaks it, so the count starts again from 0.
export function habitRun(h, today) {
  const days = new Set(h.log.map(goalDays));
  let n = days.has(today) ? today : today - 1, run = 0;
  while (days.has(n) && run < 3650) { run++; n--; }
  return run;
}

// How a habit is counted: "streak" (days in a row out of streak_days), "tally" (the weigh-in: days logged out of all days since the first one)
// or "week" (days this week out of per_week). Only "week" habits have a pace and count toward finished weeks.
export const habitKind = (h) => (h.streak_days ? "streak" : h.id === WEIGH_IN_HABIT ? "tally" : "week");

// Days logged out of the days since the first logged one, both ends included: { count, of, since }. since is null before the first.
export function habitTally(h, today) {
  const days = h.log.filter((d) => goalDays(d) <= today);
  return days.length ? { count: days.length, of: today - goalDays(days[0]) + 1, since: days[0] } : { count: 0, of: 1, since: null };
}

// One habit's progress the way the board shows it (see habitKind).
// { count, of, met, streak, today } where today says whether today is logged. A tally has no finish line: met just means today is logged.
export function habitProgress(h, entries, today) {
  if (habitKind(h) === "tally") { const { count, of } = habitTally(h, today), logged = h.log.some((d) => goalDays(d) === today); return { count, of, met: logged, streak: false, tally: true, today: logged }; }
  if (h.streak_days) { const count = habitRun(h, today); return { count, of: h.streak_days, met: count >= h.streak_days, streak: true, today: h.log.some((d) => goalDays(d) === today) }; }
  const count = habitWeek(h, entries, today);
  return { count, of: h.per_week, met: count >= h.per_week, streak: false, today: h.log.some((d) => goalDays(d) === today) };
}

// Edits return a new raw document, keeping anything the app does not know about.
export function toggleMilestone(raw, goalId, month, index) {
  const doc = structuredClone(raw), goal = doc.goals?.find((g) => (g?.id ?? "") === goalId);
  const mine = (goal?.milestones ?? []).filter((m) => m?.month === month);
  if (mine[index]) mine[index].done = mine[index].done !== true;
  return doc;
}
export function logHabit(raw, habitId, day) {
  const doc = structuredClone(raw), habit = doc.habits?.find((h) => (h?.id ?? "") === habitId);
  if (habit) {
    const log = Array.isArray(habit.log) ? habit.log : [], off = log.includes(day);
    habit.log = off ? log.filter((d) => d !== day) : [...log, day].sort();
    if (off && habit.values && typeof habit.values === "object") delete habit.values[day];
  }
  return doc;
}
// Upserts one dated measurement on a number target and sets its current to the latest entry's value.
export function logMeasurement(raw, goalId, targetId, day, value) {
  const doc = structuredClone(raw), goal = doc.goals?.find((x) => (x?.id ?? "") === goalId), t = goal?.targets?.find((x) => (x?.id ?? "") === targetId);
  if (!t || typeof value !== "number" || !Number.isFinite(value)) return doc;
  const log = measurements([...(Array.isArray(t.log) ? t.log : []).filter((e) => e?.day !== day), { day, value }]);
  t.log = log; t.current = log.at(-1).value;
  return doc;
}
// The mean of the readings from the 7 days ending today, to 0.1, or null when there are none.
export function weightAverage(values, today) {
  const v = Object.entries(values && typeof values === "object" ? values : {}).filter(([d, n]) => DAY.test(d) && num(n) !== null && goalDays(d) >= today - 6 && goalDays(d) <= today).map(([, n]) => n);
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
}
// Sets (kg a number) or clears (kg null) one day's reading and its log entry, then moves the Body weight target (id "weight") to the 7-day average.
export function logWeight(raw, habitId, day, kg, today) {
  const doc = structuredClone(raw), habit = doc.habits?.find((h) => (h?.id ?? "") === habitId);
  if (!habit) return doc;
  const log = Array.isArray(habit.log) ? habit.log.filter((d) => d !== day) : [];
  const values = habit.values && typeof habit.values === "object" && !Array.isArray(habit.values) ? habit.values : {};
  if (typeof kg === "number" && Number.isFinite(kg)) { values[day] = Math.round(kg * 10) / 10; log.push(day); } else delete values[day];
  habit.log = [...new Set(log)].sort(); habit.values = values;
  const avg = weightAverage(values, today);
  if (avg !== null) for (const goal of doc.goals ?? []) for (const t of goal?.targets ?? []) if (t?.id === "weight" && (t.kind === undefined || t.kind === "number")) t.current = avg;
  return doc;
}

export const goalAmount = (v, unit) => { const n = Math.round(v * 10) / 10; return `${n}${unit ? ` ${n === 1 && unit === "reps" ? "rep" : unit}` : ""}`; };
export const monthTitle = (month) => `${GOAL_MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

// The home-screen strip: this week's habits and the next open milestone, one tap from the panel.
// { habits: [{ label, count, per_week, met }], next: { text, month, now } | null }
export function goalsSummary(raw, entries, today) {
  const g = normalizeGoals(raw), month = goalDay(today).slice(0, 7);
  const habits = g.habits.map((h) => { const p = habitProgress(h, entries, today); return { label: h.label, count: p.count, per_week: p.of, met: p.met, ...(p.streak ? { streak: true } : {}), ...(p.tally ? { tally: true } : {}) }; });
  const all = g.goals.flatMap((goal) => goal.milestones);
  const now = all.find((m) => m.month === month && !m.done), later = all.filter((m) => m.month > month && !m.done).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))[0];
  const pick = now ?? later;
  return { habits, next: pick ? { text: pick.text, month: pick.month, now: !!now } : null, goals: g.goals.length };
}
// Fills the strip button; false (and nothing drawn) when there is nothing to show.
export function renderGoalStrip(doc, el, raw, entries, today) {
  addGoalStyles(doc);
  const sum = goalsSummary(raw, entries, today);
  if (!sum.goals && !sum.habits.length) { el.replaceChildren(); return false; }
  const make = (tag, cls, content) => { const e = doc.createElement(tag); if (cls) e.setAttribute("class", cls); if (content !== undefined) e.textContent = content; return e; };
  const parts = [make("span", "gs-title", "Goals")];
  for (const h of sum.habits) parts.push(make("span", `gs-chip${h.met ? " gs-met" : ""}`, `${h.label} ${h.count}/${h.per_week}`));
  if (sum.next) parts.push(make("span", "gs-next", `${sum.next.now ? "This month" : GOAL_MONTHS[Number(sum.next.month.slice(5)) - 1]}: ${sum.next.text}`));
  el.replaceChildren(...parts);
  el.setAttribute("aria-label", `Open goals. ${sum.habits.map((h) => `${h.label} ${h.count} of ${h.per_week} ${h.streak ? "days in a row" : h.tally ? "days since the first" : "this week"}`).join(", ")}${sum.next ? `. ${sum.next.now ? "This month" : "Next"}: ${sum.next.text}` : ""}`);
  return true;
}

// The inputs under the strip's summary: today's weigh-in, dated measurements (waist) and a toggle for each other hand-logged habit.
// Habits linked to an activity (ACTIVITY_HABITS) and TrueCoach habits get none. Returns how many rows it drew.
// actions: { weigh(id, kg|null), measure(goalId, targetId, value), habit(id) }; opts.busy disables the controls.
export function renderGoalInputs(doc, el, raw, today, actions, opts = {}) {
  addGoalStyles(doc);
  const g = normalizeGoals(raw), day = goalDay(today), rows = [], skip = Object.values(ACTIVITY_HABITS);
  const make = (tag, cls, content) => { const e = doc.createElement(tag); if (cls) e.setAttribute("class", cls); if (content !== undefined) e.textContent = content; return e; };
  const lock = (e) => { if (opts.busy) e.disabled = true; return e; };
  const form = (label, input, button, submit) => {
    const row = make("form", "gs-row"), name = make("span", "gs-label", label);
    const go = (ev) => { ev?.preventDefault?.(); submit(); };
    row.addEventListener("submit", go); button.addEventListener("click", go);
    row.append(name, lock(input), lock(button)); return row;
  };
  const numberInput = (attrs) => { const i = make("input", "gs-in"); for (const [k, v] of attrs) i.setAttribute(k, v); return i; };
  for (const h of g.habits) {
    if (h.source !== "log" || skip.includes(h.id)) continue;
    const logged = h.log.includes(day);
    if (h.id === WEIGH_IN_HABIT && actions.weigh) {
      const unit = h.unit || "kg";
      if (logged) {
        const b = make("button", "gs-btn", "Undo"), row = make("div", "gs-row");
        b.setAttribute("type", "button"); b.setAttribute("aria-label", `Remove ${h.label} today`); b.addEventListener("click", () => actions.weigh(h.id, null));
        const kg = h.values[day];
        row.append(make("span", "gs-label", h.label), make("span", "gs-kg", kg === undefined ? "Logged today" : `${kg} ${unit} today`), lock(b)); rows.push(row);
      } else {
        const input = numberInput([["type", "number"], ["inputmode", "decimal"], ["step", "0.1"], ["min", "20"], ["max", "300"], ["placeholder", unit], ["aria-label", `${h.label} today (${unit})`]]), b = make("button", "gs-btn", "Save");
        b.setAttribute("type", "submit"); b.setAttribute("aria-label", `Log ${h.label} today`);
        rows.push(form(h.label, input, b, () => { const n = Number(input.value); if (input.value !== "" && Number.isFinite(n) && n >= 20 && n <= 300) actions.weigh(h.id, n); else input.focus?.(); }));
      }
    } else if (actions.habit) {
      const b = make("button", "gs-btn", logged ? "Logged today" : "+ Today"), row = make("div", "gs-row");
      b.setAttribute("type", "button"); b.setAttribute("aria-pressed", String(logged)); b.setAttribute("aria-label", `${logged ? "Remove" : "Log"} ${h.label} today`);
      b.addEventListener("click", () => actions.habit(h.id)); row.append(make("span", "gs-label", h.label), lock(b)); rows.push(row);
    }
  }
  if (actions.measure) for (const goal of g.goals) for (const t of goal.targets) {
    if (t.kind === "lift" || !(Array.isArray(t.log) || t.id === "waist")) continue;
    const input = numberInput([["type", "number"], ["inputmode", "decimal"], ["step", "0.1"], ["min", "0"], ["placeholder", t.unit || "value"], ["aria-label", `Log ${t.label} (${t.unit || "value"})`]]), b = make("button", "gs-btn", "Save");
    b.setAttribute("type", "submit"); b.setAttribute("aria-label", `Save ${t.label}`);
    const row = form(t.label, input, b, () => { const n = Number(input.value); if (String(input.value ?? "").trim() !== "" && Number.isFinite(n) && n > 0) actions.measure(goal.id, t.id || t.label, n); else input.focus?.(); });
    const last = t.log?.at(-1);
    if (last) row.append(make("span", "gs-last", `Last: ${goalAmount(last.value, t.unit)}, ${GOAL_MONTHS[Number(last.day.slice(5, 7)) - 1].slice(0, 3)} ${Number(last.day.slice(8))}`));
    rows.push(row);
  }
  el.replaceChildren(...rows);
  return rows.length;
}

const GOALS_CSS = `#goals-strip { display: block; width: 100%; margin: 10px 0 0; padding: 0; font-size: 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--frame); }
.gs-open { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; width: 100%; min-height: 44px; padding: 10px 14px; text-align: left; font-size: 14px; border: 0; background: none; color: inherit; font-family: inherit; cursor: pointer; }
.gs-inputs { display: flex; flex-direction: column; gap: 6px; padding: 8px 14px 10px; border-top: 1px solid var(--line); } .gs-inputs[hidden] { display: none; }
.gs-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0; } .gs-label { min-width: 64px; font-weight: 700; } .gs-kg { font-weight: 700; font-variant-numeric: tabular-nums; } .gs-last { color: var(--muted); font-size: 13px; }
.gs-in { width: 88px; min-height: 36px; padding: 0 8px; font-size: 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); } .gs-btn { min-height: 36px; padding: 0 12px; font-size: 14px; }
@media (pointer: coarse) { .gs-in, .gs-btn { min-height: 44px; } }
#goals-strip[hidden] { display: none; } html.immersive #goals-strip { display: none; }
.gs-title { font-weight: 700; } .gs-chip { padding: 2px 10px; border: 1px solid var(--line); border-radius: 12px; font-variant-numeric: tabular-nums; } .gs-met { background: var(--navy); color: var(--frame); border-color: var(--navy); }
.gs-next { flex: 1 1 220px; min-width: 0; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.goal-all { margin-top: 10px; font-size: 13px; } .goal-all summary { cursor: pointer; color: var(--muted); min-height: 32px; } .goal-all .milestones { margin-top: 6px; }`;
let goalsStyled = false;
export function addGoalStyles(doc) {
  if (goalsStyled || !doc.body) return;
  const style = doc.createElement("style"); style.textContent = GOALS_CSS; doc.body.append(style); goalsStyled = true;
}

// Sample goals for ?goals=demo, so the panel can be looked at without a server. Generic on purpose: the site is public.
export function demoGoals(today) {
  const month = goalDay(today).slice(0, 7), y = Number(month.slice(0, 4)), m = Number(month.slice(5));
  const at = (k) => { const n = (m - 1 + k), yy = y + Math.floor(n / 12); return `${yy}-${String((((n % 12) + 12) % 12) + 1).padStart(2, "0")}`; };
  return {
    year: y, title: "Demo goals",
    goals: [
      { id: "strong", title: "Get strong", why: "Sample goal with lift targets read from TrueCoach.",
        targets: [{ id: "squat", label: "Squat", kind: "lift", match: ["squat", "squats"], start: 40, target: 80, unit: "kg" },
          { id: "pullups", label: "Strict pull-ups", kind: "number", start: 0, current: 1, target: 5, unit: "reps" },
          { id: "waist", label: "Waist", kind: "number", start: 32, current: 31.5, target: 30, unit: "in", lower: true, log: [{ day: goalDay(today - 9), value: 31.5 }] }],
        milestones: [{ month: at(0), text: "Train three times every week", done: true }, { month: at(0), text: "Check targets with the coach", done: false }, { month: at(1), text: "Add a fourth session" }] },
      { id: "build", title: "Build something", why: "Sample goal with monthly milestones.", targets: [],
        milestones: [{ month: at(-1), text: "Pick the project", done: true }, { month: at(0), text: "Ship a first version", done: false }, { month: at(2), text: "Show it to someone" }] },
    ],
    habits: [{ id: "gym", label: "Gym", per_week: 3, source: "truecoach" }, { id: "walk", label: "Long walk", per_week: 1, source: "log", log: [] }, { id: "weigh-in", label: "Weigh in", per_week: 7, source: "log", unit: "kg", log: [goalDay(today - 1)], values: { [goalDay(today - 1)]: 70.4 } }],
    checkins: [{ day: goalDay(today - 1), note: "Sample check-in note." }],
  };
}
