import { ChunkReader, colourise } from "./engine/stream.js";
import { Stepper, Rng } from "./engine/bff.js";
import { epochAt, timeOf, chunkOf } from "./engine/clock.js";

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString("en-US");
const pct = (x) => (x * 100 < 10 ? (x * 100).toFixed(2) : (x * 100).toFixed(1)) + "%";
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pad = (e) => String(e).padStart(10, "0");
// Two colours that stay apart for most kinds of colour blindness; neighbouring eras alternate.
const ERA_COLOURS = ["#6fa8f0", "#e9a55c"];

async function getJSON(url, fallback) {
  try { const r = await fetch(url, { cache: "no-cache" }); return r.ok ? await r.json() : fallback; } catch { return fallback; }
}
async function getLines(url) {
  try { const r = await fetch(url, { cache: "no-cache" }); if (!r.ok) return []; return (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}
// Chunks are stored gzipped; a server may already have unpacked them, so check before unpacking.
async function getChunk(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  let bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  return new ChunkReader(bytes);
}
function age(ms) {
  if (ms < 0) return "0m";
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m % 60}m`;
}
// A countdown: 00:42:13
const hms = (ms) => { const t = Math.ceil(ms / 1000), p2 = (n) => String(n).padStart(2, "0"); return `${p2(Math.floor(t / 3600))}:${p2(Math.floor(t / 60) % 60)}:${p2(t % 60)}`; };
const when = (world, epoch) => new Date(timeOf(world, epoch)).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const world = await getJSON("data/world.json", null);
const [timeline, eras, vitals, display, specimens, strainLog] = await Promise.all([getJSON("data/timeline.json", []), getJSON("data/eras.json", []), getLines("data/vitals.jsonl"), getJSON("data/display.json", {}), getJSON("data/specimens.json", { specimens: [] }),
  Promise.all([getLines("data/strains-backfill.jsonl"), getLines("data/strains.jsonl")]).then(([a, b]) => [...a, ...b].sort((x, y) => x.epoch - y.epoch))]);
// The largest strains at an epoch: from the stream chunk, or (for stretches recorded before
// chunks carried them) the latest entry of the strain record at or before it.
const strainsAt = (header, epoch) => header.strains ?? (strainLog.filter((e) => e.epoch <= epoch).pop()?.top || []);
const live = () => epochAt(world, Date.now());
const launched = () => world?.launch && Date.now() >= Date.parse(world.launch);

// ---------------- the picture ----------------
const canvas = $("soup"), ctx = canvas.getContext("2d");
const base = document.createElement("canvas"), glow = document.createElement("canvas");
let rgba = null, glowPx = null;

function paintCanvas(reader, k) {
  const codes = reader.seek(k), { W, H } = reader;
  if (!rgba || rgba.length !== W * H * 4) { rgba = new Uint8ClampedArray(W * H * 4); glowPx = new Uint8ClampedArray(W * H * 4); base.width = glow.width = W; base.height = glow.height = H; }
  colourise(codes, rgba, glowPx);
  base.getContext("2d").putImageData(new ImageData(rgba, W, H), 0, 0);
  glow.getContext("2d").putImageData(new ImageData(glowPx, W, H), 0, 0);
  render(ctx, canvas);
}
function render(c, cv) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (!w || !h) return;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  c.globalCompositeOperation = "source-over"; c.globalAlpha = 1; c.filter = "none";
  c.imageSmoothingEnabled = false; c.drawImage(base, 0, 0, w, h);
  c.imageSmoothingEnabled = true; c.globalCompositeOperation = "lighter"; c.globalAlpha = .55;
  c.filter = `blur(${Math.max(2, w / 160)}px)`; c.drawImage(glow, 0, 0, w, h);
  c.filter = "none"; c.globalAlpha = 1; c.globalCompositeOperation = "source-over";
}

const chip = (k, v) => `<span class="chip"><b>${k}</b>${v}</span>`;
function showVitals(v) {
  $("hud").innerHTML = chip("epoch", fmt(v.epoch)) + chip("copies", pct(v.copiedShare)) + chip("families", fmt(v.families)) +
    chip("largest family", pct(v.dominantShare)) + chip("steps / encounter", fmt(v.meanSteps));
  $("f-epoch").textContent = fmt(v.epoch);
  $("f-copies").textContent = pct(v.copiedShare);
  $("f-families").textContent = fmt(v.families);
  liveVitals = v;
}
function badge(mode, text) { const b = $("badge"); b.dataset.mode = mode; $("badge-text").textContent = text; }

// Playback. The browser never computes the world: it plays the recorded stream at the world's
// pace, in step with the clock, so it is live from the first frame.
const chunks = new Map();
async function chunkFor(epoch) {
  const from = chunkOf(world, epoch);
  if (!chunks.has(from)) chunks.set(from, getChunk(`stream/${pad(from)}.bin.gz`).catch((e) => { chunks.delete(from); throw e; }));
  for (const k of chunks.keys()) if (k < from - world.chunk) chunks.delete(k);
  return chunks.get(from);
}
let shown = -1, liveVitals = null, missing = false;

async function startPlayer() {
  if (!world) { badge("off", "Offline"); return; }
  if (!launched()) {
    // The opening picture: from the stream once it is computed, else the saved picture of epoch 0.
    try { const r = await chunkFor(0); paintCanvas(r, 0); showVitals(r.vitals(0)); drawSpecimens(strainsAt(r.header, 0)); }
    catch {
      const img = new Image();
      img.onload = () => { base.width = glow.width = img.naturalWidth; base.height = glow.height = img.naturalHeight; base.getContext("2d").drawImage(img, 0, 0); glow.getContext("2d").clearRect(0, 0, glow.width, glow.height); render(ctx, canvas); };
      img.src = "data/moments/the-soup.png";
      $("f-epoch").textContent = "0"; $("f-copies").textContent = pct(0); $("f-families").textContent = "0";
    }
    const tick = () => {
      const ms = Date.parse(world.launch) - Date.now();
      if (ms <= 0) { location.reload(); return; }
      const left = world.launch ? hms(ms) : null;
      badge("soon", left ? `Starts in ${left}` : "Starting soon");
      $("f-age-label").textContent = "Starts in";
      $("f-age").textContent = left || "Soon";
      setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    };
    tick();
    return;
  }
  const step = async () => {
    const next = live();
    $("f-age").textContent = age(Date.now() - Date.parse(world.launch));
    if (next !== shown || missing) {
      try {
        const r = await chunkFor(next);
        paintCanvas(r, next - r.from);
        showVitals(r.vitals(next - r.from));
        drawSpecimens(strainsAt(r.header, next));
        shown = next; missing = false;
        badge("live", "Live");
        if (next - r.from > world.chunk * 0.6) chunkFor(r.from + world.chunk).catch(() => {});
      } catch {
        missing = true; shown = next;
        badge("wait", "Catching up soon");
        drawSpecimens(strainsAt({}, next)); // the named and the recorded ones still show
        await new Promise((res) => setTimeout(res, 20000));
      }
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
addEventListener("resize", () => base.width && render(ctx, canvas));

// ---------------- vital signs ----------------
let range = "event";
function lineChart(el, points, { max, fmtY, color, marks = [] }) {
  if (points.length < 2) { el.innerHTML = `<div class="empty">Appears once the world has run a few minutes</div>`; return; }
  const W = 400, H = 150, L = 40, R = 10, T = 10, B = 22;
  const x0 = points[0][0], x1 = points[points.length - 1][0] || 1;
  const yMax = max ?? Math.max(1e-9, ...points.map((p) => p[1])) * 1.15;
  const X = (x) => L + ((x - x0) / Math.max(1, x1 - x0)) * (W - L - R);
  const Y = (y) => T + (1 - y / yMax) * (H - T - B);
  const d = points.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
  const last = points[points.length - 1];
  const mono = `fill="#8494a2" font-size="10" font-family="JetBrains Mono, monospace"`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img">
    ${[0, yMax / 2, yMax].map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="#1c2833"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end" ${mono}>${fmtY(t)}</text>`).join("")}
    <text x="${L}" y="${H - 6}" ${mono}>epoch ${fmt(x0)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end" ${mono}>now<title>Epoch ${fmt(x1)}</title></text>
    ${marks.filter((m) => m.epoch > x0 && m.epoch <= x1).map((m) => `<line x1="${X(m.epoch)}" x2="${X(m.epoch)}" y1="${T}" y2="${H - B}" stroke="${m.color}" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"><title>${esc(m.label)}</title></line>`).join("")}
    <path d="${d}L${X(x1)},${Y(0)}L${X(x0)},${Y(0)}Z" fill="${color}" fill-opacity=".12"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/>
    <circle cx="${X(last[0])}" cy="${Y(last[1])}" r="3" fill="${color}"/>
  </svg>`;
}
// Every vital sign we track. They sit in one row, most relevant first; the order lives in
// data/display.json and changes as the world does. `live`: also shown in the live readout,
// so the newest point can come straight from the stream.
const CHARTS = {
  copies: { label: "Copies", get: (v) => v.copiedShare, max: () => 1, fmtY: (v) => Math.round(v * 100) + "%", color: "#7fd6c2", live: true, val: pct },
  hoe: { label: "High-order entropy", get: (v) => v.highOrderEntropy, max: (m) => Math.max(1, m * 1.15), fmtY: (v) => v.toFixed(1), color: "#e9a55c", val: (v) => v.toFixed(2) },
  distinct: { label: "Distinct programs", get: (v) => v.distinct, fmtY: (v) => fmt(Math.round(v)), color: "#6fa8f0" },
  steps: { label: "Steps per encounter", get: (v) => v.meanSteps, fmtY: (v) => fmt(Math.round(v)), color: "#c9a2e8", live: true },
  strains: { label: "Strains", get: (v) => v.strains, fmtY: (v) => fmt(Math.round(v)), color: "#d6d27f" },
  families: { label: "Families", get: (v) => v.families, fmtY: (v) => fmt(Math.round(v)), color: "#8fd0e8", live: true },
  largest: { label: "Largest family", get: (v) => v.dominantShare, fmtY: (v) => (v * 100).toFixed(v < 0.1 ? 1 : 0) + "%", color: "#f08f8f", live: true, val: pct },
};
const order = [...(display.vitals || []).filter((k) => CHARTS[k]), ...Object.keys(CHARTS).filter((k) => !(display.vitals || []).includes(k))];
$("charts").innerHTML = order.map((k) => `<figure><figcaption><span>${CHARTS[k].label}</span><span class="val" id="val-${k}"></span></figcaption><div class="chart" id="chart-${k}"></div></figure>`).join("");
function drawCharts() {
  const now = launched() ? live() : 0;
  const lastEvent = visibleEntries().find((e) => e.kind !== "start");
  const from = range === "event" && lastEvent ? lastEvent.epoch : 0;
  const pts = vitals.filter((v) => v.epoch <= now && v.epoch >= from);
  const tail = liveVitals && liveVitals.epoch > (pts.at(-1)?.epoch ?? -1) ? [liveVitals] : [];
  const marks = visibleEntries().filter((e) => e.kind !== "start").map((e) => ({ epoch: e.epoch, label: e.title, color: eraColourAt(e.epoch) }));
  for (const k of order) {
    const c = CHARTS[k];
    const points = [...pts, ...(c.live ? tail : [])].filter((v) => c.get(v) != null).map((v) => [v.epoch, c.get(v)]);
    const top = Math.max(0, ...points.map((p) => p[1]));
    lineChart($(`chart-${k}`), points, { max: c.max ? c.max(top) : undefined, fmtY: c.fmtY, color: c.color, marks });
    // The newest value, at the right of the caption.
    const last = points.at(-1);
    $(`val-${k}`).textContent = last ? (c.val || ((v) => fmt(Math.round(v))))(last[1]) : "";
    $(`val-${k}`).title = last ? `At epoch ${fmt(last[0])}` : "";
  }
}
document.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => {
  range = b.dataset.range;
  document.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  drawCharts();
}));

// ---------------- timeline ----------------
// Entries only appear once the moment they describe has been shown live.
const visibleEntries = () => timeline.filter((e) => launched() ? e.epoch <= live() : e.kind === "start").sort((a, b) => b.epoch - a.epoch || (b.order ?? 0) - (a.order ?? 0));
let shownIds = "";

// Eras carry the colours: the line, the dots and the cards take the colour of the era they fall in.
const eraColour = (era) => era.color || ERA_COLOURS[Math.max(0, eras.indexOf(era)) % ERA_COLOURS.length];
const eraAt = (epoch) => eras.find((e) => epoch >= e.from && (e.to == null || epoch < e.to));
const eraColourAt = (epoch) => { const e = eraAt(epoch); return e ? eraColour(e) : "#5b6875"; };

// A branch: the old line carries straight on and fades out; the new line swings out to the right
// and curves back to the centre above it.
function forkSvg(id, side) {
  const x = side > 0 ? 56 : 4;
  return `<svg class="fork" viewBox="0 0 60 100" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="fade-${id}" gradientUnits="userSpaceOnUse" x1="0" y1="100" x2="0" y2="0"><stop offset="0" style="stop-color:var(--below);stop-opacity:1"/><stop offset=".8" style="stop-color:var(--below);stop-opacity:0"/></linearGradient></defs>
    <path d="M30 100 L30 0" stroke="url(#fade-${id})" stroke-width="2" fill="none" vector-effect="non-scaling-stroke"/>
    <path d="M30 100 C30 62 ${x} 72 ${x} 50 C${x} 28 30 38 30 0" stroke="var(--c)" stroke-width="2" fill="none" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

function drawTimeline() {
  const entries = visibleEntries();
  const ids = entries.map((e) => e.id).join(",") + "|" + eras.map((e) => `${e.name}${e.from}${e.to}${e.color}`).join(",");
  if (ids === shownIds) {
    const now = launched() ? live() : 0, n = document.querySelector(".tl .now-epoch"), g = $("gap-now");
    if (n) n.textContent = `epoch ${fmt(now)}`;
    if (g && entries[0]) g.textContent = fmt(now - entries[0].epoch);
    return;
  }
  shownIds = ids;
  const nowEpoch = launched() ? live() : 0;
  const rows = [{ kind: "now", epoch: nowEpoch }, ...entries];
  const html = rows.map((r, i) => {
    const colour = eraColourAt(r.epoch);
    const below = rows[i + 1] ? eraColourAt(rows[i + 1].epoch) : "transparent";
    const style = `grid-row:${i + 1};--c:${colour};--below:${below}`;
    // Epochs between this point and the one below it, written small along the line.
    const next = rows[i + 1];
    const gap = next ? `<span class="gap"${r.kind === "now" ? ' id="gap-now"' : ""}>${fmt(r.epoch - next.epoch)}</span>` : "";
    if (r.kind === "now") {
      return `<li class="row now" style="${style}"><span class="rail"><i class="dot live"></i>${gap}</span>
        <div class="now-card"><span class="kind">Now</span><span class="now-epoch">epoch ${fmt(r.epoch)}</span><span class="check" id="check-tl" hidden><span class="check-text"></span></span></div></li>`;
    }
    const isBranch = r.kind === "branch";
    const thumb = r.image ? `<img src="data/${esc(r.image)}" alt="" loading="lazy" width="240" height="135">` : "";
    const kind = isBranch ? "Branch" : r.kind === "start" ? "Start" : r.kind === "milestone" ? "Milestone" : "Event";
    return `<li class="row k-${esc(r.kind)}" style="${style}">
      <span class="rail">${isBranch ? forkSvg(esc(r.id), 1) : ""}<i class="dot"></i>${gap}</span>
      <button class="card" type="button" data-entry="${esc(r.id)}">
        ${thumb}
        <span class="meta"><span class="kind">${kind}</span><span class="ep">epoch ${fmt(r.epoch)}</span></span>
        <span class="title">${isBranch ? `Branch ${esc(r.universe)}: ` : ""}${esc(r.title)}</span>
        <span class="arrow" aria-hidden="true">▸</span>
      </button></li>`;
  });
  // Era bands, on the rows whose epochs they cover. An open era (no end yet) reaches up to now.
  const bands = eras.map((era) => {
    const inEra = rows.map((r, i) => (r.epoch >= era.from && (era.to == null || r.epoch < era.to) && (r.kind !== "now" || era.to == null) ? i + 1 : 0)).filter(Boolean);
    if (!inEra.length) return "";
    return `<li class="era" style="grid-row:${Math.min(...inEra)} / ${Math.max(...inEra) + 1};--ec:${eraColour(era)}"><button type="button" data-era="${esc(era.id)}"><span>${esc(era.name)}</span></button></li>`;
  });
  $("timeline").innerHTML = html.join("") + bands.join("");
  fitForks();
  showCheck();
}
// A fork spans the whole gap from the branch's dot up to the dot above it, so it has room to curve.
function fitForks() {
  for (const row of document.querySelectorAll(".tl .k-branch")) {
    const above = row.previousElementSibling, svg = row.querySelector(".fork");
    if (!above || !svg) continue;
    above.classList.add("pre-branch");
    const rail = row.querySelector(".rail").getBoundingClientRect();
    const a = above.querySelector(".dot").getBoundingClientRect(), b = row.querySelector(".dot").getBoundingClientRect();
    const top = a.top + a.height / 2 - rail.top, bottom = b.top + b.height / 2 - rail.top;
    svg.style.top = `${top}px`; svg.style.height = `${bottom - top}px`;
  }
}
addEventListener("resize", fitForks);
$("timeline").addEventListener("click", (ev) => {
  const c = ev.target.closest("[data-entry]"), e = ev.target.closest("[data-era]");
  if (c) openEntry(timeline.find((x) => x.id === c.dataset.entry));
  if (e) openEra(eras.find((x) => x.id === e.dataset.era));
});

// ---------------- specimens ----------------
// Programs worth a look, in one sideways row: the ones picked and described (data/specimens.json,
// pinned first), then the largest strains right now (from the stream), named once described.
const OP_CLASS = { 60: "h0", 62: "h0", 123: "h1", 125: "h1", 43: "math", 45: "math", 46: "copy", 44: "copy", 91: "loop", 93: "loop" };
const OP_TEXT = { h0: "< > move the first head", h1: "{ } move the second head", math: "+ − change a byte", copy: ". , copy a byte between the heads", loop: "[ ] loop" };
const bytesOf = (hex) => Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.substr(i * 2, 2), 16));
// The program as an 8x8 grid: each instruction on a tile in its colour, every other byte a dim dot.
const tiles = (hex) => `<span class="tiles" role="img" aria-label="Code: ${esc(codeText(hex))}">${bytesOf(hex).map((b) => OP_CLASS[b] ? `<i class="${OP_CLASS[b]}">${esc(String.fromCharCode(b))}</i>` : `<i class="nop">·</i>`).join("")}</span>`;
const codeText = (hex) => bytesOf(hex).map((b) => (OP_CLASS[b] ? String.fromCharCode(b) : "·")).join("");
let specKey = "", shownSpecimens = [];
function drawSpecimens(strains) {
  const now = launched() ? live() : 0;
  const named = new Map((specimens.specimens || []).map((s) => [s.strain, s]));
  const pinned = (specimens.specimens || []).filter((s) => s.pin && (s.since ?? 0) <= now);
  const counts = new Map(strains.map((s) => [s.id, s.count]));
  const list = [
    ...pinned.map((s) => ({ ...s, count: counts.get(s.strain) })),
    ...strains.filter((s) => !pinned.some((p) => p.strain === s.id)).map((s) => ({ strain: s.id, code: s.code, count: s.count, ...(named.get(s.id) || {}) })),
  ];
  const key = JSON.stringify(list.map((s) => [s.strain, s.count, s.name]));
  if (key === specKey) return;
  specKey = key; shownSpecimens = list;
  $("specimens").classList.toggle("empty-row", !list.length);
  $("specimens").innerHTML = list.length ? list.map((s, i) => `<button class="spec" type="button" data-spec="${i}">
      ${tiles(s.code)}
      <span class="spec-text"><span class="spec-name">${esc(s.name || "Unnamed strain")}</span>
      <span class="spec-line">${esc(s.line || "Not described yet")}</span>
      <span class="spec-count">${s.count ? `${fmt(s.count)} alive` : "rare now"}</span></span></button>`).join("")
    : `<p class="small">No program stands out yet. Once at least 8 programs share the same code, the largest groups show up here.</p>`;
}
$("specimens").addEventListener("click", (e) => {
  const b = e.target.closest("[data-spec]"); if (!b) return;
  const s = shownSpecimens[+b.dataset.spec]; if (!s) return;
  const ops = bytesOf(s.code).filter((x) => OP_CLASS[x]).length;
  const legend = Object.entries(OP_TEXT).map(([k, t]) => `<span><i class="${k}"></i>${esc(t)}</span>`).join("") + `<span><i class="nop"></i>anything else does nothing</span>`;
  openSheet({
    kind: "Strain specimen", title: s.name || "Unnamed strain", whenText: `Strain ${s.strain}`,
    media: `<div class="spec-big">${runnerHtml()}<p class="legend">${legend}</p>
      <div class="full-code"><span class="fc-label">Code ${copyBtn(codeText(s.code), "code")}</span><code>${bytesOf(s.code).map((b) => OP_CLASS[b] ? `<b class="${OP_CLASS[b]}">${esc(String.fromCharCode(b))}</b>` : "·").join("")}</code>
      <span class="fc-label">Bytes ${copyBtn(s.code.match(/../g).join(" "), "bytes")}</span><code class="hex">${s.code.match(/../g).join(" ")}</code></div></div>`,
    body: s.text || "Nobody has looked closely at this one yet. It is one of the largest groups of programs that share the same code right now.",
    stats: [["Alive", s.count ? fmt(s.count) : "rare now"], ["Instructions", `${ops} of 64 bytes`], ...(s.since != null ? [["First seen", `epoch ${fmt(s.since)}`]] : [])],
    more: s.more,
  });
  startRunner(s);
});

