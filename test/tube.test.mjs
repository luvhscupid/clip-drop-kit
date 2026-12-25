import assert from "node:assert/strict";
import { test } from "node:test";
import { isLink, linkName, linkOf, postId, withLink } from "../docs/clips.mjs";
import { tubeDeck, videoIn } from "../docs/tube.mjs";

test("a YouTube video is found in every address people paste, and nowhere else", () => {
  for (const text of ["abcdefgh-_1", "https://youtu.be/abcdefgh-_1?si=x", "youtube.com/watch?v=abcdefgh-_1&t=3", "https://www.youtube.com/watch?app=desktop&v=abcdefgh-_1", "https://m.youtube.com/shorts/abcdefgh-_1", " https://www.youtube-nocookie.com/embed/abcdefgh-_1 "]) assert.equal(videoIn(text), "abcdefgh-_1", text);
  for (const text of ["", "https://example.com/watch?v=abcdefgh-_1", "https://youtube.com.example.com/watch?v=abcdefgh-_1", "too short", "abcdefgh-_12", "javascript:abcdefgh-_1"]) assert.equal(videoIn(text), "", text);
});

test("the YouTube version comes from the clip itself or from the small file beside it", () => {
  const links = [{ id: "note", name: linkName("clipB", "abcdefgh-_1") }];
  assert.ok(isLink(links[0]));
  assert.ok(!isLink({ name: "notes.txt" }));
  assert.equal(postId(withLink({ id: "clipB" }, links)), "abcdefgh-_1");
  assert.equal(postId(withLink({ id: "clipA", properties: { youtube: "12345678901" } }, links)), "12345678901");
  assert.equal(postId({ properties: { youtube: '"><script>' } }), "");
  assert.equal(linkOf(links, "clipA"), undefined);
});

test("YouTube's player answers like a video, and late answers for a closed clip are dropped", async () => {
  const place = { appendChild: (one) => one, replaceChildren() {}, classList: { add() {}, remove() {} } };
  globalThis.document = { createElement: () => ({}) };
  globalThis.location = { origin: "https://x.test" };
  const made = [];
  globalThis.YT = { Player: class {
    constructor(spot, options) { Object.assign(this, { options, sent: [], now: 4 }); made.push(this); }
    getCurrentTime() { return this.now; }
    getDuration() { return 30; }
    isMuted() { return true; }
    getPlayerState() { return 1; }
    mute() { this.sent.push("mute"); }
    setPlaybackRate(rate) { this.sent.push(rate); }
    seekTo(to) { this.sent.push(to); }
    playVideo() {} pauseVideo() {} destroy() {}
  } };
  const deck = tubeDeck(place);
  const heard = [];
  for (const type of ["play", "pause", "ended"]) deck.addEventListener(type, () => heard.push(type));
  deck.muted = true;
  deck.playbackRate = 0.5;
  const labels = [];
  const open = () => deck.open("abcdefgh-_1", { at: 4.6, fail: assert.fail, blocked() {}, sharp: (label) => labels.push(label) });
  open();
  await new Promise((resolve) => setTimeout(resolve));
  const [{ options: { playerVars, events } }] = made;
  assert.deepEqual([playerVars.controls, playerVars.start], [0, 4]);
  assert.equal(deck.readyState, 0);
  events.onReady();
  assert.deepEqual(made[0].sent, ["mute", 0.5]);
  events.onStateChange({ data: 1 });
  events.onStateChange({ data: 3 }); // loading isn't a pause
  assert.equal(deck.paused, false);
  events.onPlaybackQualityChange({ data: "hd2160" });
  deck.currentTime = 12;
  assert.equal(deck.currentTime, 12); // before the player got there
  events.onStateChange({ data: 0 });
  assert.equal(deck.ended, true);
  deck.stop();
  events.onStateChange({ data: 1 });
  assert.deepEqual([heard, labels, deck.paused], [["play", "pause", "ended"], ["4K"], true]);
  delete globalThis.document;
  delete globalThis.location;
});

test("a new upload is called rough only while its 4K version can still be on its way", async () => {
  const { maybeRough, withLink } = await import("../docs/clips.mjs");
  const { hasSharp } = await import("../docs/tube.mjs");
  const now = 1e12;
  const clip = (tubed) => ({ id: "a", properties: { youtube: "abcdefghijk", tubed } });
  assert.ok(maybeRough(clip(String(now - 5 * 60e3)), now));
  assert.ok(!maybeRough(clip(String(now - 61 * 60e3)), now), "never for long");
  assert.ok(!maybeRough(clip(undefined), now), "older clips say nothing");
  assert.ok(!maybeRough({ properties: { tubed: String(now) } }, now), "not on YouTube");
  assert.ok(!maybeRough({}, now));
  assert.ok(maybeRough(withLink({ id: "a" }, [{ name: "a.youtube.abcdefghijk.txt", properties: { tubed: String(now) } }]), now));
  assert.deepEqual([["hd1080", "auto"], ["hd2160", "hd1080"], [], undefined].map(hasSharp), [false, true, null, null]);
});
