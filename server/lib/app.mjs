// The owner's door of clip-drop. It knows one iPhone by its passkey and two browsers on the PC that the iPhone let in,
// and hands the page a Google pass that lasts an hour. Clips never come through here: the page sends them straight to Google.
import crypto from "node:crypto";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { makeGoogle } from "./google.mjs";
import { makeLimit } from "./limit.mjs";
import { isPcKey, pcSigned } from "./pc.mjs";
import { qrSvg } from "./qr.mjs";
import { Refusal } from "./refusal.mjs";
import { b64, makeSeal, plain } from "./seal.mjs";
import { makeState, newMark } from "./state.mjs";

const MINUTE = 60_000;
const CHALLENGE_LIFE = 5 * MINUTE;
const LINK_LIFE = 10 * MINUTE;
const SESSION_LIFE = 60 * MINUTE;
const RECENT = 5 * MINUTE; // how new a Face ID must be to change the devices
const MOST = 64_000; // bytes in a request
const PCS = 2; // browsers on the PC that can be in
const NAMES = ["Firefox", "Chrome", "Edge", "Opera", "Brave", "Safari"]; // what a browser may call itself on the owner's screens

const no = (status, code) => {
  throw new Refusal(status, code);
};
const isText = (value, most = 4000) => typeof value === "string" && value.length > 0 && value.length <= most;
const nameOf = (name) => (NAMES.includes(name) ? name : null);
const pcsIn = ({ devices }) => devices.pcs ?? [];
const print = (text) => crypto.createHash("sha256").update(text).digest("base64url").slice(0, 22);

