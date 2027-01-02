// Lift progress: parse the weight out of a TrueCoach result, group results by exercise, and draw one small line chart per exercise.
// Imports nothing and stores nothing (main.js owns the dialog and localStorage). The DOM is passed in so tests can use a double.
export const KG_PER_LB = 0.45359237;
const SVG_NS = "http://www.w3.org/2000/svg";
const NUM = "\\d+(?:\\.\\d+)?";
// A number or a short list/range of numbers ("20/22.5/25", "15-20"), then an optional unit. A number list shares the unit that ends it.
const WEIGHT = new RegExp(`(${NUM}(?:\\s*(?:/|,|-|to|&|and)\\s*${NUM})*)\\s*(kgs?|kilos?|kilograms?|lbs?|pounds?)?(?![a-z])`, "gi");

// "17.5kg" -> { kind: "weight", kg: 17.5, each: false }. The largest number that has a unit wins; no unit anywhere is not a weight.
export function parseWeight(result) {
  const text = String(result ?? "");
  let best = 0;
  for (const m of text.matchAll(WEIGHT)) {
    if (!m[2]) continue;
    const per = /^(kg|kilo)/i.test(m[2]) ? 1 : KG_PER_LB;
    for (const n of m[1].match(new RegExp(NUM, "g"))) best = Math.max(best, Number(n) * per);
  }
  return best > 0 ? { kind: "weight", kg: best, each: /\beach\b/i.test(text) } : null;
}

// "1:30", "45 sec", "2 minutes", "90s plank" -> seconds, or null. "400m" and "8 reps" are not times.
const CLOCK = /(?<![\d:.])(\d{1,2}):(\d{2})(?::(\d{2}))?(?![\d:])/;
const SECS = new RegExp(`(${NUM})\\s*(?:s|secs?|seconds?)(?![a-z])`, "gi"), MINS = new RegExp(`(${NUM})\\s*(?:mins?|minutes?)(?![a-z])`, "gi");
export function parseTime(result) {
  const text = String(result ?? "");
  const clock = CLOCK.exec(text);
  if (clock) return clock[3] ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : Number(clock[1]) * 60 + Number(clock[2]);
  const top = (re) => Math.max(0, ...[...text.matchAll(re)].map((m) => Number(m[1])));
  const seconds = Math.round(top(MINS) * 60 + top(SECS));
  return seconds > 0 ? seconds : null;
}

// A weight wins over a time; anything else (empty, "done", "8 reps") is null.
export function parseResult(result) {
  const w = parseWeight(result);
  if (w) return w;
  const seconds = parseTime(result);
  return seconds ? { kind: "time", seconds } : null;
}

// A weight in kg shown in the chosen unit, to one decimal without a trailing ".0".
export const inUnit = (kg, unit) => (unit === "lb" ? kg / KG_PER_LB : kg);
export const weightText = (kg, unit) => String(Math.round(inUnit(kg, unit) * 10) / 10);
// 45 -> "45 s", 90 -> "1:30".
export const timeText = (seconds) => (seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`);
// One point's value as a number in the chart (seconds for a timed exercise), and as text with its unit.
const valueOf = (p, unit) => (p.kind === "time" ? p.seconds : inUnit(p.kg, unit));
const valueText = (p, unit) => (p.kind === "time" ? timeText(p.seconds) : `${weightText(p.kg, unit)} ${unit}${p.each ? " each" : ""}`);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2026-11-30" -> "Nov 30", or "Nov 30, 2025" when the year differs from refYear.
export function dayText(day, refYear) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day));
  if (!m) return String(day ?? "");
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}${refYear && Number(m[1]) !== refYear ? `, ${m[1]}` : ""}`;
}

// This coach uses these labels interchangeably. Preserve original entries for exports.
export function liftName(name) {
  const text = typeof name === "string" ? name.trim() : "";
  if (/^squats?$/i.test(text)) return "Squat";
  return /^(?:barbell[\s-]+)?(?:spoto|paused?)[\s-]+bench(?:[\s-]+press)?$/i.test(text) ? "Paused bench" : text;
}

