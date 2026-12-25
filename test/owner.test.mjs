import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { clipText, recordedAt } from "../docs/clips.mjs";
import { nameFor, sendAll } from "../docs/owner.mjs";
import { soundTrack } from "../docs/sound.mjs";
import { badRows, captions, fromDraft, fromVtt, isSubtitles, phrases, subtitlesName, subtitlesOf, tidy, toDraft, toVtt } from "../docs/subtitles.mjs";

const SIZE = 1000;
const file = { size: SIZE, slice: (from) => ({ from }) };
// answers: one function for each request, given (body, range)
const drive = (...answers) => {
  const asked = [];
  return { asked, wait: async () => {}, send: async (url, body, range, onSent) => (asked.push(range), answers.shift()(body, range, onSent)) };
};
const done = () => ({ status: 200, range: null, text: '{"id":"new"}' });

test("an upload that goes well is one request", async () => {
  const { asked, ...fake } = drive(done);
  assert.deepEqual(await sendAll("u", file, fake), { id: "new" });
  assert.deepEqual(asked, ["bytes 0-999/1000"]);
});

test("after a break the upload asks Drive what it has and goes on from there", async () => {
  const seen = [];
  const { asked, ...fake } = drive(
    (body, range, sent) => (sent(500), { status: 0 }),
    () => ({ status: 308, range: "bytes=0-399" }),
    (body, range, sent) => (sent(600), done()),
  );
  await sendAll("u", file, { ...fake, onProgress: (part) => seen.push(part) });
  assert.deepEqual(asked, ["bytes 0-999/1000", "bytes */1000", "bytes 400-999/1000"]);
  assert.deepEqual(seen, [0.5, 0.4, 1]);
});

test("a lost session gives null, a full Drive and a dead connection give a message to show", async () => {
  assert.equal(await sendAll("u", file, drive(() => ({ status: 404 }))), null);
  await assert.rejects(sendAll("u", file, drive(() => ({ status: 403 }))), { plain: true, message: /may be full/ });
  await assert.rejects(sendAll("u", file, { ...drive(...Array(20).fill(() => ({ status: 0 }))), tries: 3 }), { plain: true, message: /keeps breaking/ });
});

test("a new title keeps the time OBS wrote and the ending", () => {
  const clip = { name: "Replay 2026-12-22 22-18-05.mp4", createdTime: "2026-12-23T00:00:00Z" };
  const renamed = { ...clip, name: nameFor(clip, "  Rooftop   run ") };
  assert.equal(renamed.name, "Rooftop run 2026-12-22 22-18-05.mp4");
  assert.equal(clipText(renamed).title, "Rooftop run");
  assert.deepEqual(recordedAt(renamed), recordedAt(clip));
  assert.equal(nameFor(renamed, ""), "Replay 2026-12-22 22-18-05.mp4");
  assert.equal(nameFor({ name: "IMG_1.MOV" }, "Beach"), "Beach.MOV");
});

test("subtitles survive being saved and read", () => {
  const lines = [{ from: 1.25, to: 3, text: "a <b> & c --> d" }, { from: 3661.5, to: 3662, text: "two\nrows" }];
  assert.deepEqual(fromVtt(toVtt(lines)), lines);
  assert.deepEqual(fromVtt("WEBVTT\r\n\r\n1\r\n00:01.000 --> 00:02.500 line:90%\r\n<i>hey</i>\r\n"), [{ from: 1, to: 2.5, text: "hey" }]);
  assert.deepEqual(fromVtt("not subtitles"), []);
});

test("subtitles belong to a clip by its id and don't show as a file", () => {
  const text = { id: "t1", name: subtitlesName("aZ_-9") };
  assert.ok(isSubtitles(text) && !isSubtitles({ name: "notes.vtt" }));
  assert.equal(subtitlesOf([{ name: "x" }, text], "aZ_-9"), text);
});

