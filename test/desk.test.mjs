import assert from "node:assert/strict";
import test from "node:test";

globalThis.matchMedia ??= () => ({ matches: false });
const { games, visit, gameName } = await import("../docs/desk.mjs");
const at = (text) => ({ at: Number(new Date(`2026-12-${text}`)) });
const { sameClip } = await import("../docs/clips.mjs");
const clips = [at("24T18:47:00"), at("24T18:04:00"), at("24T15:20:00"), at("23T22:13:00")];

test("clips fall into games, with a long break between them", () => {
  assert.deepEqual(games(clips).map((game) => game.length), [2, 1, 1]);
  assert.deepEqual(games([]), []);
  assert.match(gameName(clips.slice(0, 2), new Date("2026-12-24T20:00:00")), /^Today, 0?(6|18):04.* to 0?(6|18):47/);
});

test("new is what was made since the last visit", () => {
  const minute = 60e3;
  const now = at("24T19:00:00").at;
  const fresh = (state, some = clips) => some.filter((clip) => clip.at > state.before).length;
  const first = visit(null, clips, now);
  assert.equal(fresh(first), 2, "the first time: the last game");
  const reloaded = visit(first, clips, now + 5 * minute);
  assert.equal(fresh(reloaded), 2, "still new after a reload");
  const more = [at("24T21:00:00"), ...clips];
  assert.equal(fresh(visit(reloaded, more, at("24T21:30:00").at), more), 1, "after a while away only the clip made since");
  assert.equal(fresh(visit(reloaded, clips, now + 90 * minute)), 0);
  assert.equal(fresh(visit(first, [], now)), 2, "an empty folder forgets nothing");
});

test("the original on the PC is only used when it is surely the same recording", () => {
  const disk = { name: "Replay 2026-12-23 20-06-37.mp4", size: 474000000 };
  assert.ok(sameClip(disk, { name: disk.name, size: "474000000" }));
  assert.ok(sameClip(disk, { name: "Roof ace 2026-12-23 20-06-37.mp4", size: "474000000" }), "a new title");
  assert.ok(!sameClip(disk, { name: disk.name, size: "474000001" }), "another size");
  assert.ok(!sameClip(disk, { name: "Replay 2026-12-23 20-06-38.mp4", size: "474000000" }), "another second");
  assert.ok(!sameClip(disk, { name: "Roof ace.mp4", size: "474000000" }), "no date to tell by");
  assert.ok(sameClip({ name: "a.mp4", size: 5 }, { name: "a.mp4", size: "5" }));
  assert.ok(!sameClip({ name: "a.mp4", size: 0 }, { name: "a.mp4", size: undefined }));
});
