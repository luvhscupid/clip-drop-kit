// What a copy for each app has to be, worked out from what the clip is. No side effects, so the tests can check it.
// The limits are the apps' own (their pages for makers of tools, read Dec 23, 2026); the bitrates are our choice.
// Never ask an encoder for more than 65 Mbps: on an RX 6700 XT, Chrome's one counts to 65,535 kbps and starts again at 0,
// so 84 came out as 14 (measured Dec 23, 2026).
const MB = 1e6;
// What an app takes as it is, by the start of a codec's full name: 8 or 10 bit, ordinary (4:2:0) colour.
const H264 = ["avc1.64", "avc1.4d", "avc1.42", "avc3.64", "avc3.4d", "avc3.42"];
const H265 = ["hvc1.1.", "hvc1.2.", "hev1.1.", "hev1.2."];
export const APPS = {
  youtube: { name: "YouTube", mbps: 64, maxSeconds: 12 * 3600, takes: [...H264, ...H265, "av01.0", "vp09.00"], sounds: ["aac", "opus"] },
  tiktok: { name: "TikTok", tall: true, mbps: 40, maxBytes: 4000 * MB, maxSeconds: 600, takes: [...H264, ...H265], sounds: ["aac"] },
  instagram: { name: "Instagram", tall: true, mbps: 24, maxBytes: 290 * MB, minSeconds: 3, maxSeconds: 900, takes: [...H264, ...H265], sounds: ["aac"], maxWidth: 1920, maxMbps: 25 },
};

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const said = (text) => Object.assign(new Error(text), { plain: true });

// Whether a clip is wide enough that a tall screen can't show it whole.
export const tooWide = (clip) => clip.w > clip.h * (9 / 16) * 1.01;
// The part of the clip's width a crop keeps.
export const keptWidth = (clip) => Math.min(1, (clip.h * 9) / 16 / clip.w);

// clip: { w, h, fps, seconds, bytes, hdr }. how: { look: "crop" | "blur", x: 0 to 1, where the crop sits, size }.
// Gives the picture's size, the bitrate, the frame rate to hold (0: the clip's own), and where the clip goes in it.
export function plan(clip, app, { look = "crop", x = 0.5, size = 2160 } = {}) {
  const want = APPS[app];
  if (!want) throw new Error(`no app called ${app}`);
  if (clip.hdr) throw said("This clip is HDR, and its colours would come out wrong. Only normal (SDR) clips work here.");
  if (want.minSeconds && clip.seconds < want.minSeconds) throw said(`${want.name} needs at least ${want.minSeconds} seconds.`);
  if (clip.seconds > want.maxSeconds) throw said(`${want.name} takes at most ${want.maxSeconds / 60} minutes.`);

  let w, h;
  let part = [0, 0, 1, 1]; // of the clip: left, top, width, height
  let place; // in the copy, in its pixels: left, top, width, height
  let blur = false;
  if (want.tall) {
    [w, h] = [1080, 1920];
    if (tooWide(clip) && look === "crop") {
      // Whole pairs of pixels, so colours stay lined up with the picture.
      const kept = 2 * Math.floor((clip.h * 9) / 32);
      const left = 2 * Math.floor(((clip.w - kept) * Math.min(1, Math.max(0, x))) / 2);
      part = [left / clip.w, 0, kept / clip.w, 1];
      place = [0, 0, w, h];
    } else {
      const k = Math.min(w / clip.w, h / clip.h);
      const [pw, ph] = [even(clip.w * k), even(clip.h * k)];
      place = [(w - pw) / 2, (h - ph) / 2, pw, ph];
      blur = pw < w || ph < h;
    }
  } else {
    // Made larger, because YouTube gives a 4K upload more to work with than a smaller one. Encoders stop at 4096 across.
    const k = Math.min(Math.max(1, size / Math.min(clip.w, clip.h)), 3840 / Math.max(clip.w, clip.h));
    [w, h] = [even(clip.w * k), even(clip.h * k)];
    place = [0, 0, w, h];
  }

  let fps = 0;
  if (clip.fps > 60.5) fps = 60;
  else if (want.tall && clip.fps < 23) fps = 30;
  const rate = fps || clip.fps;

  // The most this app gets, less for a smaller or slower picture. A clip that was small to begin with has less to keep.
  let mbps = want.mbps * (want.tall ? 1 : (w * h) / (3840 * 2160)) * Math.max(0.6, Math.min(1, rate / 60));
  const had = (clip.bytes * 8) / clip.seconds / 1e6;
  mbps = Math.min(mbps, Math.max(want.tall ? 16 : 40, had * 3));
  if (want.maxBytes) mbps = Math.min(mbps, ((want.maxBytes * 8) / clip.seconds / 1e6) * 0.95 - 0.4);
  return { w, h, part, place, blur, fps, rate, bitrate: Math.round(mbps * 1e6), bytes: Math.round((mbps * 1e6 * clip.seconds) / 8) };
}

// Whether a clip is already what the app wants, so its picture can go over as it is: nothing decoded, nothing lost.
// For YouTube that means 4K, because a smaller clip looks better there once it is made 4K.
export function asItIs(clip, app) {
  const want = APPS[app];
  const [short, long] = [Math.min(clip.w, clip.h), Math.max(clip.w, clip.h)];
  if (clip.hdr || clip.turned || clip.early || !want.takes.some((name) => String(clip.full).toLowerCase().startsWith(name))) return false;
  if (clip.fps > 60.5 || clip.fps < 23) return false;
  if (!want.tall) return short >= 2160 && long <= 4096;
  if (Math.abs(clip.w / clip.h / (9 / 16) - 1) > 0.01 || clip.w < 1080 || clip.w > (want.maxWidth ?? Infinity) || clip.h > 4096) return false;
  return clip.bytes <= want.maxBytes && (clip.bytes * 8) / clip.seconds / 1e6 <= (want.maxMbps ?? Infinity);
}

// The moments of a steady frame rate that a frame shown from `from` to `to` covers.
export function ticks(from, to, fps) {
  const first = Math.ceil(from * fps - 1e-3) + 0; // never "-0"
  const list = [];
  for (let n = first; n < to * fps - 1e-3; n++) list.push(n / fps);
  return list;
}

// "Replay 2026-12-23 20-53-10.mp4" becomes "Replay 2026-12-23 20-53-10 TikTok.mp4".
export const copyName = (name, app) => `${String(name).replace(/\.\w{2,4}$/, "")} ${APPS[app].name}.mp4`;

// Where a clip is cut into pieces of about `long` seconds. packets: { at, key } in order of time. A cut goes to a picture
// that stands on its own where one is near, because a piece has to be read from there.
export function cutAt(packets, long) {
  const cuts = [];
  for (let i = 0; i < packets.length; ) {
    const from = packets[i].at;
    cuts.push(from);
    const near = (low, high, key) => packets.findIndex((one, n) => n > i && one.at >= from + low && one.at <= from + high && (!key || one.key));
    let next = near(long * 0.75, long * 1.5, true);
    if (next < 0) next = near(long, Infinity, false);
    // No crumbs at the end.
    if (next < 0 || packets.at(-1).at - packets[next].at < long * 0.4) break;
    i = next;
  }
  return cuts;
}
