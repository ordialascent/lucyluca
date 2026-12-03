import { ChunkReader, colourise } from "./engine/stream.js";
import { epochAt, timeOf, chunkOf, universeAt } from "./engine/clock.js";

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString("en-US");
const pct = (x) => (x * 100 < 10 ? (x * 100).toFixed(2) : (x * 100).toFixed(1)) + "%";
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pad = (e) => String(e).padStart(10, "0");
const LINE = ["#7fd6c2", "#e9a55c", "#c9a2e8", "#7fb0f0", "#f08f8f", "#d6d27f"];
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

async function getJSON(url, fallback) {
  try { const r = await fetch(url, { cache: "no-cache" }); return r.ok ? await r.json() : fallback; } catch { return fallback; }
}
async function getLines(url) {
  try { const r = await fetch(url, { cache: "no-cache" }); if (!r.ok) return []; return (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}
async function getChunk(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return new ChunkReader(new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()));
}
function age(ms) {
  if (ms < 0) return "0m";
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m % 60}m`;
}
const when = (world, epoch) => new Date(timeOf(world, epoch)).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const world = await getJSON("data/world.json", null);
const [timeline, eras, vitals] = await Promise.all([getJSON("data/timeline.json", []), getJSON("data/eras.json", []), getLines("data/vitals.jsonl")]);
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
  $("luca").innerHTML = lucaChip(v);
  $("f-epoch").textContent = fmt(v.epoch);
  $("f-copies").textContent = pct(v.copiedShare);
  $("f-families").textContent = fmt(v.families);
  liveVitals = v;
}
function lucaChip(v) {
  const l = v.luca;
  if (!l || v.dominantShare * 32400 < 8) return `<span class="chip"><span class="sw" style="background:#5b6875;color:#5b6875"></span>No family has taken hold yet.</span>`;
  const col = `hsl(${l.hue} 78% 60%)`;
  const who = l.gen === 0 ? "one of the original random programs" : `a copy made in epoch ${fmt(l.born)}, ${l.gen} generations down from an original`;
  return `<span class="chip"><span class="sw" style="background:${col};color:${col}"></span>Largest family (${pct(v.dominantShare)}) all descends from ${who}</span>`;
}
function badge(mode, text) { const b = $("badge"); b.dataset.mode = mode; $("badge-text").textContent = text; }

// Playback. The browser never computes the world: it plays the recorded stream at the world's
// pace, in step with the clock. On load it replays the last couple of minutes quickly, then goes live.
const chunks = new Map();
async function chunkFor(epoch) {
  const from = chunkOf(world, epoch);
  if (!chunks.has(from)) chunks.set(from, getChunk(`stream/${pad(from)}.bin.gz`).catch((e) => { chunks.delete(from); throw e; }));
  for (const k of chunks.keys()) if (k < from - world.chunk) chunks.delete(k);
  return chunks.get(from);
}
let shown = -1, replayUntil = -1, liveVitals = null, missing = false;
const REPLAY = 240, REPLAY_SPEED = 40;   // epochs, epochs per second

async function startPlayer() {
  if (!world) { badge("off", "Offline"); return; }
  if (!launched()) {
    try { const r = await chunkFor(0); paintCanvas(r, 0); showVitals(r.vitals(0)); } catch {}
    const tick = () => {
      const ms = Date.parse(world.launch) - Date.now();
      if (ms <= 0) { location.reload(); return; }
      badge("soon", world.launch ? `Starts in ${age(ms + 59999)}` : "Starting soon");
      $("f-age").textContent = "Not yet";
      setTimeout(tick, 1000);
    };
    tick();
    return;
  }
  const index = await getJSON("stream/index.json", { first: 0 });
  shown = Math.max(index.first ?? 0, live() - (reduceMotion ? 0 : REPLAY));
  replayUntil = live();
  let last = performance.now();
  const step = async (t) => {
    const dt = (t - last) / 1000; last = t;
    const target = live();
    $("f-age").textContent = age(Date.now() - Date.parse(world.launch));
    let next;
    if (shown < replayUntil) { next = Math.min(target, shown + Math.max(1, Math.round(dt * REPLAY_SPEED))); badge("replay", "Replay · catching up"); }
    else next = target;
    if (next !== shown || missing) {
      try {
        const r = await chunkFor(next);
        paintCanvas(r, next - r.from);
        showVitals(r.vitals(next - r.from));
        shown = next; missing = false;
        if (shown >= replayUntil) badge("live", "Live");
        if (next - r.from > world.chunk * 0.6) chunkFor(r.from + world.chunk).catch(() => {});
      } catch {
        missing = true; shown = next;
        badge("wait", "Catching up soon");
        $("live-note").textContent = "The world is computed a little ahead of what you see, and this part isn't ready yet. It plays on as soon as it is.";
        await new Promise((res) => setTimeout(res, 20000));
      }
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
addEventListener("resize", () => base.width && render(ctx, canvas));

// ---------------- vital signs ----------------
let range = "hour";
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
    <text x="${L}" y="${H - 6}" ${mono}>epoch ${fmt(x0)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end" ${mono}>${fmt(x1)}</text>
    ${marks.filter((m) => m.epoch > x0 && m.epoch <= x1).map((m) => `<line x1="${X(m.epoch)}" x2="${X(m.epoch)}" y1="${T}" y2="${H - B}" stroke="${m.color}" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"><title>${esc(m.label)}</title></line>`).join("")}
    <path d="${d}L${X(x1)},${Y(0)}L${X(x0)},${Y(0)}Z" fill="${color}" fill-opacity=".12"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/>
    <circle cx="${X(last[0])}" cy="${Y(last[1])}" r="3" fill="${color}"/>
  </svg>`;
}
function drawCharts() {
  const now = launched() ? live() : 0;
  const from = range === "hour" ? now - world.rate * 3600 : 0;
  const pts = vitals.filter((v) => v.epoch <= now && v.epoch >= from);
  const tail = liveVitals && liveVitals.epoch > (pts.at(-1)?.epoch ?? -1) ? [liveVitals] : [];
  const marks = visibleEntries().filter((e) => e.kind !== "start").map((e) => ({ epoch: e.epoch, label: e.title, color: e.kind === "branch" ? "#e9a55c" : "#c9a2e8" }));
  lineChart($("chart-copies"), [...pts, ...tail].map((v) => [v.epoch, v.copiedShare]), { max: 1, fmtY: (v) => Math.round(v * 100) + "%", color: "#7fd6c2", marks });
  lineChart($("chart-families"), [...pts, ...tail].map((v) => [v.epoch, v.families]), { fmtY: (v) => fmt(Math.round(v)), color: "#7fb0f0", marks });
  lineChart($("chart-hoe"), pts.map((v) => [v.epoch, v.highOrderEntropy]), { max: Math.max(1, ...pts.map((v) => v.highOrderEntropy)) * 1.15, fmtY: (v) => v.toFixed(1), color: "#e9a55c", marks });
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

function drawTimeline() {
  const entries = visibleEntries();
  const ids = entries.map((e) => e.id).join(",") + "|" + eras.map((e) => `${e.name}${e.from}${e.to}`).join(",");
  if (ids === shownIds) { const n = document.querySelector(".tl .now-epoch"); if (n) n.textContent = `epoch ${fmt(launched() ? live() : 0)}`; return; }
  shownIds = ids;
  const nowEpoch = launched() ? live() : 0;
  const rows = [{ kind: "now", epoch: nowEpoch }, ...entries];
  const uni = (e) => (world ? universeAt(world, e).n : 0);
  const html = rows.map((r, i) => {
    const color = LINE[uni(r.epoch) % LINE.length];
    const below = rows[i + 1] ? LINE[uni(rows[i + 1].epoch) % LINE.length] : null;
    const row = i + 1;
    if (r.kind === "now") {
      return `<li class="row now" style="grid-row:${row};--c:${color};--below:${below ?? "transparent"}"><span class="rail"><i class="dot live"></i></span>
        <div class="now-card"><span class="kind">Now</span><span class="now-epoch">epoch ${fmt(r.epoch)}</span></div></li>`;
    }
    const isBranch = r.kind === "branch";
    const thumb = r.image ? `<img src="data/${esc(r.image)}" alt="" loading="lazy" width="240" height="135">` : "";
    const kind = isBranch ? "Branch" : r.kind === "start" ? "Start" : r.kind === "milestone" ? "Milestone" : "Event";
    const old = isBranch ? LINE[(r.universe - 1 + LINE.length) % LINE.length] : null;
    return `<li class="row k-${esc(r.kind)}" style="grid-row:${row};--c:${color};--below:${below ?? "transparent"}${old ? `;--old:${old}` : ""}">
      <span class="rail">${isBranch ? `<svg class="fork" viewBox="0 0 44 100" preserveAspectRatio="none" aria-hidden="true"><path d="M18 100 C18 72 34 72 34 46 L34 0" fill="none" stroke="var(--old)" stroke-width="2" stroke-dasharray="1 5" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>` : ""}<i class="dot"></i></span>
      <button class="card" type="button" data-entry="${esc(r.id)}">
        ${thumb}
        <span class="meta"><span class="kind">${kind}</span><span class="ep">epoch ${fmt(r.epoch)}</span></span>
        <span class="title">${isBranch ? `Branch ${esc(r.universe)}: ` : ""}${esc(r.title)}</span>
        <span class="arrow" aria-hidden="true">▸</span>
      </button></li>`;
  });
  // Era bands, on the rows whose epochs they cover. Eras are drawn in hindsight; an open era
  // (no end yet) reaches up to now.
  const bands = eras.map((era) => {
    const inEra = rows.map((r, i) => (r.epoch >= era.from && (era.to == null || r.epoch < era.to) && (r.kind !== "now" || era.to == null) ? i + 1 : 0)).filter(Boolean);
    if (!inEra.length) return "";
    return `<li class="era" style="grid-row:${Math.min(...inEra)} / ${Math.max(...inEra) + 1}"><button type="button" data-era="${esc(era.id)}"><span>${esc(era.name)}</span></button></li>`;
  });
  $("timeline").innerHTML = html.join("") + bands.join("");
}
$("timeline").addEventListener("click", (ev) => {
  const c = ev.target.closest("[data-entry]"), e = ev.target.closest("[data-era]");
  if (c) openEntry(timeline.find((x) => x.id === c.dataset.entry));
  if (e) openEra(eras.find((x) => x.id === e.dataset.era));
});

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

// ---------------- go ----------------
if (world && launched()) $("eyebrow").textContent = `Live · ${universeAt(world, live()).n ? `Branch ${universeAt(world, live()).n}` : "The original universe"}`;
else if (world?.launch) $("eyebrow").textContent = `Starts ${new Date(world.launch).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
else $("eyebrow").textContent = "Coming soon";
if (world) $("live-note").textContent = `Everyone sees the same moment. The world moves at ${world.rate === 1 ? "one epoch" : `${world.rate} epochs`} per second, and it never pauses, rewinds or restarts.`;
drawTimeline();
startPlayer();
if (world) { drawCharts(); setInterval(() => { drawCharts(); drawTimeline(); }, 5000); }
// New entries and fresh records are published while the page is open: pick them up now and then.
const refill = (arr, fresh) => { if (fresh.length) arr.splice(0, arr.length, ...fresh); };
setInterval(async () => {
  const [t, e, v] = await Promise.all([getJSON("data/timeline.json", []), getJSON("data/eras.json", []), getLines("data/vitals.jsonl")]);
  refill(timeline, t); refill(eras, e); refill(vitals, v);
}, 300000);