test("lines corrected by hand keep their times, and new ones get an end", () => {
  const before = [{ from: 3.2, to: 5, text: "behind you" }, { from: 8, to: 9, text: "nice" }];
  assert.equal(toDraft(before), "0:03.2 behind you\n0:08.0 nice");
  assert.deepEqual(fromDraft(toDraft(before), before), before);
  const after = fromDraft("0:08.0 nice shot\n0:03.2 behind you\n\n1:02 go", before);
  assert.deepEqual(after.map(({ from, text }) => [from, text]), [[3.2, "behind you"], [8, "nice shot"], [62, "go"]]);
  assert.ok(after.every(({ from, to }) => to > from));
  assert.deepEqual(badRows("0:01 ok\nno time\n0:02"), ["no time", "0:02"]);
});

test("what the speech model makes up in noise is left out, and long sentences are cut", () => {
  const long = "we have to go around the red building before they come back with the tank and the other squad";
  const lines = tidy([
    { from: 0, to: 2, text: " [Music]" }, { from: 2, to: 4, text: " Terima kasih telah menonton!" }, { from: 4, to: 5, text: " Go go go" },
    { from: 5, to: 6, text: " Go go go" }, { from: 6, to: 20, text: ` ${long}` }, { from: 40, to: 41, text: "late" },
  ], 30);
  assert.equal(lines[0].text, "Go go go");
  assert.equal(lines.slice(1).map((line) => line.text).join(" "), long);
  assert.ok(lines.every((line) => line.text.length <= 62 && line.to > line.from && line.to <= 30));
});

test("signs the model falls into when nothing is said are left out, and lines don't overlap", () => {
  const lines = tidy([{ from: 0, to: 1, text: " ʻɪʰɪʳɪʷɪʸʰ" }, { from: 1, to: 3.4, text: " What?" }, { from: 3, to: 4, text: " Yeah." }]);
  assert.deepEqual(lines, [{ from: 1, to: 3, text: "What?" }, { from: 3, to: 4, text: "Yeah." }]);
});

test("words become lines at pauses and at the ends of sentences", () => {
  const words = [[2, 2.4, " Behind"], [2.4, 2.8, " you."], [2.9, 3.2, " Now."], [6, 6.3, " Got"], [6.3, 6.6, " him"]].map(([from, to, text]) => ({ from, to, text }));
  assert.deepEqual(phrases(words).map(({ from, text }) => [from, text.trim()]), [[2, "Behind you. Now."], [6, "Got him"]]);
});

test("a clip without readable sound gives no sound track", () => {
  assert.equal(soundTrack(null), null);
  assert.equal(soundTrack({ at: 0, bytes: new Uint8Array(8) }), null);
});

test("the page holds no secret and asks for the narrow permissions only", () => {
  const read = (name) => fs.readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8");
  for (const name of ["config.js", "index.html", "passkey.mjs", "owner.mjs", "manage.mjs"]) assert.ok(!/client_secret|GOCSPX|refresh_token|ya29\./.test(read(name)), name);
  for (const name of ["owner.mjs", "passkey.mjs"]) assert.deepEqual(read(name).match(/googleapis\.com\/auth\/[\w.]+/g), ["googleapis.com/auth/drive.file", "googleapis.com/auth/youtube.upload"], name);
});

test("subtitles follow the page when it swaps to its second video element", () => {
  const element = () => {
    const track = new EventTarget();
    Object.assign(track, { cues: [], activeCues: [], addCue(cue) { this.cues.push(cue); }, removeCue(cue) { this.cues.splice(this.cues.indexOf(cue), 1); } });
    return Object.assign(new EventTarget(), { track, addTextTrack: () => track });
  };
  globalThis.document = { createElement: () => ({ textContent: "" }) };
  globalThis.VTTCue = class { constructor(from, to, text) { Object.assign(this, { from, to, text }); } };
  const [first, second] = [element(), element()];
  const host = { appendChild(node) { return (this.node = node); } };
  let shown = first;
  const lines = captions([first, second], () => shown, host);
  shown = second;
  lines.show(true);
  lines.set([{ from: 1, to: 2, text: "hello" }]);
  second.track.activeCues = second.track.cues;
  second.track.dispatchEvent(new Event("cuechange"));
  assert.equal(host.node.textContent, "hello");
  assert.equal(host.hidden, false);
  lines.show(false);
  assert.equal(host.hidden, true);
  delete globalThis.document;
  delete globalThis.VTTCue;
});

