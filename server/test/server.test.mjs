import assert from "node:assert/strict";
import test from "node:test";
import { BlobPreconditionFailedError } from "@vercel/blob";
import { makeStorage } from "../lib/storage.mjs";
import { makeDevice, makePc } from "./authenticator.mjs";
import { makeWorld, PAGE, REFRESH, SECRET } from "./world.mjs";

const refused = (answer, status, error) => assert.deepEqual([answer.status, answer.error], [status, error]);
const askPc = (world, pc = world.pc, name) => world.send({ do: "pc-ask", publicKey: pc.publicKey, name });
const letIn = async (world, session, pc, name) => world.send({ do: "pc-approve", session, request: (await askPc(world, pc, name)).request });
const pcsOf = async (world, session) => (await world.send({ do: "devices", session })).devices.filter(({ slot }) => slot === "pc");

/* ---- who may call ---- */
test("only the page's own address may call", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  for (const origin of ["https://evil.example", "https://me.github.io.evil.example", "http://me.github.io", "null", null]) {
    refused(await world.send({ do: "sign-in-options" }, { origin }), 403, "wrong_site");
    refused(await world.send({ do: "pc-challenge" }, { origin }), 403, "wrong_site");
  }
  const answer = await world.send({ do: "sign-in-options" });
  assert.equal(answer.headers.get("access-control-allow-origin"), PAGE);
  assert.equal(answer.headers.get("cache-control"), "no-store");
});

