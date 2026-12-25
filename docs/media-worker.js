// Answers media/<id> with a clip's bytes, so the browser can play and seek it as if the file were on this site.
// Every byte that comes from Drive on the way to the player is also kept in this browser, in pieces, and a piece that
// is here never comes from Drive again. player.mjs clears them when somebody has been away for a while.
// H.265 is relabelled on the way out, so Apple devices play it. What is kept is the clip as Drive has it.
const LABEL = [0x68, 0x76, 0x63, 0x31]; // "hvc1"
const PIECE = 512 * 1024;
const CAP = 800 * 1024 * 1024; // for all clips together
const SHELF = "clip-drop media "; // and then <id> <size>: one cache for each clip

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));
addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const id = url.origin === location.origin && /\/media\/([A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1];
  if (id) event.respondWith(serve(event, clipFrom(id, url.searchParams)));
});
// { fill: "media/<id>?..." } loads what is still missing of a clip, { fill: null } stops that.
addEventListener("message", (event) => {
  if (event.data?.fill === undefined) return;
  const url = event.data.fill && new URL(event.data.fill, location.origin);
  const clip = url && clipFrom(/\/([A-Za-z0-9_-]+)$/.exec(url.pathname)[1], url.searchParams);
  if (clip?.shelf === filler?.shelf) return;
  filler?.stop();
  if (clip) event.waitUntil(fill(clip));
});

function clipFrom(id, params) {
  const size = Number(params.get("size"));
  const type = params.get("type") ?? "";
  return {
    size,
    label: Number(params.get("label")),
    type: /^video\/[\w.+-]+$/.test(type) ? type : "video/mp4",
    shelf: `${SHELF}${id} ${size}`,
    drive: `https://www.googleapis.com/drive/v3/files/${id}?alt=media&key=${encodeURIComponent(params.get("key"))}`,
  };
}

/* ---- the pieces kept here ---- */
const nameOf = (p) => `/clip-piece/${p}`;
const refused = new Set(); // clips this browser has no room for: they come from Drive every time

async function keep(clip, p, bytes) {
  if (refused.has(clip.shelf)) return;
  try {
    await (await caches.open(clip.shelf)).put(nameOf(p), new Response(bytes));
  } catch {
    refused.add(clip.shelf);
  }
}
async function kept(clip, p) {
  if (refused.has(clip.shelf)) return null;
  try {
    const answer = await (await caches.open(clip.shelf)).match(nameOf(p));
    return answer ? new Uint8Array(await answer.arrayBuffer()) : null;
  } catch {
    return null;
  }
}
// The clips that came first go first.
async function makeRoom(clip) {
  try {
    if (refused.has(clip.shelf) || (await caches.has(clip.shelf))) return;
    const { quota = Infinity, usage = 0 } = (await navigator.storage?.estimate?.()) ?? {};
    const others = (await caches.keys()).filter((name) => name.startsWith(SHELF));
    const sizeOf = (name) => Number(name.split(" ").pop()) || 0;
    let total = clip.size + others.reduce((sum, name) => sum + sizeOf(name), 0);
    let free = quota - usage;
    while (total > CAP || free < clip.size * 1.2) {
      const oldest = others.shift();
      if (!oldest) return void refused.add(clip.shelf);
      total -= sizeOf(oldest);
      free += sizeOf(oldest);
      await caches.delete(oldest);
    }
    await caches.open(clip.shelf); // from here on it counts
  } catch {
    refused.add(clip.shelf);
  }
}

/* ---- Drive ---- */
// One request that goes on from piece to piece: Drive can take a second to answer each new one.
function connect(clip, until) {
  let reader;
  let rest;
  let at;
  let request;
  let over = false;
  const hangUp = () => {
    request?.abort();
    reader = rest = undefined;
  };
  return {
    hangUp,
    close() {
      over = true;
      hangUp();
    },
    async take(from, to, give) {
      if (at !== from) hangUp();
      at = from;
      let failures = 0;
      while (at < to) {
        try {
          if (over) throw new Error("closed");
          if (!reader) {
            request = new AbortController();
            const answer = await fetch(clip.drive, { headers: { Range: `bytes=${at}-${until - 1}` }, signal: request.signal });
            // Google limits how much of a file may be downloaded. The page says so, instead of a player that fails.
            if (answer.status === 403 || answer.status === 429) {
              const why = (await answer.clone().json().catch(() => null))?.error?.errors?.[0]?.reason ?? "";
              for (const page of await clients.matchAll()) page.postMessage({ refused: clip.shelf, why });
            }
            if (answer.status !== 206) throw Object.assign(new Error(`Drive answered ${answer.status}`), { status: answer.ok ? 502 : answer.status });
            reader = answer.body.getReader();
          }
          let chunk = rest;
          rest = undefined;
          if (!chunk) {
            const { done, value } = await reader.read();
            if (done) throw new Error("Drive stopped early");
            chunk = value;
          }
          const mine = chunk.subarray(0, to - at);
          if (mine.length < chunk.length) rest = chunk.subarray(mine.length);
          give(mine, at);
          at += mine.length;
          failures = 0;
        } catch (error) {
          hangUp();
          if (over || error.status || ++failures > 2) throw error;
        }
      }
      if (at >= until) hangUp();
    },
  };
}

