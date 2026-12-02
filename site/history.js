// The time navigator: eras, chapters and a playhead over the recorded history of the world.
// Reads data/history.json (built by sim/build-site.js). Nothing here runs the simulation: every
// picture and number is from the record or from a replay that was checked against it.
const $ = (id) => document.getElementById(id);
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const pct = (x) => (x * 100 < 10 ? (x * 100).toFixed(2) : (x * 100).toFixed(1)) + "%";
const shortE = (e) => (e >= 1e6 ? (e / 1e6).toFixed(e % 1e6 ? 2 : 0) + "M" : e >= 10000 ? Math.round(e / 1000) + "k" : fmt(e));
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const N = 32400;
const MILESTONES = [
  ["first-family", "First family", "when one family holds 0.1%"],
  ["spreading", "Spreading", "when copies reach 5%"],
  ["takeover", "Takeover", "when copies reach 50%"],
  ["one-ancestor", "One common ancestor", "when one family holds 90%"],
];
const colour = (h) => `hsl(${h} 78% 56%)`;

function fit(cv) {
  const r = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
  const ctx = cv.getContext("2d"); ctx.setTransform(r, 0, 0, r, 0, 0); ctx.clearRect(0, 0, w, h); return { ctx, w, h };
}
function rr(ctx, x, y, w, h, r) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, Math.max(0, h), r); else ctx.rect(x, y, w, h); }
function diamond(ctx, x, y, s, fill) { ctx.beginPath(); ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); }
function niceTicks(a, b, n) {
  const raw = (b - a) / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
  const st = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p, t = [];
  for (let v = Math.ceil(a / st) * st; v <= b; v += st) t.push(v);
  return t;
}
const lastAtOrBefore = (arr, e) => { let lo = 0, hi = arr.length - 1; if (hi < 0 || arr[0][0] > e) return -1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (arr[m][0] <= e) lo = m; else hi = m - 1; } return lo; };