test("a preflight is answered for the page and nobody else", async () => {
  const world = makeWorld();
  const ask = (origin) => world.app(new Request("https://server.test/api", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST" } }));
  const page = await ask(PAGE);
  assert.equal(page.status, 204);
  assert.match(page.headers.get("access-control-allow-headers"), /content-type/i);
  assert.equal((await ask("https://evil.example")).headers.get("access-control-allow-origin"), null);
});

test("nonsense gets a refusal, never a crash", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  const bad = ["", "{", "null", "[]", '"x"', { do: "nope" }, { do: "__proto__" }, { do: "sign-in" }, { do: "sign-in", response: { id: 5 } }, { do: "enrol", ticket: {}, response: null }, { do: "token", session: "a.b.c" }, { do: "google" }, { do: "google", code: "good", pc: "x" },
    { do: "pc-ask" }, { do: "pc-ask", publicKey: "AAAA" }, { do: "pc-look", request: 4 }, { do: "pc-sign-in" }, { do: "pc-sign-in", publicKey: world.pc.publicKey, challenge: 1, step: {}, signature: [] }, { do: "pc-in", publicKey: null }];
  for (const body of bad) {
    const { status, error } = await world.send(body);
    assert.ok(status >= 400 && status < 500 && error, `${JSON.stringify(body)} gave ${status} ${error}`);
  }
  assert.ok((await world.send("x".repeat(70_000))).status === 413);
});

test("before the Google secret is in, everything says so", async () => {
  const world = makeWorld({ secret: "" });
  for (const body of [{ do: "sign-in-options" }, { do: "pc-challenge" }, { do: "google", code: "good" }]) refused(await world.send(body), 503, "not_ready");
  const { ready, setUp } = await world.send({ do: "status" });
  assert.deepEqual({ ready, setUp }, { ready: false, setUp: false });
});

test("too many tries from one place are held off, others are not", async () => {
  const world = makeWorld({ perMinute: 5 });
  for (let i = 0; i < 5; i++) assert.equal((await world.send({ do: "sign-in-options" })).status, 200);
  refused(await world.send({ do: "sign-in-options" }), 429, "slow_down");
  assert.equal((await world.send({ do: "sign-in-options" }, { ip: "2.2.2.2" })).status, 200);
  world.pass(1.1);
  assert.equal((await world.send({ do: "sign-in-options" })).status, 200);
});

/* ---- setting up ---- */
test("Google on the PC, one link to the iPhone, one Face ID: both are in", async () => {
  const world = makeWorld();
  assert.equal((await world.send({ do: "status" })).setUp, false);
  const asked = await world.send({ do: "google", code: "good", pc: world.pc.publicKey });
  assert.match(asked.qr, /^<svg/);
  assert.equal(asked.link, `${PAGE}/clip-drop/keys/#pair=${asked.ticket}`);
  refused(await world.pcSignIn(), 403, "unknown_pc"); // not before the iPhone has done its part
  const { options } = await world.send({ do: "enrol-options", ticket: asked.ticket });
  const made = await world.send({ do: "enrol", ticket: asked.ticket, response: world.phone.create(options) });
  assert.deepEqual([made.status, made.device, made.pcToo, made.google.token], [200, "phone", true, "short-2"]);
  assert.equal((await world.send({ do: "status" })).setUp, true);
  const pc = await world.pcSignIn();
  assert.deepEqual([pc.status, pc.device, pc.google.token, pc.google.expiresIn, pc.google.youtube], [200, "pc", "short-2", 3599, true]);
  world.pass(60 * 24 * 40);
  assert.equal((await world.pcSignIn()).device, "pc");
  assert.equal((await world.signIn()).device, "phone");
});

test("the iPhone can also start alone, and lets the PC in later", async () => {
  const world = makeWorld();
  const made = await world.enrolPhone();
  assert.equal(made.pcToo, false);
  refused(await world.pcSignIn(), 403, "unknown_pc");
  const asked = await askPc(world);
  assert.equal(asked.link, `${PAGE}/clip-drop/keys/#approve=${asked.request}`);
  assert.equal((await world.send({ do: "pc-look", request: asked.request })).code, asked.code);
  assert.equal((await world.send({ do: "pc-approve", session: made.session, request: asked.request })).status, 200);
  assert.equal((await world.pcSignIn()).status, 200);
});

test("the passkey must be on this device, checked by face, finger or PIN, and usable without a name", async () => {
  const world = makeWorld();
  const { ticket } = await world.send({ do: "google", code: "good" });
  const { options } = await world.send({ do: "enrol-options", ticket });
  const { authenticatorAttachment, residentKey, userVerification } = options.authenticatorSelection;
  assert.deepEqual([options.rp.id, authenticatorAttachment, residentKey, userVerification], ["me.github.io", "platform", "required", "required"]);
});

test("somebody else's Google account gets nothing and leaves nothing", async () => {
  for (const canAdd of [false, true]) {
    const world = makeWorld();
    Object.assign(world.google, { owns: false, canAdd });
    refused(await world.send({ do: "google", code: "good", pc: world.pc.publicKey }), 403, "not_owner");
    assert.equal(world.blob, null);
    assert.ok(world.google.asked.some(({ url }) => url.endsWith("/revoke")), "the access is handed back");
  }
});

test("a made-up Google code is refused", async () => {
  const world = makeWorld();
  refused(await world.send({ do: "google", code: "bad" }), 403, "google_refused");
  assert.equal(world.reads + world.writes, 0);
});

test("the pop-up's return address is tried both ways Google documents", async () => {
  for (const wantsUri of ["postmessage", PAGE]) {
    const world = makeWorld();
    world.google.wantsUri = wantsUri;
    assert.equal((await world.enrolPhone()).status, 200, wantsUri);
  }
});

test("without the Drive box ticked there is no set-up; without the YouTube one there is", async () => {
  const world = makeWorld();
  world.google.scopes = "https://www.googleapis.com/auth/youtube.upload";
  refused(await world.send({ do: "google", code: "good" }), 403, "drive_box");
  world.google.scopes = "https://www.googleapis.com/auth/drive.file";
  assert.equal((await world.enrolPhone()).google.youtube, false);
});

test("when Google gives no lasting access the old one is taken back, so the next try gets it", async () => {
  const world = makeWorld();
  world.google.sendsRefresh = false;
  refused(await world.send({ do: "google", code: "good" }), 409, "again");
  assert.ok(world.google.asked.some(({ url }) => url.endsWith("/revoke")));
  world.google.sendsRefresh = true;
  assert.equal((await world.enrolPhone()).status, 200);
});

test("a second Google sign-in without a new lasting access keeps the one there is", async () => {
  const world = makeWorld();
  await world.send({ do: "google", code: "good" });
  world.google.sendsRefresh = false;
  assert.equal((await world.enrolPhone()).google.token, "short-2");
});

test("a passkey that isn't a phone's, or comes from another device, is refused", async () => {
  const world = makeWorld();
  const { ticket } = await world.send({ do: "google", code: "good" });
  for (const [device, why] of [[makeDevice(), "not_a_phone"], [makeDevice({ synced: true, attachment: "cross-platform" }), "other_device"]]) {
    const { options } = await world.send({ do: "enrol-options", ticket });
    refused(await world.send({ do: "enrol", ticket, response: device.create(options) }), 422, why);
  }
  await world.enrolBoth();
  const { options } = await world.send({ do: "sign-in-options" });
  refused(await world.send({ do: "sign-in", response: { ...world.phone.get(options), authenticatorAttachment: "cross-platform" } }), 403, "other_device");
});

test("a passkey made for another site, address or without a check of the person is refused", async () => {
  const world = makeWorld();
  const { ticket } = await world.send({ do: "google", code: "good" });
  const synced = true;
  for (const [device, how] of [[makeDevice({ synced }), { at: "https://evil.example" }], [makeDevice({ synced }), { rp: "evil.example" }], [makeDevice({ synced, verifies: false }), {}]]) {
    const { options } = await world.send({ do: "enrol-options", ticket });
    refused(await world.send({ do: "enrol", ticket, response: device.create(options, how) }), 403, "bad_passkey");
  }
  assert.equal((await world.send({ do: "status" })).setUp, false);
});

test("a set-up link works once and for ten minutes", async () => {
  const world = makeWorld();
  const old = await world.send({ do: "google", code: "good" });
  world.pass(10.1);
  refused(await world.send({ do: "enrol-options", ticket: old.ticket }), 403, "link_over");
  const { ticket } = await world.send({ do: "google", code: "good" });
  const [one, two] = [await world.send({ do: "enrol-options", ticket }), await world.send({ do: "enrol-options", ticket })];
  const [a, b] = [makeDevice({ synced: true }), makeDevice({ synced: true })];
  const answers = await Promise.all([world.send({ do: "enrol", ticket, response: a.create(one.options) }), world.send({ do: "enrol", ticket, response: b.create(two.options) }, { app: world.instance() })]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 403]);
  refused(await world.send({ do: "enrol-options", ticket }), 403, "link_over");
});

