// The page where the devices are added, clicked through in a made-up browser window against the real server code.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { start } from "../../docs/keys/keys.mjs";
import { makeDevice } from "./authenticator.mjs";
import { browser } from "./browser.mjs";
import { makeWorld } from "./world.mjs";

const html = fs.readFileSync(new URL("../../docs/keys/index.html", import.meta.url), "utf8").replace(/<script type="module">[\s\S]*?<\/script>/, "");

async function open(world, device, { hash = "", ...how } = {}) {
  const { window } = new JSDOM(html);
  const { door, kept, seen } = browser(world, device, how);
  const root = window.document.querySelector("main");
  const gone = [];
  let tick = null;
  // Settled: nothing is waiting for an answer (its buttons would be off) and the words have stopped changing.
  const settle = async () => {
    for (let calm = 0, was = "", i = 0; calm < 4 && i < 400; i++) {
      await new Promise((resolve) => setTimeout(resolve, 3));
      calm = was === root.innerHTML && ![...root.querySelectorAll("button")].some((one) => one.disabled) ? calm + 1 : 0;
      was = root.innerHTML;
    }
  };
  await start({ door, root, hash, ready: async () => {}, clearHash: () => gone.push(1), every: (run) => (tick = run), stop: () => (tick = null) });
  const text = () => root.textContent.replace(/\s+/g, " ");
  return {
    text, root, door, gone, kept, seen,
    link: () => new URL(root.querySelector("[data-link]").dataset.link).hash,
    seconds: async (count) => {
      for (let i = 0; i < count; i++) await tick?.();
      await settle();
    },
    press: async (label) => {
      const button = [...root.querySelectorAll("button")].find((one) => one.textContent.trim() === label);
      assert.ok(button, `no button "${label}" in: ${text()}`);
      button.click();
      await settle();
    },
  };
}
async function setUp(world) {
  const pc = await open(world, null);
  await pc.press("Connect Google");
  const phone = await open(world, world.phone, { hash: pc.link() });
  await phone.press("Create the passkey");
  return { pc, phone };
}

test("one code: the iPhone makes its passkey and the PC goes on by itself", async () => {
  const world = makeWorld();
  const pc = await open(world, null);
  assert.doesNotMatch(pc.text(), /Windows Hello/);
  await pc.press("Connect Google");
  assert.ok(pc.root.querySelector("svg"));
  await pc.seconds(8);
  assert.match(pc.text(), /Now your iPhone/);
  const phone = await open(world, world.phone, { hash: pc.link() });
  assert.equal(phone.gone.length, 1, "the link leaves the address bar");
  await phone.press("Create the passkey");
  assert.match(phone.text(), /Your PC is in too/);
  await pc.seconds(4);
  assert.match(pc.text(), /This browser is in/);
  assert.equal(pc.seen.created.length + pc.seen.got.length, 0);
  const again = await open(world, null, { kept: pc.kept });
  assert.match(again.text(), /This browser is in/, "no tap needed");
  const phoneAgain = await open(world, world.phone);
  await phoneAgain.press("Use Face ID");
  assert.match(phoneAgain.text(), /This iPhone/);
});

