// Loaded into uploader/post.mjs by the tests: a pretend Google, no sounds or clipboard, and waits that pass at once.
// FAKE_ANSWERS: { step: ["503", "network", "403:reason", "ok", ...] }, one for each request of that kind, then "ok".
import child_process from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { PassThrough } from "node:stream";
import timers from "node:timers/promises";

const record = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(entry) + "\n");
const answers = JSON.parse(process.env.FAKE_ANSWERS || "{}");
let skipped = 0;
const now = Date.now;
Date.now = () => now() + skipped;
timers.setTimeout = async (ms) => {
  skipped += ms;
  await new Promise((resolve) => setTimeout(resolve, 2));
};

const got = new Map(); // session: bytes so far
globalThis.fetch = async (url, init) => {
  const { host, pathname } = new URL(url);
  const { method } = init;
  const step = host.startsWith("oauth2") ? "token"
    : method === "PUT" ? (pathname.includes("tube") ? "tube-put" : "drive-put")
    : pathname.endsWith("/permissions") ? "public"
    : pathname.includes("/youtube/") ? "tube-start"
    : pathname.startsWith("/upload/drive") ? "drive-start"
    : method === "PATCH" ? "tie" : "place";
  const range = init.headers?.["content-range"];
  record({ step, range, url: String(url), body: step.endsWith("put") ? undefined : String(init.body), length: init.headers?.["x-upload-content-length"], token: init.headers?.authorization });
  const answer = answers[step]?.shift() ?? "ok";
  if (answer === "network") throw new TypeError("fetch failed");
  if (answer === "die") process.kill(process.pid, "SIGKILL");
  if (answer.startsWith("clip:")) { // another clip is saved in the middle of this
    fs.writeFileSync(`${process.env.APPDATA}/clip-drop/queue/9999999999999-1.json`, JSON.stringify({ id: "9999999999999-1", clip: answer.slice(5), added: Date.now(), privacy: "unlisted", title: "", kids: false }));
  } else if (answer !== "ok") {
    const [status, reason] = answer.split(":");
    return Response.json({ error: { message: reason, errors: [{ reason }] } }, { status: Number(status) });
  }
  if (step === "token") return Response.json({ access_token: "at", scope: process.env.FAKE_SCOPE ?? "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/youtube.upload" });
  if (step.endsWith("start")) return new Response(null, { headers: { location: `https://www.googleapis.com/session/${step}/${Math.random()}` } });
  if (step.endsWith("put")) {
    const [, first, last, size] = /bytes (?:(\d+)-(\d+)|\*)\/(\d+)/.exec(range);
    if (first) got.set(pathname, Number(last) + 1);
    if (first !== undefined) fs.appendFileSync(`${process.env.APPDATA}/${step}`, init.body);
    if (got.get(pathname) === Number(size)) return Response.json({ id: step === "tube-put" ? "abcdefghijk" : "page1" });
    return new Response(null, { status: 308, headers: got.get(pathname) ? { range: `bytes=0-${got.get(pathname) - 1}` } : {} });
  }
  return Response.json({ id: "page1" });
};

const real = child_process.spawn;
child_process.spawn = (cmd, args, options) => {
  if (/ffmpeg|ffprobe/.test(cmd) && !process.env.FAKE_NO_FFMPEG) return real(cmd, args, options);
  const child = new EventEmitter();
  if (/ffmpeg|ffprobe/.test(cmd)) {
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(() => child.emit("error", Object.assign(new Error("not there"), { code: "ENOENT" })));
    return child;
  }
  const input = [];
  child.stdin = new PassThrough();
  child.stdin.on("data", (chunk) => input.push(chunk)).on("end", () => {
    const script = args.at(-1) ?? "";
    record({ did: cmd === "clip.exe" ? `link ${Buffer.concat(input)}` : `${script.includes("Hand") ? "failure" : "ready"} sound x${script.split("Play()").length - 1}` });
    child.emit("close", 0);
  });
  return child;
};
