// Goals (docs/GOALS.md): yearly goals with numeric targets, weekly habits and monthly milestones, stored on the sync server as one JSON document.
// Lift targets read their current value from the TrueCoach lift history; the "truecoach" habit counts this week's workout days from it too.
// Pure functions plus a renderer; main.js owns the dialog, fetching and saving. The DOM is passed in so tests can use a double.
import { groupLifts, KG_PER_LB } from "./lifts.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/, MONTH = /^\d{4}-\d{2}$/;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

// Pacific day numbers (days since 1970-01-01) and their YYYY-MM-DD text.
export const goalDay = (days) => new Date(days * 86400000).toISOString().slice(0, 10);
export const goalDays = (day) => Math.round(Date.parse(day + "T00:00:00Z") / 86400000);
// Weeks start on Monday. Day 0 was a Thursday.
export const weekStart = (days) => days - ((days + 3) % 7);

// Whatever the server holds (written by this panel or by an MCP server) becomes a safe, bounded shape. Unknown fields are kept on save, not shown.
export function normalizeGoals(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const target = (t) => {
    const kind = t?.kind === "lift" ? "lift" : "number";
    const out = { id: text(t?.id, 40), label: text(t?.label, 60), kind, start: num(t?.start), target: num(t?.target), unit: text(t?.unit, 12), lower: t?.lower === true, note: text(t?.note, 140) };
    if (kind === "lift") out.match = list(t?.match, 8).map((m) => text(m, 60).toLowerCase()).filter(Boolean);
    else out.current = num(t?.current);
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

// Edits return a new raw document, keeping anything the panel does not know about.
export function toggleMilestone(raw, goalId, month, index) {
  const doc = structuredClone(raw), goal = doc.goals?.find((g) => (g?.id ?? "") === goalId);
  const mine = (goal?.milestones ?? []).filter((m) => m?.month === month);
  if (mine[index]) mine[index].done = mine[index].done !== true;
  return doc;
}
export function logHabit(raw, habitId, day) {
  const doc = structuredClone(raw), habit = doc.habits?.find((h) => (h?.id ?? "") === habitId);
  if (habit) { const log = Array.isArray(habit.log) ? habit.log : []; habit.log = log.includes(day) ? log.filter((d) => d !== day) : [...log, day].sort(); }
  return doc;
}

const amount = (v, unit) => { const n = Math.round(v * 10) / 10; return `${n}${unit ? ` ${n === 1 && unit === "reps" ? "rep" : unit}` : ""}`; };
export const monthTitle = (month) => `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

// Draws the whole panel body. actions: { milestone(goalId, month, index), habit(habitId) }; omit them to draw read-only.
export function renderGoals(doc, container, raw, entries, today, actions = {}) {
  addGoalStyles(doc);
  const g = normalizeGoals(raw), day = goalDay(today), month = day.slice(0, 7);
  const make = (tag, cls, content) => { const e = doc.createElement(tag); if (cls) e.setAttribute("class", cls); if (content !== undefined) e.textContent = content; return e; };
  const out = [];
  if (g.habits.length) {
    const box = make("section", "goal-habits");
    box.setAttribute("aria-label", "This week");
    box.append(make("h3", "", "This week"));
    const row = make("div", "habit-row");
    for (const h of g.habits) {
      const n = habitWeek(h, entries, today), chip = make("div", `habit${n >= h.per_week ? " habit-met" : ""}`);
      chip.append(make("span", "habit-label", h.label), make("span", "habit-count", `${n}/${h.per_week}`));
      if (h.source === "log" && actions.habit) {
        const today_ = h.log.includes(day), b = make("button", "habit-log", today_ ? "Logged today" : "+ Today");
        b.setAttribute("aria-pressed", String(today_)); b.setAttribute("aria-label", `${today_ ? "Remove" : "Log"} ${h.label} today`);
        b.addEventListener("click", () => actions.habit(h.id));
        chip.append(b);
      }
      row.append(chip);
    }
    box.append(row); out.push(box);
  }
  for (const goal of g.goals) {
    const card = make("section", "goal-card");
    card.setAttribute("aria-label", goal.title);
    card.append(make("h3", "", goal.title));
    if (goal.why) card.append(make("p", "goal-why", goal.why));
    for (const t of goal.targets) {
      const { current, pct } = targetProgress(t, entries), row = make("div", "goal-target");
      const head = make("div", "target-head");
      head.append(make("span", "target-label", t.label), make("span", "target-now", current === null ? "—" : amount(current, t.unit)));
      const bar = make("div", "target-bar"), fill = make("div", "target-fill");
      fill.style.width = `${pct ?? 0}%`; bar.setAttribute("role", "img");
      bar.setAttribute("aria-label", `${t.label}: ${current === null ? "no result yet" : amount(current, t.unit)} toward ${amount(t.target, t.unit)}${pct === null ? "" : `, ${pct}%`}`);
      bar.append(fill);
      const foot = make("div", "target-foot", `${t.start === null ? "" : `${amount(t.start, t.unit)} → `}${amount(t.target, t.unit)}${pct === null ? "" : ` · ${pct}%`}${t.note ? ` · ${t.note}` : ""}`);
      row.append(head, bar, foot); card.append(row);
    }
    const now = goal.milestones.filter((m) => m.month === month);
    if (now.length) {
      card.append(make("h4", "", `${MONTH_NAMES[Number(month.slice(5)) - 1]} milestones`));
      const ul = make("ul", "milestones");
      now.forEach((m, i) => {
        const li = make("li", m.done ? "done" : "");
        if (actions.milestone) {
          const b = make("button", "milestone", `${m.done ? "✓" : "○"} ${m.text}`);
          b.setAttribute("aria-pressed", String(m.done));
          b.addEventListener("click", () => actions.milestone(goal.id, month, i));
          li.append(b);
        } else li.textContent = `${m.done ? "✓" : "○"} ${m.text}`;
        ul.append(li);
      });
      card.append(ul);
    }
    const next = goal.milestones.find((m) => m.month > month);
    if (next) card.append(make("p", "goal-next", `Next · ${monthTitle(next.month)}: ${next.text}`));
    const all = goal.milestones.filter((m) => m.month !== month);
    if (all.length) {
      const more = make("details", "goal-all"), sum = make("summary", "", `All milestones (${goal.milestones.filter((m) => m.done).length}/${goal.milestones.length} done)`);
      const ul = make("ul", "milestones");
      for (const m of all) ul.append(make("li", m.done ? "done" : "", `${m.done ? "✓" : "○"} ${monthTitle(m.month)}: ${m.text}`));
      more.append(sum, ul); card.append(more);
    }
    out.push(card);
  }
  const last = g.checkins.at(-1);
  if (last) {
    const box = make("section", "goal-checkin");
    box.append(make("h3", "", `Last check-in · ${monthTitle(last.day.slice(0, 7)).split(" ")[0]} ${Number(last.day.slice(8))}`), make("p", "", last.note));
    out.push(box);
  }
  container.replaceChildren(...out);
  return g.goals.length;
}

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
  if (sum.next) parts.push(make("span", "gs-next", `${sum.next.now ? "This month" : MONTH_NAMES[Number(sum.next.month.slice(5)) - 1]}: ${sum.next.text}`));
  el.replaceChildren(...parts);
  el.setAttribute("aria-label", `Open goals. ${sum.habits.map((h) => `${h.label} ${h.count} of ${h.per_week} this week`).join(", ")}${sum.next ? `. ${sum.next.now ? "This month" : "Next"}: ${sum.next.text}` : ""}`);
  return true;
}

const GOALS_CSS = `#goals-backdrop { position: fixed; inset: 0; z-index: 30; background: #3c303373; }
#goals-panel { position: fixed; z-index: 31; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(94vw, 560px); max-height: 88vh; overflow-y: auto; overscroll-behavior: contain; padding: 16px; background: var(--frame); border: 1px solid var(--line); border-radius: 16px; box-shadow: 0 14px 36px #3c303340; }
#goals-panel > * + * { margin-top: 10px; } #goals-status:empty { display: none; } #goals-list { display: grid; gap: 10px; }
.goal-card, .goal-habits, .goal-checkin { padding: 12px; border: 1px solid var(--soft); border-radius: 12px; }
.goal-card h3, .goal-habits h3, .goal-checkin h3 { margin: 0; font-size: 15px; } .goal-card h4 { margin: 12px 0 4px; font-size: 13px; color: var(--muted); }
.goal-why, .goal-next, .goal-checkin p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
.goal-target { margin-top: 10px; } .target-head { display: flex; justify-content: space-between; gap: 8px; font-weight: 700; } .target-now { color: var(--navy); font-variant-numeric: tabular-nums; }
.target-bar { height: 10px; margin-top: 4px; background: var(--soft); border-radius: 5px; overflow: hidden; } .target-fill { height: 100%; background: var(--navy); border-radius: 5px; min-width: 2px; }
.target-foot { margin-top: 2px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.habit-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.habit { display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 12px; border: 1px solid var(--line); border-radius: 22px; min-height: 44px; } .habit-met { background: var(--navy); color: var(--frame); border-color: var(--navy); }
.habit-label { font-weight: 700; } .habit-count { font-variant-numeric: tabular-nums; } .habit-log { min-height: 34px; padding: 0 12px; border-radius: 17px; font-size: 13px; }
.milestones { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; } .milestones li.done { color: var(--muted); }
.milestone { width: 100%; min-height: 44px; text-align: left; padding: 6px 10px; } .milestone[aria-pressed="true"] { color: var(--muted); text-decoration: line-through; }
#goals-strip { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; width: 100%; margin: 10px 0 0; padding: 10px 14px; min-height: 44px; text-align: left; font-size: 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--frame); }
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
          { id: "pullups", label: "Strict pull-ups", kind: "number", start: 0, current: 1, target: 5, unit: "reps" }],
        milestones: [{ month: at(0), text: "Train three times every week", done: true }, { month: at(0), text: "Check targets with the coach", done: false }, { month: at(1), text: "Add a fourth session" }] },
      { id: "build", title: "Build something", why: "Sample goal with monthly milestones.", targets: [],
        milestones: [{ month: at(-1), text: "Pick the project", done: true }, { month: at(0), text: "Ship a first version", done: false }, { month: at(2), text: "Show it to someone" }] },
    ],
    habits: [{ id: "gym", label: "Gym", per_week: 3, source: "truecoach" }, { id: "walk", label: "Long walk", per_week: 1, source: "log", log: [] }],
    checkins: [{ day: goalDay(today - 1), note: "Sample check-in note." }],
  };
}