const coming = new Map(); // a piece on its way from Drive: when it has landed. Whoever else needs it waits for that.
// Gives a piece from here, or from Drive while it is being kept. Says which.
async function bring(clip, p, line, give) {
  const key = `${clip.shelf} ${p}`;
  while (coming.has(key)) await coming.get(key);
  let landed;
  coming.set(key, new Promise((resolve) => (landed = resolve)));
  try {
    const from = p * PIECE;
    const old = await kept(clip, p);
    if (old) {
      line.hangUp();
      give(old, from);
      return;
    }
    if (line.urgent) filler?.stop(); // the player goes first
    const bytes = new Uint8Array(Math.min(PIECE, clip.size - from));
    await line.take(from, from + bytes.length, (chunk, at) => {
      bytes.set(chunk, at - from);
      give(chunk, at);
    });
    await keep(clip, p, bytes);
  } finally {
    coming.delete(key);
    landed();
  }
}

/* ---- the player asks ---- */
const relabel = (clip, chunk, at) => {
  if (clip.label > 0) LABEL.forEach((byte, i) => {
    const place = clip.label + i - at;
    if (place >= 0 && place < chunk.length) chunk[place] = byte;
  });
};

async function serve(event, clip) {
  const { size } = clip;
  const asked = event.request.headers.get("range");
  const range = /^bytes=(\d*)-(\d*)$/.exec(asked ?? "");
  let start = 0;
  let end = size - 1;
  if (range && range[1]) {
    start = Number(range[1]);
    if (range[2]) end = Math.min(end, Number(range[2]));
  } else if (range && range[2]) {
    start = Math.max(0, size - Number(range[2]));
  }
  if (!(start <= end)) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  let finish;
  event.waitUntil?.(new Promise((resolve) => (finish = resolve)));
  await makeRoom(clip);

  const line = Object.assign(connect(clip, Math.min(size, (Math.floor(end / PIECE) + 1) * PIECE)), { urgent: true });
  const over = () => {
    line.close();
    finish();
  };
  const headers = { "Content-Type": clip.type, "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1) };
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;

  // An iPhone asks for two bytes first, to see whether ranges work, and waits for them. In an MP4 they are always 0
  // (the length of its first box), so Drive needn't be waited for. The piece they are in is on its way meanwhile.
  if (start === 0 && end === 1 && /mp4|quicktime/.test(clip.type)) {
    bring(clip, 0, line, () => {}).catch(() => {}).then(over);
    return new Response(new Uint8Array(2), { status: 206, headers });
  }

  let p = Math.floor(start / PIECE);
  let gone = false; // the player has what it wants, or left
  let busy = false;
  let begun;
  let refusal;
  const first = new Promise((resolve) => (begun = resolve));
  // A piece that has begun is read to its end even if the player is gone, so that it is kept and nobody waits in vain.
  const step = async (controller) => {
    busy = true;
    try {
      await bring(clip, p, line, (chunk, at) => {
        const from = Math.max(start, at);
        const to = Math.min(end + 1, at + chunk.length);
        if (gone || from >= to) return;
        const mine = chunk.slice(from - at, to - at);
        relabel(clip, mine, from);
        controller.enqueue(mine);
        begun();
        if (to <= end) return;
        gone = true;
        controller.close();
      });
      p++;
      if (gone) over();
    } catch (error) {
      refusal = error;
      begun();
      over();
      if (!gone) throw error;
    }
    busy = false;
  };
  const body = new ReadableStream({
    start: step,
    pull: step,
    cancel() {
      gone = true;
      if (!busy) over();
    },
  }, new ByteLengthQueuingStrategy({ highWaterMark: PIECE }));
  await first; // so that a refusal by Drive reaches the player as one
  if (refusal && !gone) return new Response(null, { status: refusal.status ?? 502 });
  return new Response(body, { status: range ? 206 : 200, headers });
}

/* ---- the rest of a clip, once the player has enough ---- */
let filler = null;
async function fill(clip) {
  const line = connect(clip, clip.size);
  const mine = (filler = { shelf: clip.shelf, stopped: false, stop() {
    this.stopped = true;
    line.close();
    if (filler === this) filler = null;
  } });
  try {
    await makeRoom(clip);
    for (let p = 0; p * PIECE < clip.size && !mine.stopped && !refused.has(clip.shelf); p++) {
      if (await (await caches.open(clip.shelf)).match(nameOf(p))) continue;
      await bring(clip, p, line, () => {});
    }
  } catch { /* the player will ask for what it needs */ }
  mine.stop();
}
