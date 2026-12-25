// A browser's side of passkeys, played by the test devices, wired to the real server code.
import assert from "node:assert/strict";
import { makeDoor } from "../../docs/passkey.mjs";
import { PAGE } from "./world.mjs";

const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const bytes = (text) => Uint8Array.from(Buffer.from(text, "base64url")).buffer;
// Like IndexedDB: it copies what it is given and keeps keys unreadable.
export const memory = () => {
  let value;
  return { get: async () => value && { ...value }, set: async (next) => void (value = { ...next }) };
};
const isBytes = (value) => assert.ok(value instanceof ArrayBuffer || ArrayBuffer.isView(value), "browsers want bytes here");

// device: a test iPhone, or null for a PC. kept: what the PC's browser has stored.
export function browser(world, device, { cancels = () => false, kept = memory(), name = "Firefox" } = {}) {
  const seen = { created: [], got: [] };
  const credentials = {
    async create({ publicKey }) {
      if (cancels()) throw new DOMException("no", "NotAllowedError");
      isBytes(publicKey.challenge);
      isBytes(publicKey.user.id);
      seen.created.push(publicKey);
      const made = device.create({ ...publicKey, challenge: b64(publicKey.challenge), user: { ...publicKey.user, id: b64(publicKey.user.id) }, excludeCredentials: (publicKey.excludeCredentials ?? []).map(({ id }) => ({ id: b64(id) })) });
      return { id: made.id, rawId: bytes(made.id), type: made.type, authenticatorAttachment: made.authenticatorAttachment, getClientExtensionResults: () => ({}), response: { clientDataJSON: bytes(made.response.clientDataJSON), attestationObject: bytes(made.response.attestationObject), getTransports: () => ["internal"] } };
    },
    async get({ publicKey }) {
      if (cancels()) throw new DOMException("no", "NotAllowedError");
      isBytes(publicKey.challenge);
      seen.got.push(publicKey);
      const made = device.get({ challenge: b64(publicKey.challenge) });
      const { clientDataJSON, authenticatorData, signature, userHandle } = made.response;
      return { id: made.id, rawId: bytes(made.id), type: made.type, authenticatorAttachment: made.authenticatorAttachment, getClientExtensionResults: () => ({}), response: { clientDataJSON: bytes(clientDataJSON), authenticatorData: bytes(authenticatorData), signature: bytes(signature), userHandle: bytes(userHandle) } };
    },
  };
  const calls = [];
  const door = makeDoor({
    server: "https://server.test/api",
    clientId: "CLIENT",
    phone: Boolean(device),
    kept,
    name,
    origin: PAGE,
    credentials,
    askGoogle: async () => "good",
    now: () => world.now,
    fetch: async (url, init) => {
      calls.push(JSON.parse(init.body).do);
      return world.app(new Request(url, { ...init, headers: { ...init.headers, Origin: PAGE } }));
    },
  });
  return { door, seen, calls, kept };
}
