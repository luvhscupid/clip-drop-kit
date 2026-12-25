// The page's side against the real server code. The iPhone is a test device, the PC uses real browser cryptography.
import assert from "node:assert/strict";
import test from "node:test";
import { browserName, makeDoor } from "../../docs/passkey.mjs";
import { makeDevice } from "./authenticator.mjs";
import { browser, memory } from "./browser.mjs";
import { makeWorld, PAGE } from "./world.mjs";

const hashOf = ({ link }) => new URL(link).hash;
async function both(world) {
  const pc = browser(world, null);
  const phone = browser(world, world.phone);
  const hash = hashOf(await pc.door.connectGoogle());
  await phone.door.join(hash);
  await phone.door.makePasskey();
  return { pc, phone };
}

test("Google on the PC, the link on the iPhone, and both are in; later both come back", async () => {
  const world = makeWorld();
  const { pc, phone } = await both(world);
  assert.equal(await phone.door.pass(), "short-2");
  assert.equal(await pc.door.pcLetIn(), true);
  await pc.door.signIn();
  assert.equal(await pc.door.pass(), "short-2");
  world.pass(60 * 24 * 30);
  const pcAgain = browser(world, null, { kept: pc.kept });
  await pcAgain.door.signIn();
  assert.equal(await pcAgain.door.pass(), "short-2");
  assert.equal(pcAgain.seen.got.length + pcAgain.seen.created.length, 0, "the PC never shows a prompt");
  const phoneAgain = browser(world, world.phone);
  await phoneAgain.door.signIn();
  assert.equal(phoneAgain.door.canYouTube(), true);
});

test("the PC's key can't be read out of the browser", async () => {
  const world = makeWorld();
  const { pc } = await both(world);
  const { key } = await pc.kept.get();
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("jwk", key));
});

test("a PC that isn't let in asks, the iPhone sees the same code and approves with Face ID", async () => {
  const world = makeWorld();
  const { phone } = await both(world);
  const other = browser(world, null, { name: "Chrome" });
  await assert.rejects(other.door.signIn(), { plain: true, code: "unknown_pc" });
  const asked = await other.door.askPc();
  await assert.rejects(other.door.signIn(), { code: "unknown_pc" });
  assert.equal(await other.door.pcLetIn(), false);
  const hash = hashOf(asked);
  assert.equal(phone.door.linkIn(hash), "approve");
  assert.deepEqual(await phone.door.lookPc(hash), { code: asked.code, name: "Chrome" });
  world.pass(7);
  await assert.rejects(phone.door.approvePc(hash), { code: "passkey_again" });
  await phone.door.signIn();
  await phone.door.approvePc(hash);
  await other.door.signIn();
  assert.equal(await other.door.pass(), "short-2");
  assert.deepEqual((await phone.door.devices()).map(({ name }) => name), ["Firefox", "Chrome", null]);
});

test("a browser is called by its own name", () => {
  const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
  const chrome = `${windows} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36`;
  const names = [[`${windows.slice(0, -1)}; rv:151.0) Gecko/20100101 Firefox/151.0`, "Firefox"], [chrome, "Chrome"], [`${chrome} Edg/159.0.0.0`, "Edge"], [`${chrome} OPR/125.0.0.0`, "Opera"], ["something else", undefined]];
  for (const [userAgent, name] of names) assert.equal(browserName({ userAgent }), name);
  assert.equal(browserName({ userAgent: chrome, brave: {} }), "Brave");
});

test("many tabs of the PC at once and one after another all get in", async () => {
  const world = makeWorld();
  const { pc } = await both(world);
  for (let i = 0; i < 5; i++) await browser(world, null, { kept: pc.kept }).door.signIn();
  const tabs = [1, 2, 3, 4].map(() => browser(world, null, { kept: pc.kept }).door);
  await Promise.all(tabs.map((door) => door.signIn()));
  await browser(world, null, { kept: pc.kept }).door.signIn();
});

test("a copied browser is refused once the PC has moved on", async () => {
  const world = makeWorld();
  const { pc } = await both(world);
  await pc.door.signIn();
  const copied = memory();
  await copied.set(await pc.kept.get());
  await pc.door.signIn();
  await pc.door.signIn();
  await assert.rejects(browser(world, null, { kept: copied }).door.signIn(), { plain: true, code: "pc_moved_on" });
});