// Group by display name, case-insensitively; the latest spelling is shown.
// Returns the exercises with a weight or a time, most recently done first. A group is "weight" if any result is a weight, else "time".
// points: the results of that kind, by day; entries: every entry of the exercise, by day. Exercises with neither are left out.
// Squat, deadlift and bench always lead, in that order (Quinn, 2026-12-01); variations like "Belt Squat" are not them.
export const MAIN_LIFTS = [["squat", "squats", "back squat", "back squats"], ["deadlift", "deadlifts", "conventional deadlift"], ["bench", "bench press", "barbell bench press"]];
const mainRank = (key) => { const i = MAIN_LIFTS.findIndex((names) => names.includes(key)); return i < 0 ? MAIN_LIFTS.length : i; };
export function groupLifts(entries) {
  const sorted = (Array.isArray(entries) ? entries : []).filter((e) => e && typeof e.name === "string" && e.name.trim() && typeof e.day === "string")
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : (a.position ?? 0) - (b.position ?? 0)));
  const map = new Map();
  for (const e of sorted) {
    const name = liftName(e.name), key = name.toLowerCase();
    if (!map.has(key)) map.set(key, { key, name, kind: "time", entries: [], parsed: [] });
    const g = map.get(key), r = e.source === "solo" && Number.isFinite(e.kg) ? { kind: "weight", kg: e.kg, each: !!e.each } : parseResult(e.result);
    // Keep the recorded spelling for a single squat entry. The chart and picker always use the shared name.
    g.name = key === "squat" && !g.entries.length ? e.name.trim() : name;
    if (e.assisted) g.assisted = true;
    g.entries.push(e);
    if (r) { g.parsed.push({ ...e, ...r }); if (r.kind === "weight") g.kind = "weight"; }
  }
  const last = (g) => g.entries.at(-1).day;
  return map.size ? [...map.values()].map((g) => ({ key: g.key, name: g.name, kind: g.kind, entries: g.entries, points: g.parsed.filter((p) => p.kind === g.kind) }))
    .filter((g) => g.points.length).sort((a, b) => mainRank(a.key) - mainRank(b.key) || (last(a) < last(b) ? 1 : last(a) > last(b) ? -1 : a.name.localeCompare(b.name))) : [];
}

// The range filter: how many days back from today each choice reaches (0: all time).
export const RANGES = [["1m", "1M", 30], ["3m", "3M", 91], ["6m", "6M", 182], ["1y", "1Y", 365], ["all", "All", 0]];
const dayNumber = (day) => Date.parse(day + "T00:00:00Z") / 86400000;
// The group with only the points inside the range ending on today (days since 1970); null when none are.
export function inRange(group, range, today) {
  const reach = RANGES.find(([id]) => id === range)?.[2] ?? 0;
  const points = reach ? group.points.filter((p) => dayNumber(p.day) > today - reach) : group.points;
  return points.length ? { ...group, points } : null;
}
// "+10 lb (+5%)", "+15 s (+50%)", "No change", or null with fewer than two points. First point to latest.
export function changeText(group, unit) {
  const { points } = group;
  if (points.length < 2) return null;
  const a = valueOf(points[0], unit), z = valueOf(points.at(-1), unit);
  const d = Math.round((z - a) * 10) / 10;
  if (!d) return "No change";
  const size = group.kind === "time" ? timeText(Math.abs(d)) : `${Math.abs(d)} ${unit}`, pct = a > 0 ? Math.round(((z - a) / a) * 100) : null;
  return `${d > 0 ? "+" : "-"}${size}${pct !== null ? ` (${pct > 0 ? "+" : ""}${pct}%)` : ""}`;
}

// 3 to 4 round tick values inside [lo, hi].
export function niceTicks(lo, hi) {
  const rough = (hi - lo) / 3, mag = 10 ** Math.floor(Math.log10(rough));
  for (const k of [1, 2, 2.5, 5, 10, 20, 25, 50]) {
    const step = k * mag, ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
    if (ticks.length <= 4) return ticks;
  }
  return [lo, hi];
}

