const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString("en-US");
const pct = (x) => (x * 100 < 10 ? (x * 100).toFixed(2) : (x * 100).toFixed(1)) + "%";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

async function getJSON(url, fallback) {
  try { const r = await fetch(url, { cache: "no-cache" }); if (!r.ok) return fallback; return await r.json(); }
  catch { return fallback; }
}
async function getText(url) {
  try { const r = await fetch(url, { cache: "no-cache" }); return r.ok ? await r.text() : ""; } catch { return ""; }
}

// ---------------- live view ----------------
const canvas = $("soup"), ctx = canvas.getContext("2d");
const base = document.createElement("canvas"), glow = document.createElement("canvas");
let lastFrame = null;

function fitCanvas() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}
function draw(f) {
  fitCanvas();
  if (base.width !== f.W) { base.width = glow.width = f.W; base.height = glow.height = f.H; }
  base.getContext("2d").putImageData(new ImageData(f.rgba, f.W, f.H), 0, 0);
  glow.getContext("2d").putImageData(new ImageData(f.glow, f.W, f.H), 0, 0);
  const cw = canvas.width, ch = canvas.height;
  ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1; ctx.filter = "none";
  ctx.imageSmoothingEnabled = false; ctx.drawImage(base, 0, 0, cw, ch);
  ctx.imageSmoothingEnabled = true; ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = .55;
  ctx.filter = `blur(${Math.max(2, cw / 160)}px)`; ctx.drawImage(glow, 0, 0, cw, ch);
  ctx.filter = "none"; ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
  hud(f.census);
}
function chip(k, v) { return `<span class="chip"><b>${k}</b>${v}</span>`; }
function hud(c) {
  $("hud").innerHTML = chip("epoch", fmt(c.epoch)) + chip("copies", pct(c.copiedShare)) +
    chip("families", fmt(c.families)) + chip("largest family", pct(c.dominantShare)) + chip("steps / run", fmt(Math.round(c.meanSteps)));
  $("luca").innerHTML = lucaChip(c.luca, c.dominantShare);
}
function lucaChip(l, share) {
  if (!l || share < 0.001) return `<span class="chip"><span class="sw" style="background:#5b6875;color:#5b6875"></span>No family has taken hold yet. There is no common ancestor to point at.</span>`;
  const col = `hsl(${l.hue} 78% 60%)`;
  const who = l.isOriginal
    ? `an original random program from epoch 0${l.alive ? ", still alive" : ""}`
    : `born in epoch ${fmt(l.born)}, ${l.gen} copy-generations from its original program`;
  return `<span class="chip"><span class="sw" style="background:${col};color:${col}"></span>LUCA of the largest family (${pct(share)} of the soup): ${who}</span>`;
}

const worker = new Worker("worker.js", { type: "module" });
let playing = !reduceMotion;
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === "ready") {
    $("live-note").textContent = m.source === "checkpoint"
      ? `Running live in your browser from the end of run ${m.run} (epoch ${fmt(m.epoch)}). Same rules and same random state, so this is exactly what the next run will compute.`
      : "No official checkpoint yet, so your browser is running the world from its starting seed.";
  }
  if (m.type === "frame") { lastFrame = m; requestAnimationFrame(() => lastFrame === m && draw(m)); }
};
worker.postMessage({ type: "start" });
if (!playing) worker.postMessage({ type: "pause" });
const btnPlay = $("btn-play");
const syncPlay = () => { btnPlay.textContent = playing ? "Pause" : "Play"; };
syncPlay();
btnPlay.onclick = () => { playing = !playing; worker.postMessage({ type: playing ? "play" : "pause" }); syncPlay(); };
$("btn-reset").onclick = () => worker.postMessage({ type: "reset" });
addEventListener("resize", () => lastFrame && draw(lastFrame));

