import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import { APPS, asItIs, copyName, cutAt, plan, ticks } from "../docs/fitplan.mjs";

const clip = { w: 2560, h: 1440, fps: 60, seconds: 29, bytes: 474e6, hdr: false };

test("the page's one script can be read by a browser", () => {
  const page = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  const script = /<script type="module">\n([\s\S]*?)<\/script>/.exec(page)[1];
  const { stderr } = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: script, encoding: "utf8" });
  assert.equal(stderr, "");
});

test("a tall copy keeps the middle, or the part that was chosen, in whole pairs of pixels", () => {
  const middle = plan(clip, "tiktok");
  assert.deepEqual([middle.w, middle.h, middle.bitrate], [1080, 1920, 40e6]);
  assert.deepEqual(middle.part, [874 / 2560, 0, 810 / 2560, 1]);
  assert.deepEqual(plan(clip, "tiktok", { x: 0 }).part[0], 0);
  assert.equal(plan(clip, "tiktok", { x: 1 }).part[0], 1750 / 2560);
});

test("the whole picture sits in the middle of a tall one, over a blurred copy of itself", () => {
  const { part, place, blur } = plan(clip, "instagram", { look: "blur" });
  assert.deepEqual([part, place, blur], [[0, 0, 1, 1], [0, 656, 1080, 608], true]);
  const phone = plan({ ...clip, w: 1080, h: 1920 }, "tiktok");
  assert.deepEqual([phone.place, phone.blur], [[0, 0, 1080, 1920], false]);
});

test("no encoder is asked for more than it can count", () => {
  for (const app of Object.keys(APPS)) assert.ok(plan(clip, app).bitrate < 65535e3, app);
});

test("YouTube gets 4K, and never more than an encoder takes", () => {
  assert.deepEqual([plan(clip, "youtube").w, plan(clip, "youtube").h], [3840, 2160]);
  const wide = plan({ ...clip, w: 5120, h: 1440 }, "youtube");
  assert.deepEqual([wide.w, wide.h], [3840, 1080]);
});

test("each app's limits hold", () => {
  assert.throws(() => plan({ ...clip, hdr: true }, "tiktok"), /HDR/);
  assert.throws(() => plan({ ...clip, seconds: 2 }, "instagram"), /at least 3 seconds/);
  assert.throws(() => plan({ ...clip, seconds: 601 }, "tiktok"), /at most 10 minutes/);
  const long = plan({ ...clip, seconds: 800, bytes: 12e9 }, "instagram");
  assert.ok(long.bytes < APPS.instagram.maxBytes);
  assert.equal(plan({ ...clip, fps: 120 }, "tiktok").fps, 60);
  assert.equal(plan({ ...clip, fps: 15 }, "instagram").fps, 30);
});

test("a steady frame rate drops or repeats frames without gaps", () => {
  const all = (fps, frames) => Array.from({ length: frames }, (_, i) => ticks(i / fps, (i + 1) / fps, 60)).flat().map((at) => Math.round(at * 60));
  const steady = (count) => Array.from({ length: count }, (_, i) => i);
  assert.deepEqual(all(120, 240), steady(120));
  assert.deepEqual(all(144, 288), steady(120));
  assert.deepEqual(all(15, 30), steady(120));
});

test("a copy is named after its clip and its app", () => {
  assert.equal(copyName("Replay 2026-12-23 20-53-10.mp4", "tiktok"), "Replay 2026-12-23 20-53-10 TikTok.mp4");
});

test("a clip is cut into pieces where it can be read from, and no picture is left out", () => {
  const film = (seconds, every) => Array.from({ length: seconds * 60 }, (_, i) => ({ at: i / 60, key: i % every === 0 }));
  assert.deepEqual(cutAt(film(7, 120), 2), [0, 2, 4, 6]);
  assert.deepEqual(cutAt(film(6.5, 120), 2), [0, 2, 4]); // no crumbs
  assert.deepEqual(cutAt(film(10, 600), 2), [0, 2, 4, 6, 8]); // one picture to read from in all of it
  assert.deepEqual(cutAt(film(1, 60), 2), [0]);
  assert.deepEqual(cutAt([], 2), []);
});

test("a clip that already is what the app wants goes over as it is", () => {
  const tall = { ...clip, w: 1080, h: 1920, bytes: 60e6, full: "avc1.640033", turned: false, early: false };
  for (const app of ["tiktok", "instagram"]) assert.equal(asItIs(tall, app), true, app);
  assert.equal(asItIs({ ...tall, full: "hvc1.1.6.L153.B0" }, "tiktok"), true);
  assert.equal(asItIs({ ...tall, bytes: 120e6 }, "instagram"), false, "over Instagram's 25 Mbps");
  for (const wrong of [{ hdr: true }, { turned: true }, { early: true }, { fps: 120 }, { fps: 15 }, { w: 720, h: 1280 }, { w: 2560, h: 1440 }, { full: "avc1.f40033" }, { full: "av01.0.09M.08" }]) assert.equal(asItIs({ ...tall, ...wrong }, "tiktok"), false, JSON.stringify(wrong));
  assert.equal(asItIs({ ...tall, w: 2160, h: 3840 }, "instagram"), false, "wider than Instagram takes");
  // YouTube shows a smaller clip better once it is made 4K, so only 4K goes over untouched.
  assert.equal(asItIs({ ...clip, full: "hvc1.1.6.L153.B0" }, "youtube"), false);
  assert.equal(asItIs({ ...clip, w: 3840, h: 2160, full: "hvc1.1.6.L153.B0" }, "youtube"), true);
});