// "Run it": the program meets a neighbour, step by step, exactly as in the soup. The two are joined
// into one 128-byte tape; reading starts at byte 0 and runs on into the neighbour's half.
function runnerHtml() {
  return `<div class="runner">
    <div class="tape"><div class="half"><span class="half-label">This program</span><div class="tt" id="tape-a"></div></div>
    <div class="half"><span class="half-label">A neighbour</span><div class="tt" id="tape-b"></div></div></div>
    <div class="run-bar"><button type="button" id="run-play">▶ Run it</button><button type="button" id="run-step">Step</button><button type="button" id="run-reset">Reset</button><button type="button" id="run-new">New neighbour</button>
    <label class="speed">Speed <input type="range" id="run-speed" min="0" max="100" value="30"></label></div>
    <p class="cap" id="run-stats">The outlined byte is being read. <b class="m1">1</b> and <b class="m2">2</b> are the two heads.</p></div>`;
}
function startRunner(s) {
  const prog = bytesOf(s.code);
  let seed = parseInt(s.strain, 16) >>> 0, tape, st, changed, playing = false, carry = 0, last = 0;
  const me = { stop: false }; loop = me;
  const cellsA = [], cellsB = [];
  for (const [id, arr] of [["tape-a", cellsA], ["tape-b", cellsB]]) {
    const el = $(id); el.innerHTML = Array.from({ length: 64 }, () => "<i></i>").join(""); arr.push(...el.children);
  }
  const cell = (i) => (i < 64 ? cellsA[i] : cellsB[i - 64]);
  function reset() {
    const rng = new Rng(seed);
    tape = new Uint8Array(128); tape.set(prog, 0);
    for (let i = 64; i < 128; i++) tape[i] = rng.u32() & 255;
    st = new Stepper(tape); changed = new Set(); playing = false; draw();
  }
  function draw() {
    for (let i = 0; i < 128; i++) {
      const b = tape[i], c = cell(i), k = OP_CLASS[b];
      c.className = (k || "nop") + (i === st.ip && !st.done ? " ip" : "") + (i === st.h0 ? " h0m" : "") + (i === st.h1 ? " h1m" : "") + (i === st.wrote ? " w" : "") + (i >= 64 && changed.has(i) ? " ch" : "");
      c.textContent = k ? String.fromCharCode(b) : "·";
    }
    const n = [...changed].filter((i) => i >= 64).length;
    $("run-stats").innerHTML = st.steps
      ? `${st.done ? "Finished after" : "Step"} <b>${fmt(st.steps)}</b>${st.done ? " steps" : " of up to 8,192"} · bytes of the neighbour rewritten: <b>${n}</b> of 64`
      : `The outlined byte is being read. <b class="m1">1</b> and <b class="m2">2</b> are the two heads.`;
    $("run-play").textContent = playing ? "❚❚ Pause" : st.done ? "↺ Run again" : st.steps ? "▶ Play" : "▶ Run it";
  }
  const one = () => { const ok = st.step(); if (st.wrote >= 0) changed.add(st.wrote); return ok; };
  const rate = () => Math.round(2 * Math.pow(1.075, +$("run-speed").value));   // 2 to ~2,700 steps a second
  function frame(t) {
    if (me.stop) return;
    if (playing) {
      carry += ((t - (last || t)) / 1000) * rate(); last = t;
      let n = Math.floor(carry); carry -= n;
      while (n-- > 0 && one());
      if (st.done) playing = false;
      draw();
    } else last = 0;
    requestAnimationFrame(frame);
  }
  $("run-play").onclick = () => { if (st.done) reset(); playing = !playing; draw(); };
  $("run-step").onclick = () => { playing = false; one(); draw(); };
  $("run-reset").onclick = reset;
  $("run-new").onclick = () => { seed = (seed * 1103515245 + 12345) >>> 0; reset(); };
  reset();
  requestAnimationFrame(frame);
}

