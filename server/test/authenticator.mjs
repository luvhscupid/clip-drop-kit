// A passkey device made of code, for the tests only: it makes and signs the way Windows Hello and an iPhone do.
import crypto from "node:crypto";
import { encodeCBOR } from "@levischuck/tiny-cbor";

const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest();

export function makeDevice({ synced = false, attachment = "platform", origin = "https://me.github.io", rpId = "me.github.io", verifies = true, counts = !synced } = {}) {
  const keys = new Map(); // credential id -> { privateKey, count, user }
  const flags = (made) => 0x01 | (verifies ? 0x04 : 0) | (synced ? 0x18 : 0) | (made ? 0x40 : 0);
  const client = (type, challenge, at) => Buffer.from(JSON.stringify({ type, challenge, origin: at ?? origin, crossOrigin: false }));
  const data = (rp, made, count, extra = Buffer.alloc(0)) => {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(count);
    return Buffer.concat([sha(rp), Buffer.from([flags(made)]), counter, extra]);
  };
  return {
    keys,
    create(options, { at, rp = rpId } = {}) {
      if ((options.excludeCredentials ?? []).some(({ id }) => keys.has(id))) throw Object.assign(new Error("already here"), { name: "InvalidStateError" });
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const { x, y } = publicKey.export({ format: "jwk" });
      const raw = crypto.randomBytes(32);
      const id = b64(raw);
      keys.set(id, { privateKey, count: 0, user: options.user.id });
      const cose = encodeCBOR(new Map([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(x, "base64url"))], [-3, new Uint8Array(Buffer.from(y, "base64url"))]]));
      const authData = data(rp, true, 0, Buffer.concat([Buffer.alloc(16), Buffer.from([0, 32]), raw, cose]));
      const attestationObject = encodeCBOR(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(authData)]]));
      return { id, rawId: id, type: "public-key", authenticatorAttachment: attachment, clientExtensionResults: {}, response: { clientDataJSON: b64(client("webauthn.create", options.challenge, at)), attestationObject: b64(attestationObject), transports: ["internal"] } };
    },
    get(options, { at, rp = rpId, id = [...keys.keys()].at(-1), type = "webauthn.get" } = {}) {
      const key = keys.get(id);
      if (counts) key.count += 1;
      const clientData = client(type, options.challenge, at);
      const authData = data(rp, false, key.count);
      const signature = crypto.sign("sha256", Buffer.concat([authData, sha(clientData)]), key.privateKey);
      return { id, rawId: id, type: "public-key", authenticatorAttachment: attachment, clientExtensionResults: {}, response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature), userHandle: key.user } };
    },
  };
}

// The remembered PC: a key in its browser and the step it was given last time.
export function makePc() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  return {
    publicKey: b64(Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")])),
    step: "",
    sign(challenge, { origin = "https://me.github.io", step = this.step, key = this.publicKey, signs = step } = {}) {
      const signature = crypto.sign("sha256", Buffer.from(["clip-drop pc v1", origin, challenge, signs].join("\n")), { key: privateKey, dsaEncoding: "ieee-p1363" });
      return { publicKey: key, challenge, step, signature: b64(signature) };
    },
  };
}