test("the PC's button works too, for when it doesn't notice by itself", async () => {
  const world = makeWorld();
  const pc = await open(world, null);
  await pc.press("Connect Google");
  await pc.press("My iPhone says it's done");
  assert.match(pc.root.querySelector("[role=alert]").textContent, /isn't let in yet/);
  const phone = await open(world, world.phone, { hash: pc.link() });
  await phone.press("Create the passkey");
  await pc.press("My iPhone says it's done");
  assert.match(pc.text(), /This browser is in/);
});

test("another browser asks with a number, the iPhone shows the same one and lets it in beside the first", async () => {
  const world = makeWorld();
  const { pc: firefox } = await setUp(world);
  const chrome = await open(world, null, { name: "Chrome" });
  await chrome.press("Show the code");
  const number = chrome.root.querySelector(".number").textContent;
  const phone = await open(world, world.phone, { hash: chrome.link() });
  assert.equal(phone.root.querySelector(".number").textContent, number);
  assert.match(phone.text(), /Let Chrome in\?/);
  await phone.press("Yes, let it in");
  assert.match(phone.text(), /goes on by itself.*Firefox on your PC.*Chrome on your PC.*This iPhone/);
  await chrome.seconds(4);
  assert.match(chrome.text(), /This browser is in/);
  assert.match((await open(world, null, { kept: firefox.kept })).text(), /This browser is in.*Firefox on your PC.*this one/);
});

test("a third browser: the iPhone asks which one makes room, and No changes nothing", async () => {
  const world = makeWorld();
  const { pc: firefox } = await setUp(world);
  const letIn = async (name) => {
    const page = await open(world, null, { name });
    await page.press("Show the code");
    const phone = await open(world, world.phone, { hash: page.link() });
    await phone.press("Yes, let it in");
    return { page, phone };
  };
  const { page: chrome } = await letIn("Chrome");
  const { page: edge, phone } = await letIn("Edge");
  assert.match(phone.text(), /Two browsers are in already/);
  await phone.press("Keep both");
  assert.match(phone.text(), /Firefox on your PC.*Chrome on your PC/);
  await edge.seconds(4);
  assert.doesNotMatch(edge.text(), /This browser is in/);
  const { page: next, phone: again } = await letIn("Edge");
  await again.press("Take Firefox out");
  assert.match(again.text(), /Chrome on your PC.*Edge on your PC/);
  await next.seconds(4);
  assert.match(next.text(), /This browser is in/);
  assert.match((await open(world, null, { kept: chrome.kept })).text(), /This browser is in/);
  assert.match((await open(world, null, { kept: firefox.kept })).text(), /Let this browser in/);
});

test("two browsers of the same name can be told apart when taking one out", async () => {
  const world = makeWorld();
  const { phone } = await setUp(world);
  const second = await open(world, null);
  await second.press("Show the code");
  const page = await open(world, world.phone, { hash: second.link() });
  await page.press("Yes, let it in");
  const labels = [...page.root.querySelectorAll("button")].map((one) => one.textContent).filter((label) => label.startsWith("Take Firefox"));
  assert.equal(new Set(labels).size, 2, labels.join(" | "));
  assert.ok(phone);
});

test("an iPhone that isn't set up yet does that first and then lets the PC in", async () => {
  const world = makeWorld();
  const { link } = await browser(world, null).door.askPc();
  const phone = await open(world, world.phone, { hash: new URL(link).hash });
  await phone.press("Connect Google");
  await phone.press("Create the passkey");
  await phone.press("Yes, let it in");
  assert.match(phone.text(), /Firefox on your PC.*This iPhone/);
});

test("before the secret is in, the page says what it waits for", async () => {
  const page = await open(makeWorld({ secret: "" }), null);
  assert.match(page.text(), /isn't set up yet/);
  assert.equal(page.root.querySelectorAll("button").length, 0);
});

test("a refusal shows in words and the button can be pressed again", async () => {
  const world = makeWorld();
  await setUp(world);
  let cancel = true;
  const page = await open(world, world.phone, { cancels: () => cancel });
  await page.press("Use Face ID");
  assert.match(page.root.querySelector("[role=alert]").textContent, /closed/);
  cancel = false;
  await page.press("Use Face ID");
  assert.match(page.text(), /Your devices/);
});

test("taking the PC out and cutting off ask first, and go through after an old Face ID", async () => {
  const world = makeWorld();
  const { pc, phone } = await setUp(world);
  world.pass(7);
  await phone.press("Take Firefox out");
  assert.equal((await phone.door.devices()).length, 2, "asking removes nothing");
  await phone.press("Yes, take it out");
  assert.match(phone.text(), /open this page there/);
  assert.match((await open(world, null, { kept: pc.kept })).text(), /Let this browser in/);
  await phone.press("Cut off all access");
  await phone.press("Yes, cut it off");
  assert.match(phone.text(), /cut off/i);
  assert.equal((await world.send({ do: "status" }, { app: world.instance() })).setUp, false);
});

test("iPhone lost: from the PC, Google clears both and the new iPhone gets a code", async () => {
  const world = makeWorld();
  const { pc } = await setUp(world);
  await pc.seconds(4);
  await pc.press("Lost your iPhone?");
  await pc.press("Yes, start over");
  const next = await open(world, makeDevice({ synced: true }), { hash: pc.link() });
  await next.press("Create the passkey");
  await pc.seconds(4);
  assert.match(pc.text(), /This browser is in/);
  const old = await open(world, world.phone);
  await old.press("Use Face ID");
  assert.match(old.root.querySelector("[role=alert]").textContent, /isn't the one/);
});

test("a copied browser is told to be let in again, with the reason", async () => {
  const world = makeWorld();
  const { pc } = await setUp(world);
  await pc.seconds(4);
  const { memory } = await import("./browser.mjs");
  const copied = memory();
  await copied.set(await pc.kept.get());
  for (let i = 0; i < 2; i++) await open(world, null, { kept: pc.kept });
  const page = await open(world, null, { kept: copied });
  assert.match(page.root.querySelector("[role=alert]").textContent, /copy/);
});

test("when Google ended the access, one button connects it again", async () => {
  const world = makeWorld();
  const { pc } = await setUp(world);
  world.google.refreshWorks = false;
  const page = await open(world, null, { kept: pc.kept });
  world.google.refreshWorks = true;
  await page.press("Connect Google again");
  assert.doesNotMatch(page.text(), /Connect Google again/);
  assert.equal(await page.door.pass(), "short-2");
});

test("an old link says so, and an iPhone's link opened on a PC too", async () => {
  const world = makeWorld();
  const pc = await open(world, null);
  await pc.press("Connect Google");
  assert.match((await open(world, null, { hash: pc.link() })).text(), /Open this on your iPhone/);
  world.pass(11);
  assert.match((await open(world, world.phone, { hash: pc.link() })).text(), /run out/);
});