// A small copy button; the text to copy rides along in data-copy.
const COPY_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10.5h-.5A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`;
const copyBtn = (text, what) => `<button type="button" class="copy-btn" data-copy="${esc(text)}" aria-label="Copy the ${what}">${COPY_ICON}<span class="copied">Copied</span></button>`;
document.addEventListener("click", async (e) => {
  const b = e.target.closest(".copy-btn"); if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); }
  catch { const code = b.parentElement.nextElementSibling; const r = document.createRange(); r.selectNodeContents(code); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
  b.classList.add("done"); setTimeout(() => b.classList.remove("done"), 1400);
});

// Sideways rows (vital signs, specimens): buttons and arrow keys page through them.
function pager(row, prev, next) {
  const page = (dir) => row.scrollBy({ left: dir * ((row.firstElementChild?.offsetWidth || 300) + 16), behavior: "smooth" });
  prev.onclick = () => page(-1); next.onclick = () => page(1);
  row.addEventListener("keydown", (e) => { if (e.key === "ArrowRight") { page(1); e.preventDefault(); } if (e.key === "ArrowLeft") { page(-1); e.preventDefault(); } });
}
pager($("specimens"), $("spec-prev"), $("spec-next"));
pager($("charts"), $("vitals-prev"), $("vitals-next"));

// ---------------- details ----------------
function md(src = "") {
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return src.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => /^[-*] /.test(p)
    ? `<ul>${p.split("\n").map((l) => `<li>${inline(l.replace(/^[-*] /, ""))}</li>`).join("")}</ul>`
    : `<p>${inline(p.replace(/\n/g, " "))}</p>`).join("");
}
const sheet = $("sheet");
let loop = null;
function openSheet({ kind, title, whenText, media, body, stats, more }) {
  $("sheet-kind").textContent = kind; $("sheet-title").textContent = title; $("sheet-when").textContent = whenText || "";
  $("sheet-media").innerHTML = media || ""; $("sheet-body").innerHTML = md(body);
  $("sheet-stats").innerHTML = (stats || []).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
  $("sheet-more").innerHTML = more ? `<a href="${esc(more)}">Full notes and data</a>` : "";
  sheet.showModal();
}
sheet.addEventListener("close", () => { if (loop) { loop.stop = true; loop = null; } });
$("sheet-close").onclick = () => sheet.close();
sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });

function openEntry(e) {
  if (!e) return;
  const kind = e.kind === "branch" ? "Branch" : e.kind === "start" ? "Start" : e.kind === "milestone" ? "Milestone" : "Event";
  const media = e.replay ? `<canvas class="replay" id="replay" aria-label="Replay of this moment"></canvas><p class="cap" id="replay-cap">Loading the replay…</p>`
    : e.image ? `<img src="data/${esc(e.image)}" alt="The soup at epoch ${e.epoch}" width="240" height="135">` : "";
  openSheet({
    kind, title: e.kind === "branch" ? `Branch ${e.universe}: ${e.title}` : e.title, media, body: e.text, stats: e.stats ? Object.entries(e.stats) : [], more: e.more,
    whenText: world?.launch ? `Epoch ${fmt(e.epoch)} · ${when(world, e.epoch)}` : `Epoch ${fmt(e.epoch)}`,
  });
  if (e.replay) playReplay(e);
}
async function playReplay(e) {
  const cv = $("replay"), c = cv.getContext("2d"), me = { stop: false }; loop = me;
  try {
    const r = await getChunk(`data/${e.replay}`);
    let k = 0, lastT = 0;
    const speed = e.replaySpeed || 30;
    const frame = (t) => {
      if (me.stop) return;
      if (t - lastT >= 1000 / speed) {
        lastT = t;
        const codes = r.seek(k), { W, H } = r;
        const px = new Uint8ClampedArray(W * H * 4), gl = new Uint8ClampedArray(W * H * 4);
        colourise(codes, px, gl);
        base.width = glow.width = W; base.height = glow.height = H;
        base.getContext("2d").putImageData(new ImageData(px, W, H), 0, 0);
        glow.getContext("2d").putImageData(new ImageData(gl, W, H), 0, 0);
        render(c, cv);
        $("replay-cap").textContent = `Epoch ${fmt(r.from + k)} · looping ${fmt(r.count)} epochs at ${speed}× speed`;
        k = (k + 1) % r.count;
        if (k === 0) lastT = t + 800;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  } catch { $("replay-cap").textContent = "The replay could not be loaded."; }
}
function openEra(era) {
  if (!era) return;
  const span = era.to == null ? `From epoch ${fmt(era.from)} to now` : `Epochs ${fmt(era.from)} to ${fmt(era.to)}`;
  const drawn = [era.drawn && `Drawn ${era.drawn}`, era.revised && `redrawn ${era.revised}`].filter(Boolean).join(", ");
  openSheet({ kind: "Era", title: era.name, whenText: span, body: era.text, stats: drawn ? [["History", drawn]] : [], more: era.more });
}

// ---------------- the daily lab check ----------------
// data/check.json: { at: "16:00", zone: "Europe/Berlin", last: ISO time the last check's results were published }.
// Before today's check time, or once its results are out: a countdown to the next one. In between: in progress.
let check = await getJSON("data/check.json", null);
function zoneOffset(t, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
    .formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000;
}
// The moment a wall-clock time falls on in a time zone (day may overflow; Date.UTC rolls it over).
function zoned(y, m, d, hh, mm, zone) {
  let t = Date.UTC(y, m, d, hh, mm);
  for (let i = 0; i < 2; i++) t = Date.UTC(y, m, d, hh, mm) - zoneOffset(t, zone);
  return t;
}
function checkTimes(now) {
  const zone = check.zone || "Europe/Berlin", [hh, mm] = String(check.at || "16:00").split(":").map(Number);
  const local = new Date(now + zoneOffset(now, zone));
  const [y, m, d] = [local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()];
  const today = zoned(y, m, d, hh, mm, zone);
  return today > now ? { due: zoned(y, m, d - 1, hh, mm, zone), next: today } : { due: today, next: zoned(y, m, d + 1, hh, mm, zone) };
}
function showCheck() {
  if (!check) return;
  const now = Date.now(), { due, next } = checkTimes(now);
  const busy = !(check.last && Date.parse(check.last) >= due);
  const text = busy ? "Lab check in progress" : `Next lab check in ${hms(next - now)}`;
  for (const el of document.querySelectorAll(".check")) {
    el.hidden = false; el.dataset.state = busy ? "busy" : "wait";
    const t = el.querySelector(".check-text"); if (t.textContent !== text) t.textContent = text;
    el.title = busy ? "Today's check is under way; its results haven't reached the site yet." : `Daily at ${check.at || "16:00"} Berlin time`;
  }
}
if (check) {
  const tick = () => { showCheck(); setTimeout(tick, 1000 - (Date.now() % 1000) + 5); };
  tick();
  // While a check is under way, look for its results every minute.
  setInterval(async () => { if (document.querySelector(".check[data-state=busy]")) check = (await getJSON("data/check.json", null)) || check; }, 60000);
}

// ---------------- go ----------------
function counts() {
  const shownEntries = visibleEntries().filter((e) => e.kind !== "start");
  $("f-events").textContent = fmt(shownEntries.length);
  $("f-branches").textContent = fmt(shownEntries.filter((e) => e.kind === "branch").length);
}
counts();
drawTimeline();
startPlayer();
if (world) { drawCharts(); setInterval(() => { drawCharts(); drawTimeline(); counts(); }, 5000); }
// New entries and fresh records are published while the page is open: pick them up now and then.
const refill = (arr, fresh) => { if (fresh.length) arr.splice(0, arr.length, ...fresh); };
setInterval(async () => {
  const [t, e, v, sp] = await Promise.all([getJSON("data/timeline.json", []), getJSON("data/eras.json", []), getLines("data/vitals.jsonl"), getJSON("data/specimens.json", null)]);
  refill(timeline, t); refill(eras, e); refill(vitals, v);
  if (sp) { specimens.specimens = sp.specimens || []; specKey = ""; }
}, 300000);
