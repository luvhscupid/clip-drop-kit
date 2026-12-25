// build.mjs puts this and the files it imports into index.html.
import cfg from "./config.js";
import { siteName } from "./site.mjs";
import { WORDS, bitrate, cantPlayHtml, cardHtml, clipText, dayName, downloadUrl, escapeHtml, factsUrl, fileHtml, fileKind, find, isClip, isFile, isLink, linkOf, listHtml, listUrl, maybeRough, neitherHtml, newestFirst, noTubeHtml, postId, refusedHtml, selectedId, shareUrl, sizeText, startAt, stillUrl, tubeWhy, videoUrl, withLink, wordsOf } from "./clips.mjs";
import { BARS, barsSvg, choices, clockText, icon, scrubber, still } from "./glass.mjs";
import { commentAt, commentNear, isNotes, notesName, notesOf, readNotes, withComment } from "./notes.mjs";
import { tubeDeck } from "./tube.mjs";
import { makeOwner } from "./owner.mjs";
import { makeTools } from "./manage.mjs";
import { makeFitter } from "./fitter.mjs";
import { makeDesk } from "./desk.mjs";
import { APPLE, addressOf, beginVisit, busyness, hev1Offset, readIndex, settled, thrifty, tidyKept, watch } from "./player.mjs";
import { captions, fromVtt, isSubtitles, subtitlesOf } from "./subtitles.mjs";

window.clipsStep = "starting";
const SITE = siteName(cfg);
const times = {}; // what ?stats shows: milliseconds since the page was asked for
const mark = (name) => (times[name] ??= Math.round(performance.now()));
mark("script");
const $ = (name) => document.getElementById(name);
const page = document.documentElement;
// Two video elements: one shows the open clip, the other gets the clip that is likely next ready. They swap places.
let video = $("video");
let spare = $("spare");
const deck = tubeDeck($("tube")); // YouTube's player, which takes the place of the open one
const onVideo = (type, act) => {
  for (const one of [video, spare, deck]) one.addEventListener(type, (event) => event.target === video && act());
};
const player = $("player");
const stage = $("stage");
const reel = $("reel");
const wantStats = new URLSearchParams(location.search).has("stats"); // see stats.mjs
const HEAVY = 100; // Mbps

let files; // the folder, as Drive lists it, without the subtitles
let texts = []; // the subtitles in it
let noted = []; // the notes and comments in it
let links = []; // which clips have a YouTube version, where the clip itself can't say so
let clips = []; // newest first
let tab = "clips"; // or "files", or "new": the clips on the owner's PC
let finding = false;
let words = "";
let current = null; // the open clip
let closeClip = () => {};
let engine; // what player.mjs gave for the open clip
let cameFromList = false;
let rate = 1;
let full = false;

// A short move, for who wants moves. The curve is one that a phone's graphics chip can do by itself.
const move = (one, frames, duration, easing = POP) => (still.matches ? undefined : one?.animate(frames, { duration, easing }));

// Everything that can be pressed gives way under the finger, also at a tap that is over at once. In a list it waits a
// moment, since a finger there may be about to scroll.
let pushed = null; // { one, at, later }
document.addEventListener("pointerdown", (event) => {
  const one = event.button ? null : event.target.closest?.(".press, .clip, .open");
  if (!one) return;
  const push = () => {
    mine.at = performance.now();
    one.classList.add("down");
  };
  const mine = (pushed = { one, push, at: 0 });
  if (one.matches(".press")) push();
  else mine.later = setTimeout(push, 70);
}, { capture: true, passive: true });
for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, () => {
  if (!pushed) return;
  const { one, push, at, later } = pushed;
  pushed = null;
  clearTimeout(later);
  if (type === "pointerup" && !at) push();
  setTimeout(() => pushed?.one !== one && one.classList.remove("down"), type === "pointerup" ? Math.max(0, 130 - (performance.now() - (at || performance.now()))) : 0);
}, { capture: true, passive: true });

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("on"), 2600);
}
const POP = "cubic-bezier(.3,1.4,.5,1)";
const put = (button, name, label) => {
  if (button.dataset.icon !== name) {
    button.innerHTML = icon(name);
    if (button.dataset.icon) move(button.firstChild, [{ transform: "scale(.55)", opacity: 0.2 }, { transform: "none", opacity: 1 }], 260);
  }
  button.dataset.icon = name;
  if (label) button.ariaLabel = label;
};
document.addEventListener("load", (event) => event.target.matches?.("#view .still img") && mark("first cover"), true);
// A still that won't load leaves the plain tile behind it.
// Drive's links to stills run out after some hours, so one from a kept list gets a second chance with the new link.
let broken = false;
document.addEventListener("error", (event) => {
  const image = event.target;
  if (!image.matches?.("#view img")) return;
  image.remove();
  broken = true;
}, true);

/* ---- the page takes its colour from the clip ---- */
const NEUTRAL = "#17120f";
const looks = new Map(); // id: { colour, dark }

// Small things kept in this browser so the next visit has them at once: the list, covers and shapes.
// A private window can refuse, and the storage can be full: then they are asked for again.
const keep = (name, value) => {
  try {
    localStorage[`clip-drop ${name}`] = value;
  } catch { /* see above */ }
};
const kept = (name) => {
  try {
    return localStorage[`clip-drop ${name}`];
  } catch { /* see above */ }
};
function forgetDeleted() {
  tidyKept(clips.map((file) => file.id)).catch(() => {});
  try {
    for (const key of Object.keys(localStorage)) {
      const id = /^clip-drop (?:still|shape) (.+)$/.exec(key)?.[1];
      if (id && !clips.some((file) => file.id === id)) localStorage.removeItem(key);
    }
  } catch { /* see above */ }
}

const BLACK = "none"; // kept in place of a picture for a clip that is black from start to end
const made = new Map(); // id: a still taken from the clip itself, as a data address
function loadStills() {
  for (const { id } of clips) {
    const picture = made.has(id) ? "" : kept(`still ${id}`);
    if (picture?.startsWith("data:")) made.set(id, picture);
  }
}

// What a clip's index says: { bars, label }. bars is its shape, or null; label is where H.265 is labelled, or -1.
const shapes = new Map();
function shapeOf(file) {
  if (!shapes.has(file.id)) {
    try {
      const shape = JSON.parse(kept(`shape ${file.id}`));
      if (shape) shapes.set(file.id, shape);
    } catch { /* not read yet */ }
  }
  return shapes.get(file.id);
}
function setShape(file, index) {
  if (!index) return;
  const shape = { bars: busyness(index, BARS)?.map((bar) => Math.round(bar * 100) / 100) ?? null, label: hev1Offset(index) };
  shapes.set(file.id, shape);
  keep(`shape ${file.id}`, JSON.stringify(shape));
}

// The shape is also kept with the clip, a letter for each bar, so that a clip on YouTube needs nothing from its video in Drive.
const barsText = (file) => shapeOf(file)?.bars?.map((bar) => Math.round(bar * 35).toString(36)).join("") ?? "";
const savedBars = (file) => String(file.properties?.bars ?? linkOf(links, file.id)?.properties?.bars ?? "");
function barsOf(file) {
  const text = savedBars(file);
  return shapeOf(file)?.bars ?? (text.length === BARS && /^[0-9a-z]+$/.test(text) ? [...text].map((one) => parseInt(one, 36) / 35) : undefined);
}

// source is a picture or canvas this page may read.
function measure(source) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext("2d");
  pen.imageSmoothingQuality = "high";
  pen.drawImage(source, 0, 0, 1, 1);
  const rgb = [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3);
  const top = Math.max(...rgb);
  const dark = top < 14;
  return { dark, top, colour: dark ? NEUTRAL : `rgb(${rgb.map((one) => Math.round(Math.max(8, 44 * (one / top) ** 1.6))).join(" ")})` };
}
function lookOf(file) {
  if (!looks.has(file.id)) {
    looks.set(file.id, new Promise((resolve) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.referrerPolicy = "no-referrer";
      image.onerror = () => resolve({ colour: NEUTRAL, dark: false });
      image.onload = () => {
        try {
          resolve(measure(image));
        } catch {
          image.onerror();
        }
      };
      image.src = stillOf(file, 32) || "data:,";
    }));
  }
  return looks.get(file.id);
}
const showing = () => current ?? clips[0];
async function tint(file) {
  const { colour } = file ? await lookOf(file) : { colour: NEUTRAL };
  if (file !== showing()) return;
  page.style.setProperty("--ground", colour);
  document.querySelector("meta[name=theme-color]").content = colour;
}
const stillOf = (file, size) => made.get(file.id) ?? stillUrl(file, size);

// Drive takes its still from the start of a clip, which is often a black loading screen. Such a clip gets the
// brightest frame from these places, or the first that is bright enough. Gives a data address, BLACK when there is
// nothing to see anywhere, or "" when it could not look.
const PLACES = [0.5, 0.85, 0.25, 0.97];
const BRIGHT = 70; // of 255, the average over the picture
let stopLooking = () => {};
function brightFrame(file) {
  return new Promise((resolve) => {
    let best = { top: 0, picture: BLACK };
    const clip = document.createElement("video");
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 540;
    let place = 0;
    const done = (picture = "") => {
      clearTimeout(late);
      clip.onerror = clip.onseeked = clip.onloadedmetadata = null;
      clip.removeAttribute("src");
      clip.load();
      clip.remove();
      resolve(picture);
    };
    const late = setTimeout(done, 30000);
    stopLooking = () => done();
    const look = () => (place < PLACES.length ? (clip.currentTime = clip.duration * PLACES[place++]) : done(best.picture));
    clip.crossOrigin = "anonymous";
    clip.muted = clip.playsInline = true;
    clip.preload = "auto";
    clip.onerror = () => done();
    // An iPhone draws nothing from a video that has never played, so it plays muted for a moment first. If that is
    // refused (Low Power Mode), the seek is tried all the same.
    clip.onloadedmetadata = async () => {
      if (!clip.videoWidth) return done();
      await Promise.race([clip.play().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 8000))]);
      if (!clip.onseeked) return;
      clip.pause();
      look();
    };
    clip.onseeked = async () => {
      // "seeked" can come before the frame is ready to draw
      await new Promise((resolve) => {
        clip.requestVideoFrameCallback?.(resolve);
        setTimeout(resolve, 400);
      });
      if (!clip.onseeked) return;
      try {
        canvas.getContext("2d").drawImage(clip, 0, 0, 960, 540);
        const { dark, top } = measure(canvas);
        if (!dark && top > best.top) best = { top, picture: canvas.toDataURL("image/jpeg", 0.75) };
        if (best.top >= BRIGHT) done(best.picture);
        else look();
      } catch {
        done();
      }
    };
    clip.className = "peek";
    clip.setAttribute("aria-hidden", "true");
    clip.src = videoUrl(cfg, file.id);
    document.body.append(clip);
  });
}

