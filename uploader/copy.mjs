// Makes the YouTube copy of a clip on this PC, the same one the page makes: 4K, the clip's own frame rate, its own sound.
// The clip itself is only read. The graphics card does the work where it can, and everything here gives way to the game.
import child_process from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asItIs, plan } from "../docs/fitplan.mjs";

const MOST = 65; // Mbps: see fitplan.mjs

// How each encoder is asked for a bitrate. The first that works on this PC is used; x264 on the processor is the last resort.
export const ENCODERS = {
  h264_amf: (b, m) => ["-usage", "transcoding", "-quality", "balanced", "-rc", "vbr_peak", "-b:v", b, "-maxrate", m, "-bufsize", m],
  h264_nvenc: (b, m) => ["-preset", "p4", "-rc", "vbr", "-b:v", b, "-maxrate", m, "-bufsize", m],
  h264_qsv: (b, m) => ["-preset", "medium", "-b:v", b, "-maxrate", m, "-bufsize", m],
  libx264: (b, m) => ["-preset", "veryfast", "-crf", "18", "-maxrate", m, "-bufsize", m, "-threads", String(Math.max(1, Math.floor(os.cpus().length / 2)))],
};

// Winget puts its programs in a folder that a program started earlier may not know of yet.
function places(name) {
  const links = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", `${name}.exe`);
  return [name, ...(links && fs.existsSync(links) ? [links] : [])];
}

// Runs ffmpeg or ffprobe without a window, at the lowest priority. Gives what it wrote.
async function tool(name, args, seconds = 60) {
  for (const place of places(name)) {
    const answer = await new Promise((resolve, reject) => {
      const child = child_process.spawn(place, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
      } catch { /* it has ended already, or this system says no */ }
      let out = "";
      let err = "";
      const late = setTimeout(() => child.kill(), seconds * 1000);
      child.stdout.on("data", (part) => (out += part));
      child.stderr.on("data", (part) => (err = (err + part).slice(-1500)));
      child.on("error", (error) => {
        clearTimeout(late);
        if (error.code === "ENOENT") resolve(null);
        else reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(late);
        if (code === 0) resolve(out);
        else reject(new Error(`${name} ended with ${code ?? "a stop, it took too long"}: ${err.trim().split("\n").at(-1)}`));
      });
    });
    if (answer !== null) return answer;
  }
  throw Object.assign(new Error(`${name} is not installed`), { missing: true });
}

const ratio = (text) => {
  const [a, b] = String(text ?? "0/1").split("/").map(Number);
  return b ? a / b : 0;
};
// The start of a codec's full name, as fitplan.mjs wants it.
const FULL = { "h264 High": "avc1.64", "h264 Main": "avc1.4d", "h264 Constrained Baseline": "avc1.42", "hevc Main": "hvc1.1.", "hevc Main 10": "hvc1.2.", "av1 Main": "av01.0" };

export async function look(file) {
  const { streams, format } = JSON.parse(await tool("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]));
  const film = streams.find((one) => one.codec_type === "video" && !one.disposition?.attached_pic);
  const seconds = Number(format.duration);
  if (!film || !(seconds > 0)) throw new Error("the clip can't be read as a video");
  const turned = Math.abs(Number(film.side_data_list?.find((one) => one.rotation !== undefined)?.rotation ?? 0)) % 360;
  const [w, h] = turned % 180 === 90 ? [film.height, film.width] : [film.width, film.height];
  return {
    w, h, seconds, turned, fps: ratio(film.avg_frame_rate) || ratio(film.r_frame_rate), bytes: Number(format.size),
    hdr: ["smpte2084", "arib-std-b67"].includes(film.color_transfer), full: FULL[`${film.codec_name} ${film.profile}`] ?? "",
    sound: streams.find((one) => one.codec_type === "audio")?.codec_name,
  };
}

export function settings(clip, encoder) {
  const { w, h, fps, rate, bitrate } = plan(clip, "youtube");
  const kilo = (mbps) => `${Math.round(mbps * 1000)}k`;
  const steady = fps || (Math.abs(rate - Math.round(rate)) < 0.005 ? Math.round(rate) : rate.toFixed(3));
  return [
    "-map", "0:v:0", "-map", "0:a:0?", "-vf", `scale=${w}:${h}:flags=lanczos+accurate_rnd+full_chroma_int:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1`,
    "-c:v", encoder, ...ENCODERS[encoder](kilo(bitrate / 1e6), kilo(Math.min(MOST, (bitrate / 1e6) * 1.25))),
    "-profile:v", "high", "-g", String(Math.max(1, Math.round(rate / 2))), "-fps_mode", "cfr", "-r", String(steady),
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv",
    ...(["aac", "opus"].includes(clip.sound) ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "320k"]), "-map_metadata", "-1", "-movflags", "+faststart",
  ];
}

export async function works(encoder) {
  try {
    await tool("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=3840x2160:r=60:d=0.1", "-pix_fmt", "yuv420p", "-c:v", encoder, ...ENCODERS[encoder]("40000k", "50000k"), "-f", "null", "-"], 30);
    return true;
  } catch (error) {
    if (error.missing) throw error;
    return false;
  }
}

// Gives { file, how }: the file to post, which is the clip itself where a copy would add nothing or can't be made.
export async function makeCopy(clip, folder, name) {
  let facts;
  try {
    facts = await look(clip);
  } catch (error) {
    return { file: clip, how: `posted as it is, because ${error.message}` };
  }
  if (facts.hdr) return { file: clip, how: "posted as it is, because it is HDR" };
  if (asItIs(facts, "youtube")) return { file: clip, how: "posted as it is, because it is 4K already" };
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${name}.mp4`);
  let why = "no encoder works here";
  for (const encoder of Object.keys(ENCODERS)) {
    try {
      if (encoder !== "libx264" && !(await works(encoder))) continue;
      const began = Date.now();
      await tool("ffmpeg", ["-hide_banner", "-nostdin", "-y", "-v", "error", "-hwaccel", "auto", "-i", clip, ...settings(facts, encoder), file], Math.max(300, facts.seconds * 30));
      const made = await look(file);
      const want = plan(facts, "youtube");
      if (made.w !== want.w || made.h !== want.h || Math.abs(made.seconds - facts.seconds) > 0.5) throw new Error("the copy came out with the wrong size or length");
      const took = (Date.now() - began) / 1000;
      return { file, how: `${made.w}x${made.h}, ${Math.round(made.bytes / 1e6)} MB, ${encoder}, ${took.toFixed(1)} s for a clip of ${facts.seconds.toFixed(1)} s`, encoder, took, facts, made };
    } catch (error) {
      why = error.message;
      fs.rmSync(file, { force: true }); // the half copy, never the clip
      if (error.missing) break;
    }
  }
  return { file: clip, how: `posted as it is, because no copy could be made: ${why}` };
}
