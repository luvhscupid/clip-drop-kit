// The clips on the owner's PC, before any of them is shared: watch, name and pick them, and one press on Upload does the rest.
// The folder is only ever read, and nothing leaves the PC before that press. Chrome and Edge remember it; other browsers are asked each time.
import { clipText, dayName, escapeHtml, postId, recordedAt, sameClip, sizeText } from "./clips.mjs";
import { clockText, icon } from "./glass.mjs";
import { nameFor } from "./owner.mjs";
import { isVideo, putRow } from "./fitter.mjs";

const BREAK = 90 * 60e3; // this long without a clip, and the next one is from another game
const AWAY = 30 * 60e3; // after this long, coming back is a new visit
const MANY = 24; // clips shown at first
const PLACES = [0.8, 0.5, 0.2]; // where a cover is taken from: a replay is saved right after what it is about
const NOTHING = 14; // of 255: as good as black

// clips: [{ at }], newest first. Gives them game by game.
export function games(clips) {
  const all = [];
  for (const clip of clips) {
    const last = all.at(-1);
    if (last && last.at(-1).at - clip.at <= BREAK) last.push(clip);
    else all.push([clip]);
  }
  return all;
}

// What counts as new. was: { before, top, last } from earlier visits, or null the first time, when the last game is new.
// Clips made after `before` are new. It moves up to the newest clip that was seen once the owner has been away.
export function visit(was, clips, now) {
  if (!clips.length) return was ?? { before: 0, top: 0, last: now };
  const newest = clips[0].at;
  if (!was) return { before: games(clips)[0].at(-1).at - 1, top: newest, last: now };
  return { before: now - was.last > AWAY ? was.top : was.before, top: Math.max(was.top, newest), last: now };
}

export function gameName(clips, now) {
  const time = (at) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const [from, to] = [time(clips.at(-1).at), time(clips[0].at)];
  return `${dayName(new Date(clips.at(-1).at), now)}, ${from === to ? from : `${from} to ${to}`}`;
}

/* ---- kept in this browser ---- */
const STORE = "kept";
let base;
const store = async (mode, act) => {
  base ??= new Promise((resolve, reject) => {
    const ask = indexedDB.open("clip-drop desk", 1);
    ask.onupgradeneeded = () => ask.result.createObjectStore(STORE);
    ask.onsuccess = () => resolve(ask.result);
    ask.onerror = () => reject(ask.error);
  });
  const ask = act((await base).transaction(STORE, mode).objectStore(STORE));
  return new Promise((resolve, reject) => {
    ask.onsuccess = () => resolve(ask.result);
    ask.onerror = () => reject(ask.error);
  });
};
// A private window can refuse: then it is asked for again.
const read = (key) => store("readonly", (all) => all.get(key)).catch(() => undefined);
const write = (key, value) => store("readwrite", (all) => all.put(value, key)).catch(() => {});
const small = (name, value) => {
  try {
    if (value === undefined) return JSON.parse(localStorage[`clip-drop pc ${name}`] ?? "null");
    localStorage[`clip-drop pc ${name}`] = JSON.stringify(value);
  } catch { /* see above */ }
  return null;
};

// A picture from the clip and how long it is. Gives { picture, length }, or null when this browser can't show the clip.
function coverOf(file) {
  return new Promise((resolve) => {
    const film = document.createElement("video");
    const address = URL.createObjectURL(file);
    const board = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
    const pen = board.getContext("2d", { willReadFrequently: true });
    let place = 0;
    let best = { top: -1 };
    const done = (cover) => {
      clearTimeout(late);
      film.onloadedmetadata = film.onseeked = film.onerror = null;
      film.removeAttribute("src");
      film.load();
      URL.revokeObjectURL(address);
      resolve(cover);
    };
    const late = setTimeout(() => done(null), 15000);
    film.muted = true;
    film.preload = "auto";
    film.onerror = () => done(null);
    film.onloadedmetadata = () => (film.videoWidth ? (film.currentTime = film.duration * PLACES[0]) : done(null));
    film.onseeked = () => {
      const scale = Math.max(board.width / film.videoWidth, board.height / film.videoHeight);
      const [w, h] = [film.videoWidth * scale, film.videoHeight * scale];
      pen.drawImage(film, (board.width - w) / 2, (board.height - h) / 2, w, h);
      const { data } = pen.getImageData(0, 0, board.width, board.height);
      let top = 0;
      for (let i = 0; i < data.length; i += 4 * 997) top += Math.max(data[i], data[i + 1], data[i + 2]);
      top /= Math.ceil(data.length / (4 * 997));
      if (top > best.top) best = { top, picture: board.toDataURL("image/jpeg", 0.8) };
      if (best.top < NOTHING && ++place < PLACES.length) film.currentTime = film.duration * PLACES[place];
      else done({ picture: best.picture, length: film.duration });
    };
    film.src = address;
  });
}