const bright = new Set(); // covers that have been seen: they are there at once the next time
// A dark clip never shows as a black box: until a frame is found, and if none is, its cover is the clip's own shape.
const placeOf = (file) => $("view").querySelector(`[data-id="${file.id}"] .still`);
async function cover(file) {
  const place = placeOf(file);
  if (!place) return;
  const picture = made.get(file.id);
  if (picture) {
    place.querySelector(".cover")?.remove();
    let image = place.querySelector("img");
    if (!image) place.prepend((image = new Image()));
    image.alt = "";
    image.removeAttribute("srcset");
    image.src = picture;
    image.classList.add("seen");
  } else if ((await lookOf(file)).dark) {
    if (!place.isConnected || made.has(file.id)) return;
    place.querySelector(".cover")?.remove();
    place.insertAdjacentHTML("afterbegin", `<span class="cover">${barsSvg(barsOf(file))}</span>`);
  } else {
    bright.add(file.id);
    place.querySelector("img")?.classList.add("seen");
  }
}
const closed = async () => {
  while (current) await new Promise((resolve) => setTimeout(resolve, 1000));
};
async function fixDarkStills() {
  const dark = [];
  for (const file of clips) if (!made.has(file.id) && (await lookOf(file)).dark) dark.push(file);
  dark.length = Math.min(dark.length, 24);
  // Every clip's shape first: it is one small read, and a frame can take a while. The open clip comes before both.
  for (const file of dark) {
    if (shapeOf(file)) continue;
    await closed();
    const read = async (start, end) => {
      const answer = await fetch(videoUrl(cfg, file.id), { headers: { Range: `bytes=${start}-${end - 1}` } });
      if (answer.status !== 206) throw new Error(`Drive answered ${answer.status}`);
      return new Uint8Array(await answer.arrayBuffer());
    };
    setShape(file, await readIndex(read, Number(file.size) || 0).catch(() => null));
    cover(file);
  }
  mark("shapes");
  for (const file of dark) {
    if (kept(`still ${file.id}`) === BLACK) continue;
    let picture;
    do {
      await closed();
      picture = await brightFrame(file);
    } while (!picture && current); // a clip was opened meanwhile
    if (!picture) continue;
    keep(`still ${file.id}`, picture);
    if (picture === BLACK) continue;
    made.set(file.id, picture);
    mark(`made ${dark.indexOf(file) + 1}`);
    looks.delete(file.id);
    cover(file);
    if (file === showing()) tint(file);
  }
}
async function begun() {
  if (owner.known() && owner.by === "pc") mend();
  await fixDarkStills();
  if (!current && tab === "clips") ready(clips[0]);
}

/* ---- clips, files and search ---- */
const notice = (title, text) => `<div class="notice"><h2>${title}</h2><p>${text}</p></div>`;
const rows = (some) => `<div class="files">${some.map((file) => fileHtml(cfg, file, icon)).join("")}</div>`;

let drawn = ""; // what a search has found and shown
function home() {
  const others = files.filter(isFile);
  $("head").textContent = finding ? "Search" : { clips: SITE, files: siteName(cfg, "files"), new: "On your PC" }[tab];
  if (tab !== "new" || words.trim()) desk.hide();
  const view = $("view");
  if (words.trim()) {
    const found = find(files, words);
    const now = [...found.clips, ...found.others].map((file) => file.id).join() || `none ${words}`;
    if (now === drawn) return; // another letter, the same clips: they stay as they are
    drawn = now;
    const cards = found.clips.length ? `<section><h2>Clips</h2><div class="grid">${found.clips.map((file) => cardHtml(file)).join("")}</div></section>` : "";
    view.innerHTML = found.clips.length || found.others.length
      ? cards + (found.others.length ? `<section><h2>Files</h2>${rows(found.others)}</section>` : "")
      : notice(`Nothing called "${escapeHtml(words.trim())}"`, "Try a clip title, a day, or a kind of file such as audio or zip.");
  } else if (tab === "clips") {
    view.innerHTML = clips.length ? listHtml(clips) : notice("No clips yet", "They show up here once they're shared.");
  } else if (tab === "new") {
    desk.show(view);
  } else {
    view.innerHTML = others.length ? rows(others) : notice("No files yet", "Anything dropped into the clip-drop folder in Google Drive shows up here.");
  }
  if (!words.trim()) drawn = "";
  for (const file of clips) {
    if (bright.has(file.id)) placeOf(file)?.querySelector("img")?.classList.add("seen");
    cover(file);
  }
  for (const go of view.querySelectorAll(".go")) go.innerHTML = icon("play");
}

let setTab = () => {};
let docked = ""; // what the bar was built for
function dock() {
  const place = $("dock");
  const now = finding ? "" : `bar ${owner.known()}`;
  if (now && now === docked) return setTab(tab); // the same glass stays, so the lens can glide
  docked = now;
  if (!finding) {
    place.innerHTML = `<div></div><button type="button" class="round glass press" id="search" aria-label="Search">${icon("find")}</button>${owner.known() ? `<button type="button" class="round glass press" id="add" aria-label="Add clips or files">${icon("plus")}</button>` : ""}`;
    setTab = choices(place.firstChild, [
      { value: "clips", label: "Clips", html: `${icon("clips")}<b>Clips</b>` },
      { value: "files", label: "Files", html: `${icon("files")}<b>Files</b>` },
      ...(owner.known() && desk.here ? [{ value: "new", label: "Clips on your PC", html: `${icon("pc")}<b>My PC</b>` }] : []),
    ], tab, (wanted) => {
      if (wanted === tab) return;
      if (wanted !== "new") return go(wanted === "files" ? "?files" : "./");
      if (!owner.signedIn()) setTab(tab); // it goes there once the owner is in
      sheets.signedIn(() => go("?new"));
    });
    // How far a tab's picture is from the middle of it, for when the bar is small.
    const middle = () => {
      const one = place.querySelector(".lens .on");
      place.style.setProperty("--mid", `${(one.lastChild.offsetWidth + parseFloat(getComputedStyle(one).columnGap)) / 2}px`);
    };
    const move = setTab;
    setTab = (to) => {
      move(to);
      middle();
    };
    middle();
    $("search").onclick = () => {
      finding = true;
      dock();
      home();
    };
    if ($("add")) $("add").onclick = () => { fitter.show(); };
    return;
  }
  place.innerHTML = `<div class="find glass">${icon("find")}<input id="words" type="search" placeholder="Clips and files" aria-label="Search clips and files" autocomplete="off" enterkeyhint="search"><button type="button" class="round press" id="done" aria-label="Close search">${icon("x")}</button></div>`;
  shrink(false);
  $("words").value = words;
  $("words").oninput = (event) => {
    words = event.target.value;
    home();
  };
  $("words").onkeydown = (event) => {
    if (event.key === "Escape") $("done").click();
  };
  $("words").focus();
  $("done").onclick = () => {
    finding = false;
    words = "";
    dock();
    home();
    for (const one of $("dock").children) move(one, [{ transform: "scale(.8)", opacity: 0 }, { opacity: 1, offset: 0.5 }, { transform: "none" }], 380);
  };
}

// On a phone the bar gets small on the way down and comes back on the way up, at the top, or at a touch.
let sizing;
function shrink(small) {
  if ($("dock").classList.contains("tiny") === small) return;
  $("dock").classList.add("sizing"); // the lens keeps step with the glass around it
  $("dock").classList.toggle("tiny", small);
  clearTimeout(sizing);
  sizing = setTimeout(() => $("dock").classList.remove("sizing"), 460);
}
if (matchMedia("(pointer: coarse)").matches) {
  let turned = 0; // where the last change of direction was
  let last = 0;
  addEventListener("scroll", () => {
    if (current || finding) return;
    const y = Math.max(0, Math.min(scrollY, document.documentElement.scrollHeight - innerHeight)); // an iPhone bounces past both ends
    if ((y > last) !== (last > turned)) turned = last;
    last = y;
    if (y < 40 || turned - y > 16) shrink(false);
    else if (y - turned > 16) shrink(true);
  }, { passive: true });
  $("dock").addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".seg") || !$("dock").classList.contains("tiny")) return;
    event.stopPropagation(); // this touch only opens the bar
    shrink(false);
    turned = last;
  }, true);
  $("dock").addEventListener("focusin", (event) => event.target.matches(":focus-visible") && shrink(false));
}

