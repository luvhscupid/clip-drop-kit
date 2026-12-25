// Drop a clip, say where it is going, and it is made ready for there. The clip itself goes on this page as it is,
// when the owner is signed in; only the app gets the copy. The copy is made by fit-worker.js, on this device.
import { clipText, escapeHtml, postId, recordedAt, sizeText } from "./clips.mjs";
import { icon } from "./glass.mjs";
import { nameFor } from "./owner.mjs";
import { copyStarts, fitting } from "./turns.mjs";
import { APPS, copyName, keptWidth, plan, tooWide } from "./fitplan.mjs";

const SHELF = "clip-drop-copies"; // see fit-worker.js
const PART = 8 * 1024 * 1024; // of a clip that comes from Drive
const PHONE = matchMedia("(pointer: coarse)").matches;
const WHERE = {
  tiktok: { open: "https://www.tiktok.com/upload", site: "TikTok", hint: "drop the saved copy there and press Post", hd: "Before you post, open <b>More options</b> in TikTok and turn on <b>Upload HD</b> (some versions call it Allow high-quality uploads). It can be off by default." },
  instagram: { open: "https://www.instagram.com/", site: "Instagram", hint: "press Create there, drop the saved copy in and share it", hd: "Before you share, open <b>More options</b> in Instagram and turn on <b>Upload at highest quality</b> under Media quality." },
  youtube: { open: "https://studio.youtube.com/", site: "YouTube Studio", hint: "press Create there and drop the saved copy in" },
};
const SEEN = { unlisted: "Unlisted", public: "Public", private: "Private" };
const VIDEO = /\.(mp4|mov|m4v|mkv|webm)$/i;
export const isVideo = (file) => file.type.startsWith("video/") || VIDEO.test(file.name);

const kept = (name, fallback) => {
  try {
    return localStorage[`clip-drop fit ${name}`] ?? fallback;
  } catch {
    return fallback;
  }
};
const keep = (name, value) => {
  try {
    localStorage[`clip-drop fit ${name}`] = value;
  } catch { /* a private window */ }
};
const forget = (name) => {
  try {
    delete localStorage[`clip-drop fit ${name}`];
  } catch { /* a private window */ }
};
// "about 20 seconds", said roughly on purpose.
export function leftText(part, took) {
  if (part < 0.04 || took < 2500) return "";
  const left = (took / part - took) / 1000;
  return left < 8 ? "a few seconds left" : left < 75 ? `about ${Math.ceil(left / 10) * 10} seconds left` : `about ${Math.round(left / 60)} ${Math.round(left / 60) === 1 ? "minute" : "minutes"} left`;
}

// A line for a clip on its way, filled from saidOf.
const ACTS = { stop: "Stop", again: "Try again", keys: "Your devices" };
export function putRow(row, said) {
  row.classList.toggle("bad", Boolean(said.bad));
  row.querySelector(".line").hidden = said.part === undefined;
  row.querySelector("i").style.transform = `scaleX(${said.part ?? 0})`;
  const [text, button] = [row.querySelector("span"), row.querySelector("button")];
  if (text.textContent !== said.text) text.textContent = said.text;
  button.textContent = ACTS[said.act] ?? "Copy link";
  button.hidden = !said.act && !said.id;
}

