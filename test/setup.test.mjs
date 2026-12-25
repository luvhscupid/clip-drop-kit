import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SECRET = "GOCSPX-pretend-0123456789";
const KEY = `AIza${"x".repeat(35)}`;
const OLD = `export default { owner: "Old", apiKey: "AIza${"o".repeat(35)}", folderId: "oldfolder12345", siteUrl: "https://old.github.io/clip-drop", clientId: "1-old.apps.googleusercontent.com", server: "https://theirs.vercel.app/api" };\n`;

// A copy of the project with somebody else's settings in it, on a computer of its own.
function copy({ origin = "https://github.com/Sam/clip-drop.git" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "clip-drop-setup-"));
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  for (const part of ["docs", "uploader", "setup", "server/api", "build.mjs"]) fs.cpSync(path.join(ROOT, part), path.join(repo, part), { recursive: true });
  fs.writeFileSync(path.join(repo, "docs/config.js"), OLD);
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("remote", "add", "origin", origin);
  git("add", ".");
  fs.mkdirSync(path.join(root, "Downloads"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "npx"), `#!/bin/sh\necho "$@" >> "${root}/npx.txt"\ncat >> "${root}/npx.txt"\necho >> "${root}/npx.txt"\n`, { mode: 0o755 });
  const run = (args, world = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", new URL("setup-preload.mjs", import.meta.url).href, "setup/setup.mjs", ...args], { cwd: repo, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, APPDATA: path.join(root, "app"), HOME: root, USERPROFILE: root, SETUP_WAIT: "0", WORLD: JSON.stringify(world) } });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (said += data));
    child.on("close", (code) => resolve({ code, said }));
  });
  const read = (name) => fs.readFileSync(path.join(repo, name), "utf8");
  const download = (web, name = "client_secret_1.json") => fs.writeFileSync(path.join(root, "Downloads", name), JSON.stringify({ web: { client_id: "5-mine.apps.googleusercontent.com", client_secret: SECRET, project_id: "p1", javascript_origins: ["https://sam.github.io"], redirect_uris: ["http://127.0.0.1:53682"], ...web } }));
  return { root, repo, run, read, git, download };
}

test("begin takes out every value of the copy it came from", async () => {
  const { run, read } = copy();
  const { code, said } = await run(["begin", "Sam"]);
  assert.equal(code, 0, said);
  const config = read("docs/config.js");
  assert.ok(!/Old|old\.|oldfolder|theirs|AIza/.test(config), config);
  assert.ok(config.includes('siteUrl: "https://sam.github.io/clip-drop"'), "in small letters, as browsers send it");
  assert.ok(read("docs/index.html").includes("<title>Sam's clips</title>"));
  assert.ok(said.includes("Authorized JavaScript origin: https://sam.github.io\n"));
});

test("nothing goes on while the settings are for another page", async () => {
  const { run } = copy();
  for (const step of [["key", KEY], ["client"], ["check"], ["server", "mine.vercel.app"], ["vercel"], ["finish"]]) {
    const { code, said } = await run(step);
    assert.equal(code, 1);
    assert.match(said, /docs\/config\.js is for https:\/\/old\.github\.io/, step[0]);
  }
});

test("another clip-drop on this computer is left alone", async () => {
  const { run, root } = copy();
  fs.mkdirSync(path.join(root, "app/clip-drop"), { recursive: true });
  fs.writeFileSync(path.join(root, "app/clip-drop/config.json"), '{"siteUrl":"https://else.github.io/clip-drop","folderId":"theirfolder1"}');
  const { code, said } = await run(["begin", "Sam"]);
  assert.equal(code, 1);
  assert.match(said, /belongs to another clip-drop page/);
});