/* ---- subtitles ---- */
const subtitles = captions([video, spare], () => video, $("lines"));
let wantLines = true;
try {
  wantLines = localStorage["clip-drop subtitles"] !== "off";
} catch { /* on, then */ }
deck.addEventListener("tick", subtitles.draw);
const read = new Map(); // id of a subtitles file: its lines
// What a small text file in the folder says. fresh: as it is now, and not when the list was read.
async function textIn(file, fresh = false) {
  let about = file;
  if (fresh) about = await fetch(factsUrl(cfg, file.id), { cache: "no-cache" }).then((answer) => (answer.ok ? answer.json() : file), () => file);
  const words = wordsOf(about);
  if (words !== null) return words;
  // The owner has more room at Google than the page's own key. The PC comes in without asking anybody.
  if (owner.known() && owner.by === "pc") await owner.signIn().catch(() => {});
  const theirs = await owner.pass(file.id).catch(() => ({}));
  const answer = await fetch(videoUrl(cfg, file.id), { cache: "no-cache", headers: theirs });
  if (!answer.ok) throw new Error(`Drive answered ${answer.status}`);
  const text = await answer.text();
  if (theirs.Authorization) await owner.repeat(file.id, text).catch(console.error); // so that everybody gets it with the list
  return text;
}
// Once, for the owner: what Google may hold back later goes where everybody can always read it. That is the words of
// files from before Dec 24, 2026, and the shape of clips that play from YouTube.
let mending;
const mend = () => (mending ??= (async () => {
  const old = [...noted, ...texts].filter((file) => wordsOf(file) === null && Number(file.size) <= WORDS);
  const flat = clips.filter((file) => postId(file) && !savedBars(file));
  if (!old.length && !flat.length) return;
  if (!owner.signedIn()) {
    if (owner.by !== "pc") return void (mending = undefined); // nobody is asked for Face ID for this
    await owner.signIn();
  }
  for (const file of old) if (owner.can(file.id)) await textIn(file).catch(console.error);
  for (const file of flat) {
    if (!shapeOf(file)?.bars) await learn(file).catch(console.error);
    const bars = barsText(file);
    const keeper = owner.can(file.id) ? file : linkOf(links, file.id);
    if (!bars || !keeper || !owner.can(keeper.id)) continue;
    await owner.note(keeper.id, { bars }).catch(console.error);
    keeper.properties = { ...keeper.properties, bars };
    if (file === current) wave.bars(barsOf(file));
  }
})().catch(console.error));
// The shape of a clip from its small index: from the file on this PC, or else a bit of the one in Drive.
async function learn(file) {
  const here = (await desk.original(file).catch(() => ({}))).file;
  const read = here
    ? async (start, end) => new Uint8Array(await here.slice(start, end).arrayBuffer())
    : async (start, end) => {
      const answer = await fetch(videoUrl(cfg, file.id), { headers: { Range: `bytes=${start}-${end - 1}`, ...(await owner.pass(file.id)) } });
      if (answer.status !== 206) throw new Error(`Drive answered ${answer.status}`);
      return new Uint8Array(await answer.arrayBuffer());
    };
  setShape(file, await readIndex(read, Number(file.size)));
}
async function linesOf(file) {
  const text = subtitlesOf(texts, file.id);
  if (!text) return [];
  if (!read.has(text.id)) {
    read.set(text.id, fromVtt(await textIn(text)));
  }
  return read.get(text.id);
}
async function showLines(file) {
  const has = Boolean(subtitlesOf(texts, file.id));
  $("cc").hidden = !has && !owner.known(); // the owner can have them made
  $("cc").setAttribute("aria-pressed", has && wantLines);
  $("cc").setAttribute("aria-busy", sheets.making(file));
  $("cc").dataset.word = !has ? "Make subtitles" : `Subtitles ${wantLines ? "on" : "off"}`;
  $("cc").ariaLabel = !has ? "Make subtitles" : wantLines ? "Turn subtitles off" : "Turn subtitles on";
  subtitles.set([]);
  subtitles.show(wantLines && has);
  player.classList.toggle("worded", wantLines && has);
  fit();
  const lines = await linesOf(file).catch(() => []);
  if (file === current) subtitles.set(lines);
}
$("cc").onclick = () => {
  if (!subtitlesOf(texts, current.id)) return sheets.makeLines(current);
  wantLines = !wantLines;
  try {
    localStorage["clip-drop subtitles"] = wantLines ? "on" : "off";
  } catch { /* kept for this visit only */ }
  showLines(current);
  toast(wantLines ? "Subtitles on" : "Subtitles off");
};

/* ---- the owner's buttons. What they do is in manage.mjs ---- */
const owner = makeOwner(cfg);
const sheets = makeTools({
  cfg, owner, openSheet, closeSheet, toast, linesOf, reload,
  time: () => video.currentTime,
  textOf: (file) => subtitlesOf(texts, file.id),
  notesOf: (file) => notesOf(noted, file.id),
  readNotes: (file, fresh) => notesFor(file, fresh),
  // Drive's list can be a moment behind, so what was just written is known from here.
  wrote(file, id, notes) {
    if (!notesOf(noted, file.id)) noted.push({ id, name: notesName(file.id) });
    read.set(id, notes);
    wroteAt.set(id, Date.now());
  },
  linkOf: (file) => linkOf(links, file.id),
  // The same video, as far as its size tells: no two clips have the same number of bytes.
  twin: (file) => clips.find((one) => Number(one.size) === file.size),
  barsText,
  learnShape: async (file, { read, size }) => setShape(file, await readIndex(read, size).catch(() => null)),
  busy: (file) => file === current && showLines(file),
  changed,
  take: (files) => fitter.take(files),
  pass: (file) => fitter.pass(file),
});
// Friends see comments and no button. Where the owner has been, the button stays and leads back in.
function ownButtonsShow() {
  $("edit").hidden = !owner.known();
  $("talk").hidden = !owner.known() && !owner.before();
  $("talk").querySelector("b").textContent = owner.known() ? "Comment" : "Sign in to comment";
}
function changed() {
  dock();
  ownButtonsShow();
  if (owner.signedIn()) mend();
  if (tab === "new" && !owner.known()) go("./");
  if (current) {
    showPost(current);
    showLines(current);
  }
}
const fitter = makeFitter({
  owner, sheets, closeSheet, toast, reload, changed, chip: $("chip"), still: stillOf,
  original: (file, ask) => desk.original(file, ask),
  moved: () => desk.moved(),
  link: (id) => shareUrl(cfg, id),
  rough: (id) => clips.some((one) => one.id === id && maybeRough(one)),
  twin: (file) => clips.find((one) => Number(one.size) === file.size),
  openSheet(...about) {
    video.pause();
    return openSheet(...about);
  },
});
const desk = makeDesk({
  openSheet, closeSheet, toast,
  twin: (file) => clips.find((one) => Number(one.size) === file.size),
  fitter,
  take: (some) => fitter.take(some, undefined, "tiktok"),
  wantsKeys: (error) => owner.wantsKeys(error),
  async signIn() {
    await owner.signIn(true);
    changed();
  },
});
$("edit").onclick = () => {
  video.pause();
  sheets.clipSheet(current, Math.round(video.currentTime * 10) / 10); // a comment belongs to this moment
};

