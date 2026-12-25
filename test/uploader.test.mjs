import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../uploader/upload.mjs", import.meta.url));
const PRELOAD = new URL("./preload.mjs", import.meta.url).href;
const SITE = "https://me.github.io/clip-drop";

// A throwaway APPDATA plus one uploader process inside it.
function start(arg, { config = { folderId: "folder1", siteUrl: SITE }, step = "", fail = "", puts = "", data = "clip-bytes", life = "", client = { installed: { client_id: "cid", client_secret: "fake" } } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "clip-drop-"));
  const dir = path.join(root, "clip-drop");
  fs.mkdirSync(dir);
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write("client.json", client);
  write("token.json", { refresh_token: "rt" });
  write("config.json", config);
  const clip = path.join(root, "clip.mp4");
  fs.writeFileSync(clip, data);
  const fakeLog = path.join(root, "calls.jsonl");

  const child = spawn(process.execPath, ["--import", PRELOAD, CLI, arg ?? clip], {
    env: { ...process.env, APPDATA: root, FAKE_LOG: fakeLog, FAKE_STEP: step, FAKE_FAIL: fail, FAKE_PUTS: puts, FAKE_TOKEN_LIFE: life },
  });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  const done = new Promise((resolve) => child.on("close", resolve)).then((code) => {
    const calls = fs.readFileSync(fakeLog, "utf8").trim().split("\n").map(JSON.parse);
    const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
    return { code, out, clip, read, requests: calls.filter((c) => c.step), spawns: calls.filter((c) => c.cmd) };
  });
  return { child, done };
}

const soundOf = (run) => run.spawns.filter((s) => s.cmd === "powershell.exe");

test("upload sends the clip, makes it public, copies the link and plays a sound", async () => {
  const run = await start().done;
  const link = `${SITE}/?v=clip1`;

  assert.equal(run.code, 0);
  assert.deepEqual(run.requests.map((r) => r.step), ["token", "init", "put", "token", "perm"]);
  assert.deepEqual(JSON.parse(run.requests[1].body), { name: "clip.mp4", parents: ["folder1"] });
  assert.equal(run.requests[2].body, "clip-bytes");
  assert.deepEqual(JSON.parse(run.requests[4].body), { type: "anyone", role: "reader" });
  assert.deepEqual(run.spawns.map((s) => [s.cmd, s.hidden]), [["clip.exe", true], ["powershell.exe", true]]);
  assert.equal(run.spawns[0].input, link);
  assert.equal(run.out.trim(), link);
  assert.match(run.read("log.txt"), /OK .*clip\.mp4 -> /);
});

test("failures exit 1, log, play a different sound and keep the clip", async () => {
  const [ok, expired, network, server] = await Promise.all([
    start().done,
    start(undefined, { step: "token", fail: "invalid_grant" }).done,
    start(undefined, { step: "put", fail: "network" }).done,
    start(undefined, { step: "perm", fail: "503" }).done,
  ]);
  for (const run of [expired, network, server]) {
    assert.equal(run.code, 1);
    assert.equal(soundOf(run).length, 1);
    assert.notDeepEqual(soundOf(run)[0].args, soundOf(ok)[0].args);
    assert.match(run.read("log.txt"), /FAILED /);
    assert.equal(fs.readFileSync(run.clip, "utf8"), "clip-bytes");
  }
  assert.match(expired.read("log.txt"), /run login again/);
  assert.equal(expired.requests.length, 1);
  assert.equal(network.requests.filter((r) => r.step === "put").length, 3);
  assert.equal(server.requests.filter((r) => r.step === "perm").length, 3);
});

// 8 MiB + 10, with a marked tail to show the second piece is read from the right place.
const BIG = Buffer.alloc(8388618);
BIG.write("tail-bytes", 8388608);
const FIRST = "bytes 0-8388607/8388618";
const TAIL = "bytes 8388608-8388617/8388618";
const ASK = "bytes */8388618";
const putsOf = (run) => run.requests.filter((r) => r.step === "put");

test("a big clip goes up in 8 MiB pieces, each from the byte Drive has", async () => {
  const cases = [
    ["308:8388607", [FIRST, TAIL]],
    ["308:4194303", [FIRST, "bytes 4194304-8388617/8388618"]],
    ["308,308:8388607", [FIRST, FIRST, TAIL]],
    ["308:8388607,503,308:8388607", [FIRST, TAIL, ASK, TAIL]],
    ["308:8388607,network,308:8388607", [FIRST, TAIL, ASK, TAIL]],
    ["308:8388607,network,200", [FIRST, TAIL, ASK]],
    ["503,308:8388607,503", [FIRST, ASK, TAIL, ASK]], // progress resets the failure count
  ];
  await Promise.all(cases.map(async ([puts, ranges]) => {
    const run = await start(undefined, { data: BIG, puts }).done;
    assert.equal(run.code, 0, puts);
    assert.deepEqual(putsOf(run).map((r) => r.range), ranges, puts);
    assert.equal(run.out.trim(), `${SITE}/?v=clip1`, puts);
    assert.equal(run.requests.at(-1).step, "perm", puts);
    for (const { range, bytes, body } of putsOf(run)) {
      const [, first, last] = range.match(/bytes (\d+)-(\d+)/) ?? [0, 0, -1];
      assert.equal(bytes, last - first + 1, `${puts}: ${range}`);
      if (range === TAIL) assert.equal(body, "tail-bytes", puts);
    }
  }));
});

