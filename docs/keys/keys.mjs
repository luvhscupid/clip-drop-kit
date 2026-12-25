// Where the owner adds the iPhone and the browsers on the PC, sees which devices can get in, and shuts them out again.
const NOT_IN = ["unknown_pc", "pc_moved_on", "bad_pc"]; // this browser isn't one the server knows
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);
const day = (time) => (time ? `last used ${new Date(time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "not used yet");

export async function start({ door, root, hash, ready, clearHash, every = setInterval, stop = clearInterval }) {
  let clock;

  // One screen: words, buttons and a place for trouble. Each button is { label, main, run, quiet }.
  const show = (body, buttons = [], trouble = "") => {
    stop(clock);
    root.innerHTML = `${body}<p class="note bad" role="alert"></p><div class="act"></div>`;
    const alert = root.querySelector("[role=alert]");
    alert.textContent = trouble;
    for (const { label, main, run, quiet } of buttons) {
      const button = root.ownerDocument.createElement("button");
      Object.assign(button, { type: "button", textContent: label, className: quiet ? "quiet" : `pill press${main ? " w" : ""}` });
      button.onclick = async () => {
        const all = root.querySelectorAll("button");
        for (const one of all) one.disabled = true;
        alert.textContent = "";
        try {
          await run();
        } catch (error) {
          alert.textContent = inWords(error);
        }
        for (const one of all) one.disabled = false;
      };
      root.querySelector(".act").append(button);
    }
  };
  const inWords = (error) => {
    if (!error.plain) console.error(error);
    return error.plain ? error.message : "Something went wrong. Reload the page.";
  };
  const sure = (question, label, run, back) => show(`<h2>Are you sure?</h2><p>${question}</p>`, [{ label, main: true, run }, { label: "No, go back", run: back }]);
  // Two of the same name are "Firefox" and "Firefox 2", so that a button says which one it means.
  const named = (list) => {
    const seen = {};
    return list.map((device) => {
      const name = device.name ?? "A browser";
      seen[name] = (seen[name] ?? 0) + 1;
      return { ...device, name: seen[name] > 1 ? `${name} ${seen[name]}` : name };
    });
  };
  const label = ({ slot, name, here }) => (slot === "pc" ? `${name} on your PC` : `${here ? "This" : "Your"} iPhone`);
  const rows = (list) => `<ul class="devices">${named(list).map((device) => `<li><b>${escapeHtml(label(device))}</b><span>${escapeHtml(`${device.here && device.slot === "pc" ? "this one, " : ""}${day(device.usedAt)}`)}</span></li>`).join("")}</ul>`;
  const pcsOf = (list) => named(list).filter(({ slot }) => slot === "pc");
  const again = () => (door.needsGoogle() ? [{ label: "Connect Google again", main: true, run: async () => { await door.reconnectGoogle(); await home(); } }] : []);
  const home = () => (door.phone ? phoneHome() : pcHome());

  const GOOGLE = "<p>Google asks you with the account your clips are in. Keep both boxes ticked: Drive is for your clips, YouTube for uploads. If Google says it hasn't verified the app, that's because it's your own: press Advanced, then continue.</p>";
  const first = () => show(
    `<h2>Set up your ${door.phone ? "iPhone" : "PC and iPhone"}</h2>${GOOGLE}<p>After this ${door.phone ? "you only use Face ID" : "your iPhone uses Face ID and this PC is remembered"}.</p>`,
    [{ label: "Connect Google", main: true, run: () => connect() }],
  );
  const connect = async (more) => {
    const link = await door.connectGoogle(more);
    if (door.phone) create();
    else wait(link);
  };
  const lost = (back) => ({
    label: "Lost your iPhone?",
    quiet: true,
    run: () => sure(`This takes your iPhone and the browsers on your PC out. Google asks you once more, and then you set up ${door.phone ? "this iPhone" : "your new iPhone with a code from this PC"}.`, "Yes, start over", () => connect({ startOver: true }), back),
  });

  /* ---- the PC ---- */
  // Shows a code for the iPhone's camera and goes on by itself once the iPhone has done its part.
  function wait({ qr, link, code, expiresIn }) {
    const text = code
      ? `<p>Point your iPhone's camera at this, open the link in Safari and approve with Face ID. Your iPhone shows this number too:</p><p class="number">${escapeHtml(code)}</p>`
      : "<p>Point your iPhone's camera at this, open the link in Safari and create the passkey with Face ID. This browser gets in with it.</p>";
    show(`<h2>${code ? "Let this browser in" : "Now your iPhone"}</h2><div class="code" data-link="${escapeHtml(link)}">${qr}</div>${text}<p class="small">It works once, for <b data-left></b>.</p>`, [
      { label: "My iPhone says it's done", main: true, run: async () => { await door.signIn(); await pcHome(); } },
      { label: "Make a new code", run: open },
    ]);
    const left = root.querySelector("[data-left]");
    const ends = Date.now() + expiresIn * 1000;
    let busy = false;
    let ticks = 0;
    const tick = async () => {
      const seconds = Math.max(0, Math.round((ends - Date.now()) / 1000));
      left.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      if (!seconds) {
        stop(clock);
        root.querySelector("[role=alert]").textContent = "This code has run out. Make a new one.";
      } else if (!busy && ++ticks % 4 === 0) {
        busy = true;
        try {
          if ((await door.pcLetIn()) && left.isConnected) {
            await door.signIn();
            await pcHome();
          }
        } catch {
          // the button is still there
        }
        busy = false;
      }
    };
    tick();
    clock = every(tick, 1000);
  }
  async function pcHome() {
    const list = await door.devices();
    show(`<h2>This browser is in</h2>${rows(list)}<p>The owner page opens here without asking, for anyone who uses this browser. To take a browser out, open this page on your iPhone.</p>`, [...again(), lost(pcHome)]);
  }
  async function askIn(trouble = "") {
    show(`<h2>Let this browser in</h2><p>You approve it once, with Face ID on your iPhone. Two browsers on your PC can be in at the same time.</p>`, [{ label: "Show the code", main: true, run: async () => wait(await door.askPc()) }, lost(open)], trouble);
  }

  /* ---- the iPhone ---- */
  const create = () => show("<h2>Now the passkey</h2><p>Face ID will ask you once.</p>", [{
    label: "Create the passkey",
    main: true,
    run: async () => {
      const { pcToo } = await door.makePasskey();
      if (wants === "approve") return approve();
      await phoneHome(pcToo ? "Done. Your PC is in too, so look there." : "");
    },
  }]);
  async function approve() {
    const { code, name } = await door.lookPc(hash);
    show(`<h2>Let ${escapeHtml(name ?? "this browser")} in?</h2><p class="number">${escapeHtml(code)}</p><p>Only go on if your PC shows this number right now.</p>`, [
      { label: "Yes, let it in", main: true, run: letIn },
      { label: "No", run: () => { wants = null; return open(); } },
    ]);
  }
  async function letIn() {
    try {
      await recently(() => door.approvePc(hash));
    } catch (error) {
      if (error.code !== "pcs_full") throw error;
      return makeRoom();
    }
    wants = null;
    await phoneHome("Done. Your PC goes on by itself.");
  }
  async function makeRoom() {
    const list = await door.devices();
    show(`<h2>Two browsers are in already</h2>${rows(list)}<p>Pick the one that makes room for the new one.</p>`, [
      ...pcsOf(list).map(({ id, name }) => ({ label: `Take ${name} out`, run: async () => { await recently(() => door.removePc(id)); await letIn(); } })),
      { label: "Keep both", main: true, run: async () => { wants = null; await phoneHome(); } },
    ]);
  }
  // These want a Face ID from the last five minutes.
  async function recently(run) {
    if (!door.signedIn()) await door.signIn();
    try {
      return await run();
    } catch (error) {
      if (error.code !== "passkey_again") throw error;
      await door.signIn();
      return run();
    }
  }
  const locked = () => show("<h2>Your devices</h2><p>Only your iPhone and the browsers you let in on your PC can open the owner page.</p>", [{ label: "Use Face ID", main: true, run: async () => { await door.signIn(); await phoneHome(); } }, lost(locked)]);
  async function phoneHome(news = "") {
    const list = await door.devices();
    const pcs = pcsOf(list);
    show(`<h2>${news ? "All set" : "Your devices"}</h2>${news ? `<p>${news}</p>` : ""}${rows(list)}${pcs.length < 2 ? "<p>To add a browser on your PC, open this page there.</p>" : ""}<p class="small">Your iPhone keeps its passkey in iCloud, so your other Apple devices with iCloud passwords switched on can use it too.</p>`, [
      ...again(),
      ...pcs.map(({ id, name }) => ({ label: `Take ${name} out`, run: () => sure(`${escapeHtml(name)} on your PC can't get in any more until you let it in again.`, "Yes, take it out", async () => { await recently(() => door.removePc(id)); await phoneHome(); }, () => phoneHome()) })),
      { label: "Cut off all access", quiet: true, run: () => sure("Your iPhone and the browsers on your PC stop working here and Google's access ends. Your clips stay where they are.", "Yes, cut it off", async () => {
        const { googleToo } = await recently(door.cutOff);
        show(`<h2>All access is cut off</h2><p>${googleToo ? "To use the owner page again, reload this page and set it up." : "Google didn't answer, so also remove clip-drop at myaccount.google.com/connections."}</p>`);
      }, () => phoneHome()) },
    ]);
  }

  /* ---- what to show first ---- */
  let wants = door.phone ? door.linkIn(hash) : null;
  async function open() {
    const { ready: up, setUp } = await door.status();
    if (!up) return show("<h2>Not yet</h2><p>The sign-in server isn't set up yet. It still waits for its Google secret.</p>");
    ready().catch(() => {}); // Google's sign-in code, before the tap that needs it
    if (wants === "approve" && setUp) return approve();
    if (!setUp) return first();
    if (door.phone) return locked();
    try {
      await door.signIn();
    } catch (error) {
      if (!NOT_IN.includes(error.code)) throw error;
      return askIn(error.code === "pc_moved_on" ? error.message : "");
    }
    return pcHome();
  }

  show("<p>One moment…</p>");
  try {
    if (door.linkIn(hash)) clearHash(); // the link is worth something until it's used
    if (!door.phone && door.linkIn(hash)) return void show("<h2>Open this on your iPhone</h2><p>This link is for your iPhone's camera.</p>");
    if (wants === "pair") {
      await door.join(hash);
      return void create();
    }
    await open();
  } catch (error) {
    show(`<h2>That didn't work</h2><p>${escapeHtml(inWords(error))}</p>`, [{ label: "Try again", main: true, run: open }]);
  }
}
