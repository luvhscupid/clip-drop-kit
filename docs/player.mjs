// Plays the original clip with as little as possible between the file and the phone.
// 1. The browser streams it, by way of media-worker.js, which keeps what comes past. Where that can't run, straight
//    from Drive.
// 2. H.265 on Apple devices, which they refuse as it is labelled: the whole clip is fetched, relabelled, then played.
// 3. "Play now", or a clip too big for 2: the same worker relabels it while it streams.
import { videoUrl } from "./clips.mjs";

const PIECE = 4 * 1024 * 1024;
const LANES = 4; // pieces fetched at the same time
const LARGEST = 600 * 1024 * 1024; // more than this is too much for a phone to hold
export const APPLE = globalThis.navigator?.vendor?.startsWith("Apple") ?? false;

// Somebody who pays for every megabyte, as far as the browser says. Safari doesn't.
export const thrifty = () => {
  const line = globalThis.navigator?.connection;
  return Boolean(line?.saveData || /2g|3g/.test(line?.effectiveType ?? ""));
};
const ascii = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));

// The index of an MP4 ("moov"), and where it starts. read(start, end) gives the bytes from start up to end.
// OBS writes the index last, and Drive can take a second over every request, so the end of the file is read first:
// one request in place of five.
const TAIL = 256 * 1024;
export async function readIndex(read, size) {
  const from = Math.max(0, size - TAIL);
  const tail = await read(from, size);
  const ends = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let i = tail.length - 8; i >= 4; i--) {
    if (tail[i] !== 0x6d || ascii(tail, i) !== "moov") continue;
    const length = ends.getUint32(i - 4);
    // Its first box is always "mvhd": the same four letters inside the video don't have that
    if (length > 16 && i - 4 + length <= tail.length && ascii(tail, i + 8) === "mvhd") return { at: from + i - 4, bytes: tail.slice(i - 4, i - 4 + length) };
  }
  let at = 0;
  while (at + 16 <= size) {
    const head = await read(at, at + 16);
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let length = view.getUint32(0);
    if (length === 1) length = Number(view.getBigUint64(8));
    if (length === 0) length = size - at;
    if (length < 8) return null;
    if (ascii(head, 4) === "moov") return { at, bytes: await read(at, Math.min(at + length, size)) };
    at += length;
  }
  return null;
}

// Apple devices refuse H.265 in an MP4 when it is labelled "hev1" and play the same video labelled "hvc1".
// Returns where that label sits in the file, or -1.
export function hev1Offset(index) {
  const moov = index?.bytes ?? [];
  // "stsd", version and count (8 bytes), then the first entry's size (4 bytes) and its label
  for (let i = 0; i + 20 <= moov.length; i++) {
    if (moov[i] === 0x73 && ascii(moov, i) === "stsd" && ascii(moov, i + 16) === "hev1") return index.at + i + 16;
  }
  return -1;
}

// How busy the picture is over the clip, as count numbers from 0 to 1. The index lists the size of every frame,
// and a fight takes more bytes than a loading screen. Null when the index doesn't say.
export function busyness(index, count) {
  const moov = index?.bytes;
  if (!moov) return null;
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const boxes = function* (from, to) {
    for (let at = from; at + 8 <= to; ) {
      const length = view.getUint32(at);
      if (length < 8 || at + length > to) return;
      yield { type: ascii(moov, at + 4), from: at + 8, to: at + length };
      at += length;
    }
  };
  const inside = (box, ...path) => path.reduce((found, type) => found && [...boxes(found.from, found.to)].find((one) => one.type === type), box);
  const root = { from: 8, to: moov.length };
  const track = [...boxes(root.from, root.to)].find((box) => {
    const handler = box.type === "trak" && inside(box, "mdia", "hdlr");
    return handler && handler.from + 12 <= handler.to && ascii(moov, handler.from + 8) === "vide";
  });
  const sizes = track && inside(track, "mdia", "minf", "stbl", "stsz");
  if (!sizes || sizes.from + 12 > sizes.to || view.getUint32(sizes.from + 4)) return null;
  const frames = Math.min(view.getUint32(sizes.from + 8), (sizes.to - sizes.from - 12) >> 2);
  if (frames < count) return null;
  const sums = Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * frames) / count);
    const to = Math.floor(((i + 1) * frames) / count);
    let sum = 0;
    for (let frame = from; frame < to; frame++) sum += view.getUint32(sizes.from + 12 + frame * 4);
    return sum / (to - from);
  });
  // A few whole pictures are far bigger than the rest: they must not flatten everything else.
  const sorted = [...sums].sort((a, b) => a - b);
  const low = sorted[Math.floor(count * 0.03)];
  const high = sorted[Math.floor(count * 0.97)];
  return high > low ? sums.map((sum) => Math.max(0, Math.min(1, (sum - low) / (high - low)))) : null;
}