// ---------------- records ----------------
// marks: [{ epoch, label }] drawn as dashed lines, e.g. changes to the world.
function lineChart(el, points, { max, fmtY, color, marks = [] }) {
  if (points.length < 2) { el.innerHTML = `<div class="empty">Appears after the first run</div>`; return; }
  const W = 400, H = 150, L = 40, R = 10, T = 10, B = 22;
  const xs = points.map((p) => p[0]), x0 = xs[0], x1 = xs[xs.length - 1] || 1;
  const yMax = max ?? Math.max(1e-9, ...points.map((p) => p[1])) * 1.1;
  const X = (x) => L + ((x - x0) / Math.max(1, x1 - x0)) * (W - L - R);
  const Y = (y) => T + (1 - y / yMax) * (H - T - B);
  const d = points.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
  const area = `${d}L${X(x1)},${Y(0)}L${X(x0)},${Y(0)}Z`;
  const ticks = [0, yMax / 2, yMax];
  const last = points[points.length - 1];
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img">
    ${ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="#1c2833"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end" fill="#8494a2" font-size="10" font-family="JetBrains Mono, monospace">${fmtY(t)}</text>`).join("")}
    <text x="${L}" y="${H - 6}" fill="#8494a2" font-size="10" font-family="JetBrains Mono, monospace">epoch ${fmt(x0)}</text>
    <text x="${W - R}" y="${H - 6}" text-anchor="end" fill="#8494a2" font-size="10" font-family="JetBrains Mono, monospace">${fmt(x1)}</text>
    ${marks.filter((m) => m.epoch > x0 && m.epoch <= x1).map((m) => `<line x1="${X(m.epoch)}" x2="${X(m.epoch)}" y1="${T}" y2="${H - B}" stroke="#c9a2e8" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"><title>${m.label}</title></line>`).join("")}
    <path d="${area}" fill="${color}" fill-opacity=".12"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/>
    <circle cx="${X(last[0])}" cy="${Y(last[1])}" r="3" fill="${color}"/>
  </svg>`;
}

const MILESTONES = [
  ["first-family", "First family", "Some family holds at least 0.1% of the soup."],
  ["spreading", "Spreading", "At least 5% of the soup consists of copies."],
  ["takeover", "Takeover", "Copies make up half the soup, and high-order entropy is above 1 bit per byte."],
  ["one-ancestor", "One common ancestor", "A single family covers 90% of the soup."],
];

function md(src) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|\W)_([^_]+)_(?=\W|$)/g, "$1<em>$2</em>");
  const out = []; let list = null, para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; } if (list) { out.push(`<ul>${list.map((l) => `<li>${inline(l)}</li>`).join("")}</ul>`); list = null; } };
  for (const line of src.split("\n")) {
    const t = line.trim();
    if (!t) { flush(); continue; }
    const h = t.match(/^(#{1,4})\s+(.*)$/);
    if (h) { flush(); out.push(h[1].length <= 1 ? `<h3>${inline(h[2])}</h3>` : `<h4>${inline(h[2])}</h4>`); continue; }
    const li = t.match(/^[-*]\s+(.*)$/);
    if (li) { if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; } (list ||= []).push(li[1]); continue; }
    if (list) flush();
    para.push(t);
  }
  flush();
  return out.join("");
}

async function records() {
  const [latest, runs, events, metricsText, nbIndex, changes] = await Promise.all([
    getJSON("data/latest.json", null), getJSON("data/runs.json", []), getJSON("data/events.json", []),
    getText("data/metrics.jsonl"), getJSON("data/notebook/index.json", []), getJSON("data/interventions.json", []),
  ]);
  if (latest) {
    $("f-run").textContent = fmt(latest.run); $("f-epoch").textContent = fmt(latest.epoch);
    $("f-copied").textContent = pct(latest.copiedShare); $("f-hoe").textContent = latest.highOrderEntropy.toFixed(2);
    $("era-line").textContent = `Era ${latest.era} · ${latest.eraName}`;
  }
  const metrics = metricsText.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const marks = changes.map((c) => ({ epoch: c.epoch, label: `Epoch ${fmt(c.epoch)}: ${c.title}` }));
  lineChart($("chart-copied"), metrics.map((m) => [m.epoch, m.copiedShare]), { max: 1, fmtY: (v) => Math.round(v * 100) + "%", color: "#7fd6c2", marks });
  lineChart($("chart-hoe"), metrics.map((m) => [m.epoch, m.highOrderEntropy]), { max: Math.max(1, ...metrics.map((m) => m.highOrderEntropy)) * 1.1, fmtY: (v) => v.toFixed(1), color: "#e9a55c", marks });

  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  $("changes").innerHTML = changes.map((c) => `<li><span class="when">Epoch ${fmt(c.epoch)}</span><b>${esc(c.title)}.</b> ${esc(c.text)}</li>`).join("");

  $("milestones").innerHTML = MILESTONES.map(([id, title, text]) => {
    const ev = events.find((e) => e.id === id);
    return `<li class="${ev ? "done" : ""}"><span class="dot"></span><span><b>${title}</b>. ${text}<span class="when">${ev ? `Reached at epoch ${fmt(ev.epoch)}, in run ${ev.run}` : "Not yet"}</span></span></li>`;
  }).join("");

  const shots = runs.flatMap((r) => r.snapshots.map((s) => ({ ...s, run: r.run })))
    .filter((s, i, all) => all.findIndex((t) => t.epoch === s.epoch) === i);
  $("timeline").innerHTML = shots.length
    ? shots.map((s) => `<figure><img src="data/${s.file}" alt="The soup at epoch ${s.epoch}" loading="lazy" width="240" height="135"><figcaption>Epoch ${fmt(s.epoch)} · run ${s.run}</figcaption></figure>`).join("")
    : `<p class="small">Snapshots appear here after the first run.</p>`;
  const tl = $("timeline"); tl.scrollLeft = tl.scrollWidth;

  const entries = await Promise.all(nbIndex.slice(0, 14).map(async (f) => md(await getText(`data/notebook/${f}`))));
  $("notebook").innerHTML = entries.length
    ? entries.map((h) => `<article>${h}</article>`).join("")
    : `<p class="small">A notebook entry describing each run appears here.</p>`;
}
records();