// page: what app.mjs lends. twin(file): the same clip on the page, if it is there. fitter: does the uploads. take(files):
// its sheet, for the other apps.
export function makeDesk(page) {
  const { openSheet, closeSheet, toast, twin, take, fitter } = page;
  const here = !matchMedia("(pointer: coarse)").matches;
  const remembers = "showDirectoryPicker" in globalThis;
  const root = Object.assign(document.createElement("div"), { className: "desk" });
  const bar = Object.assign(document.createElement("div"), { id: "picked", className: "glass", hidden: true });
  bar.setAttribute("role", "status");
  let folder; // the handle Chrome gives
  let folderName = "";
  let state = "start"; // "start", "choose", "ask", "gone" or "open"
  let clips = []; // { key, name, file, at, cover }, newest first
  let since = { before: 0 };
  let limit = MANY;
  const picked = new Set(); // of keys
  const titles = small("titles") ?? {}; // by file name
  let elsewhere = false; // another tab is at them
  let entering = false;
  let wrong = null; // { text, keys }: why the uploads didn't start
  const covers = new Map(); // key: { picture, length }, or null for a clip this browser can't show

  const shared = (clip) => twin(clip.file);
  const titleOf = (clip) => {
    const other = shared(clip);
    return titles[clip.name] || (other && clipText(other).name) || clipText({ name: clip.name, createdTime: clip.at }).title;
  };
  const find = (key) => clips.find((clip) => clip.key === key);

  /* ---- the folder ---- */
  async function scan(files) {
    if (!files) {
      const handles = [];
      for await (const one of folder.values()) if (one.kind === "file" && isVideo({ name: one.name, type: "" })) handles.push(one);
      // A file can go while it is looked at.
      files = (await Promise.all(handles.map((one) => one.getFile().catch(() => null)))).filter(Boolean);
    }
    clips = files.filter((file) => file.size)
      .map((file) => ({ key: `${file.name}|${file.size}|${file.lastModified}`, name: file.name, file, at: Number(recordedAt({ name: file.name, createdTime: file.lastModified })) }))
      .sort((a, b) => b.at - a.at);
    since = visit(small("visit"), clips, Date.now());
    small("visit", since);
    for (const key of picked) if (!find(key)) picked.delete(key);
    state = "open";
  }
  // Again when the owner comes back to the page: there may be new clips.
  let looking;
  const look = () => (looking ??= (async () => {
    const now = () => `${state} ${since.before} ${cut().length} ${clips.map((clip) => clip.key)}`;
    const before = now();
    try {
      elsewhere = await fitter.elsewhere();
      folder ??= await read("folder");
      if (!folder) state = clips.length ? state : "choose";
      else if ((await folder.queryPermission({ mode: "read" })) !== "granted") state = "ask";
      else {
        folderName = folder.name;
        await scan();
      }
    } catch (error) {
      console.error(error);
      state = "gone";
    }
    if (now() !== before) draw();
  })().finally(() => (looking = undefined)));

  async function choose() {
    if (!remembers) return void root.querySelector("#pcfolder").click();
    try {
      folder = await showDirectoryPicker({ id: "clips", mode: "read", startIn: "videos" });
    } catch (error) {
      if (error.name !== "AbortError") toast("The folder didn't open");
      return;
    }
    small("visit", null); // another folder, another count
    clips = [];
    await write("folder", folder);
    await look();
  }
  // From a tap: the browser asks its own question.
  async function open() {
    try {
      if ((await folder.requestPermission({ mode: "read" })) !== "granted") return toast("The page may not look in that folder");
    } catch (error) {
      console.error(error);
    }
    await look();
  }

  /* ---- uploading: a copy to YouTube, where the page plays it from, and the clip itself to Drive ---- */
  const cut = () => (elsewhere ? [] : clips.filter((clip) => fitter.isLeft(clip.file) && !fitter.jobOf(clip.file)));
  const wrongHtml = () => (wrong ? `<p class="bad" role="alert">${escapeHtml(wrong.text)}${wrong.keys ? ' <a href="keys/" target="_blank">Your devices</a>' : ""}</p>` : "");
  // The title goes along as the file's name, where the page and every app take it from.
  const named = (clip, name = titles[clip.name] ? nameFor({ name: clip.name }, titles[clip.name]) : clip.name) => new File([clip.file], name, { type: clip.file.type || "video/mp4", lastModified: clip.file.lastModified });
  const done = (clip) => Boolean(shared(clip) && postId(shared(clip)));
  // Each clip goes up once. One that was cut off goes on where it was.
  async function upload(some) {
    if (entering) return;
    const fresh = some.filter((clip) => !fitter.jobOf(clip.file) && (fitter.isLeft(clip.file) || !done(clip)));
    if (!fresh.length) {
      clear();
      return toast(some.length === 1 ? "That one is there already" : "Those are there already");
    }
    entering = true;
    wrong = null;
    drawBar();
    try {
      await page.signIn(); // on the PC nothing shows
      for (const clip of fresh) if (picked.has(clip.key)) pick(clip, false);
      fitter.upload(fresh.map((clip) => ({ file: named(clip), key: `${clip.name}|${clip.file.size}` })));
    } catch (error) {
      console.error(error);
      wrong = { text: error.plain ? error.message : "The sign-in didn't work.", keys: page.wantsKeys(error) };
    } finally {
      entering = false;
      drawBar();
    }
  }
  async function goOn() {
    await upload(cut());
    if (wrong) toast(wrong.text);
    draw();
  }
  function forget() {
    for (const clip of cut()) fitter.leave(clip.file);
    draw();
  }
  function howSheet() {
    const sheet = openSheet("How they go on YouTube", `${fitter.howHtml()}<p class="note">Unlisted plays for everyone with your page or a link. Public can be found on YouTube as well.</p><div class="act"><button type="button" class="pill w press" id="fine">Done</button></div>`);
    fitter.wireHow(sheet, drawBar);
    sheet.querySelector("#fine").onclick = closeSheet;
  }

  /* ---- the list ---- */
  function moved() {
    if (!visible) return;
    for (const clip of shownGames.flat()) {
      const spot = place(clip);
      const job = fitter.jobOf(clip.file);
      if (spot && Boolean(job) !== Boolean(spot.querySelector(".sending"))) spot.outerHTML = card(clip);
      if (job) putRow(place(clip).querySelector(".sending"), fitter.saidOf(job));
    }
  }
  function redraw(clip) {
    const old = place(clip);
    if (old) old.outerHTML = card(clip);
    moved();
  }
  const card = (clip) => {
    const job = fitter.jobOf(clip.file);
    const cover = covers.get(clip.key);
    const other = shared(clip);
    const title = escapeHtml(titleOf(clip));
    const facts = [sizeText(clip.file), other && (postId(other) ? "on your page and YouTube" : "on your page")].filter(Boolean).join(", ");
    return `<div class="clip" data-key="${escapeHtml(clip.key)}"><button type="button" class="watch" aria-label="Watch ${title}"><span class="still">${cover ? `<img class="seen" src="${cover.picture}" alt="">` : cover === null ? `<span class="cover">No preview here</span>` : ""}${clip.at > since.before && !other ? `<span class="new">New</span>` : ""}${cover ? `<span class="len">${clockText(cover.length)}</span>` : ""}</span><strong>${title}</strong><span class="under">${facts}</span></button>${job ? '<div class="sending"><div class="line"><i></i></div><div class="tail"><span role="status"></span><button type="button" class="does"></button></div></div>' : other ? '<button type="button" class="does">Copy link</button>' : ""}${job ? "" : `<button type="button" class="tick press" aria-pressed="${picked.has(clip.key)}" aria-label="Pick ${title}">${icon("tick")}</button>`}</div>`;
  };
  const picker = remembers ? "" : '<input type="file" id="pcfolder" webkitdirectory hidden>';
  const says = (title, text, id, press) => `<div class="notice"><h2>${title}</h2><p>${text}</p><button type="button" class="pill w press" id="${id}">${press}</button>${picker}</div>`;
  let shownGames = [];
  function draw() {
    if (state === "start") root.innerHTML = '<div class="waiting"></div>';
    else if (state === "choose") {
      root.innerHTML = says("Pick after you play", `Choose the folder OBS saves your clips in. This page only looks, and nothing goes online until you press Upload.${remembers ? "" : " This browser forgets the folder, so it asks on every visit, and it may call it an upload. Chrome and Edge remember it."}`, "folder", "Choose the folder");
    } else if (state === "ask") {
      root.innerHTML = says("Your clips are here", `Your browser asks if this page may look in "${escapeHtml(folder.name)}". Pick <b>Allow on every visit</b>, and next time they show by themselves.`, "allow", "Show my clips");
    } else if (state === "gone") {
      root.innerHTML = says("That folder isn't there", "It may have been moved or renamed. Your clips are as they were.", "folder", "Choose the folder");
    } else if (!clips.length) {
      root.innerHTML = says("No clips in this folder", `Your replay key puts them here once OBS saves to "${escapeHtml(folderName)}".`, "folder", "Another folder");
    } else {
      let count = 0;
      shownGames = games(clips).filter((game) => count < limit && (count += game.length));
      const fresh = clips.filter((clip) => clip.at > since.before && !shared(clip)).length;
      root.innerHTML = `<p class="from">${fresh ? `${fresh} new. ` : ""}Only you see these. Tick the good ones and press Upload. <button type="button" id="folder">Another folder</button>${picker}</p>${cut().length ? `<div class="glass cut"><span>${cut().length === 1 ? "1 upload was" : `${cut().length} uploads were`} cut off before the end.</span><button type="button" class="pill w press" id="goon">Go on</button><button type="button" class="pill press" id="forget">Forget</button></div>` : ""}${shownGames.map((game) => `<section><h2>${escapeHtml(gameName(game))}</h2><div class="grid">${game.map(card).join("")}</div></section>`).join("")}${count < clips.length ? '<button type="button" class="pill press" id="older">Show older clips</button>' : ""}`;
    }
    const files = root.querySelector("#pcfolder");
    if (files) files.onchange = async () => {
      const top = [...files.files].filter((file) => isVideo(file) && file.webkitRelativePath.split("/").length < 3);
      folderName = files.files[0]?.webkitRelativePath.split("/")[0] ?? "";
      await scan(top);
      draw();
    };
    drawBar();
    moved();
    paint();
  }
  const place = (clip) => root.querySelector(`[data-key="${CSS.escape(clip.key)}"]`);
  // Covers one at a time, from the top, and only while the list is on screen.
  let painting = false;
  async function paint() {
    if (painting) return;
    painting = true;
    try {
      for (let clip; root.isConnected && (clip = shownGames.flat().find((one) => !covers.has(one.key) && find(one.key))); ) {
        let cover = await read(`cover ${clip.key}`);
        if (!cover) {
          cover = await coverOf(clip.file);
          if (cover) write(`cover ${clip.key}`, cover);
        }
        covers.set(clip.key, cover);
        const old = place(clip);
        if (old && !old.contains(document.activeElement)) redraw(clip);
        else if (old) old.querySelector(".still").outerHTML = Object.assign(document.createElement("div"), { innerHTML: card(clip) }).querySelector(".still").outerHTML;
      }
    } finally {
      painting = false;
    }
  }

  /* ---- picking ---- */
  let visible = false;
  function drawBar() {
    const some = clips.filter((clip) => picked.has(clip.key));
    bar.hidden = !visible || !some.length;
    if (bar.hidden) return;
    bar.innerHTML = `<div><span><b>${some.length} ${some.length === 1 ? "clip" : "clips"}</b> ${sizeText({ size: some.reduce((sum, clip) => sum + clip.file.size, 0) })}</span><button type="button" class="out" id="none">Clear</button><button type="button" class="out" id="others">Other apps</button><button type="button" class="pill press" id="how" aria-label="On YouTube: ${fitter.howText()}. Change">${fitter.howText()}</button><button type="button" class="pill w press" id="upload-picked"${entering ? " disabled" : ""}>${entering ? "One moment" : "Upload"}</button></div>${wrongHtml()}${fitter.certify("Upload")}`;
  }
  function pick(clip, on = !picked.has(clip.key)) {
    if (on) picked.add(clip.key);
    else picked.delete(clip.key);
    place(clip)?.querySelector(".tick").setAttribute("aria-pressed", on);
    drawBar();
  }
  const clear = () => {
    for (const key of [...picked]) if (find(key)) pick(find(key), false);
  };
  const chosen = () => clips.filter((clip) => picked.has(clip.key)).reverse(); // in the order they were made
  function share() {
    take(chosen().map((clip) => named(clip)));
    // The ticks stay until the clips are on their way, so closing that sheet loses nothing.
    const sheet = document.getElementById("sheet");
    new MutationObserver((_, watcher) => {
      const going = sheet.querySelector("#fit :is(#making, #onpage, #keepit)");
      if (going || !sheet.firstChild) watcher.disconnect();
      if (going) clear();
    }).observe(sheet, { childList: true, subtree: true });
  }

  /* ---- watching ---- */
  function watch(clip) {
    const sheet = openSheet(titleOf(clip), `<video class="film" controls playsinline></video><p class="note bad" role="alert"></p><form><label for="pcname">Title</label><input type="text" id="pcname" maxlength="90" autocomplete="off" enterkeyhint="done"></form><div class="act"><button type="button" class="pill press" id="before">Previous</button><button type="button" class="pill press" id="pcpick"></button><button type="button" class="pill w press" id="pcup"></button><button type="button" class="pill press" id="after">Next</button></div><div class="note" id="pchow"></div>`);
    sheet.classList.add("films");
    const $ = (id) => sheet.querySelector(`#${id}`);
    const film = sheet.querySelector(".film");
    const alert = sheet.querySelector("[role=alert]");
    const wrongly = () => (alert.innerHTML = wrongHtml().replace(/^<p[^>]*>|<\/p>$/g, ""));
    const cannot = () => (alert.textContent = "This browser can't play this clip. You can still upload it.");
    let address;
    const word = () => {
      const going = Boolean(fitter.jobOf(clip.file));
      $("pcpick").textContent = picked.has(clip.key) ? "Picked" : "Pick this one";
      $("pcpick").disabled = going;
      $("pcup").textContent = going ? "On its way" : done(clip) ? "On your page" : "Upload";
      $("pcup").disabled = going || done(clip);
      $("pcname").disabled = going;
      $("pchow").innerHTML = going || done(clip) ? "" : `On YouTube: ${fitter.howText().toLowerCase()}.${fitter.certify("Upload")}`;
    };
    const to = (step) => clips[clips.indexOf(find(clip.key)) + step];
    function put(next) {
      clip = next;
      const old = address;
      film.src = address = URL.createObjectURL(clip.file);
      URL.revokeObjectURL(old);
      film.play().catch(() => {});
      alert.textContent = "";
      $("pcname").value = titles[clip.name] ?? "";
      $("pcname").placeholder = titleOf(clip);
      sheet.querySelector("h2").textContent = titleOf(clip);
      $("before").disabled = !to(-1);
      $("after").disabled = !to(1);
      word();
    }
    film.onerror = () => film.src === address && cannot();
    film.onloadedmetadata = () => !film.videoWidth && cannot();
    $("pcname").oninput = () => {
      const title = $("pcname").value.trim();
      if (title) titles[clip.name] = title;
      else delete titles[clip.name];
      small("titles", titles);
      sheet.querySelector("h2").textContent = titleOf(clip);
      const under = place(clip)?.querySelector("strong");
      if (under) under.textContent = titleOf(clip);
    };
    sheet.querySelector("form").onsubmit = (event) => {
      event.preventDefault();
      if ($("pcpick").disabled) return;
      pick(clip, true);
      word();
    };
    $("pcpick").onclick = () => {
      pick(clip);
      word();
    };
    $("pcup").onclick = async () => {
      $("pcup").disabled = true;
      $("pcup").textContent = "One moment";
      const sent = clip;
      await upload([sent]);
      if (!sheet.isConnected) return;
      if (wrong && clip === sent) wrongly();
      word();
    };
    $("before").onclick = () => { put(to(-1)); };
    $("after").onclick = () => { put(to(1)); };
    new MutationObserver((_, watcher) => {
      if (sheet.isConnected) return;
      watcher.disconnect();
      film.pause();
      URL.revokeObjectURL(address);
    }).observe(document.getElementById("sheet"), { childList: true });
    put(clip);
    film.focus({ preventScroll: true }); // space and the arrows work the clip
  }

  root.onclick = (event) => {
    const button = event.target.closest("button");
    const clip = find(button?.closest("[data-key]")?.dataset.key);
    if (clip && button.matches(".does")) {
      const job = fitter.jobOf(clip.file);
      job ? fitter.act(job) : fitter.copyLink(shared(clip).id);
    } else if (clip) button.matches(".tick") ? pick(clip) : watch(clip);
    else if (button?.id === "goon") goOn();
    else if (button?.id === "forget") forget();
    else if (button?.id === "folder") choose();
    else if (button?.id === "allow") open();
    else if (button?.id === "older") {
      limit += MANY;
      draw();
    }
  };
  bar.onclick = (event) => {
    if (event.target.id === "none") clear();
    if (event.target.id === "others") share();
    if (event.target.id === "how") howSheet();
    if (event.target.id === "upload-picked") upload(chosen());
  };
  const back = () => visible && !document.hidden && folder && look();
  addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);

  // The original of a clip that is on the page, if it is in the folder. Gives { file }, or { why }: "unset" without a
  // folder, "ask" when the browser wants to be asked (ask: from a tap), "gone" when it isn't there. Nothing on a phone.
  async function original(clip, ask = false) {
    if (!here) return {};
    const readable = (file) => file.slice(0, 1).arrayBuffer().then(() => file, () => null);
    const known = clips.find((one) => sameClip(one.file, clip));
    if (known && (await readable(known.file))) return { file: known.file };
    try {
      folder ??= await read("folder");
      if (!folder) return { why: clips.length ? "gone" : "unset" };
      const about = { mode: "read" };
      const allowed = (await folder.queryPermission(about)) === "granted" || (ask && (await folder.requestPermission(about)) === "granted");
      if (!allowed) return { why: ask ? "gone" : "ask" };
      for await (const one of folder.values()) {
        if (one.kind !== "file" || !isVideo({ name: one.name, type: "" })) continue;
        if (!sameClip({ name: one.name, size: clip.size }, clip)) continue; // by its name alone, before it is opened
        const file = await one.getFile().catch(() => null);
        if (file && sameClip(file, clip) && (await readable(file))) return { file };
      }
    } catch (error) {
      console.error(error);
    }
    return { why: "gone" };
  }

  return {
    here, // a phone has no folder to look in
    original,
    moved, // something changed in the uploads
    // Puts the list in its place, or draws it again there: what is on the page may have changed.
    show(view) {
      visible = true;
      if (!bar.isConnected) document.body.append(bar);
      if (root.parentNode !== view) view.replaceChildren(root);
      draw();
      look();
    },
    hide() {
      visible = false;
      bar.hidden = true;
    },
  };
}