/* ---- the owner's note, and comments on the play bar ---- */
let comments = [];
let pointed = null; // the comment under the mouse
const wroteAt = new Map(); // id of a notes file: when this page wrote it last
// fresh: as the file is now, since another device may have written in it.
async function notesFor(file, fresh = false) {
  const beside = notesOf(noted, file.id);
  if (!beside) return { note: "", comments: [] };
  if (fresh && !(Date.now() - wroteAt.get(beside.id) < 60000)) read.delete(beside.id);
  if (!read.has(beside.id)) {
    read.set(beside.id, readNotes(await textIn(beside, fresh)));
  }
  return read.get(beside.id);
}
async function showNotes(file, fresh = true) {
  const put = (notes) => {
    comments = notes.comments;
    pointed = null;
    $("note").textContent = notes.note;
    $("note").hidden = !notes.note;
    marked = 0;
    fit();
    speak();
  };
  landed = null;
  if (fresh) put({ note: "", comments: [] }); // not the last clip's
  const notes = await notesFor(file).catch((error) => (console.error(error), null));
  if (file !== current) return;
  if (notes) put(notes);
  else toast("The comments didn't load. Google is holding them back in this browser"); // never gone without a word
}
let marked = 0; // the length that the marks were placed for
function speak() {
  const all = length();
  const marks = $("wave").querySelector(".marks");
  if (all !== marked) {
    marked = all;
    marks.innerHTML = all ? comments.map((one) => `<i${one === landed ? ' class="lands"' : ""} style="left:${Math.min(1, one.at / all) * 100}%">C</i>`).join("") : "";
  }
  if (composing) follow(all);
  const one = pointed ?? commentAt(comments, wanted ?? video.currentTime);
  const said = $("said");
  [...marks.children].forEach((mark, i) => mark.classList.toggle("on", comments[i] === one));
  if (one !== shown) said.getAnimations().forEach((move) => move.cancel());
  const fresh = one !== shown;
  shown = one;
  said.hidden = !one || !all || Boolean(composing);
  if (said.hidden) {
    said.parentNode.classList.remove("over");
    return void (shown = null);
  }
  if (said.textContent !== one.text) said.textContent = one.text;
  const room = said.parentNode.clientWidth;
  const spot = Math.min(1, one.at / all) * room;
  const left = Math.max($("talk").offsetWidth ? 44 : 0, Math.min(room - said.offsetWidth, spot - 18)); // beside the owner's button
  said.style.left = `${left}px`;
  said.parentNode.classList.toggle("over", left < $("talk").offsetWidth);
  said.style.setProperty("--tip", `${Math.max(14, Math.min(said.offsetWidth - 14, spot - left))}px`);
  if (fresh && !still.matches) said.animate([{ opacity: 0, transform: "translateY(-10px) scale(.7)" }, { opacity: 1, offset: 0.4 }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.3,1.4,.5,1)" });
}
let shown = null; // the comment in the bubble

/* ---- writing one, right under the bar. The clip waits meanwhile, and the bar still moves the moment ---- */
let composing = null; // { file, at, was }
let landed = null; // the comment that has just come down on the bar
function follow(all) {
  if (video.paused && !video.seeking) composing.at = Math.round((wanted ?? video.currentTime) * 10) / 10;
  $("saying").placeholder = `Comment at ${clockText(composing.at)}`;
  let ghost = $("wave").querySelector(".ghost");
  if (!ghost) $("wave").append((ghost = Object.assign(document.createElement("i"), { className: "ghost", textContent: "C" })));
  ghost.style.left = `${all ? Math.min(1, composing.at / all) * 100 : 0}%`;
}
function compose(on) {
  if (Boolean(composing) === on) return;
  const before = composing;
  composing = on ? { file: current, at: 0, was: !video.paused } : null;
  $("write").hidden = !on;
  player.classList.toggle("writes", on);
  if (on) {
    video.pause();
    composing.at = Math.round(video.currentTime * 10) / 10;
    $("saying").focus({ preventScroll: true }); // inside the tap, or an iPhone keeps its keyboard down
    $("saying").scrollIntoView({ block: "nearest" });
  } else {
    $("saying").value = "";
    $("saying").blur();
    $("wave").querySelector(".ghost")?.remove();
  }
  if (current) speak();
  fit();
  return before;
}
function sendComment() {
  const text = $("saying").value;
  if (!text.trim()) return $("saying").focus();
  sheets.signedIn(() => {
    if (!composing) return;
    const { file, at, was } = compose(false);
    const old = { note: $("note").textContent, comments };
    const next = withComment(old, { at, text });
    landed = next.comments.find((one) => one.at === at && !comments.includes(one));
    comments = next.comments; // on the bar at once, in Drive a moment later
    marked = 0;
    speak();
    if (was) video.play().catch(() => {});
    sheets.addComment(file, { at, text }).catch((error) => {
      console.error(error);
      toast(sheets.inWords(error));
      if (file !== current) return;
      comments = comments.filter((one) => one.at !== at || one.text !== landed?.text);
      marked = 0;
      speak();
      if (composing) return;
      compose(true); // the words aren't lost
      seekTo(at);
      $("saying").value = text;
    });
  });
}
$("talk").onclick = () => (owner.known() ? compose(true) : sheets.signedIn(() => compose(true)));
const unsay = () => compose(false).was && video.play().catch(() => {});
$("unsaid").onclick = () => void unsay();
$("write").onsubmit = (event) => {
  event.preventDefault();
  sendComment();
};
$("write").onkeydown = (event) => {
  event.stopPropagation(); // letters are words here, not the player's keys
  if (event.key === "Escape") unsay();
};
// A tap beside it puts away an empty one. Words stay until they are sent or crossed out.
player.addEventListener("pointerdown", (event) => {
  if (!composing || event.target.closest("#write, #wave, .keys, #sheet")) return;
  event.stopPropagation();
  swiped = Date.now();
  if ($("saying").value.trim()) $("saying").blur();
  else unsay();
}, true);
$("wave").addEventListener("pointermove", (event) => {
  if (event.pointerType !== "mouse") return;
  const box = $("wave").getBoundingClientRect();
  const spot = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
  if (length()) wave.aim(spot, clockText(spot * length()));
  pointed = $("wave").classList.contains("grab") ? null : commentNear(comments, (event.clientX - box.left) / box.width, length(), box.width) ?? null;
  speak();
});
$("wave").addEventListener("pointerleave", () => {
  wave.aim(null);
  pointed = null;
  if (current) speak();
});
/* ---- the player ---- */
const wave = scrubber($("wave"), scrub);
const length = () => (Number.isFinite(video.duration) && video.duration) || Number(current?.videoMediaMetadata?.durationMillis) / 1000 || 0;
const around = (step) => clips[(clips.indexOf(current) + step + clips.length) % clips.length];

let sayTimer;
function say(text, side = "", stay = false) {
  $("say").textContent = text;
  $("say").className = `say on ${side}`;
  clearTimeout(sayTimer);
  if (!stay) sayTimer = setTimeout(() => $("say").classList.remove("on"), 700);
}

function draw() {
  if (!current) return;
  const all = length();
  wave.draw(all ? Math.min(1, (wanted ?? video.currentTime) / all) : 0);
  $("now").textContent = clockText(wanted ?? video.currentTime);
  wave.tell($("now").textContent);
  $("length").textContent = all ? clockText(all) : "";
  $("wave").ariaValueMax = all.toFixed(1);
  $("wave").ariaValueNow = video.currentTime.toFixed(1);
  $("wave").ariaValueText = `${clockText(video.currentTime)} of ${clockText(all)}`;
  speak();
}
function buttons() {
  const paused = video.paused || video.ended;
  put($("play"), paused ? "play" : "pause", paused ? "Play" : "Pause");
  put($("mute"), video.muted ? "off" : "on", video.muted ? "Turn sound on" : "Mute");
  $("mute").dataset.word = `Sound ${video.muted ? "off" : "on"}`;
  $("mute").setAttribute("aria-pressed", !video.muted);
  $("loud").hidden = !video.muted; // a browser may start a clip without sound, and nobody looks for that behind the gear
  const leave = full && canFill();
  $("full").hidden = video === deck && !canFill(); // YouTube's own button does it there, in one tap
  put($("full"), leave ? "small" : "full", leave ? "Leave full screen" : "Full screen");
  $("wave").classList.toggle("run", !paused);
}
function ring(part) {
  $("load").hidden = part === null;
  $("load").classList.toggle("spin", part === undefined);
  $("load").querySelector("circle + circle").style.strokeDashoffset = 100 - (part ?? 0.25) * 100;
  $("loaded").textContent = part === undefined ? "" : `${Math.floor((part ?? 0) * 100)}%`;
  $("early").hidden = part === undefined;
}

let wanted = null; // where to seek once the phone has finished the last seek
function seekTo(seconds) {
  const to = Math.max(0, Math.min(length() - 0.05, seconds));
  if (!video.readyState) return;
  if (video.seeking) wanted = to;
  else video.currentTime = to;
  $("wave").classList.remove("run"); // jump, don't glide
  draw();
}

/* ---- a clip gets ready before it is opened ----
   Most of the wait is Drive's: about a second for each of the first requests. So the browser may ask for the start of
   one clip ahead of time: the newest one, one that a finger or mouse rests on, or the next one when the open clip has
   nothing left to load. Only ever one, only its first part, and never while a phone is playing. */
const PHONE = matchMedia("(pointer: coarse)").matches;
function ready(file, asked = false) {
  if (tubeFirst(file)) return; // Drive isn't needed for it
  if (!file || file === current || spare.dataset.clip === file.id) return;
  if (!asked && thrifty()) return;
  if (PHONE && bitrate(file) >= HEAVY) return; // it asks first
  if (shapeOf(file)?.label > 0) return; // H.265 takes another way: see player.mjs
  spare.dataset.clip = file.id;
  spare.preload = asked ? "auto" : "metadata";
  settled().then(() => {
    if (spare.dataset.clip === file.id && !spare.getAttribute("src")) spare.src = addressOf(cfg, file);
  });
}
function unready() {
  if (!spare.dataset.clip) return;
  delete spare.dataset.clip;
  spare.removeAttribute("src");
  spare.load();
}
const loaded = () => video.duration && video.buffered.length && video.buffered.end(video.buffered.length - 1) > video.duration - 0.3;
const readyNext = () => current && video !== deck && clips.length > 1 && (video.ended || (!PHONE && loaded())) && ready(around(1));
onVideo("ended", readyNext);
onVideo("progress", readyNext);
// A finger that stays on a card for a moment is a tap, not a scroll.
let resting;
const rest = (event) => {
  clearTimeout(resting);
  const card = event.target.closest?.("a[data-id]");
  if (card) resting = setTimeout(() => ready(clips.find((file) => file.id === card.dataset.id), true), event.pointerType === "mouse" ? 120 : 60);
};
$("view").addEventListener("pointerdown", rest);
$("view").addEventListener("pointerover", (event) => event.pointerType === "mouse" && rest(event));
for (const type of ["pointercancel", "pointerleave", "pointermove"]) $("view").addEventListener(type, (event) => (event.pointerType !== "mouse" || type === "pointerleave") && clearTimeout(resting));

let playedBefore = false;
let caught = null; // a tap on a comment's mark goes to its moment; a finger that moves on is free again
function scrub(part, step) {
  if (step === "start") {
    const one = commentNear(comments, part, length(), $("wave").clientWidth);
    caught = one && { part, to: one.at / length() };
  }
  if (caught && part !== null && Math.abs(part - caught.part) * $("wave").clientWidth < 8) part = caught.to;
  else caught = null;
  if (step === "start") {
    playedBefore = !video.paused;
    video.pause();
  }
  if (part !== null) {
    wanted = null;
    if (step === "start") wave.leap();
    seekTo(part * length());
    wave.draw(part);
    $("now").textContent = clockText(part * length());
    wave.tell($("now").textContent);
  }
  if (step === "end" && playedBefore) video.play().catch(() => {});
  wake();
}
function skip(seconds) {
  wave.leap();
  move($(seconds > 0 ? "fwd" : "rew").firstChild, [{ transform: `rotate(${seconds > 0 ? 70 : -70}deg)` }, { transform: "none" }], 420);
  seekTo((wanted ?? video.currentTime) + seconds);
  say(seconds > 0 ? "5 s ahead" : "5 s back", seconds > 0 ? "right" : "left");
  wake();
}
function toggle() {
  const heavy = $("over").querySelector("[data-heavy]");
  if (heavy) return heavy.click();
  if (!video.getAttribute("src")) return;
  if (video.paused) video.play().catch(() => {});
  else video.pause();
}
function setRate(value) {
  rate = Number(value);
  video.defaultPlaybackRate = video.playbackRate = rate;
}

for (const type of ["play", "pause", "ended", "volumechange", "loadedmetadata"]) onVideo(type, () => {
  buttons();
  draw();
  wake();
});
// Four times a second is enough for the scrubber: it glides in between, and the phone is left to the video.
onVideo("timeupdate", () => {
  if (wanted !== null || $("wave").classList.contains("grab")) return;
  $("wave").classList.toggle("run", !video.paused);
  draw();
});
onVideo("seeked", () => {
  if (wanted === null) return;
  const to = wanted;
  wanted = null;
  video.currentTime = to;
});
let stall;
onVideo("waiting", () => {
  clearTimeout(stall);
  stall = setTimeout(() => $("load").hidden && !video.paused && ring(), 500);
});
onVideo("play", () => video.classList.contains("hide") && ring());
onVideo("pause", () => $("load").classList.contains("spin") && ring(null));
onVideo("playing", () => {
  clearTimeout(stall);
  ring(null);
  video.classList.remove("hide");
});

function start(file, from) {
  $("over").innerHTML = "";
  ring();
  const closed = new AbortController();
  const { signal } = closed;
  let waiting = from;
  const place = () => {
    if (waiting) video.currentTime = Math.min(waiting, Math.max(0, video.duration - 1));
  };
  if (video.readyState) place();
  video.addEventListener("loadedmetadata", place, { signal });
  video.addEventListener("playing", () => (waiting = 0), { signal });
  engine = watch(cfg, file, video, (part) => {
    ring(part ?? undefined);
    if (part === null) setTimeout(() => video.paused && !signal.aborted && ring(null), 300); // the phone refused to start it
  }, (refused, why) => {
    ring(null);
    if (wantStats && refused) say(`Google: ${why || "no reason"}`, "", true);
    video.pause();
    const post = postId(file);
    $("over").innerHTML = post && noTube.has(file.id) ? neitherHtml(post, refused ? why : null) : refused ? refusedHtml(post, why) : cantPlayHtml(cfg, file, post);
    const tube = $("over").querySelector("[data-tube]");
    if (tube) tube.onclick = () => {
      showTube(file, from);
    };
    const again = $("over").querySelector("[data-again]");
    if (again) again.onclick = () => {
      const side = noTube.delete(file.id) ? undefined : "drive"; // both once more, or the one that was asked for
      openClip(file, from, side);
    };
  }, shapeOf(file));
  if (video.paused) ring(null);
  engine.index.then((index) => {
    if (!index) return;
    setShape(file, index);
    if (!signal.aborted) wave.bars(shapeOf(file).bars);
  });
  if (wantStats) import("./stats.mjs").then(({ showStats }) => signal.aborted || showStats(player.querySelector(".controls"), video, engine.facts, signal));
  closeClip = () => {
    closed.abort();
    engine.stop();
    closeClip = () => {};
  };
}

// A clip that is on YouTube plays from there, and from Drive when YouTube can't. side: the one that was asked for.
function openClip(file, from = 0, side = tubeFirst(file) ? "youtube" : "drive") {
  compose(false);
  closeClip();
  clearTimeout(resting);
  video.pause();
  video.classList.add("hide");
  if (spare.dataset.clip === file.id) {
    [video, spare] = [spare, video];
    video.muted = spare.muted;
    video.volume = spare.volume;
    video.ariaHidden = null;
    spare.ariaHidden = "true";
    delete video.dataset.clip;
    video.preload = "auto";
  } else unready();
  current = file;
  $("sides").hidden = side === "youtube" || !postId(file);
  stopLooking(); // the open clip gets the whole line
  wanted = null;
  clearTimeout(stall);
  ring(null);
  setRate(rate);
  wave.bars(barsOf(file));

  [...reel.children].forEach((pane, i) => {
    const image = pane.firstElementChild;
    const url = stillOf(around(i - 1), 1000);
    if (image.getAttribute("src") !== url) url ? (image.src = url) : image.removeAttribute("src");
  });
  reel.style.transform = "";
  const glows = [...player.querySelectorAll(".glow")];
  const old = glows.find((glow) => glow.classList.contains("on"));
  const glow = glows.find((one) => one !== old);
  const small = stillOf(file, 32);
  if (small) glow.src = small;
  else glow.removeAttribute("src");
  glow.classList.toggle("on", Boolean(small));
  old?.classList.remove("on");
  tint(file);

  const { title, name, time, day } = clipText(file);
  $("title").textContent = $("name").textContent = title;
  $("when").textContent = name ? `${day}, ${time}` : day;
  showPost(file);
  $("save").href = downloadUrl(cfg, file.id);
  document.title = `${title}, ${day} - ${SITE}`;
  buttons();
  draw();
  showLines(file);
  showNotes(file);

  if (side === "youtube") return showTube(file, from);
  const load = bitrate(file);
  if (load < HEAVY || !matchMedia("(pointer: coarse)").matches) return start(file, from);
  $("over").innerHTML = `<div class="heavy"><b>Heavy clip, ${Math.round(load)} Mbps</b><p>It may stutter on a phone, even on good Wi-Fi.</p><div><button type="button" class="pill w" data-heavy>Play anyway</button>${postId(file) ? '<button type="button" class="pill" data-tube>YouTube version</button>' : ""}</div></div>`;
  $("over").querySelector("[data-heavy]").onclick = () => start(file, from);
  if (postId(file)) $("over").querySelector("[data-tube]").onclick = () => {
    showTube(file, from);
  };
}

/* ---- the YouTube version of a clip. Drive is for downloads, for clips that aren't posted, and for when YouTube fails ---- */
// Only then there is a way back. What failed a moment ago gets a new chance.
$("sides").onclick = () => {
  noTube.delete(current.id);
  openClip(current, video.currentTime);
};
const noTube = new Set(); // clips that YouTube couldn't play on this visit
function tubeFirst(file) {
  return Boolean(postId(file)) && !noTube.has(file.id);
}
function showPost(file) {
  $("sides").hidden = !postId(file) || player.classList.contains("tubed");
  if (!postId(file) && player.classList.contains("tubed")) openClip(file);
}
// The same buttons as for the clip itself. ownButtons: with YouTube's in the picture as well, for its quality menu, and
// only for the clip that is open. They go again when the mouse leaves the picture after using them. That takes a
// new player, and YouTube keeps the picked quality for it (seen in Chrome on Dec 24, 2026; its documentation doesn't say).
let ownButtons = false;
const canFill = () => Boolean(player.requestFullscreen);
const SIDEWAYS = matchMedia("(orientation: landscape) and (max-height: 500px)"); // our own buttons and comments, as big as the page gets
function showTube(file, at = 0) {
  closeClip(); // Drive has nothing to do meanwhile
  ownButtons = false; // every clip starts with a clean picture
  $("sides").hidden = true;
  const kept = video;
  kept.pause();
  ring(null);
  $("over").innerHTML = "";
  $("tube").hidden = false;
  deck.muted = kept.muted;
  video = deck;
  wanted = null;
  setRate(rate);
  const lines = $("lines");
  stage.after(lines);
  player.classList.add("tubed");
  fit();
  const id = postId(file);
  // An iPhone gives its whole screen to a video only, never to a page. A tap on this page doesn't count in
  // YouTube's picture, so only YouTube's own full screen button can do it. On an iPhone YouTube's buttons are always on.
  const closed = new AbortController();
  let slow; // its player never answers: something on the way holds it back
  const wait = (on = true) => {
    player.classList.toggle("awaits", on);
    fit();
  };
  const open = (from) => {
    wait(false);
    $("sharp").textContent = "HD";
    $("sharp").ariaLabel = ownButtons ? "Hide YouTube's own buttons" : "Choose the quality with YouTube's own buttons";
    $("sharp").setAttribute("aria-pressed", ownButtons);
    deck.open(id, {
      at: from,
      own: ownButtons || !canFill(),
      wide: !canFill(),
      captions: wantLines && !subtitlesOf(texts, file.id), // ours are shown when there are any
      sharp: (label) => ($("sharp").textContent = label || "HD"),
      blocked() {
        // Whoever comes from a link hasn't tapped anything yet, and sound needs that. It starts without, as from Drive.
        // An iPhone stops when the sound comes on later, so there it asks for the tap.
        if (APPLE || deck.muted || navigator.userActivation?.hasBeenActive !== false) return wait();
        deck.muted = true;
        deck.play();
        setTimeout(() => !closed.signal.aborted && deck.paused && wait(), 2500);
      },
      fail(code) {
        clearTimeout(slow);
        const known = noTube.has(file.id); // it was asked for all the same: then the page says what is wrong
        const now = deck.currentTime || from;
        noTube.add(file.id);
        if (!known) {
          toast(`${tubeWhy(code)}, so here's Drive`);
          return openClip(file, now, "drive");
        }
        deck.stop();
        player.classList.add("lost");
        $("over").innerHTML = noTubeHtml(id);
        $("over").querySelector("[data-back]").onclick = () => openClip(file, at, "drive");
      },
    });
    clearTimeout(slow);
    slow = setTimeout(() => deck.readyState || deck.failed?.(), 15000);
    buttons();
    draw();
  };
  $("sharp").onclick = () => {
    showGears(false);
    if (!canFill()) return toast("Pick the quality under the gear in the video");
    ownButtons = !ownButtons;
    open(deck.currentTime);
    if (ownButtons) toast("Pick it under the gear in the video. Then it is clean again");
  };
  deck.addEventListener("playing", () => wait(false), { signal: closed.signal });
  // A new video is rough until YouTube has made its 4K version. A player only knows what was there when it was opened,
  // so looking again takes a new one.
  let looks = false;
  const rough = () => {
    const there = deck.sharpThere();
    const soon = maybeRough(file) && !there;
    if ($("soon").hidden === soon) {
      $("soon").hidden = !soon;
      fit();
    }
    if (looks && there !== null) {
      looks = false;
      toast(there ? "The sharp version is there. Pick 4K under the gear" : "Not yet. Give it a few more minutes");
    }
  };
  deck.addEventListener("loadedmetadata", rough, { signal: closed.signal });
  deck.addEventListener("playing", rough, { signal: closed.signal });
  $("soon").querySelector("button").onclick = () => {
    looks = true;
    open(deck.currentTime);
  };
  // The page can't see what is pressed in YouTube's picture, only that something was, and that the mouse has left.
  let done = false;
  let tidying;
  const tidy = () => {
    clearTimeout(tidying);
    if (ownButtons && done && !deck.paused) tidying = setTimeout(() => {
      if (closed.signal.aborted || deck.paused) return;
      ownButtons = done = false;
      open(deck.currentTime);
    }, 1200);
  };
  $("tube").addEventListener("pointerleave", (event) => {
    done = event.pointerType === "mouse" && ownButtons && document.activeElement?.parentNode === $("tube");
    tidy();
  }, { signal: closed.signal });
  $("tube").addEventListener("pointerenter", () => {
    done = false;
    clearTimeout(tidying);
  }, { signal: closed.signal });
  deck.addEventListener("playing", tidy, { signal: closed.signal });
  const sideways = () => canFill() || setFull(SIDEWAYS.matches);
  SIDEWAYS.addEventListener("change", sideways, { signal: closed.signal });
  closeClip = () => {
    closeClip = () => {};
    closed.abort();
    clearTimeout(slow);
    wait(false);
    deck.stop();
    if (full && !document.fullscreenElement) setFull(false);
    video = kept;
    video.muted = deck.muted;
    $("tube").hidden = true;
    $("over").before(lines);
    $("soon").hidden = true;
    player.classList.remove("tubed", "lost");
    fit();
  };
  showLines(file);
  sideways();
  wake();
  open(at);
}

const moving = () => [reel, $("tube")]; // what goes along with the finger
let stepping = false;
async function step(by, from = 0) {
  if (stepping || clips.length < 2) return;
  stepping = true;
  const file = around(by);
  learnt();
  const slides = still.matches ? [] : moving().map((one) => one.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${-by * 104}%)` }], { duration: 300, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" }));
  const url = new URL(`?v=${file.id}${wantStats ? "&stats" : ""}`, location);
  await slides[0]?.finished.catch(() => {});
  history.replaceState(null, "", url);
  openClip(file);
  for (const slide of slides) slide.cancel();
  for (const one of moving()) one.style.transform = "";
  move($("info"), [{ transform: `translateY(${by * 22}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], 360);
  stepping = false;
  wake();
}

