// Goals (docs/GOALS.md): yearly goals with numeric targets, weekly habits and monthly milestones, stored on the sync server as one JSON document.
// Lift targets read their current value from the TrueCoach lift history; the "truecoach" habit counts this week's workout days from it too.
// Pure functions plus the home-screen strip; goals_board.js draws the board, main.js owns fetching and saving. The DOM is passed in so tests can use a double.
import { groupLifts, KG_PER_LB } from "./lifts.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/, MONTH = /^\d{4}-\d{2}$/;
export const GOAL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const WEIGH_IN_HABIT = "weigh-in";  // the habit id that earns the daily coin and takes a kg entry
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
    if (kind === "number" && Array.isArray(t?.log)) out.log = measurements(t.log);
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
  }));
  const checkins = list(src.checkins, 60).filter((c) => c && DAY.test(c.day) && text(c.note, 600)).map((c) => ({ day: c.day, note: text(c.note, 600) })).sort((a, b) => (a.day < b.day ? -1 : 1));
  return { year: Number.isInteger(src.year) ? src.year : null, title: text(src.title, 60), goals, habits, checkins };
}

// The best weight ever logged for a lift target, in the target's unit, or null when nothing matches.
export function liftBest(t, entries) {
  const names = t.match?.length ? t.match : [t.label.toLowerCase()];
  const group = groupLifts(entries).find((g) => g.kind === "weight" && names.includes(g.key));
  if (!group) return null;
  const kg = Math.max(...group.points.map((p) => p.kg));
  return Math.round((/^lbs?$/i.test(t.unit) ? kg / KG_PER_LB : kg) * 10) / 10;
}

// { current, pct } for any target: pct is 0..100 of the way from start to target (either direction), null without a start.
export function targetProgress(t, entries) {
  const current = t.kind === "lift" ? (liftBest(t, entries) ?? t.start) : (t.current ?? t.start);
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
  const habits = g.habits.map((h) => { const count = habitWeek(h, entries, today); return { label: h.label, count, per_week: h.per_week, met: count >= h.per_week }; });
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
  el.setAttribute("aria-label", `Open goals. ${sum.habits.map((h) => `${h.label} ${h.count} of ${h.per_week} this week`).join(", ")}${sum.next ? `. ${sum.next.now ? "This month" : "Next"}: ${sum.next.text}` : ""}`);
  return true;
}

const GOALS_CSS = `#goals-strip { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; width: 100%; margin: 10px 0 0; padding: 10px 14px; min-height: 44px; text-align: left; font-size: 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--frame); }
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