test("the client file is checked, put away, and its secret shown to nobody", async () => {
  const { run, read, root, download } = copy();
  await run(["begin", "Sam"]);
  download({ javascript_origins: ["https://sam.github.io/clip-drop"], redirect_uris: [] });
  const wrong = await run(["client"]);
  assert.equal(wrong.code, 1);
  assert.match(wrong.said, /origins must hold https:\/\/sam\.github\.io; Authorized redirect URIs must hold http:\/\/127\.0\.0\.1:53682/);
  download({});
  const right = await run(["client"]);
  assert.equal(right.code, 0, right.said);
  assert.deepEqual(fs.readdirSync(path.join(root, "Downloads")), []);
  assert.ok(read("docs/config.js").includes('clientId: "5-mine.apps.googleusercontent.com"'));

  fs.writeFileSync(path.join(root, "repo/docs/config.js"), read("docs/config.js").replace('folderId: ""', 'folderId: "myfolder12345"'));
  const sent = await run(["vercel"]);
  assert.equal(sent.code, 0, sent.said);
  const npx = fs.readFileSync(path.join(root, "npx.txt"), "utf8");
  assert.match(npx, new RegExp(`env add GOOGLE_CLIENT_SECRET --environment production --sensitive --force --yes\n${SECRET}\n`));
  assert.match(npx, /env add PAGE_PATH [^\n]+\n\/clip-drop\n/);
  assert.ok(![wrong, right, sent].some(({ said }) => said.includes(SECRET)));
});

test("a secret in git is found", async () => {
  const { run, download, repo, git } = copy();
  await run(["begin", "Sam"]);
  download({});
  await run(["client"]);
  assert.equal((await run(["check", "secrets"])).code, 0);
  fs.writeFileSync(path.join(repo, "docs/oops.txt"), `x ${SECRET}`);
  git("add", ".");
  assert.match((await run(["check", "secrets"])).said, /git holds a secret in docs\/oops\.txt/);
});

test("only this page's own server is taken", async () => {
  const { run, read } = copy();
  await run(["begin", "Sam"]);
  for (const [address, why] of [["theirs.vercel.app", /somebody else's server/], ["locked.vercel.app", /asks for a sign-in/], ["none.vercel.app", /isn't a clip-drop server/]]) {
    assert.match((await run(["server", address])).said, why);
    assert.ok(read("docs/config.js").includes('server: ""'));
  }
  assert.match((await run(["server", "mine.vercel.app"], { ready: false })).said, /no Google secret yet/);
  assert.equal((await run(["server", "https://mine.vercel.app/"])).code, 0);
  assert.ok(read("docs/config.js").includes('server: "https://mine.vercel.app/api"'));
  assert.match((await run(["finish"])).said, /no phone is in yet/);
  assert.equal((await run(["finish"], { setUp: true })).code, 0);
});

test("check says what is wrong, and passes when all is well", async () => {
  const { run, read, root } = copy();
  await run(["begin", "Sam"]);
  await run(["key", KEY]);
  assert.match((await run(["check", "settings"])).said, /no folderId, clientId/);
  fs.writeFileSync(path.join(root, "repo/docs/config.js"), read("docs/config.js").replace('folderId: ""', 'folderId: "myfolder12345"').replace('clientId: ""', 'clientId: "5-mine.apps.googleusercontent.com"'));
  const files = { "/clip-drop/config.js": OLD, "/clip-drop/": "<title>Sam's clips</title>" };
  assert.match((await run(["check", "page"], { files })).said, /still has other settings/);
  files["/clip-drop/config.js"] = read("docs/config.js");
  assert.match((await run(["check", "key"], { keyAnywhere: true })).said, /works on other websites/);
  assert.match((await run(["check", "key"], { keyOpensAll: true })).said, /opens YouTube/);
  const { code, said } = await run(["check"], { files });
  assert.equal(code, 0, said);
});

test("no page or server address of somebody is fixed in the code", () => {
  const list = execFileSync("git", ["ls-files", "docs", "server", "uploader", "setup", "obs"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter((file) => file && file !== "docs/config.js" && !/vendor|\/test\/|woff2/.test(file));
  for (const file of list) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), "utf8"), /[\w-]+\.vercel\.app|https:\/\/[\w-]+\.github\.io|AIza[\w-]{20}|\d-\w+\.apps\.googleusercontent/, file);
});