// Fetches the whole clip in pieces with get(start, end), which gives a Blob.
export async function download(get, size, onProgress) {
  const pieces = new Array(Math.ceil(size / PIECE));
  let next = 0;
  let done = 0;
  const lane = async () => {
    while (next < pieces.length) {
      const i = next++;
      pieces[i] = await get(i * PIECE, Math.min(size, (i + 1) * PIECE));
      done += pieces[i].size;
      onProgress(done / size);
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  return new Blob(pieces);
}

/* ---- clips that have been opened stay in this browser for the visit ----
   media-worker.js keeps them, piece by piece, one cache for each clip. A visit lasts as long as its tab, also one that
   an iPhone reloads by itself. A closed page can't run anything, so the next visit clears them if nobody has been here
   for half an hour. The browser may clear them sooner. */
const WORKER = "media-worker.js?6"; // raise the number with every change to it
const SHELF = "clip-drop media ";
const AWAY = 30 * 60 * 1000;
export const isStale = (last, sameTab, now = Date.now()) => !sameTab && !(now - Number(last) < AWAY);

let through = false; // the worker is there, and clips go through it
let starting = Promise.resolve();
export function beginVisit() {
  let clear = true;
  const here = () => {
    try {
      localStorage["clip-drop here"] = Date.now();
    } catch { /* cleared at every visit, then */ }
  };
  try {
    clear = isStale(localStorage["clip-drop here"], sessionStorage["clip-drop visit"]);
    sessionStorage["clip-drop visit"] = "1";
  } catch { /* see above */ }
  here();
  setInterval(here, 60000);
  for (const type of ["pagehide", "visibilitychange"]) addEventListener(type, here, true);
  addEventListener("visibilitychange", () => document.hidden && tellWorker(null), true);
  starting = (async () => {
    const store = globalThis.caches;
    if (!store) return;
    await store.delete("clip-drop clips"); // how they were kept before
    if (clear) for (const name of await store.keys()) if (name.startsWith(SHELF)) await store.delete(name);
    await startWorker();
    through = true;
  })().catch(() => {});
}
// Lets go of clips that are no longer in the folder.
export async function tidyKept(ids, store = globalThis.caches) {
  for (const name of (await store?.keys()) ?? []) if (name.startsWith(SHELF) && !ids.includes(name.slice(SHELF.length).split(" ")[0])) await store.delete(name);
}
// How much of a clip is here, 0 to 1.
async function shareKept(file) {
  const name = `${SHELF}${file.id} ${Number(file.size)}`;
  if (!(await caches.has(name))) return 0;
  return Math.min(1, ((await (await caches.open(name)).keys()).length * 512 * 1024) / Number(file.size));
}
// A page can be ready before the worker is. That is worth a moment, but not more.
export const settled = () => (through ? Promise.resolve() : Promise.race([starting, new Promise((resolve) => setTimeout(resolve, 1200))]));
const mediaUrl = (cfg, file, label = 0) => `media/${file.id}?${new URLSearchParams({ size: Number(file.size), label, type: file.mimeType ?? "", key: cfg.apiKey })}`;
export const addressOf = (cfg, file) => (through && Number(file.size) ? mediaUrl(cfg, file) : videoUrl(cfg, file.id));
const tellWorker = (fill) => navigator.serviceWorker?.controller?.postMessage({ fill });

async function startWorker() {
  const sw = navigator.serviceWorker;
  if (!sw) throw new Error("no service worker");
  await sw.register(WORKER);
  const late = AbortSignal.timeout(5000);
  while (!sw.controller?.scriptURL.endsWith(WORKER)) {
    await new Promise((resolve, reject) => {
      sw.addEventListener("controllerchange", resolve, { once: true });
      late.addEventListener("abort", () => reject(new Error("the service worker did not start")));
    });
  }
}

// onProgress gets 0 to 1 while a clip has to be fetched first, and null when it can play.
// Returns { playNow, stop, facts, index }; facts is what stats.mjs shows.
// known, if this browser has read the clip's index before, is { label }.
export function watch(cfg, file, video, onProgress, giveUp, known) {
  const size = Number(file.size) || 0;
  const facts = { path: "native", size, seconds: Number(file.videoMediaMetadata?.durationMillis) / 1000 || 0, fetched: 0, fetchTime: 0, from: "Drive", kept: 0 };
  const stopped = new AbortController();
  let attempt = new AbortController(); // the way being tried; aborted when the next one takes over
  let blobUrl;

  let why = ""; // Google's own word for a refusal
  const there = settled();
  const range = async (start, end, signal) => {
    const response = await fetch(addressOf(cfg, file), { headers: { Range: `bytes=${start}-${end - 1}` }, signal });
    if (response.status !== 206) {
      const no = response.status === 403 || response.status === 429;
      if (no) why ||= (await response.json().catch(() => null))?.error?.errors?.[0]?.reason ?? "";
      throw Object.assign(new Error(`Drive answered ${response.status}`), { refused: no });
    }
    return response;
  };
  // The clip's index, at its end. Also asked for when it is known: the player needs it next, and then it is here.
  const reading = there.then(() => (known && !through ? null : readIndex(async (start, end) => new Uint8Array(await (await range(start, end, stopped.signal)).arrayBuffer()), size))).catch(() => null);
  const index = known ? Promise.resolve(null) : reading;
  const label = known ? Promise.resolve(known.label) : index.then(hev1Offset);

  const play = (url) => {
    onProgress(null);
    if (video.getAttribute("src") !== url) video.src = url; // it may be loading already
    // Sound needs a tap first, so a shared link starts without it. Low Power Mode refuses that too: the play button is there.
    video.play().catch((error) => {
      if (error.name !== "NotAllowedError" || video.muted) return;
      video.muted = true;
      video.play().catch(() => {});
    });
  };
  let direct = false; // the way through the worker failed
  const native = async (signal) => {
    if (!through) await there;
    if (signal.aborted) return;
    const url = direct ? videoUrl(cfg, file.id) : addressOf(cfg, file);
    play(url);
    if (url.startsWith("media/")) setTimeout(() => signal.aborted || video.readyState || video.getAttribute("src") !== url || goDirect(), 12000);
  };
  const goDirect = () => {
    direct = true;
    take("native");
  };
  const whole = async (signal) => {
    if (!size || size > LARGEST) throw new Error("too big to fetch first");
    await there;
    if (signal.aborted) return;
    onProgress(0);
    const began = performance.now();
    const clip = await download(
      async (start, end) => (await range(start, end, signal)).blob(),
      size,
      (part) => {
        if (signal.aborted) return;
        facts.fetched = part * size;
        facts.fetchTime = (performance.now() - began) / 1000;
        onProgress(part);
      },
    );
    const at = await label;
    if (signal.aborted) return;
    const parts = at > 0 ? [clip.slice(0, at), "hvc1", clip.slice(at + 4)] : [clip];
    const ready = new Blob(parts, { type: "video/mp4" });
    blobUrl = URL.createObjectURL(ready);
    play(blobUrl);
  };
  const worker = async (signal) => {
    onProgress(null);
    await startWorker();
    const at = await label;
    if (!signal.aborted) play(mediaUrl(cfg, file, at));
  };

  const ways = { native, whole, worker };
  const take = async (name) => {
    attempt.abort();
    if (stopped.signal.aborted) return;
    const { signal } = (attempt = new AbortController());
    facts.path = name;
    if (name !== "native") {
      video.removeAttribute("src"); // or the browser keeps loading the one that failed
      video.load();
    }
    try {
      await ways[name](signal);
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      if (error.refused) giveUp(true, why);
      else failed(name);
    }
  };
  let refused = false; // Drive has said no to this clip
  // blind: it plays, but without a picture
  const failed = async (name, blind) => {
    if (name !== facts.path) return;
    if (refused) return giveUp(true, why);
    if (name === "worker") return giveUp();
    if (name === "whole") return take("worker");
    // H.265 that is no fault of the label: this browser can't play it, however it arrives.
    const h265 = (await label) > 0;
    if (facts.path !== "native") return;
    if (h265 && !APPLE && (blind || direct)) return giveUp();
    if (!(h265 && APPLE) && !direct && video.getAttribute("src")?.startsWith("media/")) goDirect();
    else take("whole");
  };

  const { signal } = stopped;
  navigator.serviceWorker?.addEventListener("message", ({ data }) => {
    if (data?.refused !== `${SHELF}${file.id} ${size}`) return;
    refused = true;
    why ||= data.why ?? "";
  }, { signal });
  video.addEventListener("error", () => video.getAttribute("src") && failed(facts.path), { signal });
  // Some browsers play only the sound of a video they can't decode, and report no error.
  const check = () => video.videoWidth || failed(facts.path, true);
  if (video.error) video.removeAttribute("src"); // it failed while it was getting ready: try once more
  video.addEventListener("loadedmetadata", check, { signal });
  if (APPLE) label.then((at) => at > 0 && failed("native")); // no need to wait for the refusal
  take(APPLE && known?.label > 0 ? "whole" : "native");
  if (video.readyState) check();

  // What the player hasn't asked for yet comes too, once it has plenty. On a phone only while nothing plays.
  const count = (facts.count = () => shareKept(file).then((share) => (facts.kept = share), () => {}));
  if (globalThis.caches) shareKept(file).then((share) => (facts.from = share === 1 ? "this browser" : share > 0 ? `this browser (${Math.round(share * 100)}%), then Drive` : "Drive"), () => {});
  const plenty = () => {
    const { buffered, currentTime, duration, paused } = video;
    if (paused ? video.readyState < 3 : matchMedia("(pointer: coarse)").matches) return false;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= currentTime + 0.1 && buffered.end(i) > Math.min(currentTime + 10, duration - 0.3)) return true;
    return false;
  };
  const top = setInterval(async () => {
    if (!through || direct || facts.path !== "native" || document.hidden || facts.kept === 1 || thrifty() || !plenty()) return;
    await count();
    if (facts.kept < 1 && !signal.aborted) tellWorker(mediaUrl(cfg, file));
  }, 2000);
  signal.addEventListener("abort", () => {
    clearInterval(top);
    tellWorker(null);
  });

  return {
    facts,
    index,
    playNow: () => facts.path === "whole" && !blobUrl && take("worker"),
    stop() {
      stopped.abort();
      attempt.abort();
      video.removeAttribute("src");
      video.load();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    },
  };
}
