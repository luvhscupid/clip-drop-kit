// Subtitles are a WebVTT text file beside the clip in Drive, named after the clip's id, so renaming a clip keeps them.
const NAME = /^([\w-]+)\.subtitles\.vtt$/;
export const subtitlesName = (id) => `${id}.subtitles.vtt`;
export const isSubtitles = (file) => NAME.test(file.name);
export const subtitlesOf = (files, id) => files.find((file) => file.name === subtitlesName(id));

const seconds = (text) => text.split(":").reduce((sum, part) => sum * 60 + Number(part.replace(",", ".")), 0);
const stamp = (at) => {
  const ms = Math.round(at * 1000);
  const two = (value) => String(value).padStart(2, "0");
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, "0")}`;
};
const ESCAPE = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

export const toVtt = (lines) => `WEBVTT\n\n${lines.map(({ from, to, text }) => `${stamp(from)} --> ${stamp(to)}\n${text.replace(/[&<>]/g, (char) => ESCAPE[char])}\n`).join("\n")}`;
export function fromVtt(text) {
  return text.replace(/\r/g, "").split(/\n{2,}/).flatMap((block) => {
    const rows = block.split("\n");
    const at = rows.findIndex((row) => row.includes("-->"));
    const [, from, to] = /([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(rows[at] ?? "") ?? [];
    const words = rows.slice(at + 1).join("\n").replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
    return from && words ? [{ from: seconds(from), to: seconds(to), text: words }] : [];
  });
}

// For correcting by hand: one line of text for each, as in "0:03.2 behind you". The end follows by itself.
const short = (at) => `${Math.floor(at / 60)}:${(at % 60).toFixed(1).padStart(4, "0")}`;
export const toDraft = (lines) => lines.map(({ from, text }) => `${short(from)} ${text.replace(/\s+/g, " ")}`).join("\n");
export function fromDraft(draft, before = []) {
  const lines = draft.split("\n").flatMap((row) => {
    const [, at, text] = /^\s*(\d+:\d\d(?:[.,]\d+)?)\s+(\S.*)$/.exec(row) ?? [];
    return at ? [{ from: seconds(at), text: text.trim() }] : [];
  }).sort((a, b) => a.from - b.from);
  return lines.map((line, i) => {
    const kept = before.find((one) => short(one.from) === short(line.from) && one.text.replace(/\s+/g, " ") === line.text);
    const to = kept?.to ?? line.from + Math.min(6, Math.max(1.4, line.text.length / 13));
    return { ...line, to: Math.max(line.from + 0.2, Math.min(to, lines[i + 1]?.from ?? Infinity)) };
  });
}
// Rows that aren't "time text", to point at instead of dropping them silently.
export const badRows = (draft) => draft.split("\n").filter((row) => row.trim() && !/^\s*\d+:\d\d(?:[.,]\d+)?\s+\S/.test(row));

// Words with their times, joined into what was said in one go: a pause or the end of a sentence starts a new line.
export function phrases(words) {
  const said = [];
  for (const { from, to = from + 0.4, text } of words) {
    const last = said.at(-1);
    if (last && from - last.to < 0.8 && !(/[.!?]$/.test(last.text) && last.text.length > 12)) {
      last.text += text;
      last.to = Math.max(last.to, to);
    } else {
      said.push({ from, to, text });
    }
  }
  return said.map(({ from, to, text }) => ({ from, to: to + 0.4, text }));
}

// What the speech model wrote, made fit to read: noise tags, sentences it repeats and stock phrases it makes up in noise go,
// long sentences are cut to two short rows, and no line stays up long after it was said.
const MADE_UP = /^(thanks? (you )?for watching.*|thank you\.?|please subscribe.*|terima kasih( telah menonton| sudah menonton)?.*|sampai jumpa.*|subtitles? by.*|you|bye\.?|\.+)$/i;
const JUNK = /\uFFFD|[\u0250-\u02FF]{3}/; // sound-writing signs it falls into when there is nothing to hear
const LONGEST = 62;
export function tidy(chunks, length = Infinity) {
  const lines = [];
  for (const { from, to: end, text } of chunks) {
    const words = text.replace(/[[(*♪][^\])*♪]*[\])*♪]/g, " ").replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(words) || MADE_UP.test(words) || JUNK.test(words) || from >= length) continue;
    if (lines.at(-1)?.said === words.toLowerCase()) continue;
    const to = Math.min(length, Math.max(from + 0.8, Math.min(end ?? from + 4, from + Math.max(2, words.length / 8))));
    const parts = [""];
    for (const word of words.split(" ")) {
      if (parts.at(-1) && parts.at(-1).length + word.length + 1 > LONGEST) parts.push("");
      parts[parts.length - 1] += (parts.at(-1) && " ") + word;
    }
    let at = from;
    for (const part of parts) {
      const until = at + ((to - from) * part.length) / words.length;
      lines.push({ from: at, to: until, text: part, said: words.toLowerCase() });
      at = until;
    }
  }
  return lines.map(({ from, to, text }, i) => ({ from, to: lines[i + 1]?.from > from ? Math.min(to, lines[i + 1].from) : to, text }));
}

// Shows them on a video. The browser says when a line starts or ends, so nothing runs in between.
// The page draws them itself; an iPhone's own full screen draws them from the same track.
export function captions(videos, now, host) {
  const tracks = new Map(videos.filter((one) => one.addTextTrack).map((one) => [one, one.addTextTrack("captions", "Subtitles")]));
  const place = host.appendChild(document.createElement("span"));
  let on = false;
  let native = false;
  let all = []; // for YouTube's player, which has no tracks
  const due = () => {
    const track = tracks.get(now());
    if (track) return [...(track.activeCues ?? [])];
    const at = now().currentTime;
    return all.filter(({ from, to }) => from <= at && at < to);
  };
  const draw = () => {
    const text = on && !native ? due().map((cue) => cue.text).join("\n") : "";
    if (place.textContent !== text) place.textContent = text;
    host.hidden = !text;
  };
  const mode = () => {
    for (const track of tracks.values()) track.mode = !on ? "disabled" : native ? "showing" : "hidden";
    draw();
  };
  for (const [one, track] of tracks) {
    track.addEventListener("cuechange", draw);
    one.addEventListener("webkitbeginfullscreen", () => { native = true; mode(); });
    one.addEventListener("webkitendfullscreen", () => { native = false; mode(); });
  }
  return {
    draw,
    set(lines) {
      all = lines;
      for (const track of tracks.values()) {
        track.mode = "hidden"; // a disabled track has no list of cues
        for (const cue of [...track.cues]) track.removeCue(cue);
        for (const { from, to, text } of lines) track.addCue(new VTTCue(from, to, text));
      }
      mode();
    },
    show(wanted) {
      on = wanted;
      mode();
    },
  };
}