test("a third device can't get in, whichever way it tries", async () => {
  const world = makeWorld();
  const early = await world.send({ do: "google", code: "good" }); // asked for before the places were taken
  const { options } = await world.send({ do: "enrol-options", ticket: early.ticket });
  await world.enrolBoth();
  refused(await world.send({ do: "google", code: "good" }), 409, "full");
  refused(await world.send({ do: "enrol", ticket: early.ticket, response: makeDevice({ synced: true }).create(options) }), 409, "full");
  const stranger = makeDevice({ synced: true });
  stranger.create({ user: { id: "x" }, challenge: "x" });
  refused(await world.signIn(stranger), 403, "unknown_passkey");
  refused(await world.pcSignIn(makePc()), 403, "unknown_pc");
  assert.equal((await world.signIn()).status, 200);
  assert.equal((await world.pcSignIn()).status, 200);
});

test("a ticket, request or challenge that was changed or made for something else is refused", async () => {
  const world = makeWorld();
  const { ticket } = await world.send({ do: "google", code: "good" });
  const [head, tag] = ticket.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(head, "base64url")), pc: "x" })).toString("base64url");
  refused(await world.send({ do: "enrol-options", ticket: `${forged}.${tag}` }), 403, "link_over");
  const other = await world.send({ do: "google", code: "good" });
  const mixed = (await world.send({ do: "enrol-options", ticket: other.ticket })).options;
  refused(await world.send({ do: "enrol", ticket, response: world.phone.create(mixed) }), 403, "bad_challenge");
  const signIn = (await world.send({ do: "sign-in-options" })).options;
  refused(await world.send({ do: "enrol", ticket, response: world.phone.create({ ...mixed, challenge: signIn.challenge }) }), 403, "bad_challenge");
  const session = await world.enrolBoth();
  const { request } = await askPc(world, makePc());
  refused(await world.send({ do: "enrol-options", ticket: session }), 403, "link_over");
  refused(await world.send({ do: "enrol-options", ticket: request }), 403, "link_over");
  refused(await world.send({ do: "pc-approve", session, request: ticket }), 403, "link_over");
  refused(await world.send({ do: "token", session: request }), 401, "signed_out");
});

/* ---- the remembered PC ---- */
test("only a fresh Face ID on the iPhone lets a PC in", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const pc = await world.pcSignIn();
  const next = makePc();
  const { request } = await askPc(world, next);
  refused(await world.send({ do: "pc-approve", session: pc.session, request }), 403, "phone_only");
  refused(await world.send({ do: "pc-approve", request }), 401, "signed_out");
  world.pass(6);
  refused(await world.send({ do: "pc-approve", session, request }), 401, "passkey_again");
  refused(await world.pcSignIn(next), 403, "unknown_pc");
});