test("no on... handler can return false by accident, which would cancel the tap or the key", () => {
  for (const name of ["app", "manage", "owner", "glass"]) {
    const code = fs.readFileSync(new URL(`../docs/${name}.mjs`, import.meta.url), "utf8");
    assert.doesNotMatch(code, /\.on(click|key\w+|mousedown|touch\w+|submit) = (async )?(\([^)]*\)|\w+) => [^{\n]*(&&|===)/, name);
  }
});

test("the page asks the door for a token at each request, and a refused one gets a second try", async () => {
  const { makeOwner } = await import("../docs/owner.mjs");
  const real = globalThis.fetch;
  const used = [];
  let n = 0;
  let signIns = 0;
  const door = { phone: false, signedIn: () => true, canYouTube: () => false, signIn: async () => void signIns++, pass: async () => `t${++n}`, signOut() {}, prepare: async () => {} };
  globalThis.fetch = async (url, init) => {
    used.push(init.headers.Authorization);
    return used.length === 2 ? new Response("{}", { status: 401 }) : new Response(JSON.stringify({ files: [{ id: "a", capabilities: { canTrash: true } }] }));
  };
  try {
    const owner = makeOwner({ clientId: "c", server: "https://s", folderId: "f" }, door);
    assert.equal(owner.signedIn(), false);
    await Promise.all([owner.signIn(), owner.signIn()]);
    assert.equal(signIns, 1);
    assert.ok(owner.signedIn() && owner.can("a"));
    await owner.rename("a", "b");
    assert.deepEqual(used, ["Bearer t1", "Bearer t2", "Bearer t3"]);
    await assert.rejects(owner.signIn(true), (error) => owner.wantsKeys(error));
  } finally {
    globalThis.fetch = real;
  }
});

test("a video whose answer was lost is asked for, not sent a second time", async () => {
  const { makeOwner } = await import("../docs/owner.mjs");
  const door = { signedIn: () => true, canYouTube: () => true, signIn: async () => {}, pass: async () => "t", signOut() {} };
  const owner = makeOwner({ clientId: "c", folderId: "f", apiKey: "k" }, door);
  const [fetchWas, requestWas] = [globalThis.fetch, globalThis.XMLHttpRequest];
  const asked = [];
  let begun = 0;
  globalThis.fetch = async () => (begun++, new Response("{}", { headers: { Location: "https://up/new" } }));
  globalThis.XMLHttpRequest = class {
    upload = {};
    open(_, url) { this.url = url; }
    setRequestHeader(_, range) { asked.push(`${this.url} ${range}`); }
    getResponseHeader() { return null; }
    send() {
      this.status = this.url === "https://up/gone" ? 404 : 200;
      this.responseText = '{"id":"v1"}';
      this.onload();
    }
  };
  try {
    const file = new Blob(["12345"]);
    assert.equal((await owner.post(file, { title: "a", privacy: "unlisted", kids: false, session: "https://up/old" })).id, "v1");
    assert.deepEqual([begun, asked], [0, ["https://up/old bytes */5"]]);
    const about = { title: "a", privacy: "unlisted", kids: false, session: "https://up/gone" };
    await owner.post(file, about);
    assert.equal(begun, 1, "a session that is gone: from the start");
    assert.equal(about.session, "https://up/new");
  } finally {
    [globalThis.fetch, globalThis.XMLHttpRequest] = [fetchWas, requestWas];
  }
});
