import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { build } from "../build.mjs";
import vm from "node:vm";
import { bitrate, cantPlayHtml, cardHtml, clipText, dayName, downloadUrl, fileHtml, fileKind, find, isClip, isFile, listHtml, listUrl, wordsOf, refusedHtml, recordedAt, selectedId, shareUrl, sizeText, startAt, stillUrl, videoUrl } from "../docs/clips.mjs";
import { busyness, download, hev1Offset, isStale, readIndex, tidyKept } from "../docs/player.mjs";

const cfg = { apiKey: "key1", folderId: "folder1", siteUrl: "https://me.github.io/clip-drop" };

test("listUrl asks Drive for the folder's clips, newest first", () => {
  const url = new URL(listUrl(cfg));

  assert.equal(url.origin + url.pathname, "https://www.googleapis.com/drive/v3/files");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    q: "'folder1' in parents and trashed=false",
    orderBy: "createdTime desc",
    fields: "files(id,name,mimeType,createdTime,size,thumbnailLink,videoMediaMetadata(durationMillis),properties,description)",
    pageSize: "1000",
    key: "key1",
  });
});

test("selectedId only accepts a plain Drive id", () => {
  assert.equal(selectedId("?v=aZ09_-x"), "aZ09_-x");
  for (const search of ["", "?x=1", "?v=", "?v=a.b", "?v=..%2Fx", "?v=%22onerror", "?v=a%0A"]) {
    assert.equal(selectedId(search), null, search);
  }
});

test("nobody is sent to Google Drive's own pages", () => {
  assert.equal(videoUrl(cfg, "id1"), "https://www.googleapis.com/drive/v3/files/id1?alt=media&key=key1");
  assert.ok(cantPlayHtml(cfg, { id: "id1" }).includes(`href="${videoUrl(cfg, "id1").replace("&", "&amp;")}"`));
  assert.ok(!refusedHtml().includes("href"));
  const page = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  assert.ok(!/(drive|docs)\.google\.com/.test(page));
});

test("the page checks the folder listing before it plays a shared clip", () => {
  const app = fs.readFileSync(new URL("../docs/app.mjs", import.meta.url), "utf8");

  assert.ok(app.includes("listUrl(cfg)"));
  assert.ok(app.includes("const file = clips.find((one) => one.id === id);\n    if (file) return showPlayer("));
  assert.ok(app.includes("This clip isn't on this page"));
});