test("a second browser on the PC joins the first, and both keep working", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const first = await world.pcSignIn();
  const chrome = makePc();
  assert.equal((await letIn(world, session, chrome, "Chrome")).status, 200);
  assert.equal((await world.pcSignIn(chrome)).google.token, "short-2");
  assert.equal((await world.pcSignIn()).status, 200);
  assert.equal((await world.send({ do: "token", session: first.session })).status, 200);
  assert.equal((await world.send({ do: "pc-in", publicKey: chrome.publicKey })).in, true);
});

test("a third browser is refused and pushes nobody out, until one is taken out", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const [second, third] = [makePc(), makePc()];
  await letIn(world, session, second, "Chrome");
  const { request } = await askPc(world, third, "Edge");
  refused(await world.send({ do: "pc-approve", session, request }), 409, "pcs_full");
  refused(await world.pcSignIn(third), 403, "unknown_pc");
  for (const pc of [world.pc, second]) assert.equal((await world.pcSignIn(pc)).status, 200);
  const [{ id }] = await pcsOf(world, session);
  assert.equal((await world.send({ do: "remove-pc", session, id })).status, 200);
  assert.equal((await world.send({ do: "pc-approve", session, request })).status, 200, "the same request still counts, it was never used");
  refused(await world.pcSignIn(), 403, "unknown_pc");
  for (const pc of [second, third]) assert.equal((await world.pcSignIn(pc)).status, 200);
});

test("two approvals at once for the last place let only one in", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const asked = [await askPc(world, makePc()), await askPc(world, makePc())];
  const answers = await Promise.all(asked.map(({ request }) => world.send({ do: "pc-approve", session, request }, { app: world.instance() })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await pcsOf(world, session)).length, 2);
});

test("approving a browser that is in already changes nothing for it", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  await world.pcSignIn();
  assert.equal((await letIn(world, session, world.pc)).status, 200);
  assert.equal((await world.pcSignIn()).status, 200);
  assert.equal((await pcsOf(world, session)).length, 1);
});

test("each browser has its own step: one moving on doesn't disturb the other, and one can't use the other's", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const chrome = makePc();
  await letIn(world, session, chrome);
  await world.pcSignIn(chrome);
  for (let i = 0; i < 3; i++) await world.pcSignIn();
  assert.equal((await world.pcSignIn(chrome)).status, 200);
  refused(await world.pcSignIn(chrome, { step: world.pc.step }), 403, "pc_moved_on");
  refused(await world.pcSignIn(chrome, { key: world.pc.publicKey, step: world.pc.step }), 403, "bad_pc");
});

test("the browsers go by name, and a made-up name is not taken over", async () => {
  const world = makeWorld();
  const { ticket } = await world.send({ do: "google", code: "good", pc: world.pc.publicKey, name: "Firefox" });
  const { options } = await world.send({ do: "enrol-options", ticket });
  const { session } = await world.send({ do: "enrol", ticket, response: world.phone.create(options) });
  const asked = await askPc(world, makePc(), "Chrome");
  assert.equal((await world.send({ do: "pc-look", request: asked.request })).name, "Chrome");
  await world.send({ do: "pc-approve", session, request: asked.request });
  assert.deepEqual((await pcsOf(world, session)).map(({ name }) => name), ["Firefox", "Chrome"]);
  const odd = await askPc(world, makePc(), "<b>Your bank</b>");
  assert.equal((await world.send({ do: "pc-look", request: odd.request })).name, null);
});

test("a PC's request works once and for ten minutes", async () => {
  const world = makeWorld();
  let session = await world.enrolBoth();
  const { request } = await askPc(world, makePc());
  assert.equal((await world.send({ do: "pc-approve", session, request })).status, 200);
  refused(await world.send({ do: "pc-approve", session, request }), 403, "link_over");
  const late = await askPc(world, makePc());
  world.pass(10.1);
  ({ session } = await world.signIn());
  refused(await world.send({ do: "pc-look", request: late.request }), 403, "link_over");
  refused(await world.send({ do: "pc-approve", session, request: late.request }), 403, "link_over");
});

test("two PCs asking at once show different codes", async () => {
  const world = makeWorld();
  const codes = new Set();
  for (let i = 0; i < 20; i++) codes.add((await askPc(world, makePc())).code);
  assert.ok(codes.size >= 19);
  for (const code of codes) assert.match(code, /^\d{3} \d{3}$/);
});