// page: what app.mjs lends. page.sheets: the owner's upload line, from manage.mjs.
export function makeFitter(page) {
  const { owner, openSheet, closeSheet, toast, chip } = page;
  const jobs = [];
  let job; // the one on screen
  let sheet;
  let toPage = kept("page", "on") === "on";
  const open = () => sheet?.isConnected;
  // A clip that goes straight up from the My PC tab, see upload(). before: it isn't on YouTube yet, and still can be.
  const whyOf = (one) => (one.state === "failed" ? one.why : one.post?.why);
  const before = (one) => Boolean(one.direct && !one.landed && !whyOf(one));
  const coming = (one) => Boolean(one.state === "reading" && one.source && one.app);
  const busy = () => jobs.some((one) => ["queued", "working"].includes(one.state) || coming(one) || one.post?.state === "goes" || before(one) || (one.landed && !one.up));
  // A phone that locks its screen stops all of it.
  let awake;
  const stayAwake = () => {
    if (busy() && !document.hidden) return void (awake ??= navigator.wakeLock?.request("screen").catch(() => undefined));
    awake?.then((lock) => lock?.release());
    awake = undefined;
  };
  document.addEventListener("visibilitychange", stayAwake);

  /* ---- work that is cut off. A phone closes the whole page when it runs short of memory, without a word ---- */
  const LOCK = "clip-drop copy"; // held while there is work, and gone with the page
  let quiet; // ends the time in which nothing else heavy runs
  let unlock;
  let wrote = 0;
  const forWork = () => {
    fitting(jobs.some((one) => ["queued", "working"].includes(one.state)));
    if (!busy()) {
      quiet?.();
      unlock?.();
      if (quiet) forget("cut");
      quiet = unlock = undefined;
      return;
    }
    if (!quiet) {
      quiet = copyStarts();
      wrote = 0;
      // A closed page comes back from what the browser has stored for its address, and that can be a very old page.
      fetch(location.href, { cache: "reload" }).catch(() => {});
      navigator.locks?.request(LOCK, () => new Promise((resolve) => (busy() ? (unlock = resolve) : resolve()))).catch(() => {});
    }
    const mine = jobs.filter((some) => !some.direct); // the My PC tab remembers its own
    const one = mine.find((some) => some.state === "working") ?? mine.find(coming) ?? mine.find((some) => some.post?.state === "goes") ?? mine.find((some) => some.state === "queued");
    if (!one || Date.now() - wrote < 1500) return;
    wrote = Date.now();
    const { title, description, privacy, kids } = one.post ?? formOf(one);
    const leg = legOf(one);
    keep("cut", JSON.stringify({ title: titleOf(one), name: one.file?.name ?? one.source.name, source: one.source?.id, app: one.app, look: one.look, x: one.x, form: { title, description, privacy, kids }, leg, part: (leg === "up" ? one.post.part : one.part) ?? 0, clip: one.clip, size: one.file?.size ?? one.source?.size }));
  };
  addEventListener("pagehide", () => quiet && forget("cut")); // closed on purpose
  // Said on the next visit, once, with a way to start it again.
  async function wasCut(find) {
    const was = JSON.parse(kept("cut", "null"));
    const some = Object.values(left);
    if ((!was && !some.length) || !owner.known() && !was || busy() || document.querySelector(".sheet")) return;
    const { held } = (await navigator.locks?.query().catch(() => null)) ?? {};
    if (held?.some((lock) => lock.name === LOCK)) return; // another tab is at it
    if (!was) return wereCut(some);
    forget("cut");
    const before = JSON.parse(kept("cuts", "null"));
    const times = before?.name === was.name ? before.times + 1 : 1;
    keep("cuts", JSON.stringify({ name: was.name, times }));
    const source = was.source && find(was.source);
    const doing = { drive: "getting it from Drive", fit: "compressing", up: "uploading it to YouTube" }[was.leg];
    const { clip } = was;
    const cut = openSheet("Your clip was cut off", `<p>${PHONE ? "Your phone" : "The browser"} closed the page at ${Math.floor(was.part * 100)}%, while it was ${doing}: "${escapeHtml(was.title)}". That mostly happens when the memory runs out.</p>
<p>${was.leg === "up" ? "It may be on YouTube already, so look there first." : "Nothing was posted."} Your original is untouched.${PHONE && was.leg === "fit" && was.part > 0 ? ` ${source ? "It" : "Choose the same clip and it"} goes on from there.` : ""}${times > 1 ? ` This was time ${times} for this clip. A computer has more room for it.` : ""}</p>
<div class="act"><button type="button" class="pill w press" id="afresh">${source ? "Go on" : "Choose it"}</button><button type="button" class="pill press" id="leave">Not now</button></div>
<p class="note">${[clip ? `${clip.w} × ${clip.h}, ${Math.round(clip.fps)} fps` : "", was.size ? sizeText({ size: was.size }) : "", APPS[was.app]?.name].filter(Boolean).join(", ")}</p>`);
    cut.querySelector("#leave").onclick = closeSheet;
    cut.querySelector("#afresh").onclick = () => {
      if (source) return void pass(source, was);
      const input = Object.assign(document.createElement("input"), { type: "file", accept: "video/*" });
      input.onchange = () => { input.files.length && take(input.files, was); };
      input.click();
    };
  }

  // The same, for clips that went straight up. The browser gives no file back by itself, so they are chosen once more.
  function wereCut(some) {
    if (new URLSearchParams(location.search).has("new")) return; // the My PC tab has the files, and says so itself
    const cut = openSheet(some.length === 1 ? "An upload was cut off" : `${some.length} uploads were cut off`, `<ul>${some.map((one) => `<li><strong>${escapeHtml(one.title)}</strong> ${one.youtube ? "is on YouTube, but its original isn't in Drive yet" : "isn't on YouTube yet"}</li>`).join("")}</ul><p>Choose the same ${some.length === 1 ? "clip" : "clips"} again, and ${some.length === 1 ? "it goes" : "they go"} on without another question. Nothing goes up twice.</p><div class="act"><button type="button" class="pill w press" id="afresh">Choose ${some.length === 1 ? "it" : "them"}</button><button type="button" class="pill press" id="leave">Forget ${some.length === 1 ? "it" : "them"}</button></div>`);
    cut.querySelector("#leave").onclick = () => {
      for (const key of Object.keys(left)) wentOn({ key });
      closeSheet();
    };
    cut.querySelector("#afresh").onclick = () => {
      const input = Object.assign(document.createElement("input"), { type: "file", accept: "video/*", multiple: true });
      input.onchange = () => { input.files.length && take(input.files); };
      input.click();
    };
  }

  // Copies stay in the browser's own storage until they are saved. What an earlier visit left there goes after some hours.
  (async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(SHELF);
    for await (const [name, handle] of folder) if (Date.now() - (await handle.getFile()).lastModified > 6 * 3600e3) await folder.removeEntry(name);
  })().catch(() => {});
  addEventListener("beforeunload", (event) => busy() && event.preventDefault());

  /* ---- the work ---- */
  let worker;
  let running;
  const start = () => (worker ??= new Worker(new URL("./fit-worker.js?8", import.meta.url), { type: "module" }));
  const ask = (about, onPart = () => {}) => new Promise((resolve, reject) => {
    const one = start();
    one.onerror = (event) => {
      event.preventDefault?.();
      worker = undefined;
      reject(new Error(event.message || "the fitter did not start"));
    };
    one.onmessage = ({ data }) => {
      if (data.part !== undefined) return onPart(data);
      if (data.failed) return reject(Object.assign(new Error(data.failed), { plain: true, known: data.plain, detail: data.detail }));
      resolve(data);
    };
    one.postMessage(about);
  });
  // On a phone a copy is made in short pieces, each by a worker of its own, so nothing piles up in memory. A piece that
  // is done stays in the browser's storage: the same clip goes on from there, also after the page was closed.
  const alone = (about, onPart) => ask(about, onPart).finally(() => {
    worker?.terminate();
    worker = undefined;
  });
  async function copyOf(one, onPart, over) {
    const about = { file: one.file, app: one.app, how: { look: one.look, x: one.x } };
    if (!PHONE) return (await ask({ ...about, how: { ...about.how, compare: true } }, onPart)).done;
    try {
      const { plan: work } = await alone({ ...about, plan: true });
      if (work.same) return (await ask(about, onPart)).done;
      const all = work.cuts.length;
      const had = work.made.filter(Boolean).length;
      const began = performance.now();
      const tell = (n, part) => {
        const at = (n + part) / all;
        onPart({ part: at * 0.98, took: at > had / all ? ((performance.now() - began) * at) / (at - had / all) : 0 });
      };
      tell(had, 0);
      for (let n = 0, ready = had; n < all; n++) {
        if (work.made[n]) continue;
        for (let tries = 1; ; tries++) {
          try {
            await alone({ file: one.file, work, piece: n }, ({ part }) => tell(ready, part));
            break;
          } catch (error) {
            if (error.known || tries > 1) throw error;
            console.error(error.detail ?? error);
          }
        }
        ready++;
        await new Promise((resolve) => setTimeout(resolve, 60)); // the browser takes the memory back
        if (over()) return undefined; // stopped in between
      }
      const { done } = await alone({ file: one.file, work, join: true });
      return { ...done, took: performance.now() - began };
    } catch (error) {
      if (error.known) throw error;
      console.error(error.detail ?? error);
      return (await ask(about, onPart)).done; // in one go, as on a computer
    }
  }
  // Stops what is being made and clears it away.
  async function halt() {
    const old = worker;
    worker = undefined;
    if (!old) return;
    old.onmessage = ({ data }) => data.stopped && old.terminate();
    old.postMessage({ stop: true });
    setTimeout(() => old.terminate(), 1500);
  }
  let pumping = false;
  async function pump() {
    if (pumping) return;
    pumping = true;
    for (let one; (one = jobs.find((some) => some.state === "queued")); ) {
      running = one;
      const turn = (one.turn = {});
      one.state = "working";
      one.part = one.took = 0;
      draw();
      try {
        const done = await copyOf(one, ({ part, took }) => {
          if (one.turn !== turn) return;
          one.part = part;
          one.took = took;
          tick();
        }, () => one.turn !== turn);
        if (one.turn !== turn) continue;
        one.done = done;
        one.copy = new File([done.copy], copyName(one.file.name, one.app), { type: "video/mp4" });
        one.copyUrl = URL.createObjectURL(one.copy);
        one.state = "done";
        if (one.post) one.post.session = undefined; // that was for another copy
        if (one.auto) post(one);
        else if (!open()) toast(`Your ${APPS[one.app].name} copy is ready`);
      } catch (error) {
        console.error(error.detail ?? error);
        if (one.turn !== turn) continue;
        one.state = "failed";
        one.why = error.plain ? error.message : "The copy could not be made. Reload the page and try again.";
        if (one.direct) fill();
      } finally {
        if (running === one) running = undefined;
      }
      draw();
    }
    pumping = false;
    worker?.terminate(); // gives its memory back
    worker = undefined;
  }
  // From the start again, with another crop, look or app.
  async function make(one) {
    if (one.copyUrl) URL.revokeObjectURL(one.copyUrl);
    const was = one.state;
    Object.assign(one, { copy: undefined, copyUrl: undefined, done: undefined, why: "", post: one.auto ? one.post : undefined, turn: undefined, state: "queued" });
    if (was === "working") {
      pumping = false; // the old round ends by itself: its turn is over
      await halt();
    }
    draw();
    pump();
  }

  /* ---- taking clips in ---- */
  // was: what a cut off clip had, to go on with.
  // to: the app that is picked at first.
  async function take(files, was, to) {
    const videos = [...files].filter(isVideo);
    const others = [...files].filter((file) => !isVideo(file));
    if (others.length) owner.known() ? page.sheets.addFiles(others) : toast("Only videos work here");
    if (!videos.length) return;
    if (owner.known()) owner.prepare().catch(() => {}); // so Face ID opens on the tap that answers
    const fresh = videos.map(newJob);
    // Clips that were not given a place yet make room for the new ones, unless they are still on screen, one by one.
    if (!(open() && job && asksOne(job)) || to || was) clear();
    apart = Boolean(to || was);
    if (to) want = to;
    if (was) goOn(fresh[0], was);
    jobs.push(...fresh);
    job = fresh[0];
    whyNot = null;
    show();
    // Clips that were cut off go on at once: the press on Upload was theirs already.
    const known = asksOne(job) ? fresh.filter((one) => left[keyOf(one.file)]) : [];
    if (known.length) {
      if (await owner.signIn(true).then(() => true, (error) => void (whyNot = { why: error.plain ? error.message : "The sign-in didn't work.", keys: owner.wantsKeys(error) }))) send(known.map((one) => [one]));
      else draw();
    }
    for (const one of fresh) if (!one.direct && jobs.includes(one) && !one.looks && one.state === "reading") await look(one);
  }
  // The owner's own question is only about the upload. The other apps are behind a button.
  let apart = false;
  const asksOne = (one) => owner.known() && !one.source && !apart;
  const goOn = (one, { app, look, x, form }) => {
    Object.assign(one, { look, x, form });
    want = app;
  };
  const clear = () => jobs.filter((one) => ["ask", "reading", "failed"].includes(one.state) && !one.app).forEach(drop);
  async function look(one) {
    one.looks = true;
    try {
      // Its own worker, so a copy that is being made goes on.
      const reader = new Worker(new URL("./fit-worker.js?8", import.meta.url), { type: "module" });
      const { clip, failed } = await new Promise((resolve, reject) => {
        reader.onmessage = ({ data }) => resolve(data);
        reader.onerror = (event) => reject(new Error(event.message || "the fitter did not start"));
        reader.postMessage({ look: true, file: one.file });
      }).finally(() => reader.terminate());
      if (!jobs.includes(one)) return;
      one.clip = clip;
      one.cant = failed; // it can still go on the page as it is
    } catch (error) {
      console.error(error);
      one.cant = "This browser can't make copies. Try Chrome or Edge on a computer.";
    }
    one.looks = false;
    one.state = "ask";
    if (one.direct) return void (one.app && setOut(one)); // or straight() does, when it is this one's turn
    if (one.app) one.app === "page" ? (one.state = "kept") : one.cant ? Object.assign(one, { state: "failed", why: one.cant }) : make(one);
    draw();
  }

  /* ---- a clip that is on the page already ---- */
  function pass(file, was) {
    job = jobs.find((one) => one.source?.id === file.id);
    if (!job) {
      clear();
      job = { source: file, state: "ask", look: kept("look", "crop"), x: Number(kept("x", 0.5)), up: { id: file.id, state: "done", part: 1 } };
      jobs.push(job);
    }
    job.source = file; // as it is now
    want = "youtube";
    if (was) goOn(job, was);
    whyNot = null;
    show();
    const one = job;
    if (!one.file && one.state === "ask") one.finding = onDisk(one).catch(console.error);
  }
  // At the PC the clip's original can still be in the owner's folder. Then nothing has to come from Drive.
  // ask: whether the browser may put its own question about the folder, which it only does after a tap.
  async function onDisk(one, ask) {
    const { file, why } = await page.original(one.source, ask);
    if (one.file || one.app || !jobs.includes(one)) return;
    one.near = why;
    if (!file) return draw();
    one.disk = true;
    one.file = new File([file], one.source.name, { type: file.type || one.source.mimeType, lastModified: Number(recordedAt(one.source)) });
    one.url = URL.createObjectURL(one.file);
    await look(one); // the question stays on screen meanwhile
  }
  // The file can have gone from the folder in the meantime.
  async function redo(one) {
    if (one.source && one.disk && !(await one.file.slice(0, 1).arrayBuffer().catch(() => null))) Object.assign(one, { file: undefined, disk: false, near: "gone", clip: undefined, legs: ["drive", ...one.legs] });
    if (one.source && !one.file) pull(one);
    else if (one.cant) again(one);
    else make(one);
  }
  // It comes to this device first, in parts. They go to the browser's storage: a phone has no memory for a whole clip.
  async function pull(one) {
    const { signal } = (one.stop = new AbortController());
    Object.assign(one, { state: "reading", part: 0, why: "", held: false });
    draw();
    const { source } = one;
    const type = source.mimeType || "video/mp4";
    try {
      const { size, read } = page.sheets.inDrive(source, signal);
      const name = `from-drive ${source.id}`;
      const folder = await navigator.storage.getDirectory().then((root) => root.getDirectoryHandle(SHELF, { create: true })).catch(() => null);
      // All of it can be here still, from a time that was cut off. A part of it is never kept under this name.
      const had = await folder?.getFileHandle(name).then((there) => there.getFile()).catch(() => null);
      const whole = had?.size === size;
      const handle = whole ? null : await folder?.getFileHandle(name, { create: true }).catch(() => null);
      const out = await handle?.createWritable?.().catch(() => null);
      const parts = [];
      try {
        for (let at = whole ? size : 0, broken = 0; at < size; ) {
          let bytes;
          try {
            bytes = await read(at, Math.min(size, at + PART));
            if (!bytes.length) throw new Error("nothing came");
          } catch (error) {
            if (signal.aborted || error.held || ++broken > 5) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1000 * broken));
            continue;
          }
          broken = 0;
          if (out) await out.write(bytes);
          else parts.push(new Blob([bytes]));
          at += bytes.length;
          one.part = at / size;
          tick();
          if (signal.aborted) throw new Error("stopped");
        }
        await out?.close();
      } catch (error) {
        await out?.abort().catch(() => {});
        await folder?.removeEntry(name).catch(() => {});
        throw error;
      }
      if (out || whole) one.drop = () => folder.removeEntry(name).catch(() => {});
      await arrived(one, new File(whole ? [had] : out ? [await handle.getFile()] : parts, source.name, { type, lastModified: Number(recordedAt(source)) }));
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      Object.assign(one, { state: "failed", held: Boolean(error.held), why: error.held
        ? "Google Drive won't hand over this clip right now, because it was loaded too often. If you still have it on this device, choose it. Otherwise try again tomorrow."
        : error.name === "QuotaExceededError" ? "There isn't enough free space on this device for this clip." : "The clip didn't come through from Drive. Check your connection and try again." });
      draw();
    }
  }
  async function arrived(one, file) {
    Object.assign(one, { file, url: URL.createObjectURL(file), state: "reading", part: 1, held: false });
    draw();
    await look(one);
  }
  function drop(one) {
    one.stop?.abort();
    one.drop?.();
    if (one.url) URL.revokeObjectURL(one.url);
    if (one.copyUrl) URL.revokeObjectURL(one.copyUrl);
    jobs.splice(jobs.indexOf(one), 1);
  }
  const titleOf = (one) => clipText(one.source ?? { name: one.file.name, createdTime: new Date(one.file.lastModified) }).title;

  // The one press. It goes for every clip that was dropped with this one, and for YouTube it is the yes to the upload as well.
  let want = "youtube"; // the app that is picked on screen
  let entering = false;
  let whyNot = null; // { why, keys } when the sign-in failed
  async function go() {
    if (entering) return;
    const app = want;
    const first = job;
    const some = jobs.filter((one) => !one.app && ["ask", "reading"].includes(one.state));
    const posts = asksOne(job) || (app === "youtube" && owner.known());
    const all = asksOne(job); // straight up
    entering = true;
    whyNot = null;
    draw();
    for (const one of some.filter((other) => other.source)) {
      await one.finding;
      if (one.near === "ask" && (owner.by !== "google" || owner.signedIn())) await onDisk(one, true).catch(console.error); // Google's window needs the tap for itself
    }
    try {
      if (posts) await owner.signIn(true); // before the work, so nothing is left to ask when it is done
      else if (some.some((one) => one.source && !one.file) && owner.known()) await owner.signIn().catch(() => {}); // Drive gives the owner more room
      page.changed();
    } catch (error) {
      console.error(error);
      whyNot = { why: error.plain ? error.message : "The sign-in didn't work.", keys: owner.wantsKeys(error) };
      return;
    } finally {
      entering = false;
      draw();
      if (whyNot && open()) sheet.querySelector("#fit [role=alert]")?.scrollIntoView({ block: "center" });
    }
    if (all) return void send(some.map((one) => [one]));
    for (const one of some) {
      if (posts) {
        const { privacy, kids, description } = formOf(first);
        one.post = { ...formOf(one), privacy, kids, description, state: "ready" };
      }
      one.auto = posts;
      one.app = app;
      one.legs = [...(one.source && !one.file ? ["drive"] : []), "fit", ...(posts ? ["up"] : [])];
      if (one.source && !one.file) {
        pull(one);
        continue;
      }
      one.wantsPage = !one.source && owner.known() && (app === "page" || toPage);
      if (app === "page") one.state = "kept";
      else if (one.cant) Object.assign(one, { state: "failed", why: one.cant });
      else if (one.clip) make(one);
    }
    draw();
    if (some.some((one) => one.wantsPage)) await addToPage(some, app === "youtube");
  }
  // What goes to YouTube with a clip.
  const formOf = (one) => (one.form ??= { title: titleOf(one), description: "", privacy: "unlisted", kids: false });
  // Straight from a tap, since Face ID and Google's window want one.
  async function addToPage(some, youtube = false) {
    const waiting = some.filter((one) => one.wantsPage && !one.up);
    for (const one of waiting) one.pageWhy = one.pageKeys = "";
    try {
      if (!owner.signedIn()) await owner.signIn(youtube && owner.by === "google"); // one window from Google for both
      page.changed();
      for (const one of waiting) one.up = page.sheets.send(one.file, () => {
        noteLink(one);
        tick();
      });
    } catch (error) {
      console.error(error);
      for (const one of waiting) stuck(one, error);
    }
    draw();
  }
  function stuck(one, error) {
    one.pageWhy = error.plain ? error.message : "The sign-in didn't work.";
    one.pageKeys = owner.wantsKeys(error);
  }
  // The clip on the page gets a link to its post, once both are up.
  async function noteLink(one) {
    if (one.up?.state !== "done" || one.post?.state !== "done" || one.linked || one.post.privacy === "private") return;
    one.linked = true;
    await page.sheets.tie(one.up.id, one.post.id, one.file, one.post.tubed).then(() => one.direct && finish(one)).then(page.reload).catch((error) => {
      console.error(error);
      one.linked = false;
    });
  }

  async function post(one) {
    const about = one.post;
    Object.assign(about, { state: "goes", part: 0, why: "", keys: false, stop: new AbortController() });
    one.auto = false;
    draw();
    try {
      await owner.signIn(true);
      Object.assign(about, await owner.post(one.copy, about, (part) => {
        about.part = part;
        tick();
      }, about.stop.signal), { state: "done", ...(Math.max(one.done.w, one.done.h) >= 3840 && { tubed: String(Date.now()) }) });
      if (!open()) toast("It's on YouTube");
      if (one.direct) landed(one);
      else noteLink(one);
    } catch (error) {
      about.state = "ready";
      if (!about.stop.signal.aborted) {
        console.error(error);
        about.why = error.plain ? error.message : "The upload didn't work. Check your connection and try again.";
        about.keys = owner.wantsKeys(error);
      } else if (one.direct) return end(one);
      fill();
    }
    draw();
  }

  /* ---- straight up: one press for all of them, and nothing is asked on the way ----
     First every copy goes to YouTube, and each clip is on the page from then on. Then the originals go to Drive. */
  const how = { privacy: "unlisted", kids: false, ...JSON.parse(kept("how", "{}")) }; // how they go on YouTube
  const howText = () => `${{ unlisted: "Unlisted", public: "Public" }[how.privacy]}, ${how.kids ? "made for kids" : "not made for kids"}`;
  // What isn't finished, also after the page was closed. key: { name, title, privacy, kids, youtube, page }, the last two
  // being the ids it got so far. A clip is known by its name and its size.
  const left = JSON.parse(kept("left", "{}"));
  const keyOf = (file) => `${file.name}|${file.size}`;
  const wentOn = (one, news) => {
    if (news) Object.assign(left[one.key], news);
    else delete left[one.key];
    keep("left", JSON.stringify(left));
  };
  const jobOf = (file) => jobs.find((one) => one.direct && !one.finished && one.key === keyOf(file));
  // Whether another tab of this page is at work.
  const elsewhere = async () => !busy() && Boolean((await navigator.locks?.query().catch(() => null))?.held.some((lock) => lock.name === LOCK));
  const newJob = (file) => ({ file, url: URL.createObjectURL(file), state: "reading", look: kept("look", "crop"), x: Number(kept("x", 0.5)) });
  // key: what the clip is known by, when its file goes up under another name.
  async function straight(one, key = keyOf(one.file)) {
    const { file } = one;
    const was = left[key];
    const twin = page.twin(file);
    const title = one.form?.title.trim() || titleOf(one);
    const named = title === titleOf(one) ? file.name : nameFor(file, title);
    Object.assign(one, { direct: true, key, app: "youtube", auto: true, wantsPage: true, legs: ["fit", "up"], why: "" });
    one.post = { title, description: "", privacy: how.privacy, kids: how.kids, state: "ready", ...(was && { title: was.title, privacy: was.privacy, kids: was.kids, id: was.youtube, tubed: was.tubed }) };
    if (twin && postId(twin) && !was) return void Object.assign(one, { state: "kept", landed: true, finished: true, entry: twin.id });
    const name = was?.name ?? named;
    if (name !== file.name) one.file = new File([file], name, { type: file.type, lastModified: file.lastModified });
    left[key] ??= { name, title, privacy: how.privacy, kids: how.kids };
    wentOn(one, {});
    if (was?.youtube) {
      Object.assign(one, { state: "kept", entry: was.page, linked: Boolean(was.page) });
      one.post.state = "done";
      return landed(one);
    }
    if (one.state === "reading") return one.looks ? undefined : look(one);
    setOut(one);
  }
  // Clips from the My PC tab: [{ file, key }].
  function upload(items) {
    const some = items.map(({ file, key }) => [newJob(file), key]);
    jobs.push(...some.map(([one]) => one));
    send(some);
  }
  async function send(some) {
    for (const [one, key] of some) Object.assign(one, { direct: true, key: key ?? keyOf(one.file), post: { state: "ready" } }); // seen as waiting at once
    draw();
    for (const [one, key] of some) if (jobs.includes(one)) await straight(one, key);
    draw();
  }
  // HDR, or a kind of video this browser can't open: YouTube can, so it gets the clip itself.
  function asItIs(one) {
    const { w, h } = one.clip ?? {};
    const copy = new File([one.file], one.file.name, { type: one.file.type || "video/mp4" });
    Object.assign(one, { cant: "", state: "done", copy, copyUrl: URL.createObjectURL(copy), done: { w, h, same: true } });
    post(one);
  }
  function setOut(one) {
    if (one.clip?.hdr || (one.cant && !one.cant.includes("can't be read"))) return asItIs(one);
    if (one.cant) {
      Object.assign(one, { state: "failed", why: one.cant });
      fill();
      draw();
    } else make(one);
  }
  async function landed(one) {
    wentOn(one, { youtube: one.post.id, tubed: one.post.tubed });
    try {
      one.entry ??= await page.sheets.begin(one.file, one.post.id, one.post.tubed);
      if (one.entry) {
        one.linked = true;
        wentOn(one, { page: one.entry });
        page.reload().catch(console.error);
      }
    } catch (error) {
      console.error(error); // then it gets there with the original
    }
    one.landed = true;
    fill();
    draw();
  }
  // The originals, once nothing waits for YouTube any more.
  function fill() {
    if (jobs.some(before)) return;
    for (const one of jobs.filter((some) => some.direct && some.landed && !some.up)) {
      one.up = page.sheets.send(one.file, () => {
        if (one.entry && one.up?.state === "done") finish(one);
        else noteLink(one);
        tick();
      }, one.entry);
    }
  }
  function finish(one) {
    if (one.finished) return;
    one.finished = true;
    wentOn(one);
    if (!open()) drop(one);
    draw();
  }
  // Stopped before it was on YouTube: nothing of it is anywhere.
  function end(one) {
    if (!jobs.includes(one)) return;
    drop(one);
    wentOn(one);
    fill();
    if (job === one) {
      job = jobs.find((some) => some.direct);
      if (!job && open()) return closeSheet();
    }
    draw();
  }
  // How it is going with such a clip: { text, part, act }. act is what its button does: "stop", "again", "keys" or nothing.
  function saidOf(one) {
    const why = whyOf(one);
    if (why) return { text: why, act: one.post.keys ? "keys" : "again", bad: true };
    if (one.finished) return { text: "On your page and YouTube", id: one.entry ?? one.up?.id };
    if (one.landed) {
      const { state, part = 0 } = one.up ?? {};
      return state === "failed" ? { text: `It's on YouTube. The original isn't in Drive yet: ${one.up.why}`, act: "again", bad: true }
        : { text: `On YouTube. Original to Drive, ${Math.floor((state === "done" ? 1 : part) * 100)}%`, part: state === "done" ? 1 : part, id: one.entry };
    }
    if (one.post.state === "done") return { text: "On YouTube", part: 1 };
    if (["reading", "ask", "queued"].includes(one.state)) return { text: "Waiting", part: 0, act: "stop" };
    const { short, bar } = going(one);
    return { text: one.post.state === "goes" ? short.replace("Uploading", "To YouTube") : short, part: bar, act: "stop" };
  }
  // From a tap.
  function act(one) {
    const { act: what } = saidOf(one);
    if (what === "stop") one.post.state === "goes" ? one.post.stop.abort() : stop(one);
    else if (what === "keys") {
      window.open("keys/", "_blank");
      one.post.keys = false; // once this device is let in over there, the same button tries again
      tick();
    } else if (one.landed) retry(one);
    else if (one.state === "failed") {
      if (one.clip) return void make(one);
      Object.assign(one, { state: "reading", why: "", cant: "" });
      draw();
      look(one);
    } else if (what) post(one);
    else copyLink(saidOf(one).id);
  }
  const copyLink = (id) => navigator.clipboard.writeText(page.link(id)).then(() => toast(page.rough(id) ? "Link copied. The sharp version may need a few more minutes" : "Link copied"), () => toast("Your browser didn't let me copy it"));

  /* ---- the screen ---- */
  // While a phone works on a clip, one picture of it takes the place of the film, which would need a decoder and its memory.
  const stillFor = (one) => PHONE && making(one) && one.still;
  function grab(film, one) {
    if (!PHONE || one.still || !film.videoWidth || film.readyState < 2) return;
    const w = Math.min(800, film.videoWidth);
    const board = Object.assign(document.createElement("canvas"), { width: w, height: Math.round((w * film.videoHeight) / film.videoWidth) });
    board.getContext("2d").drawImage(film, 0, 0, board.width, board.height);
    one.still = board.toDataURL("image/jpeg", 0.8);
  }
  const frame = (one) => {
    const wide = one.clip ? `${one.clip.w} / ${one.clip.h}` : "16 / 9";
    const tall = APPS[one.app]?.tall;
    const blurred = tall && one.clip && tooWide(one.clip) && one.look === "blur";
    const cropped = tall && one.clip && tooWide(one.clip) && one.look === "crop";
    const shape = blurred ? "9 / 16" : wide;
    return `<div class="shot${blurred ? " tall" : ""}" style="--shape:${shape};--kept:${one.clip ? keptWidth(one.clip) : 1}">${blurred ? "<canvas width=\"27\" height=\"48\" aria-hidden=\"true\"></canvas>" : ""}${stillFor(one) ? `<img src="${escapeHtml(stillFor(one))}" alt="">` : one.url ? `<video src="${one.url}" muted loop playsinline autoplay aria-label="Your clip"></video>` : one.source && page.still(one.source, 800) ? `<img src="${escapeHtml(page.still(one.source, 800))}" alt="">` : ""}${cropped ? `<div class="keep" role="slider" tabindex="0" aria-label="What stays in the picture" aria-valuemin="0" aria-valuemax="100"></div>` : ""}</div>`;
  };
  const tweak = (one) => (APPS[one.app]?.tall && one.clip && tooWide(one.clip) && !one.post && ["queued", "working", "done"].includes(one.state)
    ? `<div class="pick"><button type="button" data-look="crop" aria-pressed="${one.look === "crop"}">Fill the screen</button><button type="button" data-look="blur" aria-pressed="${one.look === "blur"}">Whole picture</button></div>${one.look === "crop" ? `<p class="note">Drag the bright part to choose what stays.</p>` : ""}` : "");
  const many = () => (jobs.length > 1 && !job.direct ? `<div class="jobs">${jobs.map((one, i) => one.direct ? "" : `<button type="button" data-job="${i}" aria-pressed="${one === job}"><strong>${escapeHtml(titleOf(one))}</strong><span></span></button>`).join("")}</div>` : "");
  const pageLine = (one) => (one.wantsPage ? `<div class="sending" id="onpage"><strong>The original, on your page</strong><div class="line"><i></i></div><div class="tail"><span></span><button type="button" id="again"></button></div></div>` : "");

  const formHtml = ({ title, description, privacy, kids }, alone = true) => `${alone ? `<label for="posttitle">Title on YouTube</label><input type="text" id="posttitle" maxlength="100" value="${escapeHtml(title)}" autocomplete="off">` : `<p class="note">On YouTube each clip gets its own title.</p>`}
<div class="pick three" role="group" aria-label="Who can see it on YouTube">${Object.entries(SEEN).map(([value, name]) => `<button type="button" data-seen="${value}" aria-pressed="${privacy === value}">${name}</button>`).join("")}</div>
<details class="extra"${description ? " open" : ""}><summary>Description</summary><textarea id="about" aria-label="Description on YouTube" maxlength="1600">${escapeHtml(description)}</textarea></details>
<label class="tick"><input type="checkbox" id="kids"${kids ? " checked" : ""}> This video is made for kids</label>`;
  const certify = (press) => `<p class="note">By clicking "${press}", you certify that the content you are uploading complies with the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a>, including its Community Guidelines. Please be sure not to violate others' copyright or privacy rights. <a href="privacy.html" target="_blank">Privacy</a></p>`;
  const whyHtml = (about) => (about?.why ? `<p class="note bad" role="alert">${escapeHtml(about.why)}${about.keys ? ' <a href="keys/" target="_blank">Your devices</a>' : ""}</p>` : "");

  const upBody = (one) => {
    const some = jobs.filter((other) => !other.app).length;
    return `<div class="up">${frame(one)}</div>${one.cant ? `<p class="note">${one.cant.includes("can't be read") ? escapeHtml(one.cant) : "This browser can't make a copy of this clip, so YouTube gets the clip itself."}</p>` : ""}
<label for="posttitle">Title</label><input type="text" id="posttitle" maxlength="100" value="${escapeHtml(formOf(one).title)}" autocomplete="off">
${howHtml()}
${whyHtml(whyNot)}
<div class="act"><button type="button" class="pill w press" id="start"${entering || (some < 2 && one.cant?.includes("can't be read")) ? " disabled" : ""}>${entering ? "One moment" : some > 1 ? `Upload all ${some}` : "Upload"}</button><button type="button" class="pill press" id="others">Other apps</button></div>${certify("Upload")}`;
  };
  const howHtml = () => `<div class="pick" role="group" aria-label="Who can see it on YouTube">${["unlisted", "public"].map((value) => `<button type="button" data-how="${value}" aria-pressed="${how.privacy === value}">${SEEN[value]}</button>`).join("")}</div><label class="tick"><input type="checkbox" id="howkids"${how.kids ? " checked" : ""}> Made for kids</label>`;
  // Its buttons, on whichever sheet they are.
  function wireHow(place, then = () => {}) {
    const save = () => {
      keep("how", JSON.stringify(how));
      then();
    };
    for (const button of place.querySelectorAll("[data-how]")) button.onclick = () => {
      how.privacy = button.dataset.how;
      for (const one of place.querySelectorAll("[data-how]")) one.setAttribute("aria-pressed", one === button);
      save();
    };
    const box = place.querySelector("#howkids");
    if (box) box.onchange = () => {
      how.kids = box.checked;
      save();
    };
  }
  // All that went straight up, one under the other.
  const upsBody = () => {
    const ups = jobs.filter((one) => one.direct);
    return `<div class="ups">${ups.map((one) => `<div class="sending" data-up="${jobs.indexOf(one)}"><strong>${escapeHtml(one.post.title ?? titleOf(one))}</strong><div class="line"><i></i></div><div class="tail"><span role="status"></span><button type="button"></button></div></div>`).join("")}</div><p class="note">${ups.every((one) => one.finished) ? ups.some((one) => one.post.tubed) ? "All done. YouTube is still making the sharp version, so give it a few minutes before you share." : "All done. Your friends can watch now." : "Keep this page open until it's done. You can close this window meanwhile."}</p><div class="act"><button type="button" class="pill press" id="more">Add more</button></div>`;
  };
  function askBody(one) {
    const some = jobs.filter((other) => !other.app).length;
    const mine = owner.known();
    if (one.cant && mine && !one.source) want = "page";
    if (want === "page" && (!mine || one.source)) want = "youtube";
    const apps = [["youtube", "YouTube"], ["tiktok", "TikTok"], ["instagram", "Instagram"], ...(mine && !one.source ? [["page", "Just my page"]] : [])];
    const posts = want === "youtube" && mine;
    const press = posts ? "Compress and upload to YouTube" : want === "page" ? "Put it on my page" : `Compress for ${APPS[want].name}`;
    const from = !one.source ? "" : one.disk ? "It's made from the original on this PC, so nothing comes from Drive. " : one.file ? "" : {
      ask: `Your browser may ask to look in your clip folder first. If the clip isn't there, ${sizeText(one.source)} come from Drive. `,
      gone: `The clip isn't in your clip folder on this PC, so ${sizeText(one.source)} come from Drive first. `,
      unset: `${sizeText(one.source)} come from Drive first. Choose your clip folder under My PC, and clips that are still on this PC are used from there. `,
    }[one.near] ?? `${sizeText(one.source)} come from Drive first${PHONE ? ", so use Wi-Fi" : ""}. `;
    const after = { youtube: mine ? "" : "The copy is made on this device. Nothing is uploaded.", page: "It goes up as it is.", tiktok: "You get a tall copy to save and post on TikTok.", instagram: "You get a tall copy to save and post on Instagram." }[want];
    return `${one.source ? "" : frame(one)}${some > 1 ? `<h3>Where are these ${some} clips going?</h3>` : ""}
<div class="pick apps${apps.length}" role="group" aria-label="Where is it going?">${apps.map(([id, name]) => `<button type="button" data-app="${id}" aria-pressed="${want === id}"${one.cant && id !== "page" ? " disabled" : ""}>${name}</button>`).join("")}</div>
${one.cant ? `<p class="note bad">${escapeHtml(one.cant)}</p>` : ""}${posts ? formHtml(formOf(one), some < 2) : ""}
${!one.source && mine && want !== "page" ? `<label class="tick"><input type="checkbox" id="too"${toPage ? " checked" : ""}> Put the original on my page too</label>` : ""}
${from || after || postId(one.source ?? {}) ? `<p class="note">${from}${after}${posts && postId(one.source ?? {}) ? " It is on YouTube already: this upload takes that one's place in the player." : ""}</p>` : ""}${posts ? certify(press) : ""}${whyHtml(whyNot)}
<div class="act"><button type="button" class="pill w press" id="start"${entering || (one.cant && want !== "page") ? " disabled" : ""}>${entering ? "One moment" : press}</button></div>`;
  }
  function doneBody(one) {
    const { w, h, card, same, close } = one.done;
    const less = one.copy.size < one.file.size ? ` instead of ${sizeText(one.file)}` : "";
    const how = same ? `. ${APPS[one.app].name} takes this clip as it is, so its picture wasn't compressed` : card ? ", made on your graphics card" : "";
    // From the worst of five moments, before the app compresses it again. 40 dB and up is very hard to tell apart by eye.
    const kept = close ? ` Checked against your clip: ${close >= 40 ? "very hard to tell apart" : close >= 35 ? "close, with a little fine detail lost" : "some fine detail is lost"} (${Math.round(close)} dB).` : "";
    const facts = `<p class="note">${w ? `${w} × ${h}, ` : ""}${sizeText(one.copy)}${less}${how}.${kept}</p>`;
    const save = `<a class="pill press" id="keepit" href="${one.copyUrl}" download="${escapeHtml(one.copy.name)}">${icon("down")}Save the copy</a>`;
    if (one.app !== "youtube" || !owner.known()) {
      const { open: address, site, hint, hd } = WHERE[one.app];
      const hand = PHONE && navigator.canShare?.({ files: [one.copy] });
      return `${facts}<p>${hand ? `Share it to ${site}, or save it first.` : `Saves the copy and opens ${site}: ${hint}.`}</p>${hd && PHONE ? `<p>${hd}</p>` : ""}<div class="act">${hand ? `<button type="button" class="pill w press" id="share">Share it</button>` : `<button type="button" class="pill w press" id="go" data-to="${address}">Save and open ${site}</button>`}${save}</div>`;
    }
    one.post ??= { ...formOf(one), state: "ready" };
    const { state, privacy, id, channel } = one.post;
    if (state === "done") return `<p>It's on YouTube${channel ? `, on ${escapeHtml(channel)}` : ""}, ${SEEN[privacy].toLowerCase()}. YouTube may need a while before it shows 4K.</p>${facts}<div class="act"><a class="pill w press" href="https://youtu.be/${escapeHtml(id)}" target="_blank" rel="noopener">Open on YouTube</a>${save}</div>`;
    return `${facts}${formHtml(one.post)}${whyHtml(one.post)}${certify("Upload to YouTube")}<div class="act"><button type="button" class="pill w press" id="upload">Upload to YouTube</button>${save}</div>`;
  }
  // One line for all of it: from Drive, compressing, uploading.
  const HEAVY = { drive: 3, fit: 4, up: 3 };
  const legOf = (one) => (coming(one) ? "drive" : one.post?.state === "goes" ? "up" : "fit");
  const making = (one) => coming(one) || ["queued", "working"].includes(one.state) || one.post?.state === "goes";
  const goingHtml = () => `<div class="sending" id="making"><strong></strong><div class="line"><i></i></div><div class="tail"><span role="status"></span><button type="button" id="stop">Stop</button></div></div><p class="note">${job.disk ? "Made from the original on this PC. " : ""}Keep this page open until it's done.</p>`;
  function going(one) {
    const leg = legOf(one);
    const legs = one.legs?.includes(leg) ? one.legs : [leg];
    const part = (leg === "up" ? one.post.part : one.part) ?? 0;
    const sum = (some) => some.reduce((all, name) => all + HEAVY[name], 0);
    const at = legs.indexOf(leg);
    const full = `${Math.floor(part * 100)}%`;
    return {
      bar: (sum(legs.slice(0, at)) + HEAVY[leg] * part) / sum(legs),
      title: { drive: "Getting the clip from Drive", fit: `Compressing for ${APPS[one.app].name}`, up: "Uploading to YouTube" }[leg],
      text: [legs.length > 1 ? `Step ${at + 1} of ${legs.length}` : "", leg === "drive" ? `${full} of ${sizeText(one.source)}` : leg === "up" ? `${full} of ${sizeText(one.copy)}` : one.state === "queued" ? "waiting for the one before it" : [full, leftText(part, one.took ?? 0)].filter(Boolean).join(", ")].filter(Boolean).join(": "),
      short: `${{ drive: "From Drive", fit: "Compressing", up: "Uploading" }[leg]}, ${full}`,
    };
  }
  function body(one) {
    if (one.direct) return upsBody();
    if (["ask", "reading"].includes(one.state) && !one.app && asksOne(one)) return upBody(one);
    if (making(one)) return `${frame(one)}${one.post ? "" : tweak(one)}${goingHtml()}${pageLine(one)}`;
    if (one.state === "reading") return `${frame(one)}<p class="note">Reading the clip</p>`;
    if (one.state === "ask") return askBody(one);
    if (one.state === "kept") return `${frame(one)}${pageLine(one)}<div class="act"><button type="button" class="pill w press" id="more">Add another</button></div>`;
    if (one.state === "failed") return `<p class="bad" role="alert">${escapeHtml(one.why)}</p>${pageLine(one)}<div class="act">${one.held ? `<button type="button" class="pill w press" id="here">Choose the file</button>` : ""}<button type="button" class="pill${one.held ? "" : " w"} press" id="redo">Try again</button><button type="button" class="pill press" id="other">Another app</button></div>`;
    return `${frame(one)}${tweak(one)}${doneBody(one)}${pageLine(one)}<div class="ends"><button type="button" class="out" id="other">Make it for another app</button><button type="button" class="out" id="more">Add another clip</button></div>`;
  }

  function show() {
    if (!job) return choose();
    sheet = openSheet(titleOf(job), `<div id="fit"></div>`);
    sheet.classList.add("fits");
    drawn = "";
    draw();
  }
  let drawn = "";
  function draw() {
    pill();
    if (!open() || !job || !jobs.includes(job)) return;
    const place = sheet.querySelector("#fit");
    if (!place) return;
    sheet.querySelector("header h2").textContent = job.direct ? "Your uploads" : asksOne(job) && !job.app && jobs.filter((one) => !one.app).length > 1 ? "Your clips" : titleOf(job);
    // The film keeps playing where only the words under it change.
    const film = place.querySelector(".shot video");
    const at = film?.currentTime;
    if (film && making(job) && film.src === job.url) grab(film, job);
    const html = many() + body(job);
    if (html === drawn) return tick();
    drawn = html;
    if (film && PHONE) {
      film.pause();
      film.removeAttribute("src"); // Safari keeps a film's memory for a while otherwise
      film.load();
    }
    place.innerHTML = html;
    wire(place, at);
    tick();
  }
  const pageText = (one) => {
    if (one.pageWhy) return one.pageWhy;
    if (!one.up) return "Waiting for your sign-in";
    const { state, part, why, words } = one.up;
    return { waits: "Waiting", goes: `${Math.floor(part * 100)}% of ${sizeText(one.file)}`, done: `There now. ${words ?? ""}`.trim(), failed: why }[state];
  };
  const stateText = (one) => ({ reading: coming(one) ? `From Drive ${Math.floor((one.part ?? 0) * 100)}%` : "Reading", ask: asksOne(one) ? "Ready" : "Where to?", queued: "Waiting", working: `${APPS[one.app]?.name} ${Math.floor((one.part ?? 0) * 100)}%`, done: one.post?.state === "done" ? "Posted" : one.post?.state === "goes" ? going(one).short : `${APPS[one.app]?.name} copy ready`, failed: "Didn't work", kept: "Your page" })[one.state];
  function tick() {
    pill();
    if (!open() || !job) return;
    const fill = (id, part, text) => {
      const row = sheet.querySelector(id);
      if (!row) return;
      row.querySelector("i").style.transform = `scaleX(${part})`;
      row.querySelector("span").textContent = text;
    };
    for (const row of sheet.querySelectorAll("[data-up]")) if (jobs[row.dataset.up]) putRow(row, saidOf(jobs[row.dataset.up]));
    if (making(job)) {
      const { bar, title, text } = going(job);
      fill("#making", bar, text);
      const head = sheet.querySelector("#making strong");
      if (head) head.textContent = title;
    }
    fill("#onpage", job.up?.state === "done" ? 1 : job.up?.part ?? 0, job.wantsPage ? pageText(job) : "");
    const again = sheet.querySelector("#again");
    if (again) {
      again.hidden = !(job.pageWhy || !job.up || job.up.state === "failed");
      again.textContent = job.pageKeys ? "Your devices" : job.up || job.pageWhy ? "Try again" : "Sign in";
    }
    sheet.querySelectorAll("[data-job]").forEach((button) => (button.querySelector("span").textContent = stateText(jobs[button.dataset.job])));
  }
  // While the sheet is closed, a small button leads back to the work.
  function pill() {
    stayAwake();
    forWork();
    page.moved();
    const one = jobs.find((some) => some.state === "working") ?? jobs.find(coming) ?? jobs.find((some) => some.post?.state === "goes") ?? jobs.findLast((some) => some.state === "done" && !some.seen && !some.direct);
    chip.hidden = open() || !one;
    if (chip.hidden) return;
    chip.textContent = making(one) ? going(one).short : one.post?.state === "done" ? "It's on YouTube" : `${APPS[one.app].name} copy is ready`;
    chip.onclick = () => {
      job = one;
      show();
    };
  }

  /* ---- what the buttons do. In braces: a handler that gives false would cancel the tap ---- */
  function wire(place, at) {
    const on = (id, act) => {
      const button = place.querySelector(id);
      if (button) button.onclick = () => { act(button); };
    };
    const film = place.querySelector(".shot video");
    if (film) {
      if (at) film.currentTime = at;
      film.onerror = () => film.parentElement.classList.add("unseen-film");
      // The graphics card is wanted elsewhere while a copy is made.
      if (["queued", "working"].includes(job.state)) film.onloadeddata = () => {
        film.pause();
        grab(film, job);
        if (stillFor(job)) draw();
      };
    }
    const back = place.querySelector(".shot canvas");
    const seen = film ?? place.querySelector(".shot img");
    if (back && seen) {
      const pen = back.getContext("2d");
      const paint = () => {
        if (!seen.isConnected) return;
        const [sw, sh] = film ? [film.videoWidth, film.videoHeight] : [seen.naturalWidth, seen.naturalHeight];
        const w = (sh * 9) / 16;
        if (sw) pen.drawImage(seen, (sw - w) / 2, 0, w, sh, 0, 0, 27, 48);
        if (film || !sw) setTimeout(paint, seen.paused ? 400 : 100);
      };
      paint();
    }
    if (job.state === "done") job.seen = true;
    for (const button of place.querySelectorAll("[data-app]")) button.onclick = () => {
      want = button.dataset.app;
      whyNot = null;
      draw();
    };
    for (const button of place.querySelectorAll("[data-job]")) button.onclick = () => {
      job = jobs[button.dataset.job];
      draw();
    };
    for (const button of place.querySelectorAll("[data-look]")) button.onclick = () => {
      if (job.look === button.dataset.look) return;
      job.look = button.dataset.look;
      keep("look", job.look);
      make(job);
    };
    // What is typed is kept at once, so nothing that is drawn anew loses it.
    const form = job.post?.state === "ready" ? job.post : formOf(job);
    for (const button of place.querySelectorAll("[data-seen]")) button.onclick = () => {
      form.privacy = button.dataset.seen;
      for (const one of place.querySelectorAll("[data-seen]")) one.setAttribute("aria-pressed", one === button);
    };
    for (const [id, name, value] of [["#posttitle", "title", "value"], ["#about", "description", "value"], ["#kids", "kids", "checked"]]) {
      const field = place.querySelector(id);
      if (field) field.oninput = () => { form[name] = field[value]; };
    }
    on("#start", go);
    on("#others", () => {
      apart = true;
      want = "tiktok";
      draw();
    });
    wireHow(place);
    for (const row of place.querySelectorAll("[data-up]")) row.querySelector("button").onclick = () => { act(jobs[row.dataset.up]); };
    const too = place.querySelector("#too");
    if (too) too.onchange = () => {
      toPage = too.checked;
      keep("page", toPage ? "on" : "off");
    };
    on("#upload", () => post(job));
    on("#share", () => navigator.share({ files: [job.copy], title: titleOf(job) }).catch(() => {}));
    on("#go", (button) => {
      place.querySelector("#keepit").click();
      window.open(button.dataset.to, "_blank", "noopener");
    });
    on("#again", () => (job.pageKeys ? toKeys(job) : job.up ? retry(job) : addToPage([job], job.app === "youtube")));
    on("#stop", () => (job.post?.state === "goes" ? job.post.stop.abort() : stop(job)));
    on("#redo", () => redo(job));
    on("#other", () => again(job));
    on("#here", () => {
      const one = job;
      page.sheets.fileFor(one.source, (text) => (place.querySelector("[role=alert]").textContent = text), (file) => arrived(one, file));
    });
    on("#more", () => {
      job = undefined;
      choose();
    });
    crop(place.querySelector(".keep"));
  }
  // Once this device is let in over there, the same button tries again.
  function toKeys(one) {
    window.open("keys/", "_blank");
    one.pageKeys = false;
    tick();
  }
  async function retry(one) {
    try {
      if (!owner.signedIn()) await owner.signIn();
      page.sheets.again(one.up);
    } catch (error) {
      stuck(one, error);
      tick();
    }
  }
  function stop(one) {
    const was = one.state;
    one.turn = undefined;
    one.stop?.abort();
    one.direct ? end(one) : again(one);
    if (was !== "working") return;
    pumping = false;
    halt().then(pump);
  }
  // Back to the question, with the same clip. What is on the page already stays there.
  function again(one) {
    if (one.copyUrl) URL.revokeObjectURL(one.copyUrl);
    Object.assign(one, { app: undefined, state: "ask", copy: undefined, copyUrl: undefined, done: undefined, post: undefined, auto: false, seen: false, linked: false });
    whyNot = null;
    draw();
  }

  // The bright part of the picture is what a tall screen keeps.
  function crop(part) {
    if (!part) return;
    const shot = part.parentElement;
    const one = job;
    const keptPart = keptWidth(one.clip);
    const put = (x) => {
      one.x = Math.min(1, Math.max(0, x));
      if (Math.abs(one.x - 0.5) < 0.025) one.x = 0.5;
      shot.style.setProperty("--spot", one.x);
      part.ariaValueNow = Math.round(one.x * 100);
    };
    put(one.x);
    let from = null;
    let timer;
    const settle = () => {
      keep("x", one.x);
      clearTimeout(timer);
      timer = setTimeout(() => jobs.includes(one) && make(one), 350);
    };
    shot.onpointerdown = (event) => {
      if (event.button) return;
      const box = shot.getBoundingClientRect();
      const under = (event.clientX - box.left) / box.width;
      const left = one.x * (1 - keptPart);
      // A press outside the bright part brings it there.
      if (under < left || under > left + keptPart) put((under - keptPart / 2) / (1 - keptPart));
      from = { at: event.clientX, x: one.x, wide: box.width * (1 - keptPart), was: left };
      clearTimeout(timer);
      shot.setPointerCapture(event.pointerId);
    };
    shot.onpointermove = (event) => {
      if (from) put(from.x + (event.clientX - from.at) / from.wide);
    };
    shot.onpointerup = shot.onpointercancel = () => {
      if (!from) return;
      const moved = Math.abs(one.x * (1 - keptPart) - from.was) > 0.002;
      from = null;
      if (moved) settle();
    };
    part.onkeydown = (event) => {
      const by = { ArrowLeft: -0.05, ArrowRight: 0.05 }[event.key];
      if (!by) return;
      event.preventDefault();
      put(one.x + by);
      settle();
    };
  }

  // The empty sheet: drop or choose.
  function choose() {
    job = undefined;
    page.sheets.addSheet();
  }

  /* ---- dropping, anywhere on the page ---- */
  const over = (on) => document.documentElement.classList.toggle("dropping", on);
  const carries = (event) => [...(event.dataTransfer?.types ?? [])].includes("Files");
  let leaving;
  addEventListener("dragover", (event) => {
    if (!carries(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    over(true);
    clearTimeout(leaving);
    leaving = setTimeout(over, 250, false); // "dragleave" comes for every element passed
  });
  addEventListener("drop", (event) => {
    if (!carries(event)) return;
    event.preventDefault();
    over(false);
    take(event.dataTransfer.files);
  });

  function closed() {
    jobs.filter((one) => one.finished).forEach(drop);
    if (!jobs.includes(job)) job = undefined;
    pill();
  }

  return {
    take, pass, upload, jobOf, saidOf, act, elsewhere, wasCut, closed, howText, howHtml, wireHow, certify, copyLink,
    isLeft: (file) => Boolean(left[keyOf(file)]),
    leave: (file) => wentOn({ key: keyOf(file) }),
    show: () => (busy() || jobs.some((one) => one.state === "done" && !one.seen) ? ((job = jobs.findLast((one) => one.app) ?? jobs[0]), show()) : choose()),
  };
}