// Chart geometry in a W x H box: x is real time, y has a little padding around min and max (not forced to zero).
export const CHART = { w: 320, h: 172, l: 40, r: 18, t: 14, b: 26 };
export function chartModel(points, unit) {
  const { w, h, l, r, t, b } = CHART;
  const values = points.map((p) => valueOf(p, unit)), days = points.map((p) => Date.parse(p.day + "T00:00:00Z") / 86400000);
  const min = Math.min(...values), max = Math.max(...values);
  const pad = max > min ? (max - min) * 0.12 : Math.max(1, max * 0.05);
  const lo = min - pad, hi = max + pad, d0 = days[0], d1 = days.at(-1);
  const x = (day) => (d1 > d0 ? l + ((day - d0) / (d1 - d0)) * (w - l - r) : l + (w - l - r) / 2);
  const y = (v) => t + (1 - (v - lo) / (hi - lo)) * (h - t - b);
  return {
    xs: days.map(x), ys: values.map(y), values,
    ticks: niceTicks(lo, hi).map((v) => ({ y: y(v), label: points[0].kind === "time" ? timeText(Math.round(v)) : String(Math.round(v * 10) / 10) })),
  };
}

// The inline chart for one exercise with two or more weights. Pointer, tap and arrow keys move between points.
export function renderChart(doc, group, unit, refYear) {
  const { w, h, l, r, t, b } = CHART, pts = group.points, m = chartModel(pts, unit);
  const wrap = doc.createElement("div"); wrap.setAttribute("class", "lift-chart");
  const svg = doc.createElementNS(SVG_NS, "svg");
  const el = (tag, attrs, parent = svg) => { const e = doc.createElementNS(SVG_NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.append(e); return e; };
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("class", "lift-svg"); svg.setAttribute("tabindex", "0"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${group.name}: ${pts.length} results from ${dayText(pts[0].day, refYear)} to ${dayText(pts.at(-1).day, refYear)}. Use the left and right arrow keys to move between points.`);
  for (const tick of m.ticks) {
    el("line", { x1: l, x2: w - r, y1: tick.y, y2: tick.y, class: "lc-grid", "data-grid": "1" });
    const label = el("text", { x: l - 6, y: tick.y + 3.5, "text-anchor": "end", class: "lc-tick" }); label.textContent = tick.label;
  }
  const first = el("text", { x: l, y: h - 8, "text-anchor": "start", class: "lc-tick" }); first.textContent = dayText(pts[0].day, refYear);
  const lastDate = el("text", { x: w - r, y: h - 8, "text-anchor": "end", class: "lc-tick" }); lastDate.textContent = dayText(pts.at(-1).day, refYear);
  el("path", { d: m.xs.map((x, i) => `${i ? "L" : "M"}${x.toFixed(1)} ${m.ys[i].toFixed(1)}`).join(" "), class: "lc-line", fill: "none" });
  const cross = el("line", { x1: 0, x2: 0, y1: t - 6, y2: h - b, class: "lc-cross", visibility: "hidden" });
  const dots = pts.map((p, i) => el("circle", { cx: m.xs[i].toFixed(1), cy: m.ys[i].toFixed(1), r: 4, class: "lc-dot", "data-point": String(i) }));
  const top = el("text", { x: m.xs.at(-1), y: m.ys.at(-1) - 11, "text-anchor": "end", class: "lc-last" });
  top.textContent = valueText(pts.at(-1), unit).replace(/ each$/, "");
  const tip = doc.createElement("div"); tip.setAttribute("class", "lift-tip"); tip.setAttribute("role", "status"); tip.hidden = true;
  let active = -1;
  const show = (i) => {
    active = Math.max(0, Math.min(pts.length - 1, i));
    const p = pts[active];
    cross.setAttribute("x1", m.xs[active]); cross.setAttribute("x2", m.xs[active]); cross.setAttribute("visibility", "visible");
    dots.forEach((d, k) => d.setAttribute("r", k === active ? 5 : 4));
    const lines = [`${dayText(p.day, refYear)}: ${valueText(p, unit)}`, p.result ? `Result: ${p.result}` : "", p.info ? `Prescription: ${p.info}` : ""].filter(Boolean);
    tip.replaceChildren(...lines.map((text, k) => { const row = doc.createElement("div"); if (!k) row.setAttribute("class", "lift-tip-head"); row.textContent = text; return row; }));
    tip.hidden = false;
    const pct = Math.max(18, Math.min(82, (m.xs[active] / w) * 100));
    tip.style.left = pct + "%";
  };
  const hide = () => { active = -1; cross.setAttribute("visibility", "hidden"); dots.forEach((d) => d.setAttribute("r", 4)); tip.hidden = true; };
  // Each point owns the strip of the plot nearest to it, so a tap anywhere near a dot picks it.
  pts.forEach((_, i) => {
    const from = i ? (m.xs[i - 1] + m.xs[i]) / 2 : l - 20, to = i < pts.length - 1 ? (m.xs[i] + m.xs[i + 1]) / 2 : w - r + 12;
    const hit = el("rect", { x: from, y: t - 6, width: Math.max(to - from, 1), height: h - b - t + 6, fill: "transparent", class: "lc-hit", "data-hit": String(i) });
    hit.addEventListener("pointerenter", () => show(i));
    hit.addEventListener("pointerdown", () => show(i));
    hit.addEventListener("pointerleave", (e) => { if (e?.pointerType === "mouse") hide(); });
  });
  svg.addEventListener("focus", () => { if (active < 0) show(pts.length - 1); });
  svg.addEventListener("blur", hide);
  svg.addEventListener("keydown", (e) => {
    const next = e.key === "ArrowLeft" ? active - 1 : e.key === "ArrowRight" ? active + 1 : e.key === "Home" ? 0 : e.key === "End" ? pts.length - 1 : null;
    if (next === null) return;
    e.preventDefault?.();
    show(active < 0 && e.key === "ArrowLeft" ? pts.length - 2 : next);
  });
  wrap.append(svg, tip);
  return wrap;
}

// The dialog's styles live here, not in the page shell, and are added on first use.
const LIFT_CSS = `#lifts-backdrop { position: fixed; inset: 0; z-index: 30; background: #3c303373; }
#lifts-panel { position: fixed; z-index: 31; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(94vw, 520px); max-height: 88vh; overflow-y: auto; overscroll-behavior: contain; padding: 16px; background: var(--frame); border: 1px solid var(--line); border-radius: 16px; box-shadow: 0 14px 36px #3c303340; }
#lifts-panel > * + * { margin-top: 10px; } #lifts-status { margin-bottom: 0; } #lifts-status:empty { display: none; }
#lifts-controls { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
#lifts-range, #lifts-units { display: flex; gap: 4px; } #lifts-range button, #lifts-units button { min-height: 44px; min-width: 44px; padding: 0 10px; border-radius: 22px; } #lifts-range button[aria-pressed="true"], #lifts-units button[aria-pressed="true"] { background: var(--ink); color: #fff; }
#lifts-list { display: grid; gap: 10px; }
.lift-card { padding: 12px; border: 1px solid var(--soft); border-radius: 12px; } .lift-card h3 { margin: 0; font-size: 15px; text-transform: capitalize; }
.lift-card p { margin: 4px 0 0; } .lift-big { font-size: 30px; font-weight: 800; line-height: 1.1; color: var(--navy); font-variant-numeric: tabular-nums; }
.lift-unit, .lift-change { color: var(--muted); font-size: 13px; }
.lift-chart { position: relative; margin-top: 0; } .lift-svg { display: block; width: 100%; height: auto; overflow: visible; touch-action: pan-y; } .lift-svg:focus-visible { outline: 2px solid var(--navy); outline-offset: 2px; border-radius: 6px; }
.lc-grid { stroke: var(--soft); stroke-width: 1; } .lc-tick { fill: var(--muted); font-size: 10px; } .lc-line { stroke: var(--navy); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.lc-dot { fill: var(--navy); stroke: var(--frame); stroke-width: 2; } .lc-cross { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 3 3; } .lc-last { fill: var(--navy); font-size: 11px; font-weight: 700; }
.lift-tip { position: absolute; top: 0; transform: translateX(-50%); max-width: 70%; padding: 6px 8px; background: var(--frame); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 4px 12px #3c303333; font-size: 12px; pointer-events: none; } .lift-tip[hidden] { display: none; } .lift-tip-head { font-weight: 700; }`;
let styled = false;
export function addStyles(doc) {
  if (styled || !doc.body) return;
  const style = doc.createElement("style"); style.textContent = LIFT_CSS; doc.body.append(style); styled = true;
}

// All cards into one container: squat, deadlift and bench first, then the most recently done.
// With a range, each card holds only that range's points and a card with none is left out. Returns how many cards it drew.
export function renderLifts(doc, container, entries, unit, range = "all", today = Infinity) {
  addStyles(doc);
  const cards = groupLifts(entries).map((g) => inRange(g, range, today)).filter(Boolean);
  const refYear = Number(String(cards[0]?.entries.at(-1).day ?? "").slice(0, 4)) || 0;
  const make = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.setAttribute("class", cls); if (text !== undefined) e.textContent = text; return e; };
  container.replaceChildren(...cards.map((g) => {
    const card = make("section", "lift-card"), latest = g.points.at(-1);
    g.name = liftName(g.name);
    card.setAttribute("aria-label", g.name);
    const now = make("p", "lift-now");
    if (g.kind === "time") now.append(make("span", "lift-big", timeText(latest.seconds)));
    else now.append(make("span", "lift-big", weightText(latest.kg, unit)), make("span", "lift-unit", ` ${unit}${latest.each ? " each" : ""}`));
    card.append(make("h3", "", g.name), now);
    if (g.assisted) card.append(make("small", "", "Assistance · lower is better"));
    if (g.points.some(p => p.source === "solo")) {
      const best = g.points.reduce((a, b) => (g.assisted ? a.kg <= b.kg : a.kg >= b.kg) ? a : b);
      card.append(make("p", "lift-change", (g.assisted ? "Least assistance " : "Best ") + valueText(best, unit) + " · " + dayText(best.day, refYear)));
      if (latest.source === "solo") card.append(make("small", "", "Solo · " + latest.result));
    }
    const change = changeText(g, unit);
    if (change) card.append(make("p", "lift-change", change));
    if (g.points.length >= 2) card.append(renderChart(doc, g, unit, refYear));
    return card;
  }));
  return cards.length;
}

// Sample history for ?lifts=demo: 26 weekly sessions ending on the given day, so the view and its ranges can be looked at without TrueCoach.
export function demoEntries(endDay = "2026-12-02") {
  const end = Date.parse(endDay + "T12:00:00Z"), out = [], weeks = 26;
  // Steady gains with an off week now and then.
  const climb = (start, step, every) => (i) => Math.round((start + step * Math.floor(i / every) - (i % 7 === 5 ? step : 0)) * 10) / 10;
  const plan = [
    ["bench", "3x8 RPE 6", climb(30, 2.5, 4), "kg"],
    ["Squats", "3x8", climb(40, 2.5, 3), "kg"],
    ["Deadlift", "3x8 RPE 6", climb(50, 2.5, 3), "kg"],
    ["Single Arm Half Kneeling Lat Pulldown", "3x10", climb(15, 2.5, 3), "lbs each"],
    ["Face Pulls", "3x10", climb(10, 2.5, 4), "lbs"],
    ["Plank", "3 rounds", climb(20, 5, 3), "s"],
    ["Deadbug", "3x10", () => "", ""],
  ];
  for (let i = 0; i < weeks; i++) {
    const day = new Date(end - (weeks - 1 - i) * 7 * 86400000).toISOString().slice(0, 10);
    plan.forEach(([name, info, value, unit], k) => out.push({ day, name, info, result: unit ? `${value(i)}${unit}` : "", workout: `demo-${i}`, position: k }));
  }
  out.push({ day: endDay, name: "Belt Squat", info: "3x10", result: "10kg", workout: `demo-${weeks - 1}`, position: 9 });
  return out;
}
