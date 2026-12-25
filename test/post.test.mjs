import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { settings } from "../uploader/copy.mjs";

const CLI = fileURLToPath(new URL("../uploader/post.mjs", import.meta.url));
const PRELOAD = new URL("./post-preload.mjs", import.meta.url).href;
const SITE = "https://me.github.io/clip-drop";
const NAME = "Replay 2026-12-24 20-06-37.mp4";
let ffmpeg = true;
try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  ffmpeg = false;
}

function home() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "clip-post-"));
  const dir = path.join(root, "clip-drop");
  fs.mkdirSync(dir);
  for (const [name, value] of Object.entries({ client: { installed: { client_id: "c", client_secret: "fake" } }, token: { refresh_token: "rt" }, config: { folderId: "folder1", siteUrl: SITE } })) fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(value));
  const clip = path.join(root, NAME);
  fs.writeFileSync(clip, "clip-bytes");
  return { root, dir, clip };
}
async function run(place, args = [place.clip], { answers = {}, env = {} } = {}) {
  const calls = path.join(place.root, "calls.jsonl");
  fs.writeFileSync(calls, "");
  const child = spawn(process.execPath, ["--import", PRELOAD, CLI, ...args], { env: { ...process.env, APPDATA: place.root, LOCALAPPDATA: place.root, FAKE_LOG: calls, FAKE_ANSWERS: JSON.stringify(answers), FAKE_NO_FFMPEG: "1", ...env } });
  let out = "";
  child.stdout.on("data", (part) => (out += part));
  const code = await new Promise((resolve) => child.on("close", resolve));
  const all = fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const file = (name) => (fs.existsSync(path.join(place.root, name)) ? fs.readFileSync(path.join(place.root, name)) : null);
  return {
    code, out, all, file,
    steps: all.map((one) => one.step ?? one.did).filter((one) => one !== "token"),
    body: (step) => JSON.parse(all.find((one) => one.step === step).body),
    queue: fs.existsSync(path.join(place.dir, "queue")) ? fs.readdirSync(path.join(place.dir, "queue")).length : 0,
    log: file("clip-drop/log.txt")?.toString() ?? "",
  };
}
const GOOD = ["tube-start", "tube-put", "place", "public", `link ${SITE}/?v=page1`, "ready sound x2", "drive-start", "drive-put"];

test("YouTube first, then the link, then the original to Drive", async () => {
  const place = home();
  const done = await run(place, [place.clip, "--privacy", "unlisted", "--title", "Battlefield <6>"]);
  assert.equal(done.code, 0);
  assert.deepEqual(done.steps, GOOD);
  const { snippet, status } = done.body("tube-start");
  assert.match(snippet.title, /^Battlefield 6, 24 December 2026, 8:06\sPM$/);
  assert.deepEqual(status, { privacyStatus: "unlisted", selfDeclaredMadeForKids: false });
  assert.deepEqual(done.body("place"), { name: NAME, parents: ["folder1"], mimeType: "video/mp4", properties: { youtube: "abcdefghijk" } });
  assert.equal(done.file("drive-put").toString(), "clip-bytes");
  assert.equal(fs.readFileSync(place.clip, "utf8"), "clip-bytes");
  assert.equal(done.queue, 0);
  assert.ok(!fs.existsSync(path.join(place.dir, "posting.lock")));
});

test("a private video isn't put in the page's player, and strange answers to who may watch mean unlisted", async () => {
  const hidden = home();
  const secret = await run(hidden, [hidden.clip, "--privacy", "private", "--kids"]);
  assert.deepEqual(secret.body("place").properties, {});
  assert.deepEqual(secret.body("tube-start").status, { privacyStatus: "private", selfDeclaredMadeForKids: true });
  const odd = home();
  assert.equal((await run(odd, [odd.clip, "--privacy", "everyone"])).body("tube-start").status.privacyStatus, "unlisted");
});

test("without YouTube the original still reaches Drive, it is heard, and YouTube is tried again on another start", async () => {
  for (const how of [{ answers: { "tube-start": ["403:uploadLimitExceeded"] } }, { env: { FAKE_SCOPE: "https://www.googleapis.com/auth/drive.file" } }]) {
    const place = home();
    const first = await run(place, undefined, how);
    assert.equal(first.code, 1);
    assert.deepEqual(first.steps.filter((one) => one !== "tube-start"), ["failure sound x1", "place", "public", "drive-start", "drive-put", `link ${SITE}/?v=page1`, "ready sound x2"]);
    assert.equal(first.queue, 1);
    assert.match(first.log, /FAILED youtube .*Your clip is still on this PC/);
    const second = await run(place, ["--resume"]);
    assert.deepEqual(second.steps, ["tube-start", "tube-put", "tie"]);
    assert.deepEqual(second.body("tie"), { properties: { youtube: "abcdefghijk" } });
    assert.equal(second.queue, 0);
  }
});

test("a broken connection is waited out, without a sound and without a second video", async () => {
  const place = home();
  const done = await run(place, undefined, { answers: { "tube-start": ["network", "503", "network"], "tube-put": ["network"] } });
  assert.equal(done.steps.filter((one) => one === "failure sound x1").length, 0);
  assert.equal(done.steps.filter((one) => one === "tube-start").length, 4); // three that failed, one that began
  assert.equal(done.file("tube-put").toString(), "clip-bytes");
  assert.equal(done.queue, 0);
});