/* ---- touch: tap, double tap at the sides, hold for slow motion, swipe for the next clip ----
   A swipe may begin anywhere but on what is dragged itself: the play bar and the sliding choices. YouTube's picture keeps
   its touches to itself, so there it begins below or above it. */
let swiped = 0;
for (const area of [stage, player]) {
  let touch = null;
  let holdTimer;
  let held = false;
  let tapTimer;
  let lastTap = 0;
  area.addEventListener("pointerdown", (event) => {
    if (event.button || !event.isPrimary) return;
    if (area === stage ? event.target.closest("button, a") : stage.contains(event.target) || event.target.closest("#wave, .seg, #gears, #sheet, #write") || player.classList.contains("tall")) return;
    // A thumb rolls a little on a button, and that is still a press.
    touch = { x: event.clientX, y: event.clientY, at: Date.now(), dy: 0, slack: event.target.closest("button, a") ? 30 : 10 };
    if (area !== stage) return;
    area.setPointerCapture(event.pointerId);
    holdTimer = setTimeout(() => {
      if (!touch || video.paused) return;
      held = true;
      video.playbackRate = 0.25;
      say("Slow motion", "", true);
    }, 380);
  });
  area.addEventListener("pointermove", (event) => {
    if (!touch || held) return;
    const dy = event.clientY - touch.y;
    if (!touch.dy) {
      const dx = Math.abs(event.clientX - touch.x);
      if (Math.max(dx, Math.abs(dy)) <= touch.slack) return;
      clearTimeout(holdTimer);
      if (dx > Math.abs(dy)) return void (touch = null);
      area.setPointerCapture(event.pointerId); // a button under the finger isn't pressed any more
    }
    touch.dy = dy || 1;
    if (!stepping && !still.matches && clips.length > 1) for (const one of moving()) one.style.transform = `translateY(${dy}px)`;
  });
  const end = (event) => {
    clearTimeout(holdTimer);
    if (!touch) return;
    const { dy, at } = touch;
    touch = null;
    if (held) {
      held = false;
      video.playbackRate = rate;
      $("say").classList.remove("on");
      return;
    }
    if (dy) {
      swiped = Date.now();
      const far = Math.abs(dy) > 56 || Math.abs(dy) / (Date.now() - at) > 0.45;
      if (event.type === "pointerup" && far && clips.length > 1 && !stepping) return step(dy < 0 ? 1 : -1, dy);
      if (stepping) return;
      for (const one of moving()) {
        one.style.transform = "";
        if (!still.matches) one.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 300, easing: "ease-out" });
      }
      return;
    }
    if (area !== stage || event.type !== "pointerup") return;
    const box = stage.getBoundingClientRect();
    const across = (event.clientX - box.left) / box.width;
    const side = across < 0.36 ? -1 : across > 0.64 ? 1 : 0;
    if (side && Date.now() - lastTap < 300) {
      clearTimeout(tapTimer);
      lastTap = Date.now();
      return skip(side * 5);
    }
    lastTap = Date.now();
    const act = () => (player.classList.contains("idle") ? wake() : toggle());
    if (side) tapTimer = setTimeout(act, 260);
    else act();
  };
  area.addEventListener("pointerup", end);
  area.addEventListener("pointercancel", end);
}
player.addEventListener("click", (event) => {
  if (Date.now() - swiped > 350) return;
  event.preventDefault();
  event.stopPropagation();
}, true);
// A mouse has a wheel. One roll is one clip: what a touchpad sends on afterwards doesn't count.
let rolled = 0;
let quiet;
player.addEventListener("wheel", (event) => {
  if ($("sheet").firstChild || event.ctrlKey || player.classList.contains("tall") || event.target.closest("#gears")) return;
  clearTimeout(quiet);
  quiet = setTimeout(() => (rolled = 0), 160);
  if (rolled === null) return;
  rolled += event.deltaY * (event.deltaMode ? 30 : 1);
  if (Math.abs(rolled) < 50) return;
  step(Math.sign(rolled));
  rolled = null;
}, { passive: true });
// Nothing on the page shows that a swipe works, so it is said once.
const learnt = () => keep("swipes", "yes");
function teach() {
  if (clips.length < 2 || kept("swipes")) return;
  setTimeout(() => {
    if (!current || kept("swipes") || $("sheet").firstChild || $("toast").classList.contains("on")) return;
    toast(PHONE ? "Swipe up for the next clip" : "Scroll for the next clip");
    learnt();
  }, 2500);
}

