// Patch painting for the still room: a stand-in 2D context records one frame's drawing calls, diff() finds what differs from the last
// frame, and replay() draws only that area on the real canvas. Boxes are [x0, y0, x1, y1] and rects [x, y, w, h], both in device pixels.
const ids = new WeakMap();
let nextId = 1;
const idOf = (img) => {
  if (img === null || (typeof img !== "object" && typeof img !== "function")) return String(img);
  if (!ids.has(img)) ids.set(img, nextId++);
  return ids.get(img);
};
const IDENT = [1, 0, 0, 1, 0, 0];
const MARGIN = 2, GAP = 8, MAX_RECTS = 6;
const PROPS = { f: "fillStyle", s: "strokeStyle", a: "globalAlpha", c: "globalCompositeOperation", w: "lineWidth", t: "font", g: "textAlign", i: "imageSmoothingEnabled" };

export function recorder(real, width = real.canvas?.width ?? 0, height = real.canvas?.height ?? 0) {
  const ops = [], stack = [], measured = new Map();
  let m = IDENT, dash = [], path = { segs: [], box: null };
  const r = { ops, fillStyle: "#000", strokeStyle: "#000", globalAlpha: 1, globalCompositeOperation: "source-over", lineWidth: 1, font: "10px sans-serif", textAlign: "start", imageSmoothingEnabled: true };
  const at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const boxOf = (corners) => {  // corners in user space -> device box
    const pts = corners.map(([x, y]) => at(x, y)), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const rectCorners = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const join = (a, b) => (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b);
  const widen = (b, by) => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];
  const scaleOf = () => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  // Rounded outward so anti-aliased edges are inside; anything off the canvas has no box.
  const finish = (box, op) => {
    if (!box) return null;
    if (op.c !== "source-over") return [0, 0, width, height];  // blending with what is beneath reaches everywhere
    const b = [Math.max(0, Math.floor(box[0]) - MARGIN), Math.max(0, Math.floor(box[1]) - MARGIN), Math.min(width, Math.ceil(box[2]) + MARGIN), Math.min(height, Math.ceil(box[3]) + MARGIN)];
    return b[2] > b[0] && b[3] > b[1] ? b : null;
  };
  const add = (k, args, extra, box) => {
    const op = { k, args, m, a: r.globalAlpha, c: r.globalCompositeOperation, f: r.fillStyle, s: r.strokeStyle, w: r.lineWidth, t: r.font, g: r.textAlign, i: r.imageSmoothingEnabled, d: dash, ...extra };
    let sig = `${k}|${args}|${m}|${op.a}|${op.c}`;
    if (k === "drawImage") sig += `|${op.i}|${idOf(op.img)}${op.img?.stamp !== undefined ? "#" + op.img.stamp : ""}`;
    else if (k === "fillText") sig += `|${op.f}|${op.t}|${op.g}`;
    else {
      if (k === "fill" || k === "fillRect") sig += `|${op.f}`;
      if (k === "stroke" || k === "strokeRect") sig += `|${op.s}|${op.w}|${dash}`;
      if (op.path) sig += "|" + op.path.segs.map(([pm, cmd, a]) => `${cmd}${a}${pm === m ? "" : "@" + pm}`).join(";");
    }
    op.sig = sig;
    op.box = finish(box, op);
    ops.push(op);
  };
  const seg = (cmd, args, corners) => {
    path.segs.push([m, cmd, args]);
    if (corners) path.box = join(path.box, boxOf(corners));
  };
  const transform = (a, b, c, d, e, f) => { m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]]; };
  const text = (s, x, y) => {
    const key = r.font + "|" + s;
    if (!measured.has(key)) {
      real.font = r.font;
      const size = +/(\d+(?:\.\d+)?)px/.exec(r.font)?.[1] || 10, wide = real.measureText?.(s)?.width ?? String(s).length * size * 0.6;
      if (measured.size > 50) measured.clear();
      measured.set(key, [wide, size]);
    }
    const [w, size] = measured.get(key), align = r.textAlign;
    const left = align === "center" ? x - w / 2 : align === "right" || align === "end" ? x - w : x;
    return boxOf(rectCorners(left, y - size * 1.1, w, size * 1.5));
  };
  Object.assign(r, {
    save() { stack.push([m, dash, ...Object.values(PROPS).map((p) => r[p])]); },
    restore() { const s = stack.pop(); if (s) { [m, dash] = s; Object.values(PROPS).forEach((p, i) => { r[p] = s[i + 2]; }); } },
    translate: (x, y) => transform(1, 0, 0, 1, x, y),
    scale: (x, y) => transform(x, 0, 0, y, 0, 0),
    transform,
    setTransform(a, b, c, d, e, f) { m = typeof a === "object" ? [a.a, a.b, a.c, a.d, a.e, a.f] : [a, b, c, d, e, f]; },
    resetTransform() { m = IDENT; },
    getTransform() { const [a, b, c, d, e, f] = m; return globalThis.DOMMatrix ? new globalThis.DOMMatrix([a, b, c, d, e, f]) : { a, b, c, d, e, f }; },
    setLineDash(list) { dash = Array.from(list); },
    beginPath() { path = { segs: [], box: null }; },
    moveTo: (x, y) => seg("moveTo", [x, y], [[x, y]]),
    lineTo: (x, y) => seg("lineTo", [x, y], [[x, y]]),
    arc: (x, y, rad, a0, a1, ccw) => seg("arc", ccw === undefined ? [x, y, rad, a0, a1] : [x, y, rad, a0, a1, ccw], rectCorners(x - rad, y - rad, rad * 2, rad * 2)),
    ellipse: (x, y, rx, ry, rot, a0, a1, ccw) => { const e = rot ? Math.max(rx, ry) : 0; seg("ellipse", ccw === undefined ? [x, y, rx, ry, rot, a0, a1] : [x, y, rx, ry, rot, a0, a1, ccw], rectCorners(x - (e || rx), y - (e || ry), (e || rx) * 2, (e || ry) * 2)); },
    rect: (x, y, w, h) => seg("rect", [x, y, w, h], rectCorners(x, y, w, h)),
    closePath: () => seg("closePath", [], null),
    fill() { add("fill", [], { path: { segs: path.segs.slice() } }, path.box); },
    stroke() { add("stroke", [], { path: { segs: path.segs.slice() } }, path.box && widen(path.box, r.lineWidth * scaleOf())); },
    fillRect: (x, y, w, h) => add("fillRect", [x, y, w, h], {}, boxOf(rectCorners(x, y, w, h))),
    strokeRect: (x, y, w, h) => add("strokeRect", [x, y, w, h], {}, widen(boxOf(rectCorners(x, y, w, h)), r.lineWidth * scaleOf())),
    clearRect: (x, y, w, h) => add("clearRect", [x, y, w, h], {}, boxOf(rectCorners(x, y, w, h))),
    fillText: (s, x, y) => add("fillText", [s, x, y], {}, text(s, x, y)),
    drawImage(img, ...a) {
      const [x, y, w, h] = a.length >= 8 ? a.slice(4) : a.length === 4 ? a : [a[0], a[1], img.width, img.height];
      add("drawImage", a, { img }, boxOf(rectCorners(x, y, w, h)));
    },
  });
  return r;
}