test("a token that expires during the upload is replaced before the clip is made public", async () => {
  const link = `${SITE}/?v=clip1`;
  const [small, big] = await Promise.all([
    start(undefined, { life: "1" }).done,
    start(undefined, { data: BIG, puts: "308:8388607", life: "1" }).done,
  ]);
  assert.deepEqual(small.requests.map((r) => r.step), ["token", "init", "put", "token", "perm"]);
  assert.equal(small.requests[1].authorization, "Bearer at1");
  assert.equal(small.requests[4].authorization, "Bearer at2");
  assert.equal(small.spawns[0].input, link);
  assert.match(small.read("log.txt"), /OK /);
  assert.deepEqual(big.requests.map((r) => r.step), ["token", "init", "put", "put", "token", "perm"]);
  assert.equal(big.requests[5].authorization, "Bearer at2");
  for (const run of [small, big]) {
    assert.equal(run.code, 0);
    assert.equal(run.out.trim().split("\n").at(-1), link);
  }
});

test("chunk uploads and status queries carry no access token", async () => {
  const run = await start(undefined, { data: BIG, puts: "308:8388607,network,200" }).done;

  assert.equal(run.code, 0);
  assert.deepEqual(putsOf(run).map((r) => r.range), [FIRST, TAIL, ASK]);
  for (const put of putsOf(run)) assert.equal(put.authorization, null);
});

test("chunk uploads give up after 3 failures without progress, or at once on a 4xx", async () => {
  const cases = [
    ["network,network,network", ["bytes 0-9/10", "bytes */10", "bytes */10"], /FAILED .*after 3 tries/],
    ["503,308,503,308,503", ["bytes 0-9/10", "bytes */10", "bytes 0-9/10", "bytes */10", "bytes 0-9/10"], /FAILED .*HTTP 503/],
    ["404", ["bytes 0-9/10"], /FAILED .*404/],
  ];
  await Promise.all(cases.map(async ([puts, ranges, line]) => {
    const run = await start(undefined, { puts }).done;
    assert.equal(run.code, 1, puts);
    assert.deepEqual(putsOf(run).map((r) => r.range), ranges, puts);
    assert.match(run.read("log.txt"), line, puts);
    assert.equal(soundOf(run).length, 1, puts);
    assert.equal(fs.readFileSync(run.clip, "utf8"), "clip-bytes", puts);
  }));
});

test("an empty clip fails before any request", async () => {
  const run = await start(undefined, { data: "" }).done;

  assert.equal(run.code, 1);
  assert.match(run.read("log.txt"), /FAILED .*clip file is empty/);
  assert.equal(run.requests.length, 0);
});

test("a clipboard failure after the upload still logs the share link", async () => {
  const run = await start(undefined, { step: "clip.exe" }).done;

  assert.equal(run.code, 1);
  assert.match(run.read("log.txt"), /FAILED .*\?v=clip1/);
});

test("login uses PKCE with drive.file, saves the token and makes a public folder", async (t) => {
  const { child, done } = start("login", { config: { siteUrl: SITE } });
  t.after(() => child.kill());
  const first = await new Promise((resolve) => createInterface({ input: child.stdout }).once("line", resolve));
  const query = new URL(first).searchParams;

  assert.equal(query.get("scope"), "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/youtube.upload");
  assert.equal(query.get("code_challenge_method"), "S256");
  assert.ok(query.get("code_challenge"));
  assert.equal(query.get("access_type"), "offline");
  const redirect = query.get("redirect_uri");
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+$/);

  assert.equal((await fetch(`${redirect}/?code=forged&state=wrong`)).status, 404);
  await fetch(`${redirect}/?code=abc&state=${query.get("state")}`);
  const run = await done;

  assert.equal(run.code, 0);
  assert.equal(new URLSearchParams(run.requests[0].body).get("code"), "abc");
  assert.deepEqual(run.requests.map((r) => r.step), ["token", "folder", "perm"]);
  assert.deepEqual(JSON.parse(run.read("token.json")), { refresh_token: "rt-new" });
  assert.deepEqual(JSON.parse(run.read("config.json")), { siteUrl: SITE, folderId: "folder-new" });
});

test("login with a client of the kind Web application comes back to the address Google knows", async (t) => {
  const { child, done } = start("login", { config: { siteUrl: SITE }, client: { web: { client_id: "cid", client_secret: "fake", redirect_uris: ["http://127.0.0.1:53682"] } } });
  t.after(() => child.kill());
  const first = await new Promise((resolve) => createInterface({ input: child.stdout }).once("line", resolve));
  const query = new URL(first).searchParams;
  assert.equal(query.get("redirect_uri"), "http://127.0.0.1:53682");
  await fetch(`http://127.0.0.1:53682/?code=abc&state=${query.get("state")}`);
  const run = await done;
  assert.equal(run.code, 0);
  assert.equal(new URLSearchParams(run.requests[0].body).get("redirect_uri"), "http://127.0.0.1:53682");
});
