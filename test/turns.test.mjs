import assert from "node:assert/strict";
import test from "node:test";
import { copyStarts, copying, whenQuiet } from "../docs/turns.mjs";

const soon = () => new Promise((resolve) => setTimeout(resolve, 5));

test("listening waits for a copy, and a copy stops the listening, which starts over", async () => {
  const log = [];
  const listen = (name) => whenQuiet((room) => new Promise((resolve, reject) => {
    log.push(`${name} starts`);
    room.addEventListener("abort", () => { log.push(`${name} stops`); reject(new Error("no room")); });
    setTimeout(() => { log.push(`${name} ends`); resolve(name); }, 30);
  }));
  const first = copyStarts();
  const second = copyStarts();
  const words = listen("a");
  await soon();
  assert.deepEqual(log, []);
  first();
  first(); // twice does no harm
  await soon();
  assert.equal(copying(), true);
  assert.deepEqual(log, []);
  second();
  await soon();
  assert.deepEqual(log, ["a starts"]);
  const third = copyStarts();
  await soon();
  assert.deepEqual(log, ["a starts", "a stops"]);
  third();
  assert.equal(await words, "a");
  assert.equal(log.filter((one) => one === "a starts").length, 2);
});

test("what goes wrong in the work itself is told, not tried again", async () => {
  await assert.rejects(whenQuiet(async () => { throw new Error("broken"); }), /broken/);
});
