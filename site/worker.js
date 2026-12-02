// Runs the soup in the browser, continuing from the latest official checkpoint.
// Same engine, same random state: this is the future tomorrow's daily run will compute.
import { Soup, paint } from "./engine/bff.js";
import { decode } from "./engine/checkpoint.js";

let soup = null, playing = true, busy = false, source = "";

async function load() {
  try {
    const res = await fetch("data/checkpoint.bin.gz", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const stream = res.body.pipeThrough(new DecompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    const { soup: s, header } = decode(bytes);
    soup = s; source = "checkpoint";
    postMessage({ type: "ready", source, day: header.day, epoch: soup.epoch });
  } catch (err) {
    const era = await (await fetch("eras/era-0.json")).json();
    soup = Soup.fresh(era.params); source = "fresh";
    postMessage({ type: "ready", source, error: String(err), epoch: 0 });
  }
  frame();
}

function frame() {
  const rgba = new Uint8ClampedArray(soup.N * 4), glow = new Uint8ClampedArray(soup.N * 4);
  paint(soup, rgba, glow);
  const census = soup.census();
  postMessage({ type: "frame", W: soup.W, H: soup.H, rgba, glow, census }, [rgba.buffer, glow.buffer]);
}

function loop() {
  if (!playing || !soup) { busy = false; return; }
  busy = true;
  soup.step();
  frame();
  setTimeout(loop, 0);
}

onmessage = async (e) => {
  const m = e.data;
  if (m.type === "start") { await load(); if (playing && !busy) loop(); }
  if (m.type === "play") { playing = true; if (!busy) loop(); }
  if (m.type === "pause") { playing = false; }
  if (m.type === "reset") { const was = playing; playing = false; await load(); playing = was; if (playing && !busy) loop(); }
};