/* ---- the gear: what is needed now and then ---- */
const geared = () => player.classList.contains("geared");
function showGears(on) {
  $("gear").setAttribute("aria-expanded", on);
  player.classList.toggle("geared", on);
  if (on) setSpeed(rate);
  if (full) fit();
  wake();
}
// A tap beside it only puts it away.
player.addEventListener("pointerdown", (event) => {
  if (!geared() || event.target.closest("#gears, #gear, #sheet")) return;
  if (!full || video !== deck) event.stopPropagation(); // in YouTube's full screen it is a row of its own, in nobody's way
  if (full && video === deck) return;
  swiped = Date.now();
  showGears(false);
}, true);

/* ---- the picture is as large as what is under it leaves room for ---- */
function fit() {
  if (player.hidden) return;
  const pad = getComputedStyle(player);
  const beside = [player.querySelector(".bar"), $("asks"), player.querySelector(".foot"), ...(video === deck ? [$("lines")] : [])];
  const rest = beside.reduce((all, one) => all + one.offsetHeight, parseFloat(pad.paddingTop) + parseFloat(pad.paddingBottom));
  player.style.setProperty("--rest", `${Math.ceil(rest)}px`);
  player.classList.toggle("tall", !full && player.scrollHeight > player.clientHeight + 1); // then a finger scrolls, and swipes only on the picture
}
const watcher = new ResizeObserver(fit);
for (const one of [player, stage, player.querySelector(".foot"), $("lines"), $("asks")]) watcher.observe(one);

stage.addEventListener("contextmenu", (event) => event.preventDefault());

/* ---- full screen: ours on a computer, the phone's own on an iPhone, which shows a video best by itself ---- */
let idle;
function wake() {
  player.classList.remove("idle");
  clearTimeout(idle);
  if (full && video !== deck) idle = setTimeout(() => full && !video.paused && !geared() && !$("wave").classList.contains("grab") && player.classList.add("idle"), 2200);
}
player.addEventListener("pointermove", (event) => event.pointerType === "mouse" && wake());
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (canFill()) player.requestFullscreen().catch(() => {});
  else if (video !== deck) video.webkitEnterFullscreen?.();
}
function setFull(on) {
  full = on;
  player.classList.toggle("full", full);
  showGears(false);
  // A computer in full screen shows only what is inside the player.
  (document.fullscreenElement === player ? player : document.body).append($("sheet"), $("leaving"), $("toast"));
  buttons();
  wake();
  fit();
}
document.addEventListener("fullscreenchange", () => setFull(document.fullscreenElement === player));

