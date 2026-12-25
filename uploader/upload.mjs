// clip-drop uploader: `node uploader/upload.mjs login` once. OBS then posts each clip with post.mjs.
// `node uploader/upload.mjs <clip>` puts one clip in Drive only.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { FILES_URL, getToken, log, makePublic, postJson, putChunks, readClient, readJson, run, sound, writeJson } from "./google.mjs";

async function upload(file) {
  const { size } = fs.statSync(file);
  if (!size) throw new Error("clip file is empty");
  const { folderId, siteUrl } = readJson("config.json");
  if (!folderId) throw new Error("no folderId in config.json: run login again");
  if (!siteUrl) throw new Error("no siteUrl in config.json: add it (see README)");
  let refresh_token;
  try {
    ({ refresh_token } = readJson("token.json"));
  } catch (err) {
    throw new Error(`not signed in: run login again (${err.message})`);
  }

  const { access_token } = await getToken({ grant_type: "refresh_token", refresh_token });
  const session = await postJson(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable",
    access_token,
    { name: path.basename(file), parents: [folderId] },
    { "x-upload-content-type": "video/mp4" },
  );
  const put = await putChunks(session.headers.get("location"), file, size);
  const { id } = await put.json();
  // A fresh token: the first one lasts about an hour and a long upload can outlive it.
  const fresh = await getToken({ grant_type: "refresh_token", refresh_token });
  await makePublic(id, fresh.access_token);

  const link = `${siteUrl}/?v=${id}`;
  await run("clip.exe", [], { input: link }).catch((err) => {
    throw new Error(`${err.message}; the clip is uploaded, copy its link from here: ${link}`);
  });
  return link;
}

function waitForCode(server, state) {
  return new Promise((resolve, reject) => {
    server.on("request", (req, res) => {
      const query = new URL(req.url, "http://127.0.0.1").searchParams;
      // Anything without our state (favicon, another program) is ignored.
      if (query.get("state") !== state) return res.writeHead(404).end();
      const code = query.get("code");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(code ? "Signed in. You can close this tab." : "Sign-in failed. Run login again.", () => server.closeAllConnections());
      server.close();
      if (code) resolve(code);
      else reject(new Error(`sign-in refused: ${query.get("error")}`));
    });
  });
}

async function login() {
  const { client_id, back } = readClient();
  let config = {};
  try {
    config = readJson("config.json");
  } catch (err) {
    if (err.code !== "ENOENT") throw err; // never overwrite a config we could not parse
  }

  const code_verifier = crypto.randomBytes(32).toString("base64url");
  const state = crypto.randomBytes(16).toString("base64url");
  const server = http.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(back.port, "127.0.0.1", resolve));
  const redirect_uri = back.address ?? `http://127.0.0.1:${server.address().port}`;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    // The clip-drop folder and what this app puts in it, and adding videos to the YouTube channel. Nothing else there.
    scope: "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/youtube.upload",
    code_challenge: crypto.createHash("sha256").update(code_verifier).digest("base64url"),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    state,
  })}`;
  const callback = waitForCode(server, state);
  console.log(url);
  // Not hidden, or the browser window could be. If it fails, the printed URL still works.
  const [opener, ...before] = { win32: ["rundll32", "url.dll,FileProtocolHandler"], darwin: ["open"] }[process.platform] ?? ["xdg-open"];
  run(opener, [...before, url], { hidden: false }).catch(() => {});

  const tokens = await getToken({ grant_type: "authorization_code", code: await callback, code_verifier, redirect_uri });
  if (tokens.scope && !tokens.scope.includes("youtube.upload")) console.log("YouTube was left unticked, so clips go to Drive only. Run login again to change that.");
  if (!tokens.refresh_token) throw new Error("Google sent no refresh token: run login again");
  writeJson("token.json", { refresh_token: tokens.refresh_token });

  if (!config.folderId) {
    const res = await postJson(FILES_URL, tokens.access_token, { name: "clip-drop", mimeType: "application/vnd.google-apps.folder" });
    const { id } = await res.json();
    await makePublic(id, tokens.access_token);
    config.folderId = id;
    writeJson("config.json", config);
  }
  console.log(`Signed in. folderId for docs/config.js: ${config.folderId}`);
}

const [arg] = process.argv.slice(2);
if (!arg) {
  console.error("usage: node uploader/upload.mjs login | <clip file>");
  process.exitCode = 1;
} else if (arg === "login") {
  try {
    await login();
  } catch (err) {
    log(`FAILED login: ${err.message}`);
    console.error(err.message);
    process.exitCode = 1;
  }
} else {
  try {
    const link = await upload(arg);
    await sound("Asterisk");
    log(`OK ${arg} -> ${link}`);
    console.log(link);
  } catch (err) {
    log(`FAILED ${arg}: ${err.message}`);
    console.error(err.message);
    await sound("Hand");
    process.exitCode = 1;
  }
}