export function makeApp({ origin, pagePath, rpId, clientId, clientSecret, folderId, perMinute = 60, storage, fetch = globalThis.fetch, now = Date.now, log = console.log }) {
  const limit = makeLimit(perMinute, now);
  const seal = clientSecret && makeSeal(clientSecret);
  const state = seal && makeState({ storage, seal, now });
  const google = seal && makeGoogle({ clientId, clientSecret, folderId, origin, fetch });

  // What to remember so that a challenge is never taken again.
  const spend = (challenge, context) => {
    const made = isText(challenge, 200) ? seal.challengeTime(context, challenge) : null;
    if (made === null || made > now() + MINUTE || now() - made > CHALLENGE_LIFE) no(403, "bad_challenge");
    return { mark: print(challenge), until: made + CHALLENGE_LIFE + MINUTE };
  };

  /* ---- the iPhone's passkey ---- */
  const answerOf = (response) => {
    if (!response || !isText(response.id, 1400) || response.id !== response.rawId || response.type !== "public-key" || typeof response.response !== "object" || !isText(response.response?.clientDataJSON)) no(400, "bad_request");
    try {
      return { id: response.id, challenge: JSON.parse(plain(response.response.clientDataJSON)).challenge };
    } catch {
      return no(400, "bad_request");
    }
  };
  const checked = async (check) => {
    try {
      const result = await check();
      if (result.verified) return result;
    } catch (error) {
      log(`passkey refused: ${error.message}`);
    }
    return no(403, "bad_passkey");
  };
  const expected = (response, challenge) => ({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpId, requireUserVerification: true });

  /* ---- links: a ticket lets one iPhone in, a request asks it to let one PC in ---- */
  const makeLink = (kind, word, more) => {
    const note = seal.sign(kind, { id: newMark(), until: now() + LINK_LIFE, ...more });
    const link = `${origin}${pagePath}#${word}=${note}`; // behind the #, so it is never sent to GitHub
    return { note, link, qr: qrSvg(link), expiresIn: LINK_LIFE / 1000 };
  };
  const readLink = (kind, note) => {
    const link = seal.read(kind, note);
    return link && link.until > now() ? link : no(403, "link_over");
  };
  const checkTicket = (ticket, current) => {
    if (ticket.mark !== current.mark || current.used[ticket.id]) no(403, "link_over");
    if (current.devices.phone) no(409, "full");
  };
  const newPc = ({ pc, name }) => ({ id: pc, name, step: "", before: "", addedAt: now(), usedAt: null });
  // Shown on both screens, so the owner sees that it is this PC they let in.
  const codeOf = (request) => {
    const digits = String(crypto.createHash("sha256").update(`code ${request}`).digest().readUInt32BE(0) % 1_000_000).padStart(6, "0");
    return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  };

  /* ---- sessions ---- */
  const devicesIn = (current) => [...pcsIn(current).map((pc) => ({ slot: "pc", ...pc })), ...(current.devices.phone ? [{ slot: "phone", ...current.devices.phone }] : [])];
  const makeSession = (slot, id, current) => seal.sign("session", { slot, device: print(id), mark: current.mark, made: now() });
  const isOf = (session) => ({ slot, id }) => slot === session.slot && print(id) === session.device;
  // admin: only the iPhone, and only with a Face ID from the last minutes.
  const sessionOf = async (note, { admin = false } = {}) => {
    const session = seal.read("session", note);
    if (!session || now() - session.made > SESSION_LIFE) no(401, "signed_out");
    const check = (current) => {
      if (!devicesIn(current).some(isOf(session)) || session.mark !== current.mark) no(401, "signed_out");
    };
    if (admin && session.slot !== "phone") no(403, "phone_only");
    if (admin && now() - session.made > RECENT) no(401, "passkey_again");
    const current = await state.fresh();
    check(current);
    return { session, current, check };
  };
  const passFrom = async (current) => (current.google ? google.renew(current.google.refresh) : null);
  const welcome = async (slot, id, current) => {
    const pass = await passFrom(current).catch(() => undefined); // the device was right: Google's trouble must not lock the owner out
    return { device: slot, session: makeSession(slot, id, current), sessionFor: SESSION_LIFE / 1000, google: pass ?? null, ...(pass === null && { googleGone: true }) };
  };

  /* ---- what the page can ask for ---- */
  const asks = {
    async status() {
      const current = seal ? await state.glance(({ devices }) => devices.phone) : null;
      return { ready: Boolean(seal), setUp: Boolean(current?.devices.phone) };
    },

    // The code from Google's pop-up: starts the set-up, connects Google again, or (startOver) lets the owner back in.
    // pc: the key of the PC this happens on. It gets in together with the iPhone that opens the link.
    async google({ code, session, startOver, pc, name }) {
      if (!isText(code) || (pc !== undefined && !isPcKey(pc))) no(400, "bad_request");
      const got = await google.exchange(code);
      const refuse = async (status, why) => {
        await google.revoke(got.refresh ?? got.token).catch(() => {});
        no(status, why);
      };
      if (!got.drive) await refuse(403, "drive_box");
      if (!(await google.ownsFolder(got.token))) await refuse(403, "not_owner");
      const signedIn = session && (await sessionOf(session));
      if (!got.refresh) {
        // Google gives the lasting access only when it asks for consent. If the one kept is dead, make it ask again.
        const { google: kept } = await state.fresh();
        if (!kept || !(await google.renew(kept.refresh))) await refuse(409, "again");
      }
      const current = await state.update((newest) => {
        signedIn?.check(newest);
        if (startOver === true && !session) Object.assign(newest, { devices: {}, mark: newMark() });
        else if (!session && newest.devices.phone) no(409, "full");
        if (got.refresh) newest.google = { refresh: got.refresh, at: now() };
        return newest;
      });
      if (session) return { google: (await passFrom(current)) ?? no(409, "google_gone") };
      const { note, ...link } = makeLink("ticket", "pair", { mark: current.mark, ...(pc && { pc: print(pc), name: nameOf(name) }) });
      return { ticket: note, ...link };
    },

    async "enrol-options"({ ticket: note }) {
      const ticket = readLink("ticket", note);
      checkTicket(ticket, await state.fresh());
      const options = await generateRegistrationOptions({
        rpName: "clip-drop",
        rpID: rpId,
        userName: "clip-drop owner",
        userDisplayName: "clip-drop owner",
        userID: seal.userId(), // always the same, so an iPhone replaces its old passkey instead of keeping two
        challenge: seal.challenge(`enrol ${ticket.id}`, now()),
        attestationType: "none",
        authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      });
      return { options: { ...options, hints: ["client-device"] } };
    },

    async enrol({ ticket: note, response }) {
      const ticket = readLink("ticket", note);
      const { challenge } = answerOf(response);
      const { mark, until } = spend(challenge, `enrol ${ticket.id}`);
      if (response.authenticatorAttachment === "cross-platform") no(422, "other_device");
      checkTicket(ticket, await state.fresh());
      const { registrationInfo } = await checked(() => verifyRegistrationResponse(expected(response, challenge)));
      if (registrationInfo.credentialDeviceType !== "multiDevice") no(422, "not_a_phone"); // an iPhone's passkeys always live in iCloud
      const { id, publicKey, counter } = registrationInfo.credential;
      const current = await state.update((newest) => {
        checkTicket(ticket, newest);
        if (newest.used[mark]) no(403, "bad_challenge");
        newest.devices.phone = { id, publicKey: b64(publicKey), counter, addedAt: now(), usedAt: now() };
        if (ticket.pc) newest.devices.pcs = [newPc(ticket)];
        newest.used[mark] = until;
        newest.used[ticket.id] = ticket.until;
        return newest;
      });
      return { ...(await welcome("phone", id, current)), pcToo: Boolean(ticket.pc) };
    },

    async "sign-in-options"() {
      // No list of passkeys: a stranger learns nothing, and the device knows its own.
      const options = await generateAuthenticationOptions({ rpID: rpId, challenge: seal.challenge("sign-in", now()), userVerification: "required" });
      return { options: { ...options, hints: ["client-device"] } };
    },

    async "sign-in"({ response }) {
      const { id, challenge } = answerOf(response);
      const { mark, until } = spend(challenge, "sign-in");
      if (response.authenticatorAttachment === "cross-platform") no(403, "other_device");
      const phoneIn = ({ devices }) => (devices.phone?.id === id ? devices.phone : null);
      const seen = await state.glance(phoneIn);
      const known = phoneIn(seen) ?? no(403, "unknown_passkey");
      if (seen.used[mark]) no(403, "bad_challenge");
      const { authenticationInfo } = await checked(() => verifyAuthenticationResponse({ ...expected(response, challenge), credential: { id, publicKey: new Uint8Array(plain(known.publicKey)), counter: known.counter } }));
      // The signature is right. Now against the newest state, and the challenge is used up in the same write.
      const current = await state.update((newest) => {
        const phone = phoneIn(newest) ?? no(403, "unknown_passkey");
        if (newest.used[mark]) no(403, "bad_challenge");
        const { newCounter } = authenticationInfo;
        if ((newCounter || phone.counter) && newCounter <= phone.counter) no(403, "bad_passkey"); // a copy is about
        Object.assign(phone, { counter: newCounter, usedAt: now() });
        newest.used[mark] = until;
        return newest;
      });
      return welcome("phone", id, current);
    },

    /* ---- the remembered browsers on the PC ---- */
    async "pc-ask"({ publicKey, name }) {
      if (!isPcKey(publicKey)) no(400, "bad_request");
      const { note, ...link } = makeLink("request", "approve", { pc: print(publicKey), name: nameOf(name) });
      return { request: note, code: codeOf(note), ...link };
    },
    async "pc-look"({ request }) {
      const { name } = readLink("request", request);
      return { code: codeOf(request), name: name ?? null };
    },
    async "pc-approve"({ session, request: note }) {
      const request = readLink("request", note);
      const { check } = await sessionOf(session, { admin: true });
      await state.update((newest) => {
        check(newest);
        if (newest.used[request.id]) no(403, "link_over");
        const pcs = pcsIn(newest);
        if (!pcs.some(({ id }) => id === request.pc)) {
          if (pcs.length >= PCS) no(409, "pcs_full"); // nobody is pushed out: the owner says who makes room
          newest.devices.pcs = [...pcs, newPc(request)];
        }
        newest.used[request.id] = request.until;
      });
      return { added: "pc" };
    },
    // Asked every few seconds while the PC waits, so it looks only at what this copy of the server remembers.
    async "pc-in"({ publicKey }) {
      if (!isPcKey(publicKey)) no(400, "bad_request");
      return { in: pcsIn(state.peek()).some(({ id }) => id === print(publicKey)) };
    },
    async "pc-challenge"() {
      return { challenge: b64(seal.challenge("pc-sign-in", now())) };
    },
    async "pc-sign-in"({ publicKey, challenge, step, signature, name }) {
      if (!isPcKey(publicKey) || !isText(signature, 200) || typeof step !== "string" || step.length > 40) no(400, "bad_request");
      const { mark, until } = spend(challenge, "pc-sign-in");
      if (!pcSigned({ publicKey, signature, origin, challenge, step })) no(403, "bad_pc");
      const id = print(publicKey);
      const pcIn = (current) => pcsIn(current).find((pc) => pc.id === id);
      if (!pcIn(await state.glance(pcIn))) no(403, "unknown_pc");
      const next = newMark();
      const current = await state.update((newest) => {
        const pc = pcIn(newest) ?? no(403, "unknown_pc");
        if (newest.used[mark]) no(403, "bad_challenge");
        if (step !== pc.step && step !== pc.before) no(403, "pc_moved_on");
        Object.assign(pc, { step: next, before: step, usedAt: now(), name: pc.name ?? nameOf(name) }); // before: the answer with the new step may get lost
        newest.used[mark] = until;
        return newest;
      });
      return { ...(await welcome("pc", id, current)), step: next };
    },

    /* ---- once in ---- */
    async token({ session }) {
      const { current } = await sessionOf(session);
      return { google: (await passFrom(current)) ?? no(409, "google_gone") };
    },
    async devices({ session }) {
      const { session: own, current } = await sessionOf(session);
      const here = isOf(own);
      return { devices: devicesIn(current).map((device) => ({ slot: device.slot, id: print(device.id), name: device.name ?? null, addedAt: device.addedAt, usedAt: device.usedAt, here: here(device) })) };
    },
    async "remove-pc"({ session, id: which }) {
      const { check } = await sessionOf(session, { admin: true });
      if (!isText(which, 40)) no(400, "bad_request");
      await state.update((newest) => {
        check(newest);
        newest.devices.pcs = pcsIn(newest).filter(({ id }) => print(id) !== which);
      });
      return { removed: "pc" };
    },
    // The big red button: all devices, every session and Google's lasting access.
    async "cut-off"({ session }) {
      const { check } = await sessionOf(session, { admin: true });
      const refresh = await state.update((newest) => {
        check(newest);
        const kept = newest.google?.refresh;
        Object.assign(newest, { devices: {}, google: null, mark: newMark() });
        return kept;
      });
      return { googleToo: refresh ? await google.revoke(refresh).catch(() => false) : true };
    },
  };

  /* ---- the door itself ---- */
  const headers = (allowed) => ({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Vary: "Origin", ...(allowed && { "Access-Control-Allow-Origin": origin }) });
  return async function handle(request) {
    const allowed = request.headers.get("origin") === origin;
    const say = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...headers(allowed), "Content-Type": "application/json" } });
    let what = "?";
    try {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...headers(allowed), ...(allowed && { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" }) } });
      if (!limit(request.headers.get("x-real-ip") ?? "?")) no(429, "slow_down");
      if (request.method === "GET") return say(200, await asks.status());
      if (request.method !== "POST") no(405, "bad_request");
      if (!allowed) no(403, "wrong_site");
      const text = await request.text();
      if (text.length > MOST) no(413, "bad_request");
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        no(400, "bad_request");
      }
      if (!body || typeof body !== "object" || !Object.hasOwn(asks, body.do)) no(400, "bad_request");
      what = body.do;
      if (!seal && what !== "status") no(503, "not_ready");
      return say(200, await asks[what](body));
    } catch (error) {
      if (error instanceof Refusal) {
        log(`${what}: ${error.code}`);
        return say(error.status, { error: error.code });
      }
      log(`${what}: ${error.name} ${error.message}`);
      return say(500, { error: "trouble" });
    }
  };
}
