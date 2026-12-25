// The owner's way in, instead of Google's window. The iPhone uses a passkey (Face ID). On the PC up to two browsers are
// remembered: each holds a key that scripts can use but not read, let in once from the iPhone. A small server on Vercel checks either one
// and gives this page a Google pass that lasts an hour, kept in memory only.
const RENEW = 2 * 60_000; // get a new pass when less than this is left
const STALE = 4 * 60_000; // options fetched ahead are good for five minutes at the server
const SCOPES = "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/youtube.upload";

export const words = {
  cancelled: "Face ID was closed. Try again.",
  already_here: "This device already has the passkey.",
  no_passkeys: "This browser can't use passkeys. Open the page in Safari on your iPhone.",
  offline: "No connection to the sign-in server. Check your internet and try again.",
  signed_out: "Your hour is up. Reload the page.",
  passkey_again: "Use Face ID once more to change this.",
  phone_only: "Only your iPhone can change the devices.",
  unknown_passkey: "This passkey isn't the one of your iPhone.",
  bad_passkey: "The passkey check didn't pass. Try again.",
  bad_challenge: "That took too long or was used already. Try again.",
  other_device: "Use the passkey of the phone you're holding, not one from another device.",
  not_a_phone: "This step is for your iPhone. Open the link there.",
  unknown_pc: "This browser isn't let in yet. Let it in from your iPhone.",
  bad_pc: "This browser's key didn't fit. Let it in again from your iPhone.",
  pc_moved_on: "This browser has to be let in again from your iPhone. If you didn't reset or copy this browser, somebody may have used a copy of it: check your devices.",
  pcs_full: "Two browsers on your PC are in already. Take one out first.",
  no_store: "This browser can't remember you. Use a normal window, not a private one.",
  link_over: "This code has run out. Make a new one on your PC.",
  full: "An iPhone is set up already. If you lost it, start over with Google.",
  not_owner: "That Google account doesn't own the clips. Use the one your clips are in.",
  drive_box: "Tick the Google Drive box in Google's window, or this page can't change clips.",
  again: "Google wants to ask you once more. Tap the button again.",
  google_refused: "Google did not let you in. Try again.",
  google_closed: "Google's window was closed or blocked. Allow pop-ups for this page, then try again.",
  google_gone: "Google has ended the access. Connect Google again.",
  google_down: "Google isn't answering. Try again in a minute.",
  wrong_secret: "The Google secret in Vercel doesn't fit. Put it in again.",
  not_ready: "The sign-in server isn't set up yet.",
  slow_down: "Too many tries. Wait a minute.",
  busy: "The sign-in server is busy. Try again.",
  wrong_site: "The sign-in server only answers the real clip-drop page.",
  bad_request: "Something went wrong on this page. Reload it.",
  trouble: "Something went wrong at the sign-in server. Try again in a minute.",
};
const said = (code) => Object.assign(new Error(words[code] ?? words.trouble), { plain: true, code }); // fit for the screen

const toText = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const toBytes = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (letter) => letter.charCodeAt(0));
const ids = (list = []) => list.map((one) => ({ ...one, id: toBytes(one.id), type: "public-key" }));

// Google's pop-up with a one-time code for the server. Call googleReady() first: phones block a window that opens late.
let library;
export const googleReady = () => (library ??= new Promise((resolve, reject) => {
  if (globalThis.google?.accounts?.oauth2) return resolve();
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.onload = () => resolve();
  script.onerror = () => {
    library = undefined;
    reject(said("google_down"));
  };
  document.head.append(script);
}));
const googleCode = (clientId) => new Promise((resolve, reject) => {
  google.accounts.oauth2.initCodeClient({
    client_id: clientId,
    scope: SCOPES,
    ux_mode: "popup",
    callback: ({ code }) => (code ? resolve(code) : reject(said("google_refused"))),
    error_callback: () => reject(said("google_closed")),
  }).requestCode();
});

export const isPhone = () => /iPhone|iPad|iPod|Android/.test(globalThis.navigator?.userAgent ?? "");