// Rects (not boxes) covering what differs. Ops are matched by signature as a multiset, so a moved sprite leaves its old and new place dirty.
export function diff(prev, ops, w, h) {
  if (!prev) return [[0, 0, w, h]];
  const left = new Map(), dirty = [];
  for (const op of prev) { if (left.has(op.sig)) left.get(op.sig).push(op); else left.set(op.sig, [op]); }
  prev.forEach((op, i) => { op.at = i; });
  let last = null;  // the previous op of the new frame that matched one in the old frame
  for (const op of ops) {
    const same = left.get(op.sig);
    if (!same?.length) { if (op.box) dirty.push(op.box); continue; }
    const was = same.shift();  // matched in order, so two unchanged pieces that swapped depth show up below
    if (last && was.at < last.at) { if (op.box) dirty.push(op.box); if (last.box) dirty.push(last.box); }
    last = was;
  }
  for (const same of left.values()) for (const op of same) if (op.box) dirty.push(op.box);
  const near = (a, b) => a[0] <= b[2] + GAP && b[0] <= a[2] + GAP && a[1] <= b[3] + GAP && b[1] <= a[3] + GAP;
  const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
  const list = dirty.map((b) => b.slice());
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (near(list[i], list[j])) { list[i] = union(list[i], list.splice(j--, 1)[0]); again = true; }
  }
  while (list.length > MAX_RECTS) {  // too many pieces cost more than one big patch: join the pair that wastes least
    let best = [0, 1, Infinity];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const cost = area(union(list[i], list[j])) - area(list[i]) - area(list[j]); if (cost < best[2]) best = [i, j, cost]; }
    list[best[0]] = union(list[best[0]], list.splice(best[1], 1)[0]);
  }
  if (list.reduce((sum, b) => sum + area(b), 0) * 2 > w * h) return [[0, 0, w, h]];
  return list.map((b) => [b[0], b[1], b[2] - b[0], b[3] - b[1]]);
}

