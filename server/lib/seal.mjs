// Every key here comes from the Google client secret, which only the owner and Vercel hold. Changing that secret
// makes everything sealed before unreadable: it is also a way to cut all access off.
import crypto from "node:crypto";

export const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
export const plain = (text) => Buffer.from(text, "base64url");
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

const CHALLENGE_HEAD = 22; // 6 bytes of time, 16 of chance

export function makeSeal(secret) {
  const key = (use) => Buffer.from(crypto.hkdfSync("sha256", secret, "clip-drop owner v1", use, 32));
  const keys = { store: key("store"), note: key("note"), challenge: key("challenge"), user: key("user") };
  const mac = (use, ...parts) => {
    const hmac = crypto.createHmac("sha256", keys[use]);
    for (const part of parts) {
      const bytes = Buffer.from(part);
      const size = Buffer.alloc(4);
      size.writeUInt32BE(bytes.length);
      hmac.update(size).update(bytes);
    }
    return hmac.digest();
  };

  return {
    userId: () => new Uint8Array(mac("user", "owner")),

    // What the store holds: encrypted, and any change from outside shows.
    close(value) {
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", keys.store, nonce);
      const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]);
    },
    open(bytes) {
      try {
        const cipher = crypto.createDecipheriv("aes-256-gcm", keys.store, bytes.subarray(0, 12), { authTagLength: 16 });
        cipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"));
      } catch {
        return null;
      }
    },

    // A signed note for the page to hold: a session, or a ticket to add one device. kind keeps one from passing as the other.
    sign(kind, value) {
      const head = b64(JSON.stringify(value));
      return `${head}.${b64(mac("note", kind, head))}`;
    },
    read(kind, note) {
      if (typeof note !== "string" || note.length > 2000) return null;
      const [head, tag, more] = note.split(".");
      if (!head || !tag || more !== undefined || !same(plain(tag), mac("note", kind, head)) || b64(plain(tag)) !== tag) return null;
      return JSON.parse(plain(head).toString("utf8"));
    },

    // Challenges carry their own time and proof, so handing one out stores nothing. context ties it to what it was made for.
    challenge(context, now) {
      const head = Buffer.alloc(CHALLENGE_HEAD);
      head.writeUIntBE(now, 0, 6);
      crypto.randomFillSync(head, 6);
      return new Uint8Array(Buffer.concat([head, mac("challenge", context, head)]));
    },
    // Gives the time it was made, or null.
    challengeTime(context, challenge) {
      const bytes = plain(challenge);
      if (bytes.length !== CHALLENGE_HEAD + 32 || b64(bytes) !== challenge) return null;
      const head = bytes.subarray(0, CHALLENGE_HEAD);
      return same(bytes.subarray(CHALLENGE_HEAD), mac("challenge", context, head)) ? head.readUIntBE(0, 6) : null;
    },
  };
}