test("index.html is one file, made from the files as they are now", () => {
  const page = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");

  assert.ok(page === build(), "run `node build.mjs` and commit docs/index.html");
  const loads = [...page.matchAll(/(?:from |import\(|<script[^>]*src=|<link rel="stylesheet" href=)"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(loads, ["./config.js"]);
});

test("the index is found with one read when it is at the end, and by walking when it isn't", async () => {
  const box = (type, ...inside) => {
    const body = Buffer.concat(inside);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 8);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const moov = box("moov", box("mvhd", Buffer.alloc(100)));
  const video = box("mdat", Buffer.concat([Buffer.alloc(400000), Buffer.from("moov mvhd moov"), Buffer.alloc(1000)]));
  for (const [file, most] of [[Buffer.concat([box("ftyp", Buffer.alloc(8)), video, moov]), 1], [Buffer.concat([box("ftyp", Buffer.alloc(8)), moov, video]), 4]]) {
    let reads = 0;
    const index = await readIndex(async (start, end) => (reads++, new Uint8Array(file.subarray(start, end))), file.length);
    assert.equal(index.at, file.indexOf(moov));
    assert.deepEqual(Buffer.from(index.bytes), moov);
    assert.ok(reads <= most, `${reads} reads`);
  }
});

test("kept clips are cleared after half an hour away, never in a tab that stayed open", async () => {
  const now = Date.now();
  assert.equal(isStale(undefined, undefined, now), true);
  assert.equal(isStale(String(now - 29 * 60e3), null, now), false);
  assert.equal(isStale(String(now - 31 * 60e3), null, now), true);
  assert.equal(isStale(String(now - 9 * 3600e3), "1", now), false);

  const names = new Set(["clip-drop media a 10", "clip-drop media b 20", "something else"]);
  await tidyKept(["b"], { keys: async () => [...names], delete: async (name) => names.delete(name) });
  assert.deepEqual([...names], ["clip-drop media b 20", "something else"]);
});

test("a shared link can start at a second", () => {
  assert.equal(shareUrl(cfg, "id1"), "https://me.github.io/clip-drop/?v=id1");
  assert.equal(shareUrl(cfg, "id1", 7.9), "https://me.github.io/clip-drop/?v=id1&t=7");
  assert.equal(startAt("?v=id1&t=7"), 7);
  for (const search of ["?v=id1", "?t=x", "?t=-3"]) assert.equal(startAt(search), 0, search);
});

test("cardHtml links to the clip and escapes its name", () => {
  const html = cardHtml({ id: "id1", name: `<img onerror=x> & "q".mp4`, createdTime: "2026-12-01T10:00:00.000Z" });

  assert.ok(html.includes('href="?v=id1"'));
  assert.ok(html.includes("&lt;img onerror=x&gt; &amp; &quot;q&quot;"));
  assert.ok(!html.includes("<img"));
});

test("videos are clips, anything else in the folder is a file", () => {
  const one = (mimeType, name = "a.bin", size = "100") => ({ id: "f1", name, mimeType, size, createdTime: "2026-12-01T10:00:00Z" });

  assert.ok(isClip(one("video/mp4")) && !isFile(one("video/mp4")));
  assert.ok(isFile(one("audio/mpeg")) && !isClip(one("audio/mpeg")));
  for (const type of ["folder", "shortcut", "document"]) assert.ok(!isFile(one(`application/vnd.google-apps.${type}`)), type);
  assert.equal(fileKind(one("image/png")).kind, "Picture");
  assert.equal(fileKind(one("application/octet-stream", "beat.flp")).kind, "FLP");
  assert.equal(fileKind(one("text/plain", "big.txt", "900000")).preview, "");

  const html = fileHtml(cfg, one("application/zip", "<b>kit</b>.zip"), (name) => `[${name}]`);
  assert.ok(html.includes("&lt;b&gt;kit&lt;/b&gt;.zip") && !html.includes("<b>"));
  assert.ok(html.includes(downloadUrl(cfg, "f1").replaceAll("&", "&amp;")));
});

test("sizes and bitrates read as people say them", () => {
  assert.deepEqual(["2100", "2516582", "90177536", "4080218931"].map((size) => sizeText({ size })), ["2 KB", "2.4 MB", "86 MB", "3.8 GB"]);
  assert.equal(Math.round(bitrate({ size: "212000000", videoMediaMetadata: { durationMillis: "16000" } })), 106);
  assert.equal(bitrate({ size: "5" }), 0);
});

test("search looks through titles, days and files", () => {
  const files = [
    { id: "a", name: "Rooftop run.mp4", mimeType: "video/mp4", createdTime: "2026-12-22T15:20:00Z" },
    { id: "b", name: "Replay 2026-12-22 19-00-00.mp4", mimeType: "video/mp4", createdTime: "2026-12-22T15:20:00Z" },
    { id: "c", name: "Rooftop beat.mp3", mimeType: "audio/mpeg", createdTime: "2026-12-22T15:20:00Z" },
  ];
  const ids = (words) => { const { clips, others } = find(files, words); return [...clips, ...others].map((file) => file.id).join(); };

  assert.equal(ids(" ROOF "), "a,c");
  assert.equal(ids("audio"), "c");
  assert.equal(ids("nothing"), "");
});

test("a clip is called by when it was recorded, or by the name it was given in Drive", () => {
  const now = new Date(2026, 11, 22, 23, 0);
  const replay = { id: "a", name: "Replay 2026-12-21 20-53-37.mp4", createdTime: "2026-12-22T15:20:19.526Z" };
  const text = clipText(replay, now);

  assert.deepEqual(recordedAt(replay), new Date(2026, 11, 21, 20, 53, 37));
  assert.equal(text.title, text.time);
  assert.equal(text.day, "Yesterday");
  assert.equal(clipText({ ...replay, name: "Last man standing.mp4" }, now).title, "Last man standing");
  // A title next to the time OBS wrote keeps both.
  for (const name of ["Last man standing 2026-12-21 20-53-37.mp4", "Replay 2026-12-21 20-53-37 Last man standing.mp4", "Last man standing - Replay 2026-12-21 20-53-37.mp4"]) {
    const both = clipText({ ...replay, name }, now);
    assert.deepEqual([both.title, both.time, both.day], ["Last man standing", text.time, "Yesterday"], name);
  }
  assert.equal(dayName(new Date(2026, 11, 18), now), "Friday 18 December");
});

test("the list is ordered by recording time, not upload time", () => {
  const early = { id: "early", name: "Replay 2026-12-22 19-00-00.mp4", createdTime: "2026-12-22T15:20:00Z" };
  const late = { id: "late", name: "Replay 2026-12-22 22-00-00.mp4", createdTime: "2026-12-22T15:10:00Z" };

  const html = listHtml([early, late]);
  assert.ok(html.indexOf("?v=late") < html.indexOf("?v=early"));
  assert.ok(html.startsWith('<a class="clip hero" href="?v=late"'));
});

test("stills come only from Google's image host", () => {
  const still = (thumbnailLink) => stillUrl({ thumbnailLink }, 640);

  assert.equal(still("https://lh3.googleusercontent.com/drive-storage/abc=s220"), "https://lh3.googleusercontent.com/drive-storage/abc=s640");
  for (const link of [undefined, "javascript:alert(1)", "https://evil.example/lh3.googleusercontent.com/a", 'https://lh3.googleusercontent.com/"onerror=x']) {
    assert.equal(still(link), "", link);
  }
});

const box = (type, body, head = Buffer.alloc(4)) => {
  head.writeUInt32BE(8 + body.length);
  return Buffer.concat([head, Buffer.from(type), body]);
};
const clip = (label) =>
  Buffer.concat([
    box("ftyp", Buffer.alloc(8)),
    box("mdat", Buffer.from("stsd hev1 in the picture data is not a label")),
    box("moov", box("stsd", Buffer.concat([Buffer.alloc(8), box(label, Buffer.alloc(20))]))),
  ]);

test("hev1Offset finds the label only where the MP4 index holds it", async () => {
  const find = async (file) => hev1Offset(await readIndex(async (start, end) => new Uint8Array(file.subarray(start, end)), file.length));

  assert.equal(await find(clip("hev1")), clip("hev1").lastIndexOf("hev1"));
  assert.equal(await find(clip("avc1")), -1);
  assert.equal(await find(Buffer.alloc(64)), -1);
});

test("busyness follows the size of the video's frames, not the sound's", async () => {
  const numbers = (...list) => Buffer.concat(list.map((n) => { const four = Buffer.alloc(4); four.writeUInt32BE(n); return four; }));
  const track = (kind, sizes) => box("trak", box("mdia", Buffer.concat([
    box("hdlr", Buffer.concat([Buffer.alloc(8), Buffer.from(kind), Buffer.alloc(12)])),
    box("minf", box("stbl", box("stsz", numbers(0, 0, sizes.length, ...sizes)))),
  ])));
  const quietThenBusy = Array.from({ length: 80 }, (_, i) => (i < 40 ? 1000 : 9000));
  const file = Buffer.concat([box("mdat", Buffer.alloc(30)), box("moov", Buffer.concat([track("soun", Array(80).fill(7)), track("vide", quietThenBusy)]))]);
  const index = await readIndex(async (start, end) => new Uint8Array(file.subarray(start, end)), file.length);

  assert.deepEqual(busyness(index, 8), [0, 0, 0, 0, 1, 1, 1, 1]);
  assert.equal(busyness(index, 200), null);
  assert.equal(busyness(null, 8), null);
  assert.equal(busyness({ at: 0, bytes: new Uint8Array(40).fill(255) }, 8), null);
});

// The worker with a pretend Drive and a pretend cache. asked lists what Drive was asked for, sent counts its bytes.
const PIECE = 512 * 1024;
function mediaWorker(file, { quota = 1e12, refuse = 0, breakAt = 0 } = {}) {
  const handlers = {};
  const drive = { asked: [], sent: 0, refuse, breakAt };
  const shelves = new Map();
  const caches = {
    keys: async () => [...shelves.keys()],
    has: async (name) => shelves.has(name),
    delete: async (name) => shelves.delete(name),
    open: async (name) => {
      if (!shelves.has(name)) shelves.set(name, new Map());
      const shelf = shelves.get(name);
      return { match: async (key) => shelf.get(key)?.clone(), put: async (key, answer) => shelf.set(key, answer), keys: async () => [...shelf.keys()] };
    },
  };
  vm.runInNewContext(fs.readFileSync(new URL("../docs/media-worker.js", import.meta.url), "utf8"), {
    addEventListener: (type, handler) => (handlers[type] = handler),
    location: { origin: "https://me.github.io" },
    clients: { matchAll: async () => [{ postMessage: (data) => (drive.told = data) }] },
    navigator: { storage: { estimate: async () => ({ quota, usage: 0 }) } },
    URL, URLSearchParams, Response, ReadableStream, ByteLengthQueuingStrategy, AbortController, Uint8Array, Number, String, caches,
    fetch: async (url, { headers, signal }) => {
      assert.equal(url, videoUrl(cfg, "id1"));
      const [start, end] = headers.Range.match(/\d+/g).map(Number);
      drive.asked.push([start, end]);
      if (drive.refuse) return new Response(null, { status: drive.refuse });
      let i = start;
      return new Response(new ReadableStream({
        pull(controller) {
          if (signal.aborted) return controller.error(new Error("aborted"));
          if (drive.breakAt && i >= drive.breakAt) return (drive.breakAt = 0), controller.error(new Error("lost"));
          const chunk = new Uint8Array(file.subarray(i, Math.min(end + 1, i + 40001)));
          i += chunk.length;
          drive.sent += chunk.length;
          controller.enqueue(chunk);
          if (i > end) controller.close();
        },
      }), { status: 206 });
    },
  });
  const ask = async (range, { label = 0, type = "video/webm", path = "media/id1" } = {}) => {
    let answer;
    const request = new Request(`https://me.github.io/clip-drop/${path}?${new URLSearchParams({ size: file.length, label, type, key: "key1" })}`, { headers: range ? { range } : {} });
    handlers.fetch({ request, waitUntil() {}, respondWith: (promise) => (answer = promise) });
    return answer;
  };
  const fill = async () => {
    let done;
    handlers.message({ data: { fill: `media/id1?${new URLSearchParams({ size: file.length, key: "key1" })}` }, waitUntil: (promise) => (done = promise) });
    await done;
  };
  return { ask, fill, drive, shelves };
}
const bigClip = Buffer.from(Array.from({ length: 5 * PIECE + 777 }, (_, i) => (i * 7 + (i >> 9)) & 255));

test("the media worker serves any range and changes only the label", async () => {
  const label = 2 * PIECE - 2; // cut across two pieces
  const wanted = Buffer.from(bigClip);
  wanted.write("hvc1", label);
  for (const again of [false, true]) {
    const { ask, drive } = mediaWorker(bigClip);
    const last = bigClip.length - 1;
    for (const [start, end] of [[0, 1], [0, last], [label - 1, label + 1], [label + 2, label + 9], [label + 4, label + 5], [last - 5, last]]) {
      const response = await ask(`bytes=${start}-${end}`, { label });
      assert.equal(response.status, 206);
      assert.equal(response.headers.get("content-range"), `bytes ${start}-${end}/${bigClip.length}`);
      assert.ok(Buffer.from(await response.arrayBuffer()).equals(wanted.subarray(start, end + 1)), `${start}-${end} ${again}`);
    }
    assert.equal((await ask("bytes=99999999-")).status, 416);
    assert.equal(await ask("", { path: "style.css" }), undefined);
    assert.equal(drive.sent, bigClip.length);
  }
});

test("nothing that has loaded comes from Drive twice", async () => {
  const { ask, fill, drive } = mediaWorker(bigClip);
  const read = async (range) => Buffer.from(await (await ask(range)).arrayBuffer());
  const last = bigClip.length - 1;
  // the start and the end at once, the way a player asks
  const [tail, tail2, whole] = await Promise.all([read(`bytes=${last - 1000}-${last}`), read(`bytes=${last - 1000}-`), read("bytes=0-")]);
  assert.ok(tail.equals(bigClip.subarray(-1001)) && tail2.equals(tail) && whole.equals(bigClip));
  assert.ok(drive.sent < bigClip.length + 100000, `${drive.sent}`); // a chunk or two were under way when the end turned out to be here
  const before = drive.asked.length;
  assert.ok((await read("bytes=700000-")).equals(bigClip.subarray(700000)));
  await fill();
  assert.equal(drive.asked.length, before);
});

test("a player that leaves stops the download, and the rest can be filled in", async () => {
  const { ask, fill, drive, shelves } = mediaWorker(bigClip);
  const reader = (await ask("bytes=0-")).body.getReader();
  await reader.read();
  await reader.cancel();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(drive.sent < 3 * PIECE, `${drive.sent}`);
  await fill();
  assert.equal([...shelves.values()][0].size, 6);
  const before = drive.asked.length;
  assert.ok(Buffer.from(await (await ask("bytes=0-")).arrayBuffer()).equals(bigClip));
  assert.equal(drive.asked.length, before);
});

test("an iPhone's first two bytes don't wait for Drive", async () => {
  const mp4 = Buffer.from(bigClip);
  mp4.write("\0\0\0\x20ftyp", 0, "latin1");
  const { ask, drive } = mediaWorker(mp4);
  const answer = await ask("bytes=0-1", { type: "video/mp4" });
  assert.deepEqual([answer.status, ...Buffer.from(await answer.arrayBuffer())], [206, 0, 0]);
  assert.ok(Buffer.from(await (await ask("bytes=0-", { type: "video/mp4" })).arrayBuffer()).equals(mp4));
  assert.equal(drive.sent, mp4.length);
});

test("no room, a refusal and a lost connection", async () => {
  const full = mediaWorker(bigClip, { quota: 1000 });
  for (let i = 0; i < 2; i++) assert.ok(Buffer.from(await (await full.ask("bytes=0-")).arrayBuffer()).equals(bigClip));
  assert.equal(full.drive.sent, 2 * bigClip.length); // plays from Drive each time
  assert.equal(full.shelves.size, 0);
  const no = mediaWorker(bigClip, { refuse: 403 });
  assert.equal((await no.ask("bytes=0-")).status, 403);
  assert.deepEqual({ ...no.drive.told }, { refused: `clip-drop media id1 ${bigClip.length}`, why: "" });
  const lost = mediaWorker(bigClip, { breakAt: 600000 });
  assert.ok(Buffer.from(await (await lost.ask("bytes=0-")).arrayBuffer()).equals(bigClip));
});

test("download puts the pieces back together in order", async () => {
  const bytes = Buffer.alloc(10 * 1024 * 1024 + 7, "0123456789");
  const seen = [];
  const clip = await download(
    async (start, end) => {
      await new Promise((resolve) => setTimeout(resolve, start ? 0 : 20)); // the first piece arrives last
      return new Blob([bytes.subarray(start, end)]);
    },
    bytes.length,
    (part) => seen.push(part),
  );

  assert.ok(bytes.equals(Buffer.from(await clip.arrayBuffer())));
  assert.equal(seen.length, 3);
  assert.equal(seen.at(-1), 1);
});

test("a small file's words come with the list, unless an older page changed the file since", () => {
  const text = '{"note":"h\u00e9 \ud83d\ude24"}';
  const size = String(Buffer.byteLength(text));
  assert.equal(wordsOf({ size, description: text }), text);
  assert.equal(wordsOf({ size: String(Number(size) + 1), description: text }), text); // the last line's end got lost
  assert.equal(wordsOf({ size: String(Number(size) + 40), description: text }), null);
  assert.equal(wordsOf({ size }), null);
});