/* ---- a still grows into the player, and shrinks back to its place ---- */
const cardOf = (file) => file && $("view").querySelector(`[data-id="${file.id}"]`);
async function fly(card, opening, top) {
  if (!card || still.matches || full) return;
  const small = card.querySelector(".still");
  const from = small.getBoundingClientRect();
  const to = stage.getBoundingClientRect();
  const scale = from.width / to.width;
  const cut = Math.max(0, (to.height * scale - from.height) / 2);
  // Two moves, since only the first is one that a phone's graphics chip can do.
  const placed = [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top - cut}px) scale(${scale})` }, { transform: `translateY(${opening ? 0 : top - to.top}px)` }];
  const shaped = [{ clipPath: `inset(${cut / scale}px 0 round ${parseFloat(getComputedStyle(small).borderRadius) / scale}px)` }, { clipPath: `inset(0px 0 round ${getComputedStyle(stage).borderRadius})` }];
  if (!opening) [placed, shaped].forEach((frames) => frames.reverse());
  card.classList.add("out");
  const clear = opening ? [{ backgroundColor: "transparent" }, {}] : [{}, { backgroundColor: "transparent" }];
  const fade = opening ? [{ opacity: 0 }, {}] : [{}, { opacity: 0 }];
  const how = { duration: opening ? 300 : 180, fill: opening ? "none" : "forwards" };
  player.animate(clear, how);
  for (const part of player.querySelectorAll(opening ? ".glow" : ".glow, .bar, .foot")) part.animate(fade, how);
  const flight = { duration: opening ? 480 : 340, easing: opening ? "cubic-bezier(.25,1.12,.4,1)" : "cubic-bezier(.3,.9,.3,1)", fill: opening ? "none" : "forwards" };
  stage.animate(shaped, { ...flight, easing: "cubic-bezier(.3,.9,.3,1)" });
  await stage.animate(placed, flight).finished.catch(() => {});
  card.classList.remove("out");
}

function showPlayer(file, from) {
  const first = !current;
  if (first) {
    player.hidden = false;
    page.classList.add("lock");
    if (!spare.dataset.clip) spare.load(); // inside the tap, so an iPhone lets it play with sound later
    $("home").inert = $("dock").inert = true;
  }
  openClip(file, from);
  if (first) {
    fit();
    fly(cardOf(file), true);
    teach();
  }
}
async function hidePlayer() {
  if (!current) return;
  showGears(false);
  compose(false);
  unready();
  const file = current;
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  const { top } = stage.getBoundingClientRect(); // without YouTube's line of subtitles the picture sits a little lower
  closeClip();
  current = null;
  ring(null);
  $("over").innerHTML = "";
  video.classList.add("hide");
  document.title = SITE;
  tint(clips[0]);
  const card = cardOf(file);
  const box = card?.getBoundingClientRect();
  if (box && (box.top < 0 || box.bottom > innerHeight)) card.scrollIntoView({ block: "center" });
  await fly(card, false, top);
  if (current) return;
  player.hidden = true;
  for (const part of [player, ...player.querySelectorAll(".glow, .bar, .foot, .stage")]) for (const move of part.getAnimations()) move.cancel();
  page.classList.remove("lock");
  $("home").inert = $("dock").inert = false;
  cameFromList = false;
  card?.focus({ preventScroll: true });
}

/* ---- addresses: ?v=<clip>&t=<second>, ?files, ?new for the owner, or none ---- */
function show() {
  closeSheet();
  const id = selectedId(location.search);
  const asked = new URLSearchParams(location.search);
  const wantedTab = asked.has("files") ? "files" : asked.has("new") && desk.here && owner.signedIn() ? "new" : "clips";
  if (id) {
    const file = clips.find((one) => one.id === id);
    if (file) return showPlayer(file, startAt(location.search));
    hidePlayer();
    // The id is not repeated: anyone can put anything in a link.
    home();
    $("view").insertAdjacentHTML("afterbegin", notice("This clip isn't on this page", "It may have been deleted. The other clips are below."));
    return;
  }
  if (wantedTab !== tab) {
    const side = ["clips", "files", "new"].indexOf(wantedTab) > ["clips", "files", "new"].indexOf(tab) ? 44 : -44;
    tab = wantedTab;
    finding = false;
    words = "";
    dock();
    home();
    scrollTo(0, 0);
    // The page goes the way the lens went.
    for (const one of [$("head"), $("view")]) move(one, [{ transform: `translateX(${side}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], 340, "cubic-bezier(.2,.8,.2,1)");
  } else if ($("view").querySelector(".grid, .hero, .file") === null || $("view").querySelector(":scope > .notice")) {
    home();
  }
  hidePlayer();
}
function go(address) {
  const url = new URL(address, location.origin + location.pathname);
  if (wantStats) url.searchParams.set("stats", "");
  history.pushState(null, "", url);
  show();
}
// Clips open without loading the page again. The browser still handles new tabs and the privacy page.
$("view").addEventListener("click", (event) => {
  const card = event.target.closest("a[data-id]");
  if (card && !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    cameFromList = true;
    return go(`?v=${card.dataset.id}`);
  }
  const file = event.target.closest("[data-file]");
  if (file) fileSheet(files.find((one) => one.id === file.dataset.file));
});
addEventListener("popstate", () => files && show());
const back = () => (cameFromList ? history.back() : go("./"));

/* ---- sheets ---- */
let sheetFrom = null;
let leaveSheet = () => {};
function closeSheet() {
  leaveSheet();
  leaveSheet = () => {};
  sendOff($("sheet").firstChild);
  $("sheet").innerHTML = "";
  sheetFrom?.focus({ preventScroll: true });
  sheetFrom = null;
  fitter.closed();
}
// The sheet itself is gone at once. What is seen leaving is a copy that nothing can touch.
function sendOff(sheet) {
  if (!sheet || still.matches) return;
  const copy = sheet.cloneNode(true);
  const every = (one, kind) => [...one.querySelectorAll(kind)];
  every(sheet, "input, textarea, select").forEach((field, i) => field.type !== "file" && (every(copy, "input, textarea, select")[i].value = field.value));
  every(sheet, "canvas").forEach((canvas, i) => canvas.width && canvas.height && every(copy, "canvas")[i].getContext("2d").drawImage(canvas, 0, 0));
  $("leaving").replaceChildren(copy);
  copy.firstChild.scrollTop = sheet.firstChild.scrollTop;
  setTimeout(() => copy.remove(), 240);
}
// A finger on the top of a sheet pulls it down, and away.
function pullable(sheet) {
  const box = sheet.firstChild;
  const top = box.querySelector("header");
  let from = null;
  let by = 0;
  let last = { y: 0, at: 0, speed: 0 };
  const go = (to) => {
    by = to > 0 ? to : to / 6; // up it only gives a little
    box.style.transform = `translateY(${by}px)`;
    sheet.style.setProperty("--shade", Math.max(0.2, 1 - Math.max(0, by) / 500));
  };
  top.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" || !event.isPrimary || event.target.closest("button")) return;
    from = event.clientY;
    last = { y: from, at: event.timeStamp, speed: 0 };
    top.setPointerCapture(event.pointerId);
    for (const one of box.getAnimations()) one.finish();
  });
  top.addEventListener("pointermove", (event) => {
    if (from === null) return;
    const took = event.timeStamp - last.at;
    if (took > 0) last = { y: event.clientY, at: event.timeStamp, speed: (event.clientY - last.y) / took };
    go(event.clientY - from);
  });
  const end = (event) => {
    if (from === null) return;
    from = null;
    if (event.type === "pointerup" && by > 0 && (by > Math.min(160, box.offsetHeight / 3) || last.speed > 0.5)) return closeSheet();
    move(box, [{ transform: `translateY(${by}px)` }, { transform: "none" }], 380);
    box.style.transform = "";
    sheet.style.removeProperty("--shade");
  };
  top.addEventListener("pointerup", end);
  top.addEventListener("pointercancel", end);
}
function openSheet(title, body) {
  showGears(false);
  sheetFrom = document.activeElement;
  $("leaving").replaceChildren();
  $("sheet").innerHTML = `<div class="sheet"><div class="glass" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><header><h2>${escapeHtml(title)}</h2><button type="button" class="round x press" aria-label="Close">${icon("x")}</button></header>${body}</div></div>`;
  const sheet = $("sheet").firstChild;
  // In braces: an on... handler that returns false cancels the tap, and with it every link and file button in the sheet.
  sheet.onclick = (event) => {
    if (event.target === sheet) closeSheet();
  };
  sheet.querySelector(".x").onclick = closeSheet;
  pullable(sheet);
  sheet.querySelector(".x").focus({ preventScroll: true });
  return sheet;
}

function shareSheet() {
  video.pause();
  const file = current;
  const at = Math.floor(video.currentTime);
  let here = at > 0;
  const sheet = openSheet("Share this clip", `${at ? `<div class="pick"><button type="button" data-from="0">From the start</button><button type="button" data-from="1">From ${clockText(at)}</button></div>` : ""}<div class="url"></div><p>Anyone with the link can watch and download it.</p><div class="act"><button type="button" class="pill w press" id="copy">Copy link</button></div>`);
  const link = () => shareUrl(cfg, file.id, here ? at : 0);
  const mark = () => {
    for (const button of sheet.querySelectorAll("[data-from]")) button.setAttribute("aria-pressed", (button.dataset.from === "1") === here);
    sheet.querySelector(".url").textContent = link();
  };
  for (const button of sheet.querySelectorAll("[data-from]")) button.onclick = () => {
    here = button.dataset.from === "1";
    mark();
  };
  mark();
  $("copy").onclick = () => Promise.resolve(navigator.clipboard.writeText(link())).then(
    () => {
      closeSheet();
      toast("Link copied");
    },
    () => toast("Press and hold the link to copy it"),
  );
}

function fileSheet(file) {
  const { kind, preview } = fileKind(file);
  const source = escapeHtml(videoUrl(cfg, file.id));
  const picture = stillUrl(file, 1600);
  const body = preview === "image" && picture ? `<img class="picture" src="${escapeHtml(picture)}" alt="Preview" referrerpolicy="no-referrer">`
    : preview === "audio" ? `<div class="beat"><button type="button" class="round press" id="listen"></button><div class="wave" id="beat" role="slider" tabindex="0" aria-label="Position"></div></div>`
    : preview === "text" ? "<pre>Loading</pre>" : "";
  const day = dayName(new Date(file.createdTime));
  const sheet = openSheet(file.name, `${body}<p>${[kind, sizeText(file), day].filter(Boolean).map(escapeHtml).join(", ")}.${body ? "" : " No preview for this kind of file."}${Number(file.size) > 1e9 ? " It's a big one, so Wi-Fi is best." : ""}</p><div class="act"><a class="pill w press" href="${escapeHtml(downloadUrl(cfg, file.id))}">${icon("down")}Download</a>${owner.known() ? '<button type="button" class="pill press" id="drop">Delete</button>' : ""}</div>`);
  if ($("drop")) $("drop").onclick = () => sheets.deleteSheet(file);
  if (preview === "text") {
    const box = sheet.querySelector("pre");
    fetch(videoUrl(cfg, file.id)).then((answer) => (answer.ok ? answer.text() : Promise.reject())).then((text) => (box.textContent = text), () => (box.textContent = "This preview did not load."));
  }
  if (preview === "audio") {
    const sound = new Audio();
    sound.preload = "metadata";
    sound.src = videoUrl(cfg, file.id);
    let was = false;
    const at = () => (sound.duration ? sound.currentTime / sound.duration : 0);
    const line = scrubber($("beat"), (part, step) => {
      if (step === "start") {
        was = !sound.paused;
        sound.pause();
      }
      if (part !== null && sound.duration) sound.currentTime = part * sound.duration;
      line.draw(at());
      if (step === "end" && was) sound.play();
    });
    const state = () => {
      const button = $("listen");
      if (!button) return;
      put(button, sound.paused ? "play" : "pause", sound.paused ? "Play" : "Pause");
      $("beat").classList.toggle("run", !sound.paused);
    };
    sound.onplay = sound.onpause = state;
    sound.ontimeupdate = () => line.draw(at());
    sound.onerror = () => sound.getAttribute("src") && toast("This sound did not load");
    $("listen").onclick = () => (sound.paused ? sound.play().catch(() => {}) : sound.pause());
    $("beat").onkeydown = (event) => {
      const by = { ArrowLeft: -5, ArrowRight: 5 }[event.key];
      if (!by) return;
      event.preventDefault();
      sound.currentTime = Math.max(0, sound.currentTime + by);
    };
    state();
    leaveSheet = () => {
      sound.pause();
      sound.removeAttribute("src");
    };
  }
}

