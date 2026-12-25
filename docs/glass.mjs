// The glass controls: a row of choices with a sliding lens, and a scrubber with a magnifier.
export const still = matchMedia("(prefers-reduced-motion: reduce)");

const DRAW = {
  gear: '<circle cx="12" cy="12" r="3.1"/><path d="M10.4 3h3.2l.5 2.6 1.9 1.1 2.5-.9 1.6 2.8-2 1.7v2.2l2 1.7-1.6 2.8-2.5-.9-1.9 1.1-.5 2.6h-3.2l-.5-2.6L8 16.1l-2.5.9-1.6-2.8 2-1.7v-2.2l-2-1.7 1.6-2.8 2.5.9 1.9-1.1z"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  share: '<path d="M12 15V3M8 6.5L12 3l4 3.5M6 11H5v10h14V11h-1"/>',
  play: '<path class="f" d="M7 4.2v15.6a.8.8 0 001.2.7l12.6-7.8a.8.8 0 000-1.4L8.2 3.5A.8.8 0 007 4.2z"/>',
  pause: '<rect class="f" x="5.5" y="4" width="4.6" height="16" rx="1.4"/><rect class="f" x="13.9" y="4" width="4.6" height="16" rx="1.4"/>',
  rew: '<path d="M4 4v5h5M4.6 9A8.4 8.4 0 113.6 13"/><path d="M14.3 9.3h-3.4l-.4 3.1c2-.9 4-.1 4 1.6 0 2-2.6 2.6-4.1 1.3" stroke-width="1.7"/>',
  fwd: '<path d="M20 4v5h-5M19.4 9a8.4 8.4 0 101 4"/><path d="M13.9 9.3h-3.4l-.4 3.1c2-.9 4-.1 4 1.6 0 2-2.6 2.6-4.1 1.3" stroke-width="1.7"/>',
  on: '<path class="f" d="M3 9v6h4l5 4.5v-15L7 9z"/><path d="M15.5 9a4 4 0 010 6M18.3 6a8.4 8.4 0 010 12"/>',
  off: '<path class="f" d="M3 9v6h4l5 4.5v-15L7 9z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  full: '<path d="M9 3H3v6M15 21h6v-6M3 3l7 7M21 21l-7-7"/>',
  small: '<path d="M4 10h6V4M20 14h-6v6M10 10L3 3M14 14l7 7"/>',
  find: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  tick: '<path d="M5.5 12.5l4.3 4.3 8.7-9.6"/>',
  pc: '<rect class="f" x="2.5" y="4" width="19" height="13" rx="3"/><path d="M8.5 21h7"/>',
  talk: '<path d="M12 4c5 0 9 3.2 9 7.3s-4 7.3-9 7.3c-1 0-2-.1-2.9-.4L4.5 20.5l1-3.9C3.9 15.3 3 13.4 3 11.3 3 7.2 7 4 12 4z"/>',
  send: '<path d="M12 19.5V5M6 10.8L12 4.8l6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20l1-4.5L16.5 4a1.8 1.8 0 012.6 0l.9.9a1.8 1.8 0 010 2.6L8.5 19z"/>',
  cc: '<rect x="2.5" y="5" width="19" height="14" rx="4"/><path d="M10.3 10.4a2.2 2.2 0 100 3.2M17.3 10.4a2.2 2.2 0 100 3.2"/>',
  up: '<path d="M12 15.5V4.5M7.5 9L12 4.5 16.5 9M5 20h14"/>',
  down: '<path d="M12 4v11M7.5 11L12 15.5l4.5-4.5M5 20h14"/>',
  clips: '<rect class="f" x="3" y="5" width="18" height="14" rx="4"/>',
  files: '<path class="f" d="M7 2h6.5L20 8.5V19a3 3 0 01-3 3H7a3 3 0 01-3-3V5a3 3 0 013-3z"/>',
  note: '<path d="M9 18V5l11-2v13"/><circle class="f" cx="6.5" cy="18" r="3"/><circle class="f" cx="17.5" cy="16" r="3"/>',
  picture: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M4 17l5-5 4 4 3-3 4 4"/>',
  text: '<path d="M5 6h14M5 11h14M5 16h8"/>',
  zip: '<path d="M12 3v3M12 9v3M12 15v2"/><rect x="4" y="3" width="16" height="18" rx="3"/>',
  page: '<path d="M7 2h7l5 5v14H7a2 2 0 01-2-2V4a2 2 0 012-2zM14 2v5h5"/>',
};
export const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${DRAW[name]}</svg>`;

export const clockText = (seconds) => {
  const whole = Math.max(0, Math.floor(seconds + 0.001)) || 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

const between = (low, value, high) => Math.max(low, Math.min(high, value));

// items: [{ value, label, html }]. The lens holds a larger copy of the labels, so it magnifies in every browser.
// The labels beside it are seen through two windows that end where it begins, so none shows twice. Lens, windows and labels
// only ever move by transform, which a phone's graphics chip does by itself, also while the page is busy with its list.
// The buttons are there for the keyboard and screen readers. Returns a function that moves the lens to a value.
export function choices(host, items, value, pick, small = false) {
  const run = `<span class="run">${items.map((item) => `<span>${item.html}</span>`).join("")}</span>`;
  host.innerHTML = `<div class="seg glass ${small ? "small" : ""}" role="group" style="--n:${items.length}"><span class="stops">${items.map((item) => `<button type="button" data-value="${item.value}" aria-label="${item.label}"></button>`).join("")}</span><span class="words" aria-hidden="true"><span class="side l">${run}</span><span class="side r">${run}</span></span><span class="lens" aria-hidden="true">${run}</span></div>`;
  const row = host.firstChild;
  const buttons = [...row.querySelectorAll("button")];
  const runs = [...row.querySelectorAll(".run")].map((one) => [...one.children]);
  const width = () => buttons[0].offsetWidth;

  // The style sheet puts the lens on choice number --at, whatever the width of a choice is. --to is the finger's place.
  const set = (wanted) => {
    const at = Math.max(0, items.findIndex((item) => String(item.value) === String(wanted)));
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", i === at));
    for (const one of runs) one.forEach((label, i) => label.classList.toggle("on", i === at));
    row.style.setProperty("--at", at);
    row.style.removeProperty("--to");
  };

  let start = null;
  let top = 0;
  let dragged = false;
  const drop = () => {
    start = null;
    row.classList.remove("grab");
  };
  row.onpointerdown = (event) => {
    if (event.button) return;
    start = event.clientX;
    top = event.clientY;
    dragged = false;
    row.setPointerCapture(event.pointerId);
    row.classList.add("grab");
  };
  row.onpointermove = (event) => {
    if (start === null) return;
    dragged ||= Math.abs(event.clientX - start) > 6;
    if (dragged) row.style.setProperty("--to", `${between(0, event.clientX - row.getBoundingClientRect().left - width() / 2, width() * (items.length - 1))}px`);
  };
  row.onpointerup = (event) => {
    if (start === null) return;
    drop();
    if (!dragged && Math.abs(event.clientY - top) > 40) return; // a swipe that began here by chance
    const box = row.getBoundingClientRect();
    const item = items[between(0, Math.floor(((event.clientX - box.left) / box.width) * items.length), items.length - 1)];
    set(item.value);
    pick(item.value);
  };
  row.onpointercancel = () => {
    drop();
    row.style.removeProperty("--to");
  };
  row.onclick = (event) => {
    const button = event.target.closest("button");
    if (event.detail || !button) return; // only the keyboard: a finger is handled above
    set(button.dataset.value);
    pick(items[buttons.indexOf(button)].value);
  };
  set(value);
  return set;
}

export const BARS = 110;
const FLAT = Array(BARS).fill(0.12);
export const barsSvg = (heights) => `<svg viewBox="0 0 ${BARS * 2} 100" preserveAspectRatio="none" fill="#fff" aria-hidden="true">${(heights ?? FLAT).map((value, i) => {
  const tall = 10 + value * 90;
  return `<rect x="${i * 2 + 0.35}" y="${50 - tall / 2}" width="1.3" height="${tall}" rx=".6"/>`;
}).join("")}</svg>`;

// seek(part, "start" | "move" | "end"); part is null when the finger was lost.
// Everything that moves during playback is a transform, so the phone's graphics chip does it.
export function scrubber(place, seek) {
  place.innerHTML = '<div class="dim"></div><div class="done"><div></div></div><div class="loupe"><div class="mag"></div></div><div class="marks"></div><div class="aim" aria-hidden="true"></div><div class="tip" aria-hidden="true"></div>';
  const [dim, done, loupe] = place.children;
  const played = done.firstChild;
  const mag = loupe.firstChild;
  const tip = place.lastChild; // the time, above the finger that covers it
  let width = 0;
  let at = 0;

  const draw = (part) => {
    at = part;
    const x = part * width;
    done.style.transform = `translateX(${x - width}px)`;
    played.style.transform = `translateX(${width - x}px)`;
    // At the ends the glass stays on the bar, and its line moves inside it.
    const glass = between(20, x, Math.max(20, width - 20));
    loupe.style.translate = tip.style.translate = `${glass}px`;
    loupe.style.setProperty("--off", `${x - glass}px`);
    mag.style.transform = `translateX(${22 + x - glass - x * 1.7}px) scaleX(1.7)`;
  };
  const bars = (heights) => {
    dim.innerHTML = played.innerHTML = mag.innerHTML = barsSvg(heights);
  };
  new ResizeObserver(() => {
    width = place.clientWidth;
    place.style.setProperty("--w", `${width}px`);
    draw(at);
  }).observe(place);

  let down = false;
  const part = (event) => {
    const box = place.getBoundingClientRect();
    return between(0, (event.clientX - box.left) / box.width, 1);
  };
  place.onpointerdown = (event) => {
    if (event.button) return;
    event.preventDefault();
    if (!document.activeElement?.matches("input")) place.focus({ preventScroll: true }); // the keyboard stays up for who is writing
    down = true;
    place.setPointerCapture(event.pointerId);
    place.classList.add("grab");
    seek(part(event), "start");
  };
  place.onpointermove = (event) => down && seek(part(event), "move");
  place.onpointerup = place.onpointercancel = (event) => {
    if (!down) return;
    down = false;
    place.classList.remove("grab");
    seek(event.type === "pointerup" ? part(event) : null, "end");
  };
  bars();
  // To a place further on it glides, also when a finger comes down there.
  let landing;
  const leap = () => {
    place.classList.add("leap");
    clearTimeout(landing);
    landing = setTimeout(() => place.classList.remove("leap"), 300);
  };
  // part: where the mouse is on the bar, or null when it has gone.
  const aim = (part, text) => {
    place.classList.toggle("aims", part !== null);
    if (part === null) return;
    const line = place.querySelector(".aim");
    line.style.transform = `translateX(${part * width}px)`;
    if (line.dataset.time !== text) line.dataset.time = text;
  };
  const tell = (text) => tip.textContent !== text && (tip.textContent = text);
  return { draw, bars, leap, tell, aim };
}