// Its name on the owner's screens. Edge and Opera also say Chrome, so they come first.
export const browserName = (navigator = globalThis.navigator) => (navigator?.brave ? "Brave" : [["Firefox", /Firefox\//], ["Edge", /Edg\//], ["Opera", /OPR\//], ["Chrome", /Chrome\//], ["Safari", /Safari\//]].find(([, sign]) => sign.test(navigator?.userAgent ?? ""))?.[0]);

// Where the PC's key lives. IndexedDB can keep a key without ever showing it to a script.
const keptKey = (() => {
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open("clip-drop owner", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pc");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const run = async (mode, what) => {
    const base = await open();
    try {
      return await new Promise((resolve, reject) => {
        const work = base.transaction("pc", mode);
        const request = what(work.objectStore("pc"));
        work.oncomplete = () => resolve(request.result);
        work.onerror = work.onabort = () => reject(work.error);
      });
    } finally {
      base.close();
    }
  };
  return { get: () => run("readonly", (store) => store.get("key")), set: (value) => run("readwrite", (store) => store.put(value, "key")) };
})();
// One tab at a time: each sign-in changes the step the next one needs.
const oneByOne = (run) => (globalThis.navigator?.locks ? navigator.locks.request("clip-drop pc", run) : run());

export function makeDoor({ server, clientId, phone = isPhone(), kept = keptKey, name = browserName(), origin = globalThis.location?.origin, fetch = globalThis.fetch.bind(globalThis), credentials = globalThis.navigator?.credentials, askGoogle = googleCode, now = Date.now }) {
  let session = null;
  let sessionEnds = 0;
  let google = null; // { token, until, youtube }
  let ahead = null; // sign-in options fetched before the tap
  let place = null; // what is needed to make the iPhone's passkey
  let renewing = null;

  const ask = async (what, more) => {
    let answer;
    let body;
    try {
      answer = await fetch(server, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ do: what, ...more }) });
      body = await answer.json();
    } catch {
      throw said("offline");
    }
    if (answer.ok) return body;
    if (body.error === "signed_out") leave();
    throw said(body.error);
  };
  const leave = () => {
    session = google = null;
    sessionEnds = 0;
  };
  const take = (pass) => (google = pass && { token: pass.token, until: now() + pass.expiresIn * 1000, youtube: pass.youtube });
  const enter = (answer) => {
    session = answer.session;
    sessionEnds = now() + answer.sessionFor * 1000;
    take(answer.google);
    return { device: answer.device };
  };

  /* ---- the iPhone ---- */
  const prompt = async (run) => {
    if (!credentials?.get || !credentials.create) throw said("no_passkeys");
    try {
      return await run();
    } catch (error) {
      if (error.plain) throw error;
      throw said(error.name === "InvalidStateError" ? "already_here" : error.name === "NotAllowedError" || error.name === "AbortError" ? "cancelled" : "bad_passkey");
    }
  };
  const base = (made, response) => ({ id: made.id, rawId: toText(made.rawId), type: made.type, authenticatorAttachment: made.authenticatorAttachment ?? undefined, clientExtensionResults: made.getClientExtensionResults(), response });
  // Tells the device to forget a passkey the server won't take, where the browser can.
  const forget = (options, id) => globalThis.PublicKeyCredential?.signalUnknownCredential?.({ rpId: options.rp?.id ?? options.rpId, credentialId: id })?.catch?.(() => {});
  const phoneIn = async () => {
    if (!ahead || now() - ahead.at > STALE) await door.prepare();
    const { options } = ahead;
    ahead = null;
    const made = await prompt(() => credentials.get({ publicKey: { ...options, challenge: toBytes(options.challenge), allowCredentials: ids(options.allowCredentials) } }));
    const { clientDataJSON, authenticatorData, signature, userHandle } = made.response;
    try {
      return enter(await ask("sign-in", { response: base(made, { clientDataJSON: toText(clientDataJSON), authenticatorData: toText(authenticatorData), signature: toText(signature), userHandle: userHandle ? toText(userHandle) : undefined }) }));
    } catch (error) {
      if (error.code === "unknown_passkey") forget(options, made.id);
      throw error;
    }
  };

  /* ---- the PC ---- */
  const ec = { name: "ECDSA", namedCurve: "P-256" };
  const store = async (run) => {
    try {
      return await run();
    } catch {
      throw said("no_store");
    }
  };
  const newKey = async () => {
    const pair = await crypto.subtle.generateKey(ec, false, ["sign", "verify"]); // false: nobody can read the private half, this page included
    const publicKey = toText(await crypto.subtle.exportKey("raw", pair.publicKey));
    await store(() => kept.set({ key: pair.privateKey, publicKey, step: "" }));
    globalThis.navigator?.storage?.persist?.().catch(() => {}); // asks the browser not to clear it when space runs low
    return publicKey;
  };
  const pcIn = () => oneByOne(async () => {
    const mine = await store(() => kept.get());
    if (!mine) throw said("unknown_pc");
    const { challenge } = await ask("pc-challenge");
    const words = new TextEncoder().encode(["clip-drop pc v1", origin, challenge, mine.step].join("\n"));
    const signature = toText(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, mine.key, words));
    const answer = await ask("pc-sign-in", { publicKey: mine.publicKey, challenge, step: mine.step, signature, name });
    await store(() => kept.set({ ...mine, step: answer.step }));
    return enter(answer);
  });

  const fromGoogle = async (more) => ask("google", { code: await askGoogle(clientId), ...more });

  const door = {
    phone,
    // { ready: the server has its Google secret, setUp: the iPhone is in }
    status: () => ask("status"),
    signedIn: () => Boolean(session && now() < sessionEnds),
    needsGoogle: () => Boolean(door.signedIn() && !google),
    canYouTube: () => Boolean(google?.youtube),

    // iPhone, before the tap: with the options at hand Face ID can open at once.
    async prepare() {
      const { options } = await ask("sign-in-options");
      ahead = { options, at: now() };
    },
    // PC: silent, nothing shows. iPhone: opens Face ID; on "cancelled" show a button that calls this again.
    // "unknown_pc", "pc_moved_on", "bad_pc": this browser isn't let in, send the owner to keys/.
    signIn: () => (phone ? phoneIn() : pcIn()),
    signOut: leave,

    // Google's token for Drive and YouTube, good for at least two more minutes. The PC comes back in by itself after an hour.
    async pass() {
      if (!door.signedIn()) {
        if (phone) throw said("signed_out");
        await pcIn();
      }
      if (!google) throw said("google_gone");
      if (google.until - now() < RENEW) {
        renewing ??= ask("token", { session }).then(({ google: fresh }) => take(fresh)).finally(() => (renewing = null));
        await renewing;
      }
      return google.token;
    },

    /* ---- setting up. Each is one tap; makePasskey is a tap of its own, because Face ID wants one ---- */
    // On the PC this gives { link, qr, expiresIn } for the iPhone, and the PC gets in with it. On an iPhone it is ready for makePasskey.
    async connectGoogle({ startOver = false } = {}) {
      const answer = await fromGoogle({ startOver, ...(!phone && { pc: await newKey(), name }) });
      place = { ticket: answer.ticket };
      return answer;
    },
    async reconnectGoogle() {
      take((await fromGoogle({ session })).google);
    },
    // What a link opened on this device wants: "pair", "approve" or null.
    linkIn: (hash) => /^#(pair|approve)=[\w.-]+$/.exec(hash)?.[1] ?? null,
    async join(hash) {
      const ticket = hash.slice("#pair=".length);
      place = { ticket, ...(await ask("enrol-options", { ticket })) };
    },
    async makePasskey() {
      const { ticket } = place ?? {};
      if (!ticket) throw said("link_over");
      if (!place.options) Object.assign(place, await ask("enrol-options", { ticket }));
      const { options } = place;
      place.options = null; // good for one try
      const made = await prompt(() => credentials.create({ publicKey: { ...options, challenge: toBytes(options.challenge), user: { ...options.user, id: toBytes(options.user.id) }, excludeCredentials: ids(options.excludeCredentials) } }));
      const { clientDataJSON, attestationObject } = made.response;
      try {
        const answer = await ask("enrol", { ticket, response: base(made, { clientDataJSON: toText(clientDataJSON), attestationObject: toText(attestationObject), transports: made.response.getTransports?.() ?? [] }) });
        place = null;
        return { ...enter(answer), pcToo: answer.pcToo };
      } catch (error) {
        if (!["offline", "trouble"].includes(error.code)) forget(options, made.id); // on those two the server may have kept it
        throw error;
      }
    },

    /* ---- letting a PC in later ---- */
    askPc: async () => ask("pc-ask", { publicKey: await newKey(), name }), // on the PC: { link, qr, code, expiresIn }
    async pcLetIn() {
      const mine = await store(() => kept.get());
      return Boolean(mine && (await ask("pc-in", { publicKey: mine.publicKey })).in);
    },
    lookPc: (hash) => ask("pc-look", { request: hash.slice("#approve=".length) }), // on the iPhone: { code, name }, the code the same as on the PC
    // "pcs_full": two are in already, removePc one of them and call this again.
    approvePc: (hash) => ask("pc-approve", { session, request: hash.slice("#approve=".length) }),

    /* ---- looking after the devices. The last two and approvePc want a Face ID from the last five minutes: on "passkey_again" call signIn() and repeat ---- */
    devices: async () => (await ask("devices", { session })).devices, // [{ slot: "pc" or "phone", id, name, addedAt, usedAt, here }]
    removePc: (id) => ask("remove-pc", { session, id }),
    async cutOff() {
      const answer = await ask("cut-off", { session });
      leave();
      return answer; // googleToo false: also remove clip-drop at myaccount.google.com/connections
    },
  };
  return door;
}