async function main() {
  let H;
  try { const r = await fetch("data/history.json", { cache: "no-cache" }); if (!r.ok) throw 0; H = await r.json(); } catch { return; }
  if (!H.chapters.length) return;
  $("history").hidden = false;

  const C = { line: css("--line"), muted: css("--muted"), fg: css("--fg"), amber: css("--amber"), bg: css("--bg") };
  const MONO = css("--mono");
  const FR = H.frames, FAM = H.families;
  const hueOf = new Map();
  for (const [, , , top] of FAM) for (const [cell, , hue] of top) if (!hueOf.has(cell)) hueOf.set(cell, hue);

  // Chapters, then the milestones not reached yet as dashed cards.
  const reached = new Set(H.chapters.filter((c) => c.kind === "milestone").map((c) => c.id));
  const CH = [...H.chapters, ...MILESTONES.filter(([id]) => !reached.has(id)).map(([id, title, when]) => ({ kind: "ghost", id, title, when }))];
  const REAL = CH.map((c, i) => i).filter((i) => CH[i].kind !== "ghost");
  let ci = REAL.find((i) => CH[i].kind === "milestone") ?? REAL[0], sel = ci, cur = CH[ci].from;

  // ---------- pictures ----------
  const imgs = new Map();
  const image = (k) => { let im = imgs.get(k); if (!im) { im = new Image(); im.src = FR[k][1]; im.onload = () => { if (frameIdx(cur) === k) paintSoup(); thumbs(); }; imgs.set(k, im); } return im; };
  const frameIdx = (e) => Math.max(0, lastAtOrBefore(FR, e));
  function paintTo(cv, e) {
    const ctx = cv.getContext("2d"), im = image(frameIdx(e)); ctx.imageSmoothingEnabled = false;
    if (im.complete && im.naturalWidth) ctx.drawImage(im, 0, 0, cv.width, cv.height); else { ctx.fillStyle = C.bg; ctx.fillRect(0, 0, cv.width, cv.height); }
  }
  const soup = $("h-soup");
  const paintSoup = () => paintTo(soup, cur);
  // Preload the pictures of the open chapter.
  const preload = (c) => { for (let k = Math.max(0, frameIdx(c.from)); k < FR.length && FR[k][0] <= c.to; k++) image(k); };

  // ---------- cards ----------
  const wrap = $("h-cards");
  const cards = CH.map((c, i) => {
    const b = document.createElement("button"); b.type = "button"; b.setAttribute("role", "listitem");
    b.className = "hcard" + (c.kind === "quiet" ? " slim" : "") + (c.kind === "ghost" ? " ghost" : "");
    if (c.kind === "quiet") { b.innerHTML = `<span class="k">Quiet</span><span class="t">${shortE(c.to - c.from)}</span><span class="r">epochs</span><span class="prog"><i></i></span>`; b.setAttribute("aria-label", `Quiet stretch, epochs ${fmt(c.from)} to ${fmt(c.to)}`); }
    else if (c.kind === "ghost") b.innerHTML = `<span class="ph">not reached</span><span class="k">Not yet</span><span class="t">${c.title}</span><span class="r">${c.when}</span>`;
    else b.innerHTML = `<canvas width="240" height="135" aria-hidden="true"></canvas><span class="k">${c.label}${c.kind === "milestone" ? ` · ${fmt(c.epoch)}` : ""}</span><span class="t">${c.title}</span><span class="r">epochs ${fmt(c.from)}–${fmt(c.to)}</span><span class="prog"><i></i></span>`;
    b.onclick = () => pick(i, true);
    wrap.appendChild(b);
    return b;
  });
  function thumbs() { CH.forEach((c, i) => { const cv = cards[i].querySelector("canvas"); if (cv) paintTo(cv, c.kind === "milestone" ? c.epoch : c.to); }); }

  // ---------- world bar ----------
  const world = $("h-world");
  function drawWorld() {
    const { ctx, w, h } = fit(world), gw = Math.min(130, w * 0.2), x1 = w - gw - 6, top = 4, bh = h - 20, X = (e) => (e / H.now) * (x1 - 4);
    ctx.font = `11px ${MONO}`; ctx.textBaseline = "middle";
    for (const er of H.eras) {
      const p = X(er.from), q = X(er.to), sel = cur >= er.from && cur <= er.to;
      ctx.fillStyle = sel ? "#1d2a37" : "#121c26"; rr(ctx, p, top, q - p - 2, bh, 5); ctx.fill();
      if (sel) { ctx.strokeStyle = C.amber; ctx.lineWidth = 1; rr(ctx, p + 0.5, top + 0.5, q - p - 3, bh - 1, 5); ctx.stroke(); }
      const lab = [`Era ${er.era} · ${er.name}`, `Era ${er.era}`].find((t) => ctx.measureText(t).width + 16 < q - p);
      if (lab) { ctx.fillStyle = sel ? C.fg : C.muted; ctx.textAlign = "left"; ctx.fillText(lab, p + 8, top + bh / 2); }
    }
    for (const c of H.chapters) if (c.kind === "milestone") diamond(ctx, X(c.epoch), top + bh - 1, 3, C.muted);
    ctx.setLineDash([3, 3]); ctx.strokeStyle = "#2c3b48"; rr(ctx, x1 + 6.5, top + 0.5, gw - 1, bh - 1, 5); ctx.stroke(); ctx.setLineDash([]);
    const gl = [`Era ${H.next.era} · not yet`, `Era ${H.next.era}`].find((t) => ctx.measureText(t).width + 14 < gw);
    if (gl) { ctx.fillStyle = C.muted; ctx.textAlign = "left"; ctx.fillText(gl, x1 + 14, top + bh / 2); }
    ctx.fillStyle = C.amber; ctx.fillRect(Math.min(x1 - 6, Math.round(X(cur))) - 1, 0, 2, bh + top * 2);
    ctx.fillStyle = C.muted; ctx.textBaseline = "bottom"; ctx.textAlign = "left"; ctx.fillText("epoch 0", 0, h);
    ctx.textAlign = "right"; ctx.fillText(`now · ${fmt(H.now)}`, x1 - 4, h);
  }

  // ---------- family lines ----------
  const pop = $("h-pop"), PAD = { l: 40, r: 12, t: 12, b: 28 };
  function drawPop() {
    const c = CH[ci], a = c.from, b = c.to, { ctx, w, h } = fit(pop), x0 = PAD.l, x1 = w - PAD.r, y0 = PAD.t, y1 = h - PAD.b;
    const i0 = Math.max(0, lastAtOrBefore(FAM, a)), i1 = lastAtOrBefore(FAM, b);
    const series = new Map();   // cell -> [[epoch, programs], ...]
    let vmax = 0;
    for (let i = i0; i <= i1 && i >= 0; i++) for (const [cell, size] of FAM[i][3]) {
      if (cell < 0) continue;
      if (!series.has(cell)) series.set(cell, []);
      vmax = Math.max(vmax, size);
    }
    for (const cell of series.keys()) for (let i = Math.max(0, i0 - 1); i <= Math.min(FAM.length - 1, i1 + 1) && i1 >= 0; i++) {
      const f = FAM[i][3].find((x) => x[0] === cell); series.get(cell).push([FAM[i][0], f ? f[1] : 0]);
    }
    const ymax = (() => { const m = Math.max(40, vmax) * 1.1, p = Math.pow(10, Math.floor(Math.log10(m))); return Math.ceil(m / (p / 2)) * (p / 2); })();
    const X = (e) => x0 + ((e - a) / (b - a)) * (x1 - x0), Y = (v) => y1 - (v / ymax) * (y1 - y0);
    ctx.font = `10.5px ${MONO}`; ctx.strokeStyle = C.line; ctx.fillStyle = C.muted; ctx.lineWidth = 1;
    for (const v of niceTicks(0, ymax, 3)) { const y = Math.round(Y(v)) + 0.5; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); ctx.textAlign = "right"; ctx.textBaseline = "middle"; ctx.fillText(fmt(v), x0 - 6, y); }
    const lab = (v) => (b - a < 10000 ? fmt(v) : shortE(v));
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (const v of niceTicks(a, b, Math.max(2, Math.floor(w / 110)))) if (X(v) < x1 - 70 && X(v) > x0 + 80) ctx.fillText(lab(v), X(v), y1 + 14);
    ctx.textAlign = "left"; ctx.fillText(lab(a), x0, y1 + 14); ctx.textAlign = "right"; ctx.fillText(lab(b), x1, y1 + 14);
    const ty = Math.round(Y(N * 0.001)) + 0.5;
    if (ty > y0 + 10) {
      ctx.setLineDash([4, 4]); ctx.strokeStyle = C.fg; ctx.globalAlpha = 0.45; ctx.beginPath(); ctx.moveTo(x0, ty); ctx.lineTo(x1, ty); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
      ctx.fillStyle = C.muted; ctx.textAlign = "left"; ctx.textBaseline = "bottom"; ctx.fillText("0.1% of the soup: first family", x0 + 6, ty - 3);
    }
    ctx.save(); ctx.beginPath(); ctx.rect(x0, y0 - 4, x1 - x0, y1 - y0 + 6); ctx.clip();
    ctx.lineWidth = 2; ctx.lineJoin = "round";
    for (const [cell, pts] of series) {
      ctx.beginPath(); let on = false;
      pts.forEach(([e, v], k) => { const nextV = pts[k + 1]?.[1]; if (!v && !nextV) { on = false; return; } const x = X(e), y = Y(v); on ? ctx.lineTo(x, y) : ctx.moveTo(x, y); on = true; });
      ctx.strokeStyle = colour(hueOf.get(cell)); ctx.stroke();
    }
    ctx.restore();
    if (!vmax) { ctx.fillStyle = C.muted; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(x1 - x0 > 360 ? "No family of 8 or more programs recorded in this stretch" : "No family of 8+ recorded here", (x0 + x1) / 2, (Y(N * 0.001) + y1) / 2); }
    if (c.kind === "milestone") diamond(ctx, X(c.epoch), y1 + 6, 4.5, C.fg);
    const px = Math.min(x1 - 1, Math.max(x0 + 1, X(cur)));
    ctx.strokeStyle = C.amber; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(px, y0 - 8); ctx.lineTo(px, y1); ctx.stroke();
    ctx.fillStyle = C.amber; ctx.beginPath(); ctx.moveTo(px - 5, y0 - 8); ctx.lineTo(px + 5, y0 - 8); ctx.lineTo(px, y0 - 2); ctx.closePath(); ctx.fill();
  }

  // ---------- state ----------
  function render() {
    paintSoup(); drawWorld(); drawPop();
    cards.forEach((b, i) => {
      b.setAttribute("aria-current", String(i === sel));
      const bar = b.querySelector(".prog i");
      if (bar) bar.style.width = `${(i < ci ? 100 : i > ci ? 0 : Math.min(100, ((cur - CH[ci].from) / (CH[ci].to - CH[ci].from)) * 100)).toFixed(1)}%`;
    });
    const k = lastAtOrBefore(FAM, cur), f = k >= 0 ? FAM[k] : null, run = H.runs.find((r) => cur >= r.from && cur <= r.to);
    const fr = FR[frameIdx(cur)][0];
    $("h-read").innerHTML = `<span>Epoch <b>${fmt(cur)}</b></span>${run ? `<span>Run <b>${run.run}</b></span>` : ""}` +
      (f ? `<span>Copies <b>${pct(f[1] / N)}</b></span><span>Families <b>${fmt(f[2])}</b></span>${f[3].length ? `<span>Largest family <b>${fmt(f[3][0][1])}</b> programs</span>` : "<span>No family of 8+ yet</span>"}` : "") +
      (fr !== cur ? `<span>Picture from epoch <b>${fmt(fr)}</b></span>` : "");
  }
  function scrollToCard() {
    const b = cards[sel], wr = wrap.getBoundingClientRect(), br = b.getBoundingClientRect();
    if (br.left < wr.left || br.right > wr.right) wrap.scrollTo({ left: wrap.scrollLeft + br.left - wr.left - 4, behavior: reduceMotion ? "auto" : "smooth" });
  }
  const chapterAt = (e) => REAL.find((i) => e >= CH[i].from && e < CH[i].to) ?? REAL[REAL.length - 1];
  const step = (c) => Math.max(1, Math.round((c.to - c.from) / 256));
  function setE(n) {
    n = Math.max(0, Math.min(H.now, n));
    const nc = chapterAt(n);
    cur = Math.round(n);
    if (nc !== ci || sel !== nc) { ci = nc; sel = nc; preload(CH[ci]); scrollToCard(); }
    render();
  }

  // ---------- playback ----------
  const btnPlay = $("h-play");
  let playing = false, last = 0;
  const loop = (t) => {
    if (!playing) return;
    const dt = Math.min(0.1, (t - last) / 1000); last = t;
    const c = CH[ci], secs = c.kind === "quiet" ? 6 : 9;
    if (cur >= H.now) { stop(); return; }
    setE(cur + Math.max(1, (dt * (c.to - c.from)) / secs));
    requestAnimationFrame(loop);
  };
  const start = () => { if (cur >= H.now) setE(0); playing = true; btnPlay.textContent = "Pause"; last = performance.now(); requestAnimationFrame(loop); };
  const stop = () => { playing = false; btnPlay.textContent = "Play"; };
  btnPlay.onclick = () => (playing ? stop() : start());
  function pick(i, auto) {
    stop();
    if (CH[i].kind === "ghost") { sel = i; render(); scrollToCard(); return; }
    ci = i; sel = i; cur = CH[i].from; preload(CH[i]); scrollToCard(); render();
    if (auto && !reduceMotion) start();
  }
  $("h-prev").onclick = () => pick(Math.max(0, sel - 1), true);
  $("h-next").onclick = () => pick(Math.min(CH.length - 1, sel + 1), true);
  $("h-now").onclick = () => { stop(); setE(H.now); };
  wrap.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowRight") { ev.preventDefault(); pick(Math.min(CH.length - 1, sel + 1), false); cards[sel].focus(); }
    if (ev.key === "ArrowLeft") { ev.preventDefault(); pick(Math.max(0, sel - 1), false); cards[sel].focus(); }
  });

  // Scrub the graph: drag, or arrow keys (shift for bigger steps).
  let drag = false;
  const toE = (ev) => { const r = pop.getBoundingClientRect(), c = CH[ci]; return c.from + Math.max(0, Math.min(1, (ev.clientX - r.left - PAD.l) / (r.width - PAD.l - PAD.r))) * (c.to - c.from); };
  pop.addEventListener("pointerdown", (ev) => { stop(); drag = true; pop.setPointerCapture(ev.pointerId); cur = Math.round(toE(ev)); render(); });
  pop.addEventListener("pointermove", (ev) => { if (drag) { cur = Math.round(toE(ev)); render(); } });
  pop.addEventListener("pointerup", () => { drag = false; });
  pop.addEventListener("pointercancel", () => { drag = false; });
  pop.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
    ev.preventDefault(); stop();
    setE(cur + (ev.key === "ArrowRight" ? 1 : -1) * step(CH[ci]) * (ev.shiftKey ? 16 : 1));
  });
  world.addEventListener("pointerdown", (ev) => {
    const r = world.getBoundingClientRect(), gw = Math.min(130, r.width * 0.2), x1 = r.width - gw - 6, x = ev.clientX - r.left;
    if (x > x1 - 4) return;
    stop(); const i = chapterAt((x / (x1 - 4)) * H.now); pick(i, false);
  });

  preload(CH[ci]);
  addEventListener("resize", render);
  render(); thumbs(); scrollToCard();
}
main();