test("the PC's answer can't be used twice, not even on several copies of the server at once", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  const { challenge } = await world.send({ do: "pc-challenge" });
  const answer = world.pc.sign(challenge);
  const answers = await Promise.all([1, 2, 3].map(() => world.send({ do: "pc-sign-in", ...answer }, { app: world.instance() })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 403, 403]);
  refused(await world.send({ do: "pc-sign-in", ...answer }), 403, "bad_challenge");
});

test("a PC's challenge that is old, invented or an iPhone's is refused", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  const { challenge } = await world.send({ do: "pc-challenge" });
  const { options } = await world.send({ do: "sign-in-options" });
  for (const one of [options.challenge, Buffer.alloc(54).toString("base64url"), `${challenge}A`]) refused(await world.send({ do: "pc-sign-in", ...world.pc.sign(one) }), 403, "bad_challenge");
  world.pass(5.1);
  refused(await world.send({ do: "pc-sign-in", ...world.pc.sign(challenge) }), 403, "bad_challenge");
});

test("knowing the PC's public key and step isn't enough: the signature must fit", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  await world.pcSignIn();
  const thief = makePc();
  thief.step = world.pc.step;
  refused(await world.pcSignIn(thief, { key: world.pc.publicKey }), 403, "bad_pc");
  refused(await world.pcSignIn(world.pc, { origin: "https://evil.example" }), 403, "bad_pc");
  refused(await world.pcSignIn(world.pc, { signs: "other" }), 403, "bad_pc");
  assert.equal((await world.pcSignIn()).status, 200);
});

test("a copy of the PC's whole browser data stops working once the PC has moved on", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  await world.pcSignIn();
  const copy = Object.assign(Object.create(world.pc), { step: world.pc.step });
  await world.pcSignIn();
  await world.pcSignIn();
  refused(await world.pcSignIn(copy), 403, "pc_moved_on");
  assert.equal((await world.pcSignIn()).status, 200);
});

test("if the copy is used first, the real PC is refused, so the owner notices", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  await world.pcSignIn();
  const copy = Object.assign(Object.create(world.pc), { step: world.pc.step });
  await world.pcSignIn(copy);
  await world.pcSignIn(copy);
  refused(await world.pcSignIn(), 403, "pc_moved_on");
});

test("an answer lost on the way doesn't lock the PC out", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  await world.pcSignIn();
  for (let i = 0; i < 3; i++) {
    const { step } = world.pc;
    await world.pcSignIn();
    world.pc.step = step; // the new one never arrived
  }
  assert.equal((await world.pcSignIn()).status, 200);
});

test("the PC can learn cheaply whether it was let in", async () => {
  const world = makeWorld();
  const { session } = await world.enrolPhone();
  const { request } = await askPc(world);
  const reads = world.reads;
  for (let i = 0; i < 50; i++) assert.equal((await world.send({ do: "pc-in", publicKey: world.pc.publicKey })).in, false);
  assert.equal(world.reads, reads);
  await world.send({ do: "pc-approve", session, request });
  assert.equal((await world.send({ do: "pc-in", publicKey: world.pc.publicKey })).in, true);
});

/* ---- signing in on the iPhone ---- */
test("the same answer can't be used twice, not even on several copies of the server at once", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  const { options } = await world.send({ do: "sign-in-options" });
  const response = world.phone.get(options);
  const answers = await Promise.all([1, 2, 3].map(() => world.send({ do: "sign-in", response }, { app: world.instance() })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 403, 403]);
  refused(await world.send({ do: "sign-in", response }), 403, "bad_challenge");
});

test("a challenge that is old, invented, changed, the PC's or from setting up is refused", async () => {
  const world = makeWorld();
  const { ticket } = await world.send({ do: "google", code: "good" });
  const setUp = await world.send({ do: "enrol-options", ticket });
  await world.enrolBoth();
  const { options } = await world.send({ do: "sign-in-options" });
  const bytes = Buffer.from(options.challenge, "base64url");
  bytes[3] ^= 1;
  const pcs = (await world.send({ do: "pc-challenge" })).challenge;
  for (const challenge of [bytes.toString("base64url"), Buffer.alloc(bytes.length).toString("base64url"), "", setUp.options.challenge, pcs]) refused(await world.send({ do: "sign-in", response: world.phone.get({ challenge }) }), 403, "bad_challenge");
  world.pass(5.1);
  refused(await world.send({ do: "sign-in", response: world.phone.get(options) }), 403, "bad_challenge");
});

