// The parts of the setup that handle ids, secrets and checks. SETUP-FOR-AGENTS.md says when to run which.
// Never prints the client secret or a token. They stay in the settings folder, outside this repository.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "../build.mjs";
import { siteName } from "../docs/site.mjs";
import { appFile, readClient, readJson, writeJson } from "../uploader/google.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONFIG = path.join(ROOT, "docs", "config.js");
const LOOPBACK = "http://127.0.0.1:53682";
const FIELDS = {
  owner: /^[^"\\<>&\r\n]{1,40}$/,
  apiKey: /^AIza[\w-]{30,}$/,
  folderId: /^[\w-]{10,}$/,
  siteUrl: /^https:\/\/[a-z0-9-]+\.github\.io(\/[\w.-]+)?$/,
  clientId: /^[\w-]+\.apps\.googleusercontent\.com$/,
  server: /^https:\/\/[a-z0-9.-]+\/api$/,
};
const stop = (text) => {
  throw Object.assign(new Error(text), { plain: true });
};
const say = (text) => console.log(text);

/* ---- docs/config.js ---- */
const HEAD = `// Served publicly. Only a referrer- and API-restricted browser key and public ids go here:
// never a client secret, a token or anything from the settings folder.
`;
const readConfig = () => Object.fromEntries([...fs.readFileSync(CONFIG, "utf8").matchAll(/(\w+):\s*"([^"]*)"/g)].map(([, name, value]) => [name, value]));
function writeConfig(values) {
  for (const [name, value] of Object.entries(values)) if (value && !FIELDS[name]?.test(value)) stop(`"${name}" can't be ${value.length > 60 ? "that" : `"${value}"`}. See FIELDS in setup/setup.mjs.`);
  const text = Object.keys(FIELDS).map((name) => `${name}: ${JSON.stringify(values[name] ?? "")}`).join(", ");
  fs.writeFileSync(CONFIG, `${HEAD}export default { ${text} };\n`);
  fs.writeFileSync(path.join(ROOT, "docs", "index.html"), build());
}

/* ---- this copy's own address, from where git pushes to ---- */
function ownPage() {
  const { stdout } = spawnSync("git", ["config", "--get", "remote.origin.url"], { cwd: ROOT, encoding: "utf8" });
  const [, user, repo] = /github\.com[/:]([\w-]+)\/([\w.-]+?)(?:\.git)?\s*$/.exec(stdout ?? "") ?? stop("git has no GitHub address named origin. Create the repository first.");
  const host = `${user.toLowerCase()}.github.io`; // browsers send the address in small letters
  return { user, repo, origin: `https://${host}`, siteUrl: `https://${host}${repo.toLowerCase() === host ? "" : `/${repo}`}` };
}
const own = () => {
  const config = readConfig();
  const page = ownPage();
  if (config.siteUrl !== page.siteUrl) stop(`docs/config.js is for ${config.siteUrl || "no page yet"}, but this repository is ${page.siteUrl}. Run: node setup/setup.mjs begin "First name"`);
  return { config, page };
};

/* ---- looking things up ---- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function ask(url, init) {
  try {
    const answer = await fetch(url, { redirect: "manual", cache: "no-store", ...init, signal: AbortSignal.timeout(15_000) });
    const text = await answer.text();
    let body = {};
    try { body = JSON.parse(text); } catch { /* a page, not data */ }
    return { status: answer.status, headers: answer.headers, text, body };
  } catch (error) {
    return { status: 0, headers: new Headers(), text: "", body: {}, trouble: error.cause?.code ?? error.message };
  }
}
// Every few seconds until it's right, for a minute and a half at most: Google, GitHub and Vercel all need a moment after a change.
async function until(look) {
  const wait = Number(process.env.SETUP_WAIT ?? 90);
  for (const ends = Date.now() + wait * 1000; ;) {
    const wrong = await look();
    if (!wrong || Date.now() >= ends) return wrong;
    await sleep(5000);
  }
}
// The server gives its answers only to the page it was set up for, so this tells our own from anybody else's.
const serverStatus = (address, origin) => ask(address, { method: "POST", headers: { "content-type": "application/json", origin }, body: '{"do":"status"}' });
async function serverWrong(address, origin) {
  const answer = await serverStatus(address, origin);
  if (answer.status === 401 || (answer.status >= 300 && answer.status < 400)) return "Vercel asks for a sign-in in front of it. Use the production address, not the one of a single deployment";
  if (!answer.status) return `no answer (${answer.trouble})`;
  if (answer.headers.get("access-control-allow-origin") !== origin) return answer.body.error ? "it belongs to another page: this is somebody else's server, or PAGE_ORIGIN is wrong" : `it isn't a clip-drop server (${answer.status})`;
  if (!answer.body.ready) return "it has no Google secret yet: run the vercel step, then deploy again";
  return null;
}

