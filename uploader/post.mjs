// What Ctrl+E sets off. OBS starts `node uploader/post.mjs <clip> [--privacy unlisted] [--title "Battlefield"] [--kids]`:
// the clip is made ready on this PC, posted on the owner's YouTube, and shown on the page from there. The original goes to
// Drive after that, for keeping. `--resume` goes on with what was left, `--check [clip]` tries this PC without sending anything.
import fs from "node:fs";
import path from "node:path";
import timers from "node:timers/promises";
import { recordedAt } from "../docs/clips.mjs";
import { ENCODERS, makeCopy, works } from "./copy.mjs";
import { FILES_URL, appFile, getToken, log, makePublic, postJson, putChunks, readJson, run, send, sound } from "./google.mjs";

const QUEUE = appFile("queue"); // one small file for each clip that isn't finished, so closing OBS or Windows loses nothing
const LOCK = appFile("posting.lock");
const COPIES = path.join(process.env.LOCALAPPDATA ?? process.env.APPDATA, "clip-drop", "copies");
const ALIVE = 30e3; // a lock that nobody touched for this long belongs to nobody
const DAYS = 3; // YouTube is tried again for so long
const WAITS = [30, 120, 300, 600]; // seconds between tries when the connection fails

/* ---- the queue ---- */
const jobFile = (id) => path.join(QUEUE, `${id}.json`);
function save(job) {
  fs.writeFileSync(`${jobFile(job.id)}.new`, JSON.stringify(job, null, 2));
  fs.renameSync(`${jobFile(job.id)}.new`, jobFile(job.id)); // never half a file
}
const jobs = () => fs.readdirSync(QUEUE).filter((name) => name.endsWith(".json")).sort().flatMap((name) => {
  try {
    return [JSON.parse(fs.readFileSync(path.join(QUEUE, name), "utf8"))];
  } catch (error) {
    log(`FAILED reading ${name}: ${error.message}`);
    return [];
  }
});
function add(clip, { privacy, title, kids }) {
  const file = path.resolve(clip);
  if (jobs().some((job) => job.clip === file)) return;
  save({ id: `${Date.now()}-${process.pid}`, clip: file, added: Date.now(), privacy, title, kids });
}

