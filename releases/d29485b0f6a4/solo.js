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
export function soloEditor(doc, root, snapshot, today, save, expanded = false, entries = [], onMode = () => {}) {
  const el = (tag, text = "", cls = "") => {
    const n = doc.createElement(tag); n.textContent = text; n.className = cls; return n;
  };
  const button = (label, fn, cls = "") => {
    const n = el("button", label, cls); n.type = "button"; n.addEventListener("click", fn); return n;
  };
  const input = (label, value, hint = "") => {
    const n = el("input"); n.setAttribute("aria-label", label); n.value = value; n.placeholder = hint; return n;
  };
  const form = el("div", "", "solo-form"), rows = el("div", "", "solo-rows"), note = el("p"), intro = el("p");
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
  const count = el("span"), section = el("div", "", "solo-section");
  section.append(el("strong", "Exercises"), count);
  // Keep each editor mounted so switching exercises never discards partial sets.
  const refresh = () => {
    let done = 0;
    fields.forEach((f, i) => {
      const ready = f.summary(i + 1);
      if (ready) done++;
    });
    count.textContent = done + " of " + fields.length + " entered";
  };
  const expand = (field, focus = false) => {
    for (const f of fields) {
      f.body.hidden = f !== field;
      f.preview.hidden = f === field;
    }
    if (focus && field) {
      field.title.focus({ preventScroll: true });
      field.card.scrollIntoView?.({ block: "nearest" });
    }
  };
  const compact = sets => {
    const weights = sets.map(s => s.weight), reps = sets.map(s => s.reps);
    const same = list => list.every(x => x === list[0]);
    return [same(weights) ? weights[0] : weights.join(", "), same(reps) && reps.length > 1 ? reps.length + "×" + reps[0] : reps.join(", ")];
  };
  const add = (name = "", target = "", start, prior = null) => {
    const card = el("div", "", "solo-lift"), head = el("div", "", "solo-head"), line = el("div", "", "solo-line");
    const body = el("div", "", "solo-body"), number = el("span", "", "solo-number");
    const preview = button("", () => expand(field, true), "solo-preview");
    const badge = el("span", "", "solo-number"), caption = el("span", "", "solo-caption"), detail = el("span", "", "solo-detail");
    preview.append(badge, caption, detail);
    const title = el("select"), other = input("New exercise name", "", "Type exercise name"), hint = el("small");
    title.setAttribute("aria-label", "Exercise"); other.maxLength = 60;
    const item = (value, label) => { const n = el("option", label); n.value = value; title.append(n); };
    item("", "Choose exercise");
    for (const choice of choices) item(choice, choice);
    item(custom, "Other (type a name)");
    title.value = choices.find(c => liftKey(c) === liftKey(name)) || "";
    const unit = el("select");
    for (const u of ["lb", "kg"]) { const opt = el("option", u); opt.value = u; unit.append(opt); }
    const load = input("", "", "Weight"), reps = input("", "", "3x8");
    let plan = "";
    const field = { card, body, preview, title, unit, load, reps, name: () => {
      const selected = title.value === custom ? liftName(other.value) : title.value;
      // Editing weights alone must not rename any exercises in an existing session.
      if (prior && liftKey(selected) === liftKey(prior[0])) return prior[0];
      return selected;
    }};
    const read = () => {
      const exercise = field.name();
      if (!exercise) throw Error("Choose an exercise or select Other to type a name.");
      if (!load.value.trim()) throw Error("Enter a weight for " + exercise + ".");
      const row = [exercise, unit.value, ...soloRepetitionList(load.value, reps.value)];
      checkSolo([row]);
      return row;
    };
    field.read = read;
    field.summary = i => {
      number.textContent = badge.textContent = String(i);
      caption.textContent = liftName(field.name()) || "Choose exercise";
      detail.textContent = plan;
      let ready = false;
      if (reps.value.trim()) {
        try {
          const [weight, sets] = compact(unpackSolo(read()));
          detail.textContent = weight + " " + unit.value + " · " + sets;
          ready = true;
        } catch { detail.textContent = "Check entry"; }
      }
      badge.className = "solo-number" + (ready ? " entered" : "");
      return ready;
    };
    fields.push(field);
    // A native picker with a wrapping label, even for long exercise names.
    const picker = el("div", "", "solo-picker"), selectedName = el("span");
    selectedName.setAttribute("aria-hidden", "true");
    picker.append(selectedName, title);
    head.append(number, picker, button("Remove", () => {
      const i = fields.indexOf(field);
      fields.splice(i, 1); card.remove();
      expand(fields[i] || fields[i - 1], true);
      if (!fields.length) addButton.focus();
      refresh();
    }, "solo-remove"));
    const labeled = (text, control) => {
      const label = el("label", text); label.append(control); return label;
    };
    const entered = new Map();
    let active = title.value;
    const show = (initial) => {
      const selected = title.value, label = selected === custom ? "" : selected;
      selectedName.textContent = label || (selected === custom ? "Other" : "Choose exercise");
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
      plan = (initial ? target : preset?.[1]) || "";
      const [weight, sets] = last ? compact(last.sets) : [];
      hint.textContent = [plan ? "Target " + plan : "",
        last ? "Last " + weight + " " + last.unit + " · " + sets : suggestion !== undefined ? "Suggested " + suggestion + " lb" : ""].filter(Boolean).join("  /  ");
      hint.hidden = !hint.textContent;
      line.replaceChildren(labeled(assisted ? "Assistance" : each ? "Weight / hand" : "Weight", load),
        labeled("Unit", unit), labeled("Reps per set", reps));
    };
    title.addEventListener("change", () => {
      entered.set(active, { unit: unit.value, load: load.value, reps: reps.value });
      active = title.value;
      show(false); refresh();
      if (!other.hidden) other.focus();
    });
    show(true);
    body.addEventListener("input", () => { note.textContent = ""; refresh(); });
    body.append(head, other, hint, line);
    card.append(preview, body); rows.append(card); return field;
  };
  const reset = () => {
    fields.length = 0; rows.replaceChildren(); note.textContent = "";
    before = snapshot?.soloV1?.[currentDay] ?? null;
    choose.disabled = !!before;
    intro.hidden = !before;
    intro.textContent = before ? "Editing a saved workout. Remove an exercise to leave it out." : "";
    choose.hidden = !!before;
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
    expand(fields[0]); refresh();
    submit.disabled = false; submit.textContent = before ? "Save changes" : "Save workout";
  };
  const switchTo = () => {
    const key = currentDay + "/" + template;
    drafts.set(key, fields.slice());
    currentDay = date.value; template = choose.value;
    reset();
    const saved = drafts.get(currentDay + "/" + template);
    if (saved) { fields.splice(0,fields.length,...saved); rows.replaceChildren(...fields.map(f => f.card)); refresh(); }
  };
  let template = choose.value;
  date.addEventListener("change", switchTo); choose.addEventListener("change", switchTo);
  const submit = button("Save workout", async () => {
    if (busy) return;
    let problem;
    try {
      if (!validSoloDay(currentDay) || currentDay > today) throw Error("Choose today or a past date.");
      const data = [], seen = new Set();
      for (const f of fields) {
        problem = f;
        if (!f.reps.value.trim()) {
          if (before) throw Error("Enter reps or remove the unused row.");
          continue;
        }
        const row = f.read(), key = liftKey(row[0]);
        if (seen.has(key)) throw Error("Combine all sets of " + row[0] + " on one line.");
        seen.add(key);
        data.push(row);
      }
      problem = null;
      if (!data.length) throw Error("Enter reps for at least one exercise.");
      checkSolo(data);
      busy = true; form.inert = true; submit.disabled = true; note.textContent = "Saving…";
      await save(currentDay, data, before);
    } catch (err) {
      note.textContent = err.message;
      if (problem) expand(problem, true);
    } finally { form.inert = false; busy = false; submit.disabled = false; }
  }, "solo-save");
  note.setAttribute("role", "status");
  const addButton = button("+ Add exercise", () => {
    const f = add(); refresh(); expand(f, true);
  }, "solo-add");
  const help = el("details");
  help.append(el("summary", "How to log sets"), el("p", "Use 3x8 for three sets of eight or 8,7,6 for different reps. Enter one weight or a list like 20,25,25. Blank reps skip a lift in a new workout. Use 0 assistance for strict pull-ups. Choose Other to type a new exercise."));
  const footer = el("div", "", "solo-footer"), actions = el("div", "", "solo-actions");
  const toggle = button("Log workout", () => { mode(true); date.focus(); }, "solo-toggle");
  const mode = open => {
    form.hidden = !open; toggle.hidden = open;
    onMode(open);
  };
  actions.append(button("Lift progress", () => { mode(false); toggle.focus(); }, "solo-progress"), submit);
  footer.append(note, actions);
  const extras = el("div", "", "solo-extras");
  extras.append(addButton, help);
  form.append(tools, intro, section, rows, extras, footer);
  reset();
  root.replaceChildren(el("style", SOLO_CSS), toggle, form);
  mode(expanded);
  if (days.length) help.append(button("Export solo history", () => {
    const file = new Blob([JSON.stringify(snapshot.soloV1, null, 2)], { type: "application/json" });
    const link = el("a");
    link.href = URL.createObjectURL(file);
    link.download = "solo-workouts-" + today + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }));
}