/* ---- buttons and keys ---- */
put($("back"), "back");
put($("share"), "share");
put($("edit"), "edit");
put($("gear"), "gear");
$("talk").insertAdjacentHTML("afterbegin", icon("talk"));
put($("unsaid"), "x");
put($("land"), "send");
put($("loud"), "off");
$("tap").insertAdjacentHTML("beforebegin", icon("play"));
put($("cc"), "cc");
put($("rew"), "rew");
put($("fwd"), "fwd");
put($("save"), "down");
$("save").dataset.word = "Download";
buttons();
const setSpeed = choices($("speed"), [
  { value: 1, label: "Normal speed", html: "1×" },
  { value: 0.5, label: "Half speed", html: "½×" },
  { value: 0.25, label: "Quarter speed", html: "¼×" },
], 1, (value) => {
  setRate(value);
  wake();
}, true);
$("back").onclick = () => (full ? fullscreen() : back());
$("share").onclick = shareSheet;
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);
$("rew").onclick = () => skip(-5);
$("fwd").onclick = () => skip(5);
$("play").onclick = toggle;
$("mute").onclick = $("loud").onclick = () => (video.muted = !video.muted);
$("gear").onclick = () => showGears(!geared());
$("save").addEventListener("click", () => showGears(false));
$("full").onclick = fullscreen;
$("early").onclick = () => engine?.playNow();

addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const sheet = $("sheet").firstChild;
  if (sheet) {
    if (event.key === "Escape") closeSheet();
    if (event.key === "Tab") {
      const stops = [...sheet.querySelectorAll("button, a, input, select, textarea, [tabindex='0']")].filter((one) => !one.disabled && one.offsetParent);
      const at = stops.indexOf(document.activeElement);
      if (event.shiftKey ? at <= 0 : at === stops.length - 1) {
        event.preventDefault();
        stops.at(event.shiftKey ? -1 : 0).focus();
      }
    }
    return;
  }
  if (!current) {
    if (event.key === "/" && !finding && files) {
      event.preventDefault();
      $("search").click();
    }
    return;
  }
  const key = event.key.toLowerCase();
  if ((key === " " || key === "enter") && event.target.closest?.("button, a")) return;
  const slower = () => {
    const next = rate === 1 ? 0.5 : rate === 0.5 ? 0.25 : 1;
    setRate(next);
    setSpeed(next);
    say(next === 1 ? "Normal speed" : next === 0.5 ? "Half speed" : "Quarter speed");
  };
  const frame = (by) => {
    video.pause();
    seekTo(video.currentTime + by / 60);
  };
  const act = {
    " ": toggle, k: toggle, arrowleft: () => skip(-5), arrowright: () => skip(5), j: () => skip(-5), l: () => skip(5),
    arrowdown: () => step(1), arrowup: () => step(-1), f: fullscreen, m: () => $("mute").click(), s: slower,
    c: () => $("talk").offsetWidth && $("talk").click(), ",": () => frame(-1), ".": () => frame(1), escape: () => (geared() ? showGears(false) : $("back").click()),
  }[key];
  if (!act) return;
  event.preventDefault();
  act();
  wake();
});
// YouTube's full screen on an iPhone may hide the page, and has to go on.
document.addEventListener("visibilitychange", () => document.hidden && !(video === deck && !canFill()) && video.pause());
addEventListener("resize", () => {
  if (!finding) setTab(tab);
  fit();
});

/* ---- begin ---- */
async function listing() {
  // A clip that is still loading can hold up everything else from the same address, so the second try uses Google's other one.
  const ways = [listUrl(cfg), listUrl(cfg).replace("//www.", "//content."), listUrl(cfg)];
  for (let attempt = 0; ; attempt++) {
    window.clipsStep = `asking Drive for the clips, try ${attempt + 1}`;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 7000);
    try {
      const response = await fetch(ways[attempt], { signal: stop.signal });
      if (!response.ok) throw new Error(`Drive answered ${response.status}`);
      return (await response.json()).files;
    } catch (error) {
      if (attempt === ways.length - 1) throw stop.signal.aborted ? new Error("Drive took too long to answer") : error;
    } finally {
      clearTimeout(timer);
    }
  }
}

// Subtitles are files in the folder too, but they belong to a clip and never show by themselves.
function take(list) {
  texts = list.filter(isSubtitles);
  links = list.filter(isLink);
  noted = list.filter(isNotes);
  files = list.filter((file) => !isSubtitles(file) && !isNotes(file) && !isLink(file)).map((file) => withLink(file, links));
}
// After the owner changed something: the same page, with the folder as it is now.
async function reload() {
  const fresh = await listing();
  keep("list", JSON.stringify(fresh));
  read.clear();
  renew(fresh);
  const same = current;
  if (!same || !clips.includes(same)) return;
  const { title, name, time, day } = clipText(same);
  $("title").textContent = $("name").textContent = title;
  $("when").textContent = name ? `${day}, ${time}` : day;
  showPost(same);
  showNotes(same, false);
  document.title = `${title}, ${day} - ${SITE}`;
  showLines(same);
}

// A shared link needs the listing too: nothing plays unless the clip is in the folder.
async function begin() {
  if (new URLSearchParams(location.search).has("files")) tab = "files";
  // The list from the last visit shows at once, and Drive is asked for the new one meanwhile. A link to a clip that
  // the old list doesn't have waits for the new one.
  try {
    const old = JSON.parse(kept("list") ?? "null");
    const id = selectedId(location.search);
    if (old?.length && (!id || old.some((file) => file.id === id))) open(old);
  } catch { /* the new one will do */ }
  let fresh;
  try {
    fresh = await listing();
    mark("list came");
  } catch (error) {
    console.error(error);
    if (files) return toast("Couldn't check for new clips");
    window.clipsReady = true; // this says it better than the page's general notice
    $("view").innerHTML = `${notice("Could not load the clips", "Google Drive didn't answer. Try again in a moment.")}<button type="button" class="pill w">Reload</button><p class="why">${escapeHtml(error.message)}</p>`;
    $("view").querySelector("button").onclick = () => reloadFresh();
    return;
  }
  keep("list", JSON.stringify(fresh));
  if (files) {
    renew(fresh);
    if (current) showLines(current); // the old list may not have had them
  } else open(fresh);
  forgetDeleted();
  begun();
  fitter.wasCut((id) => clips.find((file) => file.id === id)).catch(console.error);
  if (cfg.clientId && new URLSearchParams(location.search).has("owner")) sheets.signInSheet(); // the owner's way in: friends never see it
  if (cfg.clientId && desk.here && new URLSearchParams(location.search).has("new")) sheets.signedIn(show); // OBS opens this after a game. Google decides who gets further
  if (wantStats && !current) import("./stats.mjs").then(({ showPageStats }) => showPageStats($("home"), times, clips, probe));
}
function open(list) {
  window.clipsStep = "drawing the list";
  take(list);
  if (cfg.clientId && new URLSearchParams(location.search).has("owner")) owner.expect();
  if (owner.by === "google" && owner.known()) owner.prepare().catch(() => {}); // Google's window has to be ready before the tap
  ownButtonsShow();
  clips = newestFirst(files.filter(isClip));
  loadStills();
  dock();
  home();
  window.clipsReady = true;
  mark("list drawn");
  tint(clips[0]);
  show();
}
// The page already shows an older list. It is only drawn again when something in it differs.
function renew(fresh) {
  const facts = (list) => JSON.stringify(list.map((file) => [file.id, file.name, file.size, file.videoMediaMetadata?.durationMillis, Boolean(file.thumbnailLink), postId(file)]));
  const old = files;
  take(fresh);
  const shown = files;
  files = old;
  const same = facts(files) === facts(shown);
  const before = new Map(files.map((file) => [file.id, file]));
  files = shown.map((file) => Object.assign(before.get(file.id) ?? {}, file)); // the open clip stays the same object
  clips = newestFirst(files.filter(isClip));
  loadStills();
  if (same && !broken) return;
  broken = false;
  looks.clear();
  if (!finding) home();
  if (current && !clips.includes(current)) go("./");
  else if (!current) tint(clips[0]);
}
async function probe(file) {
  const ask = async (start, end) => {
    const began = performance.now();
    const answer = await fetch(videoUrl(cfg, file.id), { headers: { Range: `bytes=${start}-${end - 1}` }, cache: "no-store" });
    const first = performance.now() - began;
    const bytes = await answer.arrayBuffer();
    return { answer, bytes, first: Math.round(first), all: Math.round(performance.now() - began) };
  };
  const { title } = clipText(file);
  try {
    const size = Number(file.size) || 0;
    const small = await ask(0, 16);
    const again = await ask(0, 16);
    const large = await ask(0, 2097152);
    const began = performance.now();
    const index = await readIndex(async (start, end) => new Uint8Array((await ask(start, end)).bytes), size);
    const took = Math.round(performance.now() - began);
    return [
      "",
      `${title}, ${(size / 1e6).toFixed(1)} MB, ${Math.round(bitrate(file))} Mbps`,
      `  first answer ${small.first} ms, again ${again.first} ms`,
      `  2 MB in ${large.all} ms, first byte ${large.first} ms`,
      index ? `  index at ${((index.at / size) * 100).toFixed(1)}%, ${Math.round(index.bytes.length / 1024)} KB, found in ${took} ms` : "  no index found",
      `  shape ${busyness(index, BARS) ? "yes" : "none"}, cache rule ${small.answer.headers.get("cache-control")}`,
    ];
  } catch (error) {
    return ["", `${title}: ${error.message}`];
  }
}
beginVisit(); // first of all: it may have clips to clear
begin();