/* ---- the checks. Each gives null when all is well, or what is wrong ---- */
const FILES = "https://www.googleapis.com/drive/v3/files";
const checks = {
  async settings({ config }) {
    const missing = ["owner", "apiKey", "folderId", "clientId"].filter((name) => !FIELDS[name].test(config[name] ?? ""));
    return missing.length ? `docs/config.js has no ${missing.join(", ")}` : null;
  },
  async secrets() {
    let secret = null;
    try { secret = readClient().client_secret; } catch { /* taken away already */ }
    const files = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\0").filter(Boolean);
    const found = files.filter((file) => /(^|\/)(client(_secret[^/]*)?|token)\.json$/.test(file) || (secret && fs.existsSync(path.join(ROOT, file)) && fs.readFileSync(path.join(ROOT, file)).includes(secret)));
    return found.length ? `git holds a secret in ${found.join(", ")}. Don't push. If it's pushed, make a new client secret in Google Cloud` : null;
  },
  page: ({ config }) => until(async () => {
    const [settings, front] = await Promise.all([ask(`${config.siteUrl}/config.js?${Date.now()}`), ask(`${config.siteUrl}/?${Date.now()}`)]);
    if (settings.status !== 200 || front.status !== 200) return `${config.siteUrl} answers ${front.trouble ?? front.status}. Is Pages on, with branch main and folder /docs?`;
    if (settings.text.trim() !== fs.readFileSync(CONFIG, "utf8").replaceAll("\r\n", "\n").trim()) return "the page still has other settings than docs/config.js. Commit and push, then wait for GitHub";
    return front.text.includes(`<title>${siteName(config)}</title>`) ? null : "the page still has another name. Commit docs/index.html as well";
  }),
  key: ({ config, page }) => until(async () => {
    const list = `${FILES}?${new URLSearchParams({ q: `'${config.folderId}' in parents and trashed=false`, key: config.apiKey })}`;
    const [mine, others, more] = await Promise.all([
      ask(list, { headers: { referer: `${page.origin}/` } }),
      ask(list, { headers: { referer: "https://example.com/" } }),
      ask(`https://www.googleapis.com/youtube/v3/videos?part=id&id=x&key=${config.apiKey}`, { headers: { referer: `${page.origin}/` } }),
    ]);
    if (mine.status !== 200) return `Google refuses the key for this page: ${mine.body.error?.message ?? mine.trouble ?? mine.status}`;
    if (others.status !== 403) return "the key also works on other websites. Limit it to this page's address";
    return more.status === 403 ? null : "the key also opens YouTube's API. Limit it to the Google Drive API";
  }),
  folder: ({ config, page }) => until(async () => {
    const { status, body } = await ask(`${FILES}/${config.folderId}?fields=mimeType&key=${config.apiKey}`, { headers: { referer: `${page.origin}/` } });
    return status === 200 && body.mimeType === "application/vnd.google-apps.folder" ? null : "the clip folder can't be seen by visitors. Run the folder step again";
  }),
  server: ({ config, page }) => (config.server ? until(() => serverWrong(config.server, page.origin)) : null),
  async phone({ config, page }) {
    if (!config.server) return null;
    return (await serverStatus(config.server, page.origin)).body.setUp ? null : `no phone is in yet. The person opens ${config.siteUrl}/keys/`;
  },
};

