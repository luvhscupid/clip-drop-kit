// The one sealed file: which iPhone and which browsers on the PC may sign in, and Google's lasting access.
// Strangers must not be able to cause reads: the free store stops for the month after 10,000 of them.
import crypto from "node:crypto";
import { Refusal } from "./refusal.mjs";

const SPARE = 5; // reads a stranger can cause at once
const REFILL = 10 * 60_000; // and one more after this long

export const newMark = () => crypto.randomBytes(12).toString("base64url");
// Until Dec 23, 2026 there was room for one browser on the PC, kept as devices.pc.
const withRoom = (state) => {
  const { pc, ...devices } = state.devices;
  return pc ? { ...state, devices: { ...devices, pcs: [pc] } } : state;
};
const blank = () => ({ mark: newMark(), google: null, devices: {}, used: {} });

export function makeState({ storage, seal, now }) {
  let copy = null;
  let spare = SPARE;
  let filled = now();

  const read = async () => {
    const found = await storage.read();
    copy = withRoom((found && seal.open(found.bytes)) ?? blank()); // unreadable counts as empty: only the owner's Google sign-in can fill it again
    return { state: structuredClone(copy), tag: found?.tag ?? null };
  };

  return {
    fresh: async () => (await read()).state,
    peek: () => copy ?? blank(), // what this copy of the server remembers: never causes a read
    // Good enough to turn somebody away with, never to let anybody in. enough: says whether the copy at hand will do.
    async glance(enough = () => true) {
      if (copy && enough(copy)) return copy;
      const back = Math.floor((now() - filled) / REFILL);
      if (back > 0) {
        spare = Math.min(SPARE, spare + back);
        filled += back * REFILL;
      }
      if (spare < 1) return copy ?? blank();
      spare -= 1;
      await read();
      return copy;
    },
    // change() gets the newest state and may refuse. The write goes through only if nobody else wrote meanwhile.
    async update(change) {
      for (let tries = 0; tries < 6; tries++) {
        const { state, tag } = await read();
        const result = await change(state);
        for (const [what, until] of Object.entries(state.used)) if (until < now()) delete state.used[what];
        if (await storage.write(seal.close(state), tag)) {
          copy = state;
          return result;
        }
      }
      throw new Refusal(503, "busy");
    },
  };
}