// Draws every op that touches a rect, clipped to the rects, on the real canvas.
export function replay(real, ops, rects) {
  const EXP = globalThis.location?.search?.match(/exp=([a-z,]+)/)?.[1] ?? "";  // TEMP experiment switches
  if (EXP.includes("nopaint") && globalThis.__painted) return; globalThis.__painted = true;
  if (EXP.includes("full")) rects = [[0, 0, real.canvas.width, real.canvas.height]];
  real.save();
  real.setTransform(1, 0, 0, 1, 0, 0);
  real.beginPath();
  for (const [x, y, w, h] of rects) real.rect(x, y, w, h);
  real.clip();
  const cur = {};
  const set = (key, value) => { if (cur[key] !== value) { real[PROPS[key]] = value; cur[key] = value; } };
  const setM = (m) => { if (cur.m !== m) { real.setTransform(...m); cur.m = m; } };
  for (const op of ops) {
    const b = op.box;
    if (EXP.includes("nobig") && (b[2] - b[0]) * (b[3] - b[1]) > real.canvas.width * real.canvas.height / 4) continue;
    if (EXP.includes("notext") && op.k === "fillText") continue;
    if (EXP.includes("onlyimg") && op.k !== "drawImage") continue;
    if (EXP.includes("noskew") && op.k === "drawImage" && (op.m[1] || op.m[2])) continue;
    if (EXP.includes("noalpha") && op.a !== 1) continue;
    if (EXP.includes("nopath") && op.path) continue;
    if (!b || !rects.some(([x, y, w, h]) => b[0] < x + w && b[2] > x && b[1] < y + h && b[3] > y)) continue;
    set("a", op.a); set("c", op.c);
    const k = op.k;
    if (k === "fill" || k === "fillRect" || k === "fillText") set("f", op.f);
    if (k === "stroke" || k === "strokeRect") { set("s", op.s); set("w", op.w); if (cur.d !== op.d) { real.setLineDash(op.d); cur.d = op.d; } }
    if (k === "fillText") { set("t", op.t); set("g", op.g); }
    if (k === "drawImage") set("i", op.i);
    if (op.path) {
      real.beginPath();
      for (const [pm, cmd, args] of op.path.segs) { setM(pm); real[cmd](...args); }
    }
    setM(op.m);
    if (k === "drawImage") real.drawImage(op.img, ...op.args);
    else real[k](...op.args);
  }
  real.restore();
}