/* ---- what can be run ---- */
const steps = {
  // Takes every value of the copy this came from out, and puts this copy's own address in.
  async begin([owner]) {
    if (!FIELDS.owner.test(owner ?? "")) stop('Say whose clips they are: node setup/setup.mjs begin "Sam"');
    const page = ownPage();
    const before = readConfig();
    const same = before.siteUrl === page.siteUrl;
    let kept = {};
    try { kept = readJson("config.json"); } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (kept.siteUrl && kept.siteUrl !== page.siteUrl) stop(`${appFile("config.json")} belongs to another clip-drop page, ${kept.siteUrl}. Ask the person before you move that folder away.`);
    writeConfig({ ...(same ? before : {}), owner, siteUrl: page.siteUrl });
    fs.mkdirSync(path.dirname(appFile("config.json")), { recursive: true });
    writeJson("config.json", { ...kept, siteUrl: page.siteUrl });
    say(`Page address: ${page.siteUrl}
Name on the page: ${siteName({ owner })}
For Google's form:
  App name: clip-drop
  Home page: ${page.siteUrl}/
  Privacy policy: ${page.siteUrl}/privacy.html
  Authorized domain: ${new URL(page.origin).hostname}
  Client type: Web application
  Authorized JavaScript origin: ${page.origin}
  Authorized redirect URI: ${LOOPBACK}`);
  },

  // Turns GitHub Pages on for this repository.
  async pages() {
    const { page } = own();
    const gh = (method) => spawnSync("gh", ["api", "-X", method, `repos/${page.user}/${page.repo}/pages`, "--input", "-"], { input: JSON.stringify({ build_type: "legacy", source: { branch: "main", path: "/docs" } }), encoding: "utf8" });
    let answer = gh("POST");
    if (answer.status && /409/.test(answer.stderr)) answer = gh("PUT"); // it was on already
    if (answer.status !== 0) stop(`GitHub didn't turn Pages on: ${answer.error?.message ?? answer.stderr.trim()}`);
    say(`Pages is on. The first build takes GitHub a moment: node setup/setup.mjs check page`);
  },

  async key([apiKey]) {
    const { config } = own();
    writeConfig({ ...config, apiKey });
    say("The browser key is in docs/config.js.");
  },

  // Finds the file Google gave for the client, looks whether the form was filled in right, and puts it away.
  async client([given]) {
    const { config, page } = own();
    const downloads = path.join(os.homedir(), "Downloads");
    const found = given ? [given] : (fs.existsSync(downloads) ? fs.readdirSync(downloads) : []).filter((name) => /^client_secret.*\.json$/.test(name)).map((name) => path.join(downloads, name)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (!found.length) stop(`No client_secret….json in ${downloads}. Ask where the browser saves downloads, then: node setup/setup.mjs client "that file". Never open or print it.`);
    let web;
    try { ({ web } = JSON.parse(fs.readFileSync(found[0], "utf8"))); } catch { stop("That file can't be read as Google's client file."); }
    if (!web?.client_secret) stop("That client isn't of the type Web application. Make one that is, and download its file.");
    const wrong = [
      !web.javascript_origins?.includes(page.origin) && `Authorized JavaScript origins must hold ${page.origin}`,
      !web.redirect_uris?.some((one) => /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(one)) && `Authorized redirect URIs must hold ${LOOPBACK}`,
    ].filter(Boolean);
    if (wrong.length) stop(`The client was made, but: ${wrong.join("; ")}. Google gives the file only once, so it's simplest to delete that client and make a new one.`);
    fs.writeFileSync(appFile("client.json"), JSON.stringify({ web }), { mode: 0o600 });
    fs.rmSync(found[0]);
    writeConfig({ ...config, clientId: web.client_id });
    say(`The client file is put away in ${path.dirname(appFile("client.json"))} and gone from Downloads.
Google project: ${web.project_id}`);
  },

  // The person's sign-in at Google. It waits for them, and then makes the public clip folder.
  async folder() {
    const { config } = own();
    if (!config.clientId || readClient().client_id !== config.clientId) stop("Run the client step first.");
    const child = spawn(process.execPath, [path.join(ROOT, "uploader", "upload.mjs"), "login"], { stdio: "inherit" });
    if (await new Promise((resolve) => child.on("close", resolve))) stop("The sign-in didn't finish. Run this step again.");
    const { folderId } = readJson("config.json");
    writeConfig({ ...config, folderId });
    say("The clip folder is in docs/config.js.");
  },

  // Gives Vercel what the server needs, the client secret included, without showing that to anybody.
  async vercel() {
    const { config, page } = own();
    const { client_id, client_secret } = readClient();
    if (!config.folderId) stop("Run the folder step first.");
    const values = { PAGE_ORIGIN: page.origin, PAGE_PATH: new URL(page.siteUrl).pathname, GOOGLE_CLIENT_ID: client_id, CLIPS_FOLDER_ID: config.folderId, GOOGLE_CLIENT_SECRET: client_secret };
    for (const [name, value] of Object.entries(values)) {
      const kind = value === client_secret ? "--sensitive" : "--no-sensitive";
      const child = spawn(`npx --yes vercel@69 env add ${name} --environment production ${kind} --force --yes`, { cwd: path.join(ROOT, "server"), shell: true, stdio: "pipe" });
      let said = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (said += data));
      child.stdin.on("error", () => {});
      child.stdin.end(value);
      if (await new Promise((resolve) => child.on("close", resolve))) stop(`Vercel didn't take ${name}: ${said.replaceAll(client_secret, "(hidden)").trim()}`);
      say(`Vercel has ${name}.`);
    }
    say("These count from the next deployment on.");
  },

  async server([address = ""]) {
    const { config, page } = own();
    const server = `https://${address.replace(/^https?:\/\//, "").replace(/\/.*$/, "")}/api`;
    const wrong = await until(() => serverWrong(server, page.origin));
    if (wrong) stop(`${server}: ${wrong}. docs/config.js is unchanged.`);
    writeConfig({ ...config, server });
    say(`Your own server answers at ${server}. It's in docs/config.js now.`);
  },

  async check(names) {
    const all = own();
    const wanted = names.length ? names : Object.keys(checks);
    if (wanted.some((name) => !Object.hasOwn(checks, name))) stop(`The checks are: ${Object.keys(checks).join(", ")}`);
    const results = await Promise.all(wanted.map(async (name) => [name, await checks[name](all)]));
    for (const [name, wrong] of results) say(`${wrong ? "WRONG" : "ok   "} ${name}${wrong ? `: ${wrong}` : ""}`);
    if (results.some(([, wrong]) => wrong)) stop("Not all is well yet.");
  },

  async finish([more]) {
    const wrong = await checks.phone(own());
    if (wrong) stop(wrong);
    if (more === "--keep-for-obs") return say("Kept Google's files, for OBS clips that post themselves.");
    for (const name of ["client.json", "token.json"]) fs.rmSync(appFile(name), { force: true });
    say("Took Google's secret and sign-in off this computer. The page doesn't need them.");
  },
};

const [step, ...rest] = process.argv.slice(2);
try {
  if (!Object.hasOwn(steps, step ?? "")) stop(`usage: node setup/setup.mjs ${Object.keys(steps).join(" | ")}`);
  await steps[step](rest);
} catch (error) {
  console.error(error.plain ? error.message : `${error.name}: ${error.message}`);
  process.exitCode = 1;
}