test("a sign-in from another site, for another site, unchecked, of the wrong kind or badly signed is refused", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  for (const how of [{ at: "https://evil.example" }, { rp: "evil.example" }, { type: "webauthn.create" }]) refused(await world.signIn(world.phone, how), 403, "bad_passkey");
  const lazy = makeDevice({ synced: true, verifies: false });
  lazy.keys.set(...[...world.phone.keys][0]);
  refused(await world.signIn(lazy), 403, "bad_passkey");
  const thief = makeDevice({ synced: true });
  thief.create({ user: { id: "x" }, challenge: "x" });
  const [id] = world.phone.keys.keys();
  thief.keys.set(id, [...thief.keys.values()][0]); // knows the id, not the key
  refused(await world.signIn(thief, { id }), 403, "bad_passkey");
  assert.equal((await world.signIn()).status, 200);
});

test("the PC's id can't be passed off as a passkey", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  assert.ok(session);
  const print = (await import("node:crypto")).createHash("sha256").update(world.pc.publicKey).digest("base64url").slice(0, 22);
  const fake = makeDevice({ synced: true });
  fake.create({ user: { id: "x" }, challenge: "x" });
  fake.keys.set(print, [...fake.keys.values()][0]);
  refused(await world.signIn(fake, { id: print }), 403, "unknown_passkey");
});

test("a phone whose counter goes back is refused as a copy, on every copy of the server", async () => {
  const world = makeWorld();
  world.phone = makeDevice({ synced: true, counts: true });
  await world.enrolBoth();
  const old = world.instance();
  await world.send({ do: "status" }, { app: old });
  const [[id, key]] = world.phone.keys;
  const copy = makeDevice({ synced: true, counts: true });
  copy.keys.set(id, { ...key });
  await world.signIn();
  await world.signIn();
  refused(await world.signIn(copy), 403, "bad_passkey");
  copy.keys.set(id, { ...key, count: 0 });
  const { options } = await world.send({ do: "sign-in-options" });
  refused(await world.send({ do: "sign-in", response: copy.get(options) }, { app: old }), 403, "bad_passkey");
});

test("the sign-in options name no passkey", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  const { options } = await world.send({ do: "sign-in-options" });
  assert.deepEqual(options.allowCredentials ?? [], []);
  assert.equal(options.userVerification, "required");
});

/* ---- sessions ---- */
test("a session gives a new Google pass for an hour, then the device is asked again", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  for (const { session } of [await world.pcSignIn(), await world.signIn()]) {
    const began = world.now;
    world.pass(59);
    assert.equal((await world.send({ do: "token", session })).google.token, "short-2");
    world.pass(2);
    refused(await world.send({ do: "token", session }), 401, "signed_out");
    refused(await world.send({ do: "token", session: `${session}x` }), 401, "signed_out");
    world.now = began;
  }
  refused(await world.send({ do: "token" }), 401, "signed_out");
});

test("the iPhone cuts the PC off at once; the PC can cut nobody off", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const pc = await world.pcSignIn();
  const { devices } = await world.send({ do: "devices", session: pc.session });
  assert.deepEqual(devices.map(({ slot, here }) => [slot, here]), [["pc", true], ["phone", false]]);
  const [{ id }] = devices;
  for (const body of [{ do: "remove-pc" }, { do: "cut-off" }]) refused(await world.send({ ...body, session: pc.session }), 403, "phone_only");
  refused(await world.send({ do: "remove-pc", session }), 400, "bad_request");
  assert.equal((await world.send({ do: "remove-pc", session, id })).status, 200);
  refused(await world.send({ do: "token", session: pc.session }), 401, "signed_out");
  refused(await world.pcSignIn(), 403, "unknown_pc");
  assert.equal((await world.send({ do: "token", session })).status, 200);
});

test("taking one browser out leaves the other in, and its sessions end at once", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const chrome = makePc();
  await letIn(world, session, chrome, "Chrome");
  const [first, second] = [await world.pcSignIn(), await world.pcSignIn(chrome)];
  const listed = (await world.send({ do: "devices", session: second.session })).devices;
  assert.deepEqual(listed.map(({ here }) => here), [false, true, false]);
  await world.send({ do: "remove-pc", session, id: listed[1].id });
  refused(await world.send({ do: "token", session: second.session }), 401, "signed_out");
  refused(await world.pcSignIn(chrome), 403, "unknown_pc");
  assert.equal((await world.send({ do: "token", session: first.session })).status, 200);
  assert.equal((await world.pcSignIn()).status, 200);
});