test("a Google pass is renewed quietly; after an hour the PC comes back by itself and the iPhone asks again", async () => {
  const world = makeWorld();
  const { pc, phone } = await both(world);
  await pc.door.signIn();
  world.pass(58.5);
  const renewals = () => pc.calls.filter((what) => what === "token").length;
  assert.equal((await Promise.all([pc.door.pass(), pc.door.pass()])).join(), "short-2,short-2");
  assert.equal(renewals(), 1);
  world.pass(61);
  assert.equal(pc.door.signedIn(), false);
  assert.equal(await pc.door.pass(), "short-2");
  await assert.rejects(phone.door.pass(), { plain: true, code: "signed_out" });
});

test("options fetched ahead are used by the tap, but not when they have gone old or been used", async () => {
  const world = makeWorld();
  await both(world);
  const { door, calls } = browser(world, world.phone);
  const asked = () => calls.filter((what) => what === "sign-in-options").length;
  await door.prepare();
  await door.signIn();
  assert.equal(asked(), 1);
  await door.signIn();
  assert.equal(asked(), 2);
  await door.prepare();
  world.pass(4.5);
  await door.signIn();
  assert.equal(asked(), 4);
});

test("a closed Face ID says so and leaves the next try open", async () => {
  const world = makeWorld();
  await both(world);
  let cancel = true;
  const { door } = browser(world, world.phone, { cancels: () => cancel });
  await assert.rejects(door.signIn(), { plain: true, code: "cancelled" });
  cancel = false;
  await door.signIn();
  assert.equal(door.signedIn(), true);
});

test("the iPhone removes the PC, cuts everything off, and Google lets the owner start over", async () => {
  const world = makeWorld();
  const { pc, phone } = await both(world);
  await pc.door.signIn();
  assert.deepEqual((await phone.door.devices()).map(({ slot }) => slot), ["pc", "phone"]);
  await assert.rejects(pc.door.removePc("x"), { code: "phone_only" });
  const [{ id }] = await phone.door.devices();
  await phone.door.removePc(id);
  await assert.rejects(pc.door.signIn(), { code: "unknown_pc" });
  assert.deepEqual(await phone.door.cutOff(), { googleToo: true });
  assert.equal(phone.door.signedIn(), false);
  await assert.rejects(phone.door.signIn(), { code: "unknown_passkey" });
  await both(world);
  const lost = browser(world, makeDevice({ synced: true }));
  await assert.rejects(lost.door.connectGoogle(), { code: "full" });
  await lost.door.connectGoogle({ startOver: true });
  await lost.door.makePasskey();
  assert.equal(lost.door.signedIn(), true);
});

test("Google ended the access: the page is told, and connecting again keeps the devices", async () => {
  const world = makeWorld();
  const { pc } = await both(world);
  world.google.refreshWorks = false;
  await pc.door.signIn();
  assert.equal(pc.door.needsGoogle(), true);
  await assert.rejects(pc.door.pass(), { code: "google_gone" });
  world.google.refreshWorks = true;
  await pc.door.reconnectGoogle();
  assert.equal(await pc.door.pass(), "short-2");
});

test("no connection, or a browser that stores nothing, gives a message for the screen", async () => {
  const offline = makeDoor({ server: "https://server.test/api", clientId: "C", phone: true, credentials: {}, fetch: async () => { throw new TypeError("offline"); } });
  await assert.rejects(offline.signIn(), { plain: true, code: "offline" });
  const world = makeWorld();
  const kept = { get: async () => { throw new Error("private window"); }, set: async () => { throw new Error("private window"); } };
  await assert.rejects(browser(world, null, { kept }).door.askPc(), { plain: true, code: "no_store" });
});

test("every refusal of the server has words", async () => {
  const fs = await import("node:fs");
  const { words } = await import("../../docs/passkey.mjs");
  const codes = new Set(["app", "google", "state"].flatMap((file) => [...fs.readFileSync(new URL(`../lib/${file}.mjs`, import.meta.url), "utf8").matchAll(/(?:no|refuse|Refusal)\((\d{3}), "(\w+)"\)/g)].map(([, , code]) => code)));
  assert.ok(codes.size > 20);
  for (const code of codes) assert.ok(words[code], code);
  assert.ok(PAGE);
});
