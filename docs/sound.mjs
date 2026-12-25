// Takes the sound out of a clip: the MP4 index says where every piece of it sits. The clip itself is only read.
// OBS cuts the sound into hundreds of pieces with picture in between, so most of the clip is fetched all the same,
// a part at a time, and only the sound is kept.
const ascii = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));
const NEAR = 128 * 1024; // pieces closer than this are fetched as one
const MOST = 60; // requests for one clip: Drive is slow to start each one, so a few large ones win
const LANES = 6;

// The sound track of an MP4 index: { config, pieces: [{ at, sizes }] }, or null. Only AAC, which is what OBS writes.
export function soundTrack(index) {
  const moov = index?.bytes;
  if (!moov) return null;
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const u32 = (at) => view.getUint32(at);
  const boxes = (box) => {
    const found = [];
    for (let at = box.from; at + 8 <= box.to; ) {
      const length = u32(at);
      if (length < 8 || at + length > box.to) break;
      found.push({ type: ascii(moov, at + 4), from: at + 8, to: at + length });
      at += length;
    }
    return found;
  };
  const inside = (box, ...path) => path.reduce((found, type) => found && boxes(found).find((one) => one.type === type), box);

  for (const track of boxes({ from: 8, to: moov.length })) {
    const handler = track.type === "trak" && inside(track, "mdia", "hdlr");
    if (!handler || ascii(moov, handler.from + 8) !== "soun") continue;
    const table = inside(track, "mdia", "minf", "stbl");
    const [stsd, stsz, stsc, stco, co64] = ["stsd", "stsz", "stsc", "stco", "co64"].map((type) => table && inside(table, type));
    if (!stsd || !stsz || !stsc || !(stco || co64) || ascii(moov, stsd.from + 12) !== "mp4a") continue;
    // In the "esds" box, tag 5 holds the decoder's settings. Its length can take one to four bytes.
    let config;
    for (let at = stsd.from; at + 8 < stsd.to && !config; at++) {
      if (ascii(moov, at) !== "esds") continue;
      for (let tag = at + 8; tag + 6 < stsd.to; tag++) {
        if (moov[tag] !== 5) continue;
        let from = tag + 1;
        while (moov[from] & 0x80) from++;
        if (moov[from] >= 2 && moov[from] < 64) {
          config = moov.slice(from + 1, from + 1 + moov[from]);
          break;
        }
      }
    }
    if (!config) continue;

    const same = u32(stsz.from + 4);
    const frames = u32(stsz.from + 8);
    const places = stco ?? co64;
    const count = u32(places.from + 4);
    const runs = Array.from({ length: u32(stsc.from + 4) }, (_, i) => ({ first: u32(stsc.from + 8 + i * 12), frames: u32(stsc.from + 12 + i * 12) }));
    const pieces = [];
    let frame = 0;
    let run = 0;
    for (let i = 0; i < count && frame < frames; i++) {
      while (runs[run + 1]?.first <= i + 1) run++;
      const sizes = [];
      for (let k = 0; k < runs[run].frames && frame < frames; k++, frame++) sizes.push(same || u32(stsz.from + 12 + frame * 4));
      const at = stco ? u32(places.from + 8 + i * 4) : Number(view.getBigUint64(places.from + 8 + i * 8));
      pieces.push({ at, sizes });
    }
    return pieces.length ? { config, pieces } : null;
  }
  return null;
}

// Plain AAC with a short header (ADTS) before every frame, which browsers can decode by itself.
export async function readSound(read, track, onProgress = () => {}) {
  const [a, b] = track.config;
  const type = a >> 3;
  const rate = ((a & 7) << 1) | (b >> 7);
  const channels = (b >> 3) & 15;
  const join = (near) => {
    const groups = [];
    for (const piece of track.pieces) {
      const end = piece.at + piece.sizes.reduce((sum, size) => sum + size, 0);
      const last = groups.at(-1);
      if (last && piece.at >= last.start && piece.at - last.end < near) {
        last.end = Math.max(last.end, end);
        last.pieces.push(piece);
      } else {
        groups.push({ start: piece.at, end, pieces: [piece] });
      }
    }
    return groups;
  };
  let near = NEAR;
  let groups = join(near);
  while (groups.length > MOST && near < 64 * NEAR) groups = join((near *= 2));
  const headed = ({ start, pieces }, bytes) => pieces.flatMap(({ at, sizes }) => {
    let from = at - start;
    return sizes.flatMap((size) => {
      const whole = size + 7;
      const head = new Uint8Array([0xff, 0xf1, ((type - 1) << 6) | (rate << 2) | (channels >> 2), ((channels & 3) << 6) | (whole >> 11), (whole >> 3) & 255, ((whole & 7) << 5) | 31, 0xfc]);
      return [head, bytes.slice(from, (from += size))]; // a copy, so the picture around it can be let go
    });
  });
  const parts = new Array(groups.length);
  let next = 0;
  let done = 0;
  await Promise.all(Array.from({ length: LANES }, async () => {
    while (next < groups.length) {
      const i = next++;
      parts[i] = headed(groups[i], await read(groups[i].start, groups[i].end));
      onProgress(++done / groups.length);
    }
  }));
  return new Blob(parts.flat(), { type: "audio/aac" });
}

// 16,000 numbers a second in one channel, which is what the speech model listens to.
export async function samples(sound) {
  const heard = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await sound.arrayBuffer());
  const mixed = new Float32Array(heard.length);
  for (let c = 0; c < heard.numberOfChannels; c++) {
    const channel = heard.getChannelData(c);
    for (let i = 0; i < mixed.length; i++) mixed[i] += channel[i] / heard.numberOfChannels;
  }
  return mixed;
}