test("removing the PC or cutting off needs a Face ID from the last five minutes", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  world.pass(6);
  for (const body of [{ do: "remove-pc", id: "x" }, { do: "cut-off" }]) refused(await world.send({ ...body, session }), 401, "passkey_again");
  assert.equal((await world.send({ do: "devices", session })).status, 200);
});

test("cutting off hands Google's access back and closes every way in but the owner's Google account", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  assert.equal((await world.send({ do: "cut-off", session })).status, 200);
  assert.ok(world.google.asked.some(({ url, body }) => url.endsWith("/revoke") && body.token === REFRESH));
  refused(await world.send({ do: "token", session }), 401, "signed_out");
  refused(await world.signIn(), 403, "unknown_passkey");
  refused(await world.pcSignIn(), 403, "unknown_pc");
  world.phone = makeDevice({ synced: true });
  assert.equal((await world.enrolPhone()).status, 200);
});

test("if Google can't be reached, cutting off still closes the server and says so", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  world.google.asked.push = function push(entry) {
    if (entry.url.endsWith("/revoke")) throw new TypeError("no network");
    return Array.prototype.push.call(this, entry);
  };
  const answer = await world.send({ do: "cut-off", session });
  assert.deepEqual([answer.status, answer.googleToo], [200, false]);
  refused(await world.pcSignIn(), 403, "unknown_pc");
});

/* ---- the way back in ---- */
test("with the iPhone lost, the owner's Google account takes both out and starts again", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const { ticket } = await world.send({ do: "google", code: "good", startOver: true, pc: world.pc.publicKey });
  refused(await world.send({ do: "token", session }), 401, "signed_out");
  refused(await world.signIn(), 403, "unknown_passkey");
  refused(await world.pcSignIn(), 403, "unknown_pc");
  world.phone = makeDevice({ synced: true });
  const { options } = await world.send({ do: "enrol-options", ticket });
  assert.equal((await world.send({ do: "enrol", ticket, response: world.phone.create(options) })).pcToo, true);
  world.pc.step = "";
  assert.equal((await world.pcSignIn()).status, 200);
});

test("starting over is not open to anybody else", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  world.google.owns = false;
  refused(await world.send({ do: "google", code: "good", startOver: true }), 403, "not_owner");
  assert.equal((await world.signIn()).status, 200);
});

test("when Google ends the lasting access both still get in, and Google can be connected again", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  world.google.refreshWorks = false;
  const back = await world.pcSignIn();
  assert.deepEqual([back.status, back.google, back.googleGone], [200, null, true]);
  refused(await world.send({ do: "token", session: back.session }), 409, "google_gone");
  world.google.refreshWorks = true;
  assert.equal((await world.send({ do: "google", code: "good", session: back.session })).google.token, "short-2");
  assert.equal((await world.send({ do: "token", session: back.session })).status, 200);
});

/* ---- what is kept and what it costs ---- */
test("the lasting access and the secret never leave the server or stand readable in the store", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  await world.signIn();
  await world.pcSignIn();
  await world.send({ do: "devices", session });
  const everything = `${world.said.join("\n")}\n${world.blob.bytes.toString("latin1")}`;
  for (const secret of [REFRESH, SECRET, Buffer.from(REFRESH).toString("base64").slice(0, 20), Buffer.from(REFRESH).toString("base64url").slice(0, 20)]) assert.ok(!everything.includes(secret));
});

test("a store changed from outside is not believed", async () => {
  const world = makeWorld();
  await world.enrolBoth();
  world.blob = { bytes: Buffer.from(world.blob.bytes), tag: "x" };
  world.blob.bytes[40] ^= 1;
  world.app = world.instance();
  refused(await world.signIn(), 403, "unknown_passkey");
  refused(await world.pcSignIn(), 403, "unknown_pc");
  world.phone = makeDevice({ synced: true });
  assert.equal((await world.enrolPhone()).status, 200); // the owner can still start again
});

