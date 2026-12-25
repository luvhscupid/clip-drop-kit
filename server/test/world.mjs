// The server with a pretend Google, a pretend store and a clock the tests can move.
import { BlobError, BlobPreconditionFailedError } from "@vercel/blob";
import { makeApp } from "../lib/app.mjs";
import { makeStorage } from "../lib/storage.mjs";
import { makeDevice, makePc } from "./authenticator.mjs";

export const PAGE = "https://me.github.io";
export const SECRET = "GOCSPX-a-pretend-secret-for-tests";
export const REFRESH = "1//pretend-lasting-access";
const DRIVE = "https://www.googleapis.com/auth/drive.file";
const YOUTUBE = "https://www.googleapis.com/auth/youtube.upload";

// Answers the way the real store did on Dec 23, 2026: from about 1,000 bytes it sends the file compressed, and marks the
// tag of a compressed answer as weak (W/). A save with a weak tag is always turned down.
function pretendStore(world) {
  let version = 0;
  return {
    async get(name, { headers } = {}) {
      world.reads += 1;
      if (!world.blob) return null;
      const { bytes, tag } = world.blob;
      const weak = bytes.length >= 1000 && new Headers(headers).get("accept-encoding") !== "identity";
      return { stream: new Blob([bytes]).stream(), blob: { etag: weak ? `W/${tag}` : tag } };
    },
    head: async () => (world.blob ? { etag: world.blob.tag } : Promise.reject(new BlobError("not found"))),
    async put(name, bytes, { allowOverwrite, ifMatch }) {
      world.writes += 1;
      await new Promise((resolve) => setImmediate(resolve));
      if (ifMatch && ifMatch !== world.blob?.tag) throw new BlobPreconditionFailedError();
      if (!allowOverwrite && world.blob) throw new BlobError("already exists");
      world.blob = { bytes: Buffer.from(bytes), tag: `"v${++version}"` };
    },
  };
}

// storage: something else than the pretend store, to run the same on the real one.
export function makeWorld({ secret = SECRET, perMinute = 1000, storage } = {}) {
  const world = { now: Date.UTC(2026, 11, 23, 16), said: [], reads: 0, writes: 0, blob: null };
  storage ??= makeStorage("owner.sealed", pretendStore(world));
  world.google = { asked: [], refreshWorks: true, sendsRefresh: true, owns: true, scopes: `${DRIVE} ${YOUTUBE}`, codes: new Set(["good"]) };
  const { google } = world;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchGoogle = async (url, init = {}) => {
    const body = new URLSearchParams(init.body);
    google.asked.push({ url: String(url), body: Object.fromEntries(body) });
    if (String(url) === "https://oauth2.googleapis.com/token") {
      if (body.get("client_secret") !== secret) return json(401, { error: "invalid_client" });
      if (body.get("grant_type") === "authorization_code") {
        if (google.wantsUri && body.get("redirect_uri") !== google.wantsUri) return json(400, { error: "redirect_uri_mismatch" });
        if (!google.codes.has(body.get("code"))) return json(400, { error: "invalid_grant" });
        return json(200, { access_token: "short-1", expires_in: 3599, scope: google.scopes, token_type: "Bearer", ...(google.sendsRefresh && { refresh_token: REFRESH }) });
      }
      if (!google.refreshWorks) return json(400, { error: "invalid_grant" });
      return json(200, { access_token: "short-2", expires_in: 3599, scope: google.scopes, token_type: "Bearer" });
    }
    if (String(url).startsWith("https://oauth2.googleapis.com/revoke")) return json(200, {});
    if (String(url).startsWith("https://www.googleapis.com/drive/v3/files/FOLDER")) return google.owns ? json(200, { ownedByMe: true, capabilities: { canAddChildren: true } }) : json(200, { ownedByMe: false, capabilities: { canAddChildren: google.canAdd ?? false } });
    throw new Error(`unexpected ${url}`);
  };
  // Each instance is one running copy of the server, as Vercel may start several.
  world.instance = () => makeApp({ origin: PAGE, pagePath: "/clip-drop/keys/", rpId: "me.github.io", clientId: "CLIENT", clientSecret: secret, folderId: "FOLDER", perMinute, storage, fetch: fetchGoogle, now: () => world.now, log: (line) => world.said.push(line) });
  world.app = world.instance();
  world.fetch = (url, init) => world.app(new Request(url, init));
  world.send = async (body, { origin = PAGE, app = world.app, ip = "1.1.1.1" } = {}) => {
    const answer = await app(new Request("https://server.test/api", { method: "POST", headers: { "Content-Type": "application/json", "x-real-ip": ip, ...(origin && { Origin: origin }) }, body: typeof body === "string" ? body : JSON.stringify(body) }));
    const text = await answer.text();
    world.said.push(text);
    return { status: answer.status, headers: answer.headers, ...(text ? JSON.parse(text) : {}) };
  };
  world.pass = (minutes) => (world.now += minutes * 60_000);
  world.phone = makeDevice({ synced: true });
  world.pc = makePc();
  // As the page does it: the PC connects Google and shows a link, the iPhone opens it and makes its passkey. Both are in.
  world.enrolPhone = async (more = {}) => {
    const { ticket } = await world.send({ do: "google", code: "good", ...more });
    const { options } = await world.send({ do: "enrol-options", ticket });
    return world.send({ do: "enrol", ticket, response: world.phone.create(options) });
  };
  world.enrolBoth = async () => (await world.enrolPhone({ pc: world.pc.publicKey })).session;
  world.signIn = async (device = world.phone, how) => {
    const { options } = await world.send({ do: "sign-in-options" });
    return world.send({ do: "sign-in", response: device.get(options, how) });
  };
  world.pcSignIn = async (pc = world.pc, { app, ...how } = {}) => {
    const { challenge } = await world.send({ do: "pc-challenge" }, { app });
    const answer = await world.send({ do: "pc-sign-in", ...pc.sign(challenge, how) }, { app });
    if (answer.step) pc.step = answer.step;
    return answer;
  };
  return world;
}
