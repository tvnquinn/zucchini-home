import { liftName } from "./lifts.js";

// Shared by the phone, MCP and Glacier. One independent workout per Pacific day.
// Compact, versioned rows: [exercise, unit, weight, reps, weight, reps, ...].
export const sundayTemplate = [
  ["Assisted pull-up", "3 × 5–8", 45], ["Hip thrust", "3 × 8–12"],
  ["Lateral raise", "3 × 12–15", 10], ["Seated cable row", "2 × 10–12"], ["Hip abduction", "2 × 15–20"],
];
export function soloAssisted(name) { return /^assisted pull[- ]?ups?$/i.test(name); }
export function validSoloDay(day) {
  return typeof day === "string" && /^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}
export function checkSolo(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 20) throw Error("Log between 1 and 20 exercises.");
  const names = new Set();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 4 || row.length > 42 || row.length % 2) throw Error("Enter 1–20 sets per lift.");
    const [name, unit] = row;
    if (typeof name !== "string" || !name || name.trim() !== name || name.length > 60 || /[\x00-\x1f]/.test(name)) throw Error("Enter an exercise name up to 60 characters.");
    if (names.has(name.toLowerCase())) throw Error("Combine all sets of " + name + " on one line.");
    names.add(name.toLowerCase());
    if (unit !== "kg" && unit !== "lb") throw Error("Choose kg or lb.");
    for (let i = 2; i < row.length; i += 2) {
      const w = row[i], n = row[i + 1];
      if (!Number.isFinite(w) || w < 0 || w > 3000 || (!w && !soloAssisted(name) && !/^strict pull[- ]?ups?$/i.test(name))) throw Error("Check the load for " + name + ".");
      if (!Number.isInteger(n) || n < 1 || n > 500) throw Error("Enter whole reps for " + name + ".");
    }
  }
  return rows;
}
export function unpackSolo(row) {
  const sets = [];
  for (let i = 2; i < row.length; i += 2) sets.push({ weight: row[i], reps: row[i + 1] });
  return sets;
}
export function soloEntries(doc) {
  const out = [];
  for (const [day, rows] of Object.entries(doc?.soloV1 || {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!validSoloDay(day)) continue;
    try { checkSolo(rows); } catch { continue; }
    rows.forEach((row, position) => {
      const [name, unit] = row, assisted = soloAssisted(name), sets = unpackSolo(row);
      const weights = sets.map(s => s.weight);
      const weight = assisted ? Math.min(...weights) : Math.max(...weights);
      const each = /^lateral raise$/i.test(name);
      const result = sets.map(s => s.weight + " " + unit + " × " + s.reps).join(", ") + (assisted ? " assist" : each ? " each" : "");
      out.push({ day, name, position, source: "solo", workout: "solo-" + day, result, info: "", sets, unit, assisted, each, kg: weight * (unit === "lb" ? 0.45359237 : 1) });
    });
  }
  return out;
}
export function mergeSolo(entries, doc) {
  return (entries || []).filter(e => e?.source !== "solo").concat(soloEntries(doc)).sort((a,b) => a.day.localeCompare(b.day));
}
export function putSolo(doc, day, rows, before, today) {
  if (!doc || !Array.isArray(doc.goals)) throw Error("Open a home with goals first.");
  if (!validSoloDay(day) || day > today) throw Error("Choose today or a past date.");
  checkSolo(rows);
  const old = doc.soloV1?.[day] ?? null;
  if (JSON.stringify(old) === JSON.stringify(rows)) return doc;
  if (JSON.stringify(old) !== JSON.stringify(before ?? null)) throw Error("This workout changed on another device. Reopen it to review the saved sets.");
  const next = { ...doc, soloV1: { ...doc.soloV1, [day]: rows } };
  // The existing reminder and older clients count the union of these days and TrueCoach days.
  if (Array.isArray(doc.habits)) next.habits = doc.habits.map(h => h?.id === "gym" ?
    { ...h, log: [...new Set([...(h.log || []), day])].sort() } : h);
  if (encodeURIComponent(JSON.stringify(next)).replace(/%[0-9A-F]{2}/g, "x").length > 30 * 1024)
    throw Error("Goals storage is nearly full. Export your history before adding more sessions.");
  return next;
}
export function soloRepetitionList(weights, reps) {
  const w = weights.trim().split(/\s*,\s*/);
  const times = /^(\d{1,2})\s*[x×]\s*(\d{1,3})$/i.exec(reps.trim());
  const r = times ? Array(Number(times[1])).fill(times[2]) : reps.trim().split(/\s*,\s*/);
  if (!r.length || !r.every(x => /^\d+$/.test(x)) || !w.every(x => /^\d+(?:\.\d+)?$/.test(x)) || (w.length !== 1 && w.length !== r.length))
    throw Error("Enter one load or a load per set. Use 3x8 or 8,7,6 for reps.");
  return r.flatMap((n,i) => [Number(w.length === 1 ? w[0] : w[i]),Number(n)]);
}

const commonLifts = [
  "Squat", "Belt squat", "Bench press", "Paused bench", "Overhead press", "Deadlift", "Paused deadlift",
  "Romanian deadlift", "Bulgarian split squat", "Leg press", "Leg curl", "Hip adduction", "GHD back extension",
  "Strict pull-up", "Lat pulldown", "Single-arm half-kneeling lat pulldown", "Chest supported incline dumbbell row",
  "Face pulls", "Alternating seated DB curl", "Triceps pushdown",
];
const liftKey = name => liftName(name).toLowerCase();
export function exerciseChoices(entries = []) {
  const choices = new Map();
  for (const name of [...sundayTemplate.map(t => t[0]), ...commonLifts, ...entries.map(e => e?.name)]) {
    const text = liftName(name), key = liftKey(text);
    if (text && text.length <= 60 && !/[\x00-\x1f]/.test(text) && !choices.has(key)) choices.set(key, text);
  }
  return [...choices.values()].sort((a, b) => a.localeCompare(b));
}

// No automatically recorded reps. Last weights are editable suggestions.
export function soloEditor(doc, root, snapshot, today, save, expanded = false, entries = []) {
  const el = (tag, text = "", cls = "") => {
    const n = doc.createElement(tag); n.textContent = text; n.className = cls; return n;
  };
  const button = (label, fn, cls = "") => {
    const n = el("button", label, cls); n.type = "button"; n.addEventListener("click", fn); return n;
  };
  const input = (label, value, hint = "") => {
    const n = el("input"); n.setAttribute("aria-label", label); n.value = value; n.placeholder = hint; return n;
  };
  const form = el("div", "", "solo-form"), rows = el("div"), note = el("p"), intro = el("p");
  const date = input("Workout date", today); date.type = "date"; date.max = today;
  const choose = el("select"); choose.setAttribute("aria-label", "Workout template");
  const history = soloEntries(snapshot), days = [...new Set(history.map(x => x.day))].reverse();
  const choices = exerciseChoices([...history, ...entries]);
  const custom = "\u0001"; // A value that cannot be a saved exercise name.
  const option = (value, label) => { const n = el("option", label); n.value = value; choose.append(n); };
  option("sun", "Sunday solo"); option("blank", "Custom workout"); choose.value = "sun";
  for (const day of days) option(day, "Repeat " + day);
  date.value = today;
  const tools = el("div", "", "solo-tools"); tools.append(date, choose);
  const fields = [], drafts = new Map();
  let busy = false, before = null, currentDay = today;
  const add = (name = "", target = "", start, prior = null) => {
    const card = el("div", "", "solo-lift"), head = el("div"), line = el("div", "", "solo-line");
    const title = el("select"), other = input("New exercise name", "", "Type exercise name"), hint = el("small");
    title.setAttribute("aria-label", "Exercise"); other.maxLength = 60;
    const item = (value, label) => { const n = el("option", label); n.value = value; title.append(n); };
    item("", "Choose exercise");
    for (const choice of choices) item(choice, choice);
    item(custom, "Other (type a name)");
    title.value = choices.find(c => liftKey(c) === liftKey(name)) || "";
    const unit = el("select");
    for (const u of ["lb", "kg"]) { const opt = el("option", u); opt.value = u; unit.append(opt); }
    const load = input("", "", "Weight"), reps = input("", "", "Reps");
    const field = { card, title, unit, load, reps, name: () => {
      const selected = title.value === custom ? liftName(other.value) : title.value;
      // Editing weights alone must not rename any exercises in an existing session.
      if (prior && liftKey(selected) === liftKey(prior[0])) return prior[0];
      return selected;
    }};
    fields.push(field);
    head.append(title, button("Remove", () => {
      fields.splice(fields.indexOf(field), 1); card.remove();
    }, "solo-remove"));
    const labeled = (text, control) => {
      const label = el("label", text); label.append(control); return label;
    };
    const entered = new Map();
    let active = title.value;
    const show = (initial) => {
      const selected = title.value, label = selected === custom ? "" : selected;
      other.hidden = selected !== custom;
      const last = history.filter(e => e.day < currentDay && liftKey(e.name) === liftKey(label)).at(-1);
      const saved = initial && prior !== null;
      const weights = (saved ? unpackSolo(prior) : last?.sets || []).map(s => s.weight);
      const preset = sundayTemplate.find(t => t[0] === label);
      const suggestion = initial ? start : preset?.[2];
      const draft = entered.get(selected);
      unit.value = draft?.unit ?? (saved ? prior[1] : last?.unit ?? "lb");
      load.value = draft?.load ?? (weights.length ? new Set(weights).size === 1 ? String(weights[0]) : weights.join(",") : String(suggestion ?? ""));
      reps.value = draft?.reps ?? (saved ? unpackSolo(prior).map(s => s.reps).join(",") : "");
      unit.setAttribute("aria-label", "Unit for " + (label || "exercise"));
      load.setAttribute("aria-label", "Load for " + (label || "exercise"));
      reps.setAttribute("aria-label", "Reps for " + (label || "exercise"));
      const assisted = soloAssisted(label), each = label === "Lateral raise";
      hint.textContent = [initial ? target : preset?.[1], assisted ? "Assistance (0 for strict)" : each ? "Per hand" : "",
        last ? "Last " + last.result : suggestion !== undefined ? "Suggested " + suggestion + " lb" : ""].filter(Boolean).join(" · ");
      hint.hidden = !hint.textContent;
      line.replaceChildren(labeled(assisted ? "Assistance" : each ? "Weight / hand" : "Weight", load),
        labeled("Unit", unit), labeled("Reps per set", reps));
    };
    title.addEventListener("change", () => {
      entered.set(active, { unit: unit.value, load: load.value, reps: reps.value });
      active = title.value;
      show(false);
      if (!other.hidden) other.focus();
    });
    show(true);
    card.append(head, other, hint, line); rows.append(card); return field;
  };
  const reset = () => {
    fields.length = 0; rows.replaceChildren(); note.textContent = "";
    before = snapshot?.soloV1?.[currentDay] ?? null;
    choose.disabled = !!before;
    intro.textContent = before ? "Editing this day's solo session. Keep every exercise you want to save." :
      "Choose an exercise or select Other to type a new one. Enter reps as 3x8 or 8,7,6 and weights as 20 or 20,25,25. Blank reps skip a lift.";
    if (before) {
      try { checkSolo(before); } catch { note.textContent = "Cannot read this saved workout."; submit.disabled = true; return; }
      before.forEach(row => add(row[0], "", undefined, row));
    } else if (choose.value === "sun") sundayTemplate.forEach(t => add(...t));
    else if (choose.value === "blank") add();
    else for (const r of snapshot.soloV1[choose.value] || []) {
      const field = add(r[0]);
      field.unit.value = r[1];
      const loads = unpackSolo(r).map(s => s.weight);
      field.load.value = new Set(loads).size === 1 ? String(loads[0]) : loads.join(",");
    }
    submit.disabled = false; submit.textContent = before ? "Save changes" : "Save workout";
  };
  const switchTo = () => {
    const key = currentDay + "/" + template;
    drafts.set(key, fields.slice());
    currentDay = date.value; template = choose.value;
    reset();
    const saved = drafts.get(currentDay + "/" + template);
    if (saved) { fields.splice(0,fields.length,...saved); rows.replaceChildren(...fields.map(f => f.card)); }
  };
  let template = choose.value;
  date.addEventListener("change", switchTo); choose.addEventListener("change", switchTo);
  const submit = button("Save workout", async () => {
    if (busy) return;
    try {
      if (!validSoloDay(currentDay) || currentDay > today) throw Error("Choose today or a past date.");
      const data = [];
      for (const f of fields) {
        if (!f.reps.value.trim()) {
          if (before) throw Error("Enter reps or remove the unused row.");
          continue;
        }
        const exercise = f.name();
        if (!exercise) throw Error("Choose an exercise or select Other to type a name.");
        data.push([exercise, f.unit.value, ...soloRepetitionList(f.load.value, f.reps.value)]);
      }
      checkSolo(data);
      busy = true; form.inert = true; submit.disabled = true; note.textContent = "Saving…";
      await save(currentDay, data, before);
    } catch (err) {
      note.textContent = err.message; note.scrollIntoView?.({ block: "nearest" });
    } finally { form.inert = false; busy = false; submit.disabled = false; }
  }, "solo-save");
  note.setAttribute("role", "status");
  form.append(tools, intro, rows, button("+ Add exercise", () => add().title.focus()), note, submit);
  const toggle = button("Log workout", () => { form.hidden = !form.hidden; toggle.textContent = form.hidden ? "Log workout" : "Close workout"; }, "solo-toggle");
  form.hidden = !expanded;
  if (expanded) toggle.textContent = "Close workout";
  reset();
  const style = el("style", [
    "#solo-log{margin:12px 0}#solo-log button,#solo-log input,#solo-log select{box-sizing:border-box;font:inherit;min-width:0;min-height:44px;border-radius:12px;border:1px solid var(--line);background:var(--frame);color:var(--ink);padding:8px;font-size:16px}",
    "#solo-log input,#solo-log select{width:100%;background:#fffdf7;color:#352f2a}#solo-log .solo-save,#solo-log .solo-toggle{width:100%;font-weight:700;color:var(--frame);background:var(--ink)}",
    "#solo-log .solo-tools,#solo-log .solo-line,#solo-log .solo-lift>div:first-child{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;align-items:center}",
    "#solo-log .solo-tools{grid-template-columns:1fr 1fr;margin-top:12px}#solo-log .solo-line{grid-template-columns:1fr 67px 1fr;margin-top:6px}",
    "#solo-log .solo-line label{display:flex;min-width:0;flex-direction:column;justify-content:space-between;gap:5px;font-size:12px;font-weight:700;align-self:stretch}#solo-log .solo-line input{font-variant-numeric:tabular-nums}#solo-log .solo-line input:focus{outline:2px solid var(--navy)}",
    "#solo-log .solo-lift>[hidden]{display:none}#solo-log .solo-lift>input{margin-top:8px}#solo-log .solo-lift select{max-width:100%;text-overflow:ellipsis}",
    "#solo-log .solo-lift{padding:10px;border:1px solid var(--soft);border-radius:15px;margin:10px 0}#solo-log small{display:block;margin:6px 2px;line-height:1.4}#solo-log p{font-size:14px;line-height:1.4}#solo-log .solo-remove{font-size:12px;border:none}"
  ].join("\n"));
  root.replaceChildren(style,toggle,form);
  if (days.length) form.append(button("Export solo history", () => {
    const file = new Blob([JSON.stringify(snapshot.soloV1, null, 2)], { type: "application/json" });
    const link = el("a");
    link.href = URL.createObjectURL(file);
    link.download = "solo-workouts-" + today + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }));
}