// One worker at a time, whatever starts it. Whoever finds the lock taken leaves its clip in the queue for the one at work.
function lock() {
  const mine = () => {
    try {
      fs.writeFileSync(LOCK, String(process.pid), { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  };
  if (!mine()) {
    try {
      if (Date.now() - fs.statSync(LOCK).mtimeMs < ALIVE) return null;
      fs.renameSync(LOCK, `${LOCK}.${process.pid}`); // of two that find it old, only one can do this
      fs.rmSync(`${LOCK}.${process.pid}`);
    } catch {
      return null;
    }
    if (!mine()) return null;
  }
  const beat = setInterval(() => fs.utimes(LOCK, new Date(), new Date(), () => {}), 5000);
  beat.unref();
  return () => {
    clearInterval(beat);
    fs.rmSync(LOCK, { force: true });
  };
}

/* ---- Google ---- */
async function signIn(youtube) {
  let refresh_token;
  try {
    ({ refresh_token } = readJson("token.json"));
  } catch (error) {
    throw new Error(`not signed in: run login again (${error.message})`);
  }
  const { access_token, scope } = await getToken({ grant_type: "refresh_token", refresh_token });
  if (youtube && !String(scope).includes("youtube.upload")) throw new Error("this PC isn't let into your YouTube yet: run login again and tick YouTube");
  return access_token;
}

// "Battlefield, 24 December 2026, 8:06 PM"
export function titleFor(job) {
  const at = recordedAt({ name: path.basename(job.clip), createdTime: job.added });
  const words = String(job.title ?? "").replace(/[<>]/g, "").trim() || "Clip";
  return `${words.slice(0, 60)}, ${at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, ${at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

// Sends a file through a resumable session that is kept with the job, so another run goes on from there. begin() asks for a new one.
async function sendFile(job, part, file, begin, busy) {
  const { size } = fs.statSync(file);
  for (let fresh = false; ; fresh = true) {
    const ask = Boolean(part.session);
    if (!ask) {
      part.session = (await begin(size)).headers.get("location");
      save(job);
    }
    try {
      const done = await putChunks(part.session, file, size, { ask, busy });
      return done && (await done.json());
    } catch (error) {
      if (![404, 410].includes(error.status) || fresh) throw error;
      part.session = undefined; // it ran out: once more from the start
    }
  }
}

/* ---- the two halves of a job ---- */
// The copy and YouTube. Ends with the link on the clipboard.
async function toYouTube(job) {
  const tube = (job.youtube ??= {});
  if (!tube.id) {
    await signIn(true); // before the work
    if (!job.copy || !fs.existsSync(job.copy)) {
      if (!fs.statSync(job.clip).size) throw new Error("clip file is empty");
      const { file, how } = await makeCopy(job.clip, COPIES, job.id);
      Object.assign(job, { copy: file });
      tube.session = undefined; // it was for another file
      save(job);
      log(`COPY ${job.clip}: ${how}`);
    }
    const about = {
      snippet: { title: titleFor(job), description: "", categoryId: "20" }, // gaming
      status: { privacyStatus: job.privacy, selfDeclaredMadeForKids: job.kids },
      paidProductPlacementDetails: { hasPaidProductPlacement: false },
    };
    const url = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails";
    const token = await signIn(true);
    const made = await sendFile(job, tube, job.copy, (size) => postJson(url, token, about, { "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) }));
    if (!made?.id) throw new Error("YouTube gave no video back");
    tube.id = made.id;
    save(job);
    log(`YOUTUBE ${job.clip} -> https://youtu.be/${made.id} (${job.privacy})`);
    if (job.copy !== job.clip) fs.rmSync(job.copy, { force: true });
  }
  const drive = (job.drive ??= {});
  if (drive.id) await send(`${FILES_URL}/${drive.id}?fields=id`, { method: "PATCH", headers: { authorization: `Bearer ${await signIn()}`, "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ properties: onPage(job) }) });
  else await place(job, await signIn()).catch((error) => log(`FAILED page for ${job.clip}: ${error.message}`)); // the other half does it again
  tube.done = true;
  save(job);
  await link(job, drive.id && job.privacy !== "private" ? null : `https://youtu.be/${tube.id}`);
}
// A private video plays for nobody on the page, so there the clip plays from Drive.
const onPage = (job) => (job.youtube?.id && job.privacy !== "private" ? { youtube: job.youtube.id } : {});

// The clip's place on the page, before its bytes are there: the page plays YouTube, and a friend can watch right away.
async function place(job, token) {
  const { folderId } = readJson("config.json");
  if (!folderId) throw new Error("no folderId in config.json: run login again");
  job.drive.id ??= (await (await postJson(`${FILES_URL}?fields=id`, token, { name: path.basename(job.clip), parents: [folderId], mimeType: "video/mp4", properties: onPage(job) })).json()).id;
  save(job);
  await makePublic(job.drive.id, token);
  job.drive.open = true;
  save(job);
}

async function link(job, other) {
  if (job.linked) return;
  const { siteUrl } = readJson("config.json");
  const address = other ?? `${siteUrl}/?v=${job.drive.id}`;
  job.linked = true;
  save(job);
  await run("clip.exe", [], { input: address }).catch((error) => log(`no link on the clipboard: ${error.message}`));
  log(`LINK ${job.clip} -> ${address}`);
  await sound("Asterisk", 2);
}

// The original, whole. busy(): a new clip for YouTube goes first, and this one goes on afterwards where it was.
async function toDrive(job, busy) {
  const drive = (job.drive ??= {});
  const token = await signIn();
  if (!drive.open) await place(job, token);
  let made;
  try {
    made = await sendFile(job, drive, job.clip, (size) => send(`https://www.googleapis.com/upload/drive/v3/files/${drive.id}?uploadType=resumable&fields=id`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) },
      body: "{}",
    }), busy);
  } catch (error) {
    if (error.status !== 404) throw error;
    log(`GONE ${job.clip}: it was deleted from the page meanwhile`);
    made = {};
  }
  if (!made) return; // a new clip came
  drive.done = true;
  save(job);
  log(`DRIVE ${job.clip} -> ${drive.id}`);
  if (!job.youtube?.done && made.id) await link(job);
}

/* ---- at work ---- */
const over = (job) => job.drive?.done && (job.youtube?.done || Date.now() - job.added > DAYS * 864e5);
function finish(job) {
  if (job.copy && job.copy !== job.clip) fs.rmSync(job.copy, { force: true }); // our copy, never the clip
  fs.rmSync(jobFile(job.id), { force: true });
}

async function work() {
  const release = lock();
  if (!release) return true; // somebody is at it, and finds this clip in the queue
  const tries = new Map(); // `${half} ${id}`: { count, at }, on this run
  const turn = (job, half) => tries.get(`${half} ${job.id}`) ?? { count: 0, at: 0 };
  let fine = true;
  try {
    for (;;) {
      const open = jobs();
      open.filter(over).forEach(finish);
      const ready = (half) => open.filter((job) => !over(job) && !job[half]?.done && turn(job, half).at < Infinity);
      const [tube, drive] = [ready("youtube"), ready("drive")];
      const now = Date.now();
      const next = tube.find((job) => turn(job, "youtube").at <= now) ?? drive.find((job) => turn(job, "drive").at <= now);
      if (!next) {
        if (!tube.length && !drive.length) return fine;
        await timers.setTimeout(1000); // a try that has to wait, or a new clip
        continue;
      }
      const half = tube.includes(next) && turn(next, "youtube").at <= now ? "youtube" : "drive";
      try {
        if (!fs.existsSync(next.clip) && !(half === "youtube" && next.copy !== next.clip && fs.existsSync(next.copy ?? ""))) throw new Error("the clip isn't on this PC any more");
        if (half === "youtube") await toYouTube(next);
        else await toDrive(next, () => jobs().some((job) => job.id !== next.id && !job.youtube?.done && !tries.has(`youtube ${job.id}`)));
      } catch (error) {
        fine = false;
        const { count } = turn(next, half);
        const again = error.again && count < WAITS.length;
        tries.set(`${half} ${next.id}`, { count: count + 1, at: again ? Date.now() + WAITS[count] * 1000 : Infinity });
        log(`FAILED ${half} ${next.clip}: ${error.message}${again ? `, trying again in ${WAITS[count]} s` : ". Your clip is still on this PC"}`);
        console.error(error.message);
        if (again) continue;
        if (!next.told) await sound("Hand"); // once for a clip, however often it is tried
        next.told = true;
        if (fs.existsSync(next.clip)) save(next);
        else finish(next); // nothing left to send
      }
    }
  } finally {
    release();
    // A clip that came in the last moment, when its own start still found the lock.
    if (jobs().some((job) => !over(job) && !tries.has(`youtube ${job.id}`) && !tries.has(`drive ${job.id}`))) await work();
  }
}

/* ---- trying this PC out ---- */
async function check(clip) {
  const say = (text) => console.log(text);
  say(`Node ${process.version}`);
  try {
    for (const encoder of Object.keys(ENCODERS)) say(`${encoder}: ${(await works(encoder)) ? "works" : "not on this PC"}`);
    if (clip) {
      const { file, how, took, facts } = await makeCopy(path.resolve(clip), COPIES, `check-${process.pid}`);
      say(`Copy: ${how}${took ? ` (${(facts.seconds / took).toFixed(2)} times as fast as the clip plays)` : ""}`);
      if (file !== path.resolve(clip)) fs.rmSync(file, { force: true });
    }
  } catch (error) {
    say(`Copies can't be made: ${error.message}. Clips would be posted as they are.`);
  }
  await signIn(true).then(() => say("Sign-in: Drive and YouTube"), (error) => say(`Sign-in: ${error.message}`));
  say(`Waiting in the queue: ${fs.existsSync(QUEUE) ? jobs().length : 0}. Nothing was sent.`);
}

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined);
const flag = (name) => args.includes(name) && Boolean(args.splice(args.indexOf(name), 1));
if (process.argv[1]?.endsWith("post.mjs")) {
  const about = { privacy: option("--privacy") ?? "unlisted", title: option("--title") ?? "", kids: flag("--kids") };
  if (!["unlisted", "public", "private"].includes(about.privacy)) about.privacy = "unlisted";
  if (flag("--check")) await check(args[0]);
  else {
    fs.mkdirSync(QUEUE, { recursive: true });
    if (!flag("--resume")) {
      if (args[0]) add(args[0], about);
      else console.error("usage: node uploader/post.mjs <clip file> | --resume | --check [clip file]");
    }
    if (!(await work())) process.exitCode = 1;
  }
}
