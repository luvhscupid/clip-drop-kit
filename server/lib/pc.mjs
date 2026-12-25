// The remembered PC. Its browser holds a key that scripts can use but not read, and signs a fresh challenge with it.
// A copy of the whole browser folder would hold that key too, so every sign-in also hands out a new step: once the
// real PC has moved on, a copy is behind and refused; if the copy goes first, the PC is refused and the owner notices.
import crypto from "node:crypto";
import { plain } from "./seal.mjs";

export const isPcKey = (key) => typeof key === "string" && /^[\w-]{87}$/.test(key) && plain(key)[0] === 4;

export function pcSigned({ publicKey, signature, origin, challenge, step }) {
  try {
    const raw = plain(publicKey);
    const key = crypto.createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } });
    return crypto.verify("sha256", Buffer.from(["clip-drop pc v1", origin, challenge, step].join("\n")), { key, dsaEncoding: "ieee-p1363" }, plain(signature));
  } catch {
    return false;
  }
}