const SOLO_CSS = `
#lifts-panel.logging { max-height: 92dvh; scroll-padding-bottom: 90px; }
#lifts-panel.logging #lifts-heading { font-size: 21px; letter-spacing: -.5px; color: var(--navy); }
#lifts-panel.logging #close-lifts { min-height: 44px; background: none; border: none; color: var(--muted); }
#solo-log { margin: 12px 0; }
.logging #solo-log { margin: 8px 0 0; }
#solo-log :is(button, input, select) { min-width: 0; min-height: 44px; }
#solo-log :is(input, select) { width: 100%; max-width: 100%; font-size: 16px; color: var(--ink); background: #fffdfa; border-color: var(--soft); text-overflow: ellipsis; }
#solo-log :is(.solo-toggle, .solo-save) { width: 100%; background: var(--navy); color: white; border: none; font-weight: 700; font-size: 16px; }
#solo-log :is(.solo-toggle, .solo-save):hover { background: #304e72; }
.solo-tools { display: grid; grid-template-columns: minmax(146px, 1fr) minmax(0, 1.15fr); gap: 8px; }
#solo-log .solo-tools input { display: block; appearance: none; }
#solo-log .solo-tools:has(select[hidden]) input { grid-column: 1 / -1; }
.solo-section, .solo-extras { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 4px; }
.solo-section { margin: 19px 2px 8px; font-size: 15px; }
.solo-section span, .solo-extras summary, .solo-detail { color: var(--muted); font-size: 13px; }
.solo-lift { scroll-margin: 8px; }
.solo-lift:has(.solo-body[hidden]) + .solo-lift:has(.solo-body[hidden]) { border-top: 1px solid var(--soft); }
.solo-head, #solo-log .solo-preview { display: grid; grid-template-columns: 26px minmax(0,1fr) auto; gap: 9px; align-items: center; }
#solo-log .solo-preview { width: 100%; min-height: 54px; background: transparent; border: none; padding: 7px 5px; text-align: left; grid-template-columns: 26px minmax(0,1fr) auto 10px; }
#solo-log .solo-preview:hover { background: #f4ece0; }
.solo-preview::after { content: ""; width: 6px; height: 6px; transform: rotate(45deg); border: solid var(--muted); border-width: 1.5px 1.5px 0 0; }
.solo-caption { font-size: 15px; font-weight: 650; overflow-wrap: anywhere; }
.solo-detail { max-width: 10em; font-variant-numeric: tabular-nums; text-align: right; overflow-wrap: anywhere; }
.solo-number { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: #efe6db; color: var(--muted); font-size: 13px; font-weight: 700; }
.solo-number.entered { background: #dbebdf; color: #285641; }
.solo-body { padding: 3px 12px 14px; border: 1px solid #b5c6d7; border-radius: 14px; background: #edf3f8; color: var(--navy); }
.solo-body .solo-number { background: var(--navy); color: white; }
.solo-picker { position: relative; min-height: 44px; display: flex; align-items: center; gap: 8px; padding: 6px 3px; font-size: 16px; font-weight: 700; overflow-wrap: anywhere; }
.solo-picker::after { content: ""; width: 6px; height: 6px; flex: none; transform: rotate(45deg); border: solid currentColor; border-width: 0 2px 2px 0; margin: 0 2px 4px 0; }
.solo-picker:focus-within { outline: 2px solid var(--navy); border-radius: 6px; }
#solo-log .solo-picker select { position: absolute; inset: 0; height: 100%; opacity: 0; cursor: pointer; }
#solo-log .solo-remove, #solo-log .solo-add, #solo-log .solo-progress { border: none; padding: 6px 3px; background: none; color: var(--navy); font-weight: 650; }
#solo-log .solo-remove { font-size: 12px; font-weight: 500; color: var(--muted); }
#solo-log :is(.solo-remove,.solo-add,.solo-progress):hover { text-decoration: underline; }
.solo-body small { display: block; margin: 0 0 9px; color: #445b73; line-height: 1.45; overflow-wrap: anywhere; font-size: 13px; }
.solo-line { display: grid; grid-template-columns: 1fr 64px 1.15fr; gap: 7px; }
.solo-line label { display: grid; align-content: end; min-width: 0; font-size: 12px; font-weight: 650; gap: 4px; }
#solo-log .solo-line :is(input,select), #solo-log .solo-body > input { font-weight: 500; border-color: #c1cfdd; font-variant-numeric: tabular-nums; background: white; }
#solo-log .solo-body > input { margin-bottom: 10px; }
.solo-extras { margin: 5px 0; }
.solo-extras summary { min-height: 44px; padding: 12px 0; }
.solo-extras details[open] { width: 100%; }
.solo-extras p { color: var(--muted); }
.solo-footer { position: sticky; bottom: -16px; padding: 12px 0 16px; margin-bottom: -16px; background: var(--frame); border-top: 1px solid var(--soft); }
.solo-footer p { color: #903422; margin-top: 0; }
.solo-footer p:empty { display: none; }
.solo-actions { display: grid; grid-template-columns: 1fr 2fr; gap: 10px; }
@media (max-width: 370px) {
  .solo-tools { grid-template-columns: 1fr; gap: 4px; }
  .solo-line { grid-template-columns: 1fr 54px 1.1fr; gap: 4px; }
  #solo-log .solo-line :is(input,select) { padding: 5px; }
  .solo-detail { max-width: 7em; }
  .solo-actions { grid-template-columns: auto 1fr; }
  .solo-head { gap: 5px; }
  .solo-picker { font-size: 15px; }
}
`;