test("no connection at all: the clip stays in the queue, and one sound says so for each half", async () => {
  const place = home();
  const dead = await run(place, undefined, { answers: { token: Array(60).fill("network") } });
  assert.equal(dead.code, 1);
  assert.equal(dead.queue, 1);
  assert.deepEqual(dead.steps, ["failure sound x1"]);
  assert.deepEqual((await run(place, ["--resume"])).steps, GOOD);
});

test("a stop in the middle goes on from there: no second video, no second clip", async () => {
  const early = home();
  await run(early, undefined, { answers: { place: ["die"] } }); // the video is up, the page doesn't know yet
  fs.utimesSync(path.join(early.dir, "posting.lock"), new Date(0), new Date(0)); // half a minute later
  assert.deepEqual((await run(early, ["--resume"])).steps, GOOD.slice(2));
  const late = home();
  await run(late, undefined, { answers: { "drive-put": ["die"] } });
  assert.deepEqual((await run(late, ["--resume"])).steps, [], "a fresh lock is respected");
  fs.utimesSync(path.join(late.dir, "posting.lock"), new Date(0), new Date(0));
  const rest = await run(late, ["--resume"]);
  assert.ok(rest.steps.every((one) => one === "drive-put"), rest.steps.join());
  assert.equal(rest.queue, 0);
});

test("a new clip goes to YouTube before the last one's long way to Drive goes on", async () => {
  const place = home();
  fs.writeFileSync(place.clip, Buffer.alloc(20 * 1024 * 1024, 7));
  const other = path.join(place.root, "Replay 2026-12-24 20-09-00.mp4");
  fs.writeFileSync(other, "second");
  const done = await run(place, undefined, { answers: { "drive-put": [`clip:${other}`] } });
  const order = done.steps.filter((one) => /start|link/.test(one));
  assert.deepEqual(order, ["tube-start", `link ${SITE}/?v=page1`, "drive-start", "tube-start", `link ${SITE}/?v=page1`, "drive-start"]);
  assert.equal(done.file("drive-put").length, 20 * 1024 * 1024 + 6);
  assert.equal(done.queue, 0);
});

test("two starts at once share one worker", async () => {
  const place = home();
  const other = path.join(place.root, "Replay 2026-12-24 20-09-00.mp4");
  fs.writeFileSync(other, "second");
  await Promise.all([run(place), run(place, [other])]);
  await run(place, ["--resume"]);
  const log = fs.readFileSync(path.join(place.dir, "log.txt"), "utf8");
  assert.equal(log.match(/^.* YOUTUBE /gm).length, 2);
  assert.equal(log.match(/^.* DRIVE /gm).length, 2);
});

test("a clip that is gone from the PC or deleted from the page ends quietly", async () => {
  const gone = home();
  const lost = await run(gone, [path.join(gone.root, "nothing.mp4")]);
  assert.equal(lost.queue, 0);
  assert.match(lost.log, /isn't on this PC any more/);
  const deleted = home();
  const done = await run(deleted, undefined, { answers: { "drive-start": ["404"] } });
  assert.equal(done.queue, 0);
  assert.match(done.log, /GONE/);
});

test("the copy: 4K, 60 pictures a second, sound untouched, the clip only read", { skip: !ffmpeg && "needs ffmpeg" }, async () => {
  const place = home();
  fs.rmSync(place.clip);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=60:d=0.5", "-f", "lavfi", "-i", "sine=440:r=48000:d=0.5", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", place.clip]);
  const before = crypto.createHash("md5").update(fs.readFileSync(place.clip)).digest("hex");
  const done = await run(place, undefined, { env: { FAKE_NO_FFMPEG: "" } });
  assert.equal(done.code, 0);
  assert.match(done.log, /COPY .*: 3840x2160, \d+ MB, libx264/);
  const sent = path.join(place.root, "tube-put");
  const facts = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", sent])).streams;
  assert.deepEqual([facts[0].width, facts[0].height, facts[0].avg_frame_rate, facts[0].profile, facts[0].color_space, facts[0].nb_frames], [3840, 2160, "60/1", "High", "bt709", "30"]);
  const sound = (file) => execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a", "-c", "copy", "-f", "md5", "-"]).toString();
  assert.equal(sound(sent), sound(place.clip));
  assert.equal(crypto.createHash("md5").update(fs.readFileSync(place.clip)).digest("hex"), before);
  assert.equal(done.file("drive-put").length, fs.statSync(place.clip).size);
  assert.deepEqual(fs.readdirSync(path.join(place.dir, "copies")), [], "our copy is cleared away");
});

test("no encoder is asked for more than 65 Mbps", () => {
  for (const encoder of ["h264_amf", "h264_nvenc", "h264_qsv", "libx264"]) {
    const args = settings({ w: 2560, h: 1440, fps: 60, seconds: 30, bytes: 474e6, sound: "aac" }, encoder);
    for (const value of args.filter((one) => /^\d+k$/.test(one))) assert.ok(parseInt(value) <= 65000, `${encoder} ${value}`);
    assert.ok(args.includes("scale=3840:2160:flags=lanczos+accurate_rnd+full_chroma_int:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1"));
  }
});

test("--check sends nothing", async () => {
  const place = home();
  const done = await run(place, ["--check"]);
  assert.deepEqual(done.steps, []);
  assert.match(done.out, /not installed/);
  assert.match(done.out, /Drive and YouTube/);
});