test("strangers can't use up the store's monthly allowance", async () => {
  const world = makeWorld({ perMinute: 100_000 });
  await world.enrolBoth();
  const { reads, writes } = world;
  const stranger = makeDevice({ synced: true });
  stranger.create({ user: { id: "x" }, challenge: "x" });
  const [id] = world.phone.keys.keys();
  stranger.keys.set(id, [...stranger.keys.values()][0]);
  const pc = makePc();
  for (let i = 0; i < 200; i++) {
    await world.signIn(stranger, { id: [...stranger.keys.keys()][i % 2] });
    await world.pcSignIn(pc);
    await world.pcSignIn(pc, { key: world.pc.publicKey });
    const { request } = await askPc(world, pc);
    await world.send({ do: "pc-look", request });
    await world.send({ do: "pc-in", publicKey: pc.publicKey });
    await world.send({ do: "pc-approve", session: "x.y", request });
    await world.send({ do: "status" });
    await world.send({ do: "enrol-options", ticket: "x.y" });
  }
  assert.equal(world.writes, writes);
  assert.ok(world.reads - reads <= 10, `${world.reads - reads} reads`);
  assert.equal((await world.signIn()).status, 200);
  assert.equal((await world.pcSignIn()).status, 200);
});

test("a copy of the server that started earlier still lets new devices in", async () => {
  const world = makeWorld();
  const old = world.instance();
  await world.send({ do: "status" }, { app: old });
  await world.enrolBoth();
  assert.equal((await world.send({ do: "status" }, { app: old })).setUp, true);
  const { options } = await world.send({ do: "sign-in-options" }, { app: old });
  assert.equal((await world.send({ do: "sign-in", response: world.phone.get(options) }, { app: old })).device, "phone");
  assert.equal((await world.pcSignIn(world.pc, { app: old })).device, "pc");
});

test("what is on the live server from before this change is still understood", async () => {
  // Google was connected on Dec 23 with no device added.
  const world = makeWorld();
  const { makeSeal } = await import("../lib/seal.mjs");
  world.blob = { bytes: makeSeal(SECRET).close({ mark: "m", google: { refresh: REFRESH, at: 1 }, devices: {}, used: {} }), tag: '"old"' };
  world.google.sendsRefresh = false;
  const session = await world.enrolBoth();
  assert.ok(session);
  assert.equal((await world.pcSignIn()).google.token, "short-2");
});

test("the browser that was let in while there was room for one stays in, gets its name, and a second joins it", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const before = await world.pcSignIn();
  const { makeSeal } = await import("../lib/seal.mjs");
  const seal = makeSeal(SECRET);
  const kept = seal.open(world.blob.bytes);
  const [{ name, ...pc }] = kept.devices.pcs;
  kept.devices = { phone: kept.devices.phone, pc }; // how the server kept it until now
  world.blob = { bytes: seal.close(kept), tag: '"old"' };
  world.app = world.instance();
  assert.equal((await world.send({ do: "token", session: before.session })).status, 200);
  assert.deepEqual((await pcsOf(world, session)).map((one) => one.name), [null]);
  const { challenge } = await world.send({ do: "pc-challenge" });
  const back = await world.send({ do: "pc-sign-in", ...world.pc.sign(challenge), name: "Firefox" });
  assert.equal(back.status, 200);
  world.pc.step = back.step;
  const chrome = makePc();
  await letIn(world, session, chrome, "Chrome");
  assert.deepEqual((await pcsOf(world, session)).map((one) => one.name), ["Firefox", "Chrome"]);
  for (const one of [world.pc, chrome]) assert.equal((await world.pcSignIn(one)).status, 200);
});

/* ---- the store ---- */
test("many sign-ins in a row are all saved, also once the file has grown and the store compresses it", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const chrome = makePc();
  await letIn(world, session, chrome, "Chrome");
  for (let i = 0; i < 12; i++) for (const pc of [world.pc, chrome]) assert.equal((await world.pcSignIn(pc)).status, 200, `sign-in ${i}, ${world.blob.bytes.length} bytes`);
  assert.equal((await world.signIn()).status, 200);
  assert.ok(world.blob.bytes.length > 1000, "large enough to be compressed");
});

test("somebody else's save in between is still noticed when the file is large", async () => {
  const world = makeWorld();
  const session = await world.enrolBoth();
  const chrome = makePc();
  await letIn(world, session, chrome, "Chrome");
  for (let i = 0; i < 12; i++) await world.pcSignIn();
  const storage = makeStorage("owner.sealed", { get: async () => ({ stream: new Blob([world.blob.bytes]).stream(), blob: { etag: `W/${world.blob.tag}` } }), put: async (name, bytes, { ifMatch }) => { if (ifMatch !== world.blob.tag) throw new BlobPreconditionFailedError(); } });
  const { bytes, tag } = await storage.read();
  assert.equal(await storage.write(bytes, tag), true, "a store that compresses anyway is fine too");
  await world.pcSignIn();
  assert.equal(await storage.write(bytes, tag), false);
});
