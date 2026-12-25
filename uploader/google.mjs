// What both uploaders share: the files in %APPDATA%\clip-drop, sounds, the sign-in, and sending in pieces.
import child_process from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import timers from "node:timers/promises";

const sleep = (ms) => timers.setTimeout(ms);
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FILES_URL = "https://www.googleapis.com/drive/v3/files";

export const appFile = (name) => path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "clip-drop", name);
// The BOM strip is for hand-written files: Notepad and PowerShell add one.
export const readJson = (name) => JSON.parse(fs.readFileSync(appFile(name), "utf8").replace(/^\uFEFF/, ""));
export const writeJson = (name, value) => fs.writeFileSync(appFile(name), JSON.stringify(value, null, 2), { mode: 0o600 }); // for this user only, where the system knows that

export function log(line) {
  try {
    fs.mkdirSync(path.dirname(appFile("log.txt")), { recursive: true });
    fs.appendFileSync(appFile("log.txt"), `${new Date().toISOString()} ${line.replace(/[\r\n]+/g, " ")}\n`);
  } catch (err) {
    console.error(`could not write log.txt: ${err.message}`);
  }
}

export function run(cmd, args, { input, hidden = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = child_process.spawn(cmd, args, { windowsHide: hidden, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
    child.stdin.on("error", () => {}); // a dead child already rejects above
    child.stdin.end(input); // powershell.exe can hang on an open stdin
  });
}

// Play() returns at once, so the process has to stay alive while the sound plays.
export const sound = (name, times = 1) =>
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[System.Media.SystemSounds]::${name}.Play(); Start-Sleep -Milliseconds 1500${times > 1 ? `; [System.Media.SystemSounds]::${name}.Play(); Start-Sleep -Milliseconds 1500` : ""}`])
    .catch(() => {});

// One try: the response, if one came, and what to report if it is no good.
async function request(url, init) {
  try {
    const res = await globalThis.fetch(url, init);
    return { res, problem: `HTTP ${res.status}` };
  } catch (err) {
    return { problem: err.cause?.code ?? err.message };
  }
}

// The error for an answer that another try cannot fix.
async function refusal(what, res) {
  const { error } = await res.json().catch(() => ({}));
  const facts = { status: res.status, reason: error?.errors?.[0]?.reason ?? error };
  if (res.status === 400 && error === "invalid_grant") return Object.assign(new Error("sign-in lost (invalid_grant): run login again"), facts);
  return Object.assign(new Error(`${what} answered ${res.status}: ${error?.message ?? error ?? "no details"}`), facts);
}

// Network errors and 5xx: 3 tries in total, 1 s then 2 s apart.
export async function send(url, init) {
  const what = new URL(url).pathname; // no query: the upload session id stays out of the log
  for (let attempt = 1; ; attempt++) {
    const { res, problem } = await request(url, init);
    if (res?.ok) return res;
    if (res && res.status < 500) throw await refusal(what, res);
    if (attempt === 3) throw Object.assign(new Error(`${what} failed after 3 tries: ${problem}`), { again: true });
    await sleep(attempt * 1000);
  }
}

const CHUNK = 8 * 1024 * 1024; // Drive takes multiples of 256 KiB, except for the last piece

// Sends the clip through the resumable session one piece at a time. After a network error or 5xx,
// Drive is asked which byte it wants next; 3 failures without that byte moving on end the upload.
// ask: a session from an earlier run is asked first how far it got. busy(): true stops between two pieces, and gives null.
// shortcut: a 308 that confirms nothing new is not counted, cap those if Drive is ever seen repeating them.
export async function putChunks(url, file, size, { ask = false, busy = () => false } = {}) {
  const what = new URL(url).pathname;
  const fd = fs.openSync(file, "r");
  try {
    let offset = 0;
    let failures = 0;
    let askStatus = ask;
    for (;;) {
      if (busy()) return null;
      let body;
      let range = `bytes */${size}`;
      if (!askStatus) {
        const buffer = Buffer.alloc(Math.min(CHUNK, size - offset));
        body = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, offset));
        range = `bytes ${offset}-${offset + body.length - 1}/${size}`;
      }
      // manual: Drive's 308 means "send more", it is not a redirect to follow
      const { res, problem } = await request(url, { method: "PUT", headers: { "content-range": range }, body, redirect: "manual" });
      if (res?.ok) return res;
      askStatus = res?.status !== 308;
      if (!askStatus) {
        const next = Number(res.headers.get("range")?.split("-")[1] ?? -1) + 1; // no Range: nothing arrived
        if (next > offset) failures = 0;
        offset = next;
        continue;
      }
      if (res && res.status < 500) throw await refusal(what, res);
      if (++failures === 3) throw Object.assign(new Error(`${what} failed after 3 tries: ${problem}`), { again: true });
      await sleep(failures * 1000);
    }
  } finally {
    fs.closeSync(fd);
  }
}

// The file Google gives for the client: of the kind "Desktop app", or "Web application", which only comes back to an address it knows.
export function readClient() {
  const { installed, web } = readJson("client.json");
  if (installed) return { ...installed, back: { port: 0 } };
  const back = web?.redirect_uris?.find((one) => /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(one));
  if (!back) throw new Error("client.json holds no redirect address like http://127.0.0.1:53682: add it to the client in Google Cloud and download again");
  return { ...web, back: { port: Number(new URL(back).port), address: back } };
}

export async function getToken(params) {
  const { client_id, client_secret } = readClient();
  const res = await send(TOKEN_URL, { method: "POST", body: new URLSearchParams({ client_id, client_secret, ...params }) });
  return res.json();
}

export const postJson = (url, token, body, headers) =>
  send(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8", ...headers },
    body: JSON.stringify(body),
  });

export const makePublic = (id, token) => postJson(`${FILES_URL}/${id}/permissions`, token, { type: "anyone", role: "reader" });
