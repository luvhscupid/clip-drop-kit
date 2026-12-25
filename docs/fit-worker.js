// Makes the copy, away from the page so the page stays smooth. The clip is read piece by piece and never written to.
// Decoding and encoding are the browser's own, on the graphics card where it can.
// Raise the numbers after the names here and in fitter.mjs with every change to these files.
import { ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, StreamTarget, VideoSample, VideoSampleSink, VideoSampleSource, canEncodeAudio } from "./vendor/mediabunny-1.66.8.min.mjs";
import { APPS, asItIs, cutAt, plan, ticks } from "./fitplan.mjs?4";

const said = (text) => Object.assign(new Error(text), { plain: true });
const FIREFOX = navigator.userAgent.includes("Firefox");
const SHELF = "clip-drop-copies"; // a folder only this page can see, in the browser's own storage

/* ---- the picture ---- */
const VERTEX = `#version 300 es
out vec2 at;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); at = p; gl_Position = vec4(p * 2. - 1., 0, 1); }`;
// Lanczos in one direction. When it makes a picture smaller, it reads as many more pixels.
const RESIZE = `#version 300 es
precision highp float;
uniform sampler2D from; uniform vec4 part; uniform vec2 way; uniform float goal; uniform float flip;
in vec2 at; out vec4 colour;
float weigh(float x) { x = abs(x); if (x < 1e-4) return 1.; if (x >= 3.) return 0.; x *= 3.14159265; return 3. * sin(x) * sin(x / 3.) / (x * x); }
void main() {
  vec2 q = part.xy + vec2(at.x, mix(at.y, 1. - at.y, flip)) * part.zw;
  ivec2 size = textureSize(from, 0);
  float along = dot(vec2(size), way), across = dot(q, way) * along - .5;
  float wide = max(1., dot(part.zw, way) * along / goal), reach = 3. * wide;
  float low = dot(part.xy, way) * along, high = low + dot(part.zw, way) * along - 1.;
  int still = int(dot(q, 1. - way) * dot(vec2(size), 1. - way));
  vec3 sum = vec3(0); float all = 0.;
  for (float i = ceil(across - reach); i <= across + reach; i++) {
    float w = weigh((i - across) / wide);
    int n = int(clamp(i, ceil(low - .01), floor(high + .01)));
    sum += w * texelFetch(from, way.x > .5 ? ivec2(n, still) : ivec2(still, n), 0).rgb; all += w;
  }
  colour = vec4(sum / all, 1);
}`;
const SOFTEN = `#version 300 es
precision highp float;
uniform sampler2D from; uniform vec2 way; in vec2 at; out vec4 colour;
void main() {
  vec3 sum = vec3(0); float all = 0.; vec2 one = way / vec2(textureSize(from, 0));
  for (float i = -32.; i <= 32.; i++) { float w = exp(-i * i / 288.); sum += w * texture(from, at + i * one).rgb; all += w; }
  colour = vec4(sum / all, 1);
}`;
const SHOW = `#version 300 es
precision highp float;
uniform sampler2D from; uniform float darker; in vec2 at; out vec4 colour;
void main() { colour = vec4(texture(from, vec2(at.x, 1. - at.y)).rgb - darker, 1); }`;

function painter(clip, { w, h, part, place, blur }) {
  const canvas = new OffscreenCanvas(w, h);
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, desynchronized: false, powerPreference: "high-performance" });
  if (!gl) throw said("This browser can't use the graphics card here. Try Chrome or Edge on a computer.");
  // Finer steps in between keep edges and dark gradients clean.
  const fine = gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float");
  const program = (fragment) => {
    const made = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(made, shader);
    }
    gl.linkProgram(made);
    const places = {};
    return { use: () => gl.useProgram(made), at: (name) => (places[name] ??= gl.getUniformLocation(made, name)) };
  };
  const texture = (tw, th) => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    if (tw) gl.texStorage2D(gl.TEXTURE_2D, 1, fine ? gl.RGBA16F : gl.RGBA8, tw, th);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return made;
  };
  const board = (tw, th) => {
    const made = { texture: texture(tw, th), frame: gl.createFramebuffer(), w: tw, h: th };
    gl.bindFramebuffer(gl.FRAMEBUFFER, made.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.texture, 0);
    return made;
  };
  const resize = program(RESIZE);
  const source = texture();
  const [left, top, pw, ph] = place;
  const narrow = board(pw, clip.h);
  const back = blur && { soften: program(SOFTEN), show: program(SHOW), thin: board(270, clip.h), small: board(270, 480), other: board(270, 480) };

  const draw = (to, x, y, dw, dh) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.frame ?? null);
    gl.viewport(x, y, dw, dh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  // Across first, then down.
  const scale = (area, between, to, x, y, dw, dh, flip) => {
    resize.use();
    gl.bindTexture(gl.TEXTURE_2D, source);
    gl.uniform4f(resize.at("part"), area[0], 0, area[2], 1);
    gl.uniform2f(resize.at("way"), 1, 0);
    gl.uniform1f(resize.at("goal"), dw);
    gl.uniform1f(resize.at("flip"), 0);
    draw(between, 0, 0, dw, between.h);
    gl.bindTexture(gl.TEXTURE_2D, between.texture);
    gl.uniform4f(resize.at("part"), 0, area[1], 1, area[3]);
    gl.uniform2f(resize.at("way"), 0, 1);
    gl.uniform1f(resize.at("goal"), dh);
    gl.uniform1f(resize.at("flip"), flip ? 1 : 0);
    draw(to, x, y, dw, dh);
  };
  // The part of the clip that fills the whole tall picture, for the background.
  const k = Math.max(w / clip.w, h / clip.h);
  const cover = [(1 - w / k / clip.w) / 2, (1 - h / k / clip.h) / 2, w / k / clip.w, h / k / clip.h];

  const load = (image) => {
    gl.bindTexture(gl.TEXTURE_2D, source);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  };
  const paint = (image, time, duration) => {
    load(image);
    if (back) {
      back.show.use();
      gl.uniform1f(back.show.at("darker"), 0.08);
      // The first row of the small picture is its top, and the screen counts from the bottom.
      gl.bindTexture(gl.TEXTURE_2D, back.small.texture);
      draw(null, 0, 0, w, h);
    }
    scale(part, narrow, null, left, h - top - ph, pw, ph, true);
    if (gl.isContextLost()) throw said("The graphics card stopped answering. Close the game or other heavy programs, then try again.");
    return new VideoFrame(canvas, { timestamp: Math.round(time * 1e6), duration: Math.round(duration * 1e6), alpha: "discard" });
  };
  // The blurred background is one still picture. A moving one takes so much of what an app gives a clip that the game
  // itself came out worse: 51 against 62 of 100 (VMAF, fast made-up game, H.265 at 1.5 Mbps, Dec 24, 2026).
  paint.behind = (image) => {
    load(image);
    scale(cover, back.thin, back.small, 0, 0, 270, 480, false);
    back.soften.use();
    for (const [from, to, x, y] of [[back.small, back.other, 1, 0], [back.other, back.small, 0, 1]]) {
      gl.bindTexture(gl.TEXTURE_2D, from.texture);
      gl.uniform2f(back.soften.at("way"), x, y);
      draw(to, 0, 0, 270, 480);
    }
  };
  return paint;
}
// The painter, with its background ready: from a picture near the middle that stands on its own, so it is the same one
// for every piece and quick to get.
async function painterFor(video, clip, goal, turned) {
  const paint = painter(clip, goal);
  if (!goal.blur) return paint;
  const middle = (await video.getFirstTimestamp()) + clip.seconds / 2;
  const key = (await new EncodedPacketSink(video).getKeyPacket(middle)) ?? { timestamp: middle };
  const sample = await new VideoSampleSink(video).getSample(key.timestamp + NEAR);
  if (!sample) throw new Error("no picture for the background");
  if (turned) sample.draw(turned, 0, 0, clip.w, clip.h);
  const image = turned ? null : sample.toVideoFrame();
  paint.behind(image ?? turned.canvas);
  image?.close();
  sample.close();
  return paint;
}

/* ---- the clip ---- */
async function read(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const unread = () => said(`"${file.name}" can't be read as a video.`);
  const video = await input.getPrimaryVideoTrack().catch(() => { throw unread(); });
  if (!video) throw unread();
  const audio = await input.getPrimaryAudioTrack();
  const [w, h, seconds, stats, hdr, can, codec] = await Promise.all([
    video.getDisplayWidth(), video.getDisplayHeight(), video.computeDuration(), video.computePacketStats(240), video.hasHighDynamicRange(), video.canDecode(), video.getCodec(),
  ]);
  const [full, rotation, flip, first] = await Promise.all([video.getCodecParameterString(), video.getRotation(), video.getFlip(), video.getFirstTimestamp()]);
  const names = { avc: "H.264", hevc: "H.265", av1: "AV1", vp9: "VP9", vp8: "VP8" };
  if (!can && FIREFOX) throw said(`Firefox can't open ${names[codec] ?? "this kind of"} video for a copy. Open this page in Chrome for that.`);
  if (!can) throw said(`This browser can't open ${names[codec] ?? "this kind of"} video. Chrome or Edge on a computer with a graphics card usually can. Recording in H.264 works everywhere.`);
  return { input, video, audio, clip: { w, h, seconds, fps: stats.averagePacketRate, hdr, bytes: file.size, codec: names[codec] ?? codec, sound: Boolean(audio), full, turned: rotation !== 0 || Boolean(flip), early: first < 0 } };
}

/* ---- where the copy goes ---- */
async function shelf() {
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(SHELF, { create: true });
    const handle = await folder.getFileHandle(`${crypto.randomUUID()}.mp4`, { create: true });
    const drop = () => folder.removeEntry(handle.name).catch(() => {});
    return { handle, writable: handle.createWritable ? await handle.createWritable() : await straight(handle), drop };
  } catch {
    return null; // a private window or an older browser: the copy stays in memory
  }
}
// Safari before 26 can only write to such a file this way. Without it a whole copy would sit in memory.
async function straight(handle) {
  const file = await handle.createSyncAccessHandle();
  return new WritableStream({
    write: ({ data, position }) => void file.write(data, { at: position }),
    close: () => (file.flush(), file.close()),
    abort: () => file.close(),
  });
}

// Firefox can say yes to a setting and then fail, or mix up the colours, so there it has to show it first: one green
// picture, made and opened again. Gives "ok", "no", or "colours" when green has the wrong brightness (BT.601 instead of BT.709).
async function tryOut(config) {
  const board = new OffscreenCanvas(config.width, config.height);
  const pen = board.getContext("2d", { alpha: false });
  pen.fillStyle = "#0f0";
  pen.fillRect(0, 0, board.width, board.height);
  let encoder;
  let decoder;
  const work = (async () => {
    const chunks = [];
    let about;
    await new Promise((resolve, reject) => {
      encoder = new VideoEncoder({ output: (chunk, meta) => { chunks.push(chunk); about ??= meta?.decoderConfig; }, error: reject });
      encoder.configure(config);
      for (const n of [0, 1]) {
        const frame = new VideoFrame(board, { timestamp: n * 16667, duration: 16667, alpha: "discard" });
        encoder.encode(frame, { keyFrame: n === 0 });
        frame.close();
      }
      encoder.flush().then(resolve, reject);
    });
    if (chunks.length !== 2 || !about) return "no";
    // Only raw brightness settles it. Where the browser gives none, the copy goes ahead.
    const light = await new Promise((resolve) => {
      decoder = new VideoDecoder({
        output: async (frame) => {
          const raw = ["I420", "NV12"].includes(frame.format) && new Uint8Array(frame.allocationSize());
          const [plane] = raw ? await frame.copyTo(raw) : [];
          frame.close();
          resolve(plane && raw[plane.offset + plane.stride * 40 + 40]);
        },
        error: () => resolve(),
      });
      decoder.configure(about);
      decoder.decode(chunks[0]);
      decoder.flush().then(() => setTimeout(resolve, 500), () => resolve());
    });
    return light && Math.abs(light - 173) > 8 ? "colours" : "ok"; // 173 in BT.709, 145 in BT.601
  })().catch(() => "no");
  const answer = await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 10000, "no"))]);
  for (const one of [encoder, decoder]) if (one && one.state !== "closed") one.close();
  return answer;
}

let going; // the output being made, to stop it
// The picture this app gets, and an encoder here that can make it.
async function choose(clip, app, how) {
  // A clip that already is what the app wants goes over as it is.
  if (asItIs(clip, app)) return { goal: { ...plan(clip, app, how), w: clip.w, h: clip.h, fps: 0, rate: clip.fps, same: true } };
  const sizes = app === "youtube" ? [2160, 1440, 0] : [0];
  let encoding;
  let goal;
  let mixed = false;
  for (const size of sizes) {
    goal = plan(clip, app, { ...how, size });
    for (const hardwareAcceleration of ["prefer-hardware", "no-preference"]) {
      const config = { codec: level(goal), width: goal.w, height: goal.h, bitrate: goal.bitrate, framerate: goal.rate, hardwareAcceleration, latencyMode: "quality", bitrateMode: "variable" };
      if (!(await VideoEncoder.isConfigSupported(config).catch(() => ({}))).supported) continue;
      const shown = FIREFOX ? await tryOut(config) : "ok";
      if (shown === "colours") mixed = true;
      if (shown !== "ok") continue;
      encoding = { codec: "avc", fullCodecString: config.codec, bitrate: goal.bitrate, bitrateMode: "variable", latencyMode: "quality", hardwareAcceleration, keyFrameInterval: 1 };
      break;
    }
    if (encoding) break;
  }
  if (!encoding && FIREFOX) throw said(mixed ? "Firefox would change the colours of your clip here. Open this page in Chrome to make the copy." : "Firefox can't make this video on your PC. Open this page in Chrome for that.");
  if (!encoding) throw said("This browser can't make H.264 video. Try Chrome or Edge on a computer.");
  return { goal, encoding };
}
const picturesFor = ({ goal, encoding }, onPacket = () => {}) => new VideoSampleSource({
  ...encoding,
  onEncoderConfig: (config) => (config.framerate = goal.rate), // taken for 30 otherwise, and the copy comes out twice as big
  onEncodedPacket: (packet, meta) => {
    if (meta?.decoderConfig) nameColours(meta.decoderConfig);
    onPacket(packet, meta?.decoderConfig);
  },
});
// Everything starts together at 0, however the clip counts its time.
const zeroOf = async (video, audio) => Math.max(0, Math.min(await video.getFirstTimestamp(), audio ? await audio.getFirstTimestamp() : Infinity));

// Draws the clip's pictures from one time to another and gives them to the encoder. Gives how many it made, and from how many.
async function draw({ video, clip, goal, zero, picture, from = -Infinity, to = Infinity, onTime }) {
  const turned = clip.turned ? new OffscreenCanvas(clip.w, clip.h).getContext("2d", { alpha: false }) : null;
  const paint = await painterFor(video, clip, goal, turned);
  let frames = 0;
  let shown = 0;
  const add = async (image, time, duration) => {
    const sample = new VideoSample(paint(image, time, duration));
    try {
      await picture.add(sample);
    } finally {
      sample.close();
    }
    frames++;
    onTime(time);
  };
  for await (const sample of new VideoSampleSink(video).samples(from)) {
    let image;
    try {
      if (sample.timestamp < from - NEAR) continue;
      if (sample.timestamp >= to - NEAR) break;
      shown++;
      const at = sample.timestamp - zero;
      const times = goal.fps ? ticks(Math.max(0, at), at + sample.duration, goal.fps) : at < 0 ? [] : [at];
      if (!times.length) continue;
      if (turned) sample.draw(turned, 0, 0, clip.w, clip.h);
      else image = sample.toVideoFrame();
      for (const time of times) await add(image ?? turned.canvas, time, goal.fps ? 1 / goal.fps : sample.duration);
    } finally {
      image?.close();
      sample.close();
    }
  }
  return { frames, shown };
}
const NEAR = 1e-4; // two times closer than this are the same

// The best AAC this browser can make. Chrome on Windows stops at 192 kbps, others go higher.
async function bestSound() {
  for (const bitrate of [320000, 256000, 192000]) if (await canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: 48000, bitrate })) return bitrate;
}

// Where the copy is put together. Sound the app takes goes over untouched, so it loses nothing and stays exactly in time.
// Anything else is made into AAC.
async function start({ clip, app, goal, audio, picture, zero }) {
  const place = await shelf();
  const target = place ? new StreamTarget(place.writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "reserve" }), target });
  going = { output, place };
  output.addVideoTrack(picture, { maximumPacketCount: Math.ceil(clip.seconds * Math.max(goal.rate, 60) * 1.33) + 100 });

  let sound;
  if (audio) {
    const codec = await audio.getCodec();
    const copy = APPS[app].sounds.includes(codec);
    const bitrate = !copy && (await audio.canDecode()) && (await bestSound());
    if (!copy && !bitrate) throw said("This browser can't make the sound for this clip. Try Chrome or Edge on Windows, or record with AAC sound.");
    sound = copy ? new EncodedAudioPacketSource(codec) : new AudioSampleSource({ codec: "aac", bitrate, transform: { numberOfChannels: 2, sampleRate: 48000 } });
    sound.copy = copy;
    output.addAudioTrack(sound, { maximumPacketCount: Math.ceil(clip.seconds * 100 * 1.33) + 100 });
  }
  await output.start();

  const sounds = async () => {
    if (!sound) return;
    if (sound.copy) {
      const meta = { decoderConfig: await audio.getDecoderConfig() };
      for await (const packet of new EncodedPacketSink(audio).packets()) if (packet.timestamp >= zero) await sound.add(packet.clone({ timestamp: packet.timestamp - zero }), meta);
    } else {
      for await (const sample of new AudioSampleSink(audio).samples()) {
        sample.setTimestamp(Math.max(0, sample.timestamp - zero));
        await sound.add(sample);
        sample.close();
      }
    }
    sound.close();
  };
  // pictures: what fills the picture. Gives how many there are.
  return async (pictures) => {
    try {
      const [frames] = await Promise.all([pictures().then((made) => (picture.close(), made)), sounds()]);
      await output.finalize();
      return { frames, copy: place ? await place.handle.getFile() : new Blob([target.buffer], { type: "video/mp4" }), drop: async () => place?.drop() };
    } catch (error) {
      await output.cancel().catch(() => {});
      await place?.drop();
      throw error;
    }
  };
}
// Read back before anyone is told it is ready.
async function checked({ copy, frames, drop, clip, goal, video, zero }) {
  const check = new Input({ source: new BlobSource(copy), formats: ALL_FORMATS });
  const made = await check.getPrimaryVideoTrack();
  const { packetCount } = await made.computePacketStats();
  const seconds = await made.computeDuration();
  // A decoder can also skip the opening of a clip without a word. Then the copy would start with nothing to see.
  const [first, inClip] = [await made.getFirstTimestamp(), goal.fps ? 0 : (await video.computePacketStats()).packetCount];
  if (first > Math.max(0, (await video.getFirstTimestamp()) - zero) + 0.3 || frames < inClip * 0.85) {
    await drop();
    throw said("This browser couldn't read all of the clip, so the copy was thrown away. Try Chrome on your PC.");
  }
  if (packetCount !== frames || Math.abs(seconds - (clip.seconds - zero)) > 0.5) {
    await drop();
    throw said("The copy came out with frames missing, so it was thrown away. Try again.");
  }
  return { copy, w: goal.w, h: goal.h, frames, seconds };
}
const teller = (seconds) => {
  const began = performance.now();
  let told = 0;
  return (time) => {
    if (performance.now() - told < 150) return;
    told = performance.now();
    postMessage({ part: Math.max(0, Math.min(1, time / seconds)), took: told - began });
  };
};
const onCard = ({ encoding }) => encoding?.hardwareAcceleration === "prefer-hardware";

// All of it in one go: the way on a computer.
async function fit(file, app, how) {
  const { input, video, audio, clip } = await read(file);
  const chosen = await choose(clip, app, how);
  const { goal } = chosen;
  const zero = await zeroOf(video, audio);
  const picture = goal.same ? new EncodedVideoPacketSource(await video.getCodec()) : picturesFor(chosen);
  const began = performance.now();
  const onTime = teller(clip.seconds);
  const pictures = goal.same ? () => handOver({ video, zero, picture, onTime }) : async () => (await draw({ video, clip, goal, zero, picture, onTime })).frames;
  const whole = await (await start({ clip, app, goal, audio, picture, zero }))(pictures);
  const done = await checked({ ...whole, clip, goal, video, zero });
  const took = performance.now() - began;
  const close = goal.same || !how?.compare ? null : await compare({ video, clip, goal, zero, copy: done.copy }).catch((error) => (console.error(error), null));
  input.dispose?.();
  return { ...done, took, card: onCard(chosen), same: Boolean(goal.same), close };
}
// The clip's own packets, one after the other, without opening them.
async function handOver({ video, zero, picture, onTime }) {
  const meta = { decoderConfig: await video.getDecoderConfig() };
  let frames = 0;
  for await (const packet of new EncodedPacketSink(video).packets()) {
    await picture.add(packet.clone({ timestamp: packet.timestamp - zero }), meta);
    frames++;
    onTime(packet.timestamp - zero);
  }
  return frames;
}
// How close the copy's pictures are to the clip's own, scaled the same way but never compressed: a few moments, the middle
// of the picture, pixel by pixel. Gives decibels (PSNR), of the worst moment. From about 40 a difference is very hard to see.
async function compare({ video, clip, goal, zero, copy }) {
  const input = new Input({ source: new BlobSource(copy), formats: ALL_FORMATS });
  const mine = new VideoSampleSink(await input.getPrimaryVideoTrack());
  const theirs = new VideoSampleSink(video);
  const [w, h] = [Math.min(goal.w, 960), Math.min(goal.h, 960)];
  const pen = new OffscreenCanvas(w, h).getContext("2d", { alpha: false, willReadFrequently: true });
  const turned = clip.turned ? new OffscreenCanvas(clip.w, clip.h).getContext("2d", { alpha: false }) : null;
  const paint = await painterFor(video, clip, goal, turned);
  const look = (frame) => {
    pen.drawImage(frame, Math.round((w - goal.w) / 2), Math.round((h - goal.h) / 2), goal.w, goal.h);
    frame.close();
    return pen.getImageData(0, 0, w, h).data;
  };
  let worst = Infinity;
  for (const part of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const made = await mine.getSample(part * clip.seconds);
    if (!made) continue;
    const real = await theirs.getSample(made.timestamp + zero + NEAR);
    if (real && turned) real.draw(turned, 0, 0, clip.w, clip.h);
    const image = real && !turned ? real.toVideoFrame() : null;
    const a = real && look(paint(image ?? turned.canvas, 0, 0.01));
    const b = look(made.toVideoFrame());
    for (const one of [image, real, made]) one?.close();
    if (!a) continue;
    let off = 0;
    for (let i = 0; i < a.length; i += 4) off += (0.2126 * (a[i] - b[i]) + 0.7152 * (a[i + 1] - b[i + 1]) + 0.0722 * (a[i + 2] - b[i + 2])) ** 2;
    worst = Math.min(worst, 10 * Math.log10(65025 / Math.max(off / (a.length / 4), 1e-3)));
  }
  input.dispose?.();
  return Number.isFinite(worst) ? Math.round(worst * 10) / 10 : null;
}

/* ---- the way on a phone: in short pieces, each in a worker of its own ----
   Whatever a browser holds on to while it works is given back when that worker ends, so it can't pile up over a clip.
   Every piece is put away at once, so a page that gets closed halfway goes on from the last one. */
const LONG = 2; // seconds
const pieceName = (key, n) => `piece ${key} ${n}`;
const folderOf = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(SHELF, { create: true });
async function putAway(folder, name, fill) {
  const file = await (await folder.getFileHandle(name, { create: true })).createSyncAccessHandle();
  try {
    file.truncate(0);
    await fill(file);
    file.flush();
  } finally {
    file.close();
  }
}
async function piece(folder, key, n) {
  try {
    const about = JSON.parse(await (await (await folder.getFileHandle(pieceName(key, n))).getFile()).text());
    const bytes = await (await folder.getFileHandle(about.name)).getFile();
    return bytes.size === about.size ? { ...about, bytes } : null;
  } catch {
    return null; // not made yet, or cut off while it was written
  }
}

async function planPieces(file, app, how) {
  const { input, video, audio, clip } = await read(file);
  const chosen = await choose(clip, app, how);
  if (chosen.goal.same) return { same: true }; // nothing to make, so nothing to cut into pieces
  const folder = await folderOf();
  if (!("createSyncAccessHandle" in FileSystemFileHandle.prototype)) throw new Error("no way to put pieces away");
  const packets = [];
  for await (const packet of new EncodedPacketSink(video).packets(undefined, undefined, { metadataOnly: true })) packets.push({ at: packet.timestamp, key: packet.type === "key" });
  packets.sort((a, b) => a.at - b.at);
  const cuts = cutAt(packets, LONG).map((from, i, all) => ({ from, to: all[i + 1] ?? null, count: packets.filter(({ at }) => at >= from - NEAR && at < (all[i + 1] ?? Infinity) - NEAR).length }));
  // The same clip for the same place is the same work, whatever its file is called this time.
  const words = JSON.stringify([VERSION, file.size, clip, chosen]);
  const key = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(words)))].slice(0, 8).map((n) => n.toString(16).padStart(2, "0")).join("");
  const made = await Promise.all(cuts.map(async (_, n) => Boolean(await piece(folder, key, n))));
  const zero = await zeroOf(video, audio);
  input.dispose?.();
  return { clip, app, chosen, zero, key, cuts, made };
}
const VERSION = 2; // of what a piece holds and how it is drawn

async function makePiece(file, { clip, chosen, zero, key, cuts }, n) {
  const { video } = await read(file);
  const { from, to, count } = cuts[n];
  const folder = await folderOf();
  const name = `${pieceName(key, n)} ${crypto.randomUUID()}`; // an earlier try may still hold on to its file
  const packets = [];
  let config;
  let at = 0;
  let frames;
  await putAway(folder, name, async (out) => {
    const picture = picturesFor(chosen, (packet, about) => {
      if (about) config ??= { ...about, description: about.description && [...new Uint8Array(about.description)] };
      at += out.write(packet.data, { at });
      packets.push([packet.data.byteLength, packet.type === "key" ? 1 : 0, packet.timestamp, packet.duration]);
    });
    // The encoder is used as it is for a whole clip. Only what comes out of it goes here instead of into a film.
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "reserve" }), target: new StreamTarget(new WritableStream({})) });
    output.addVideoTrack(picture, { maximumPacketCount: count * 4 + 100 });
    await output.start();
    const tell = teller((to ?? clip.seconds + zero) - from);
    const made = await draw({ video, clip, goal: chosen.goal, zero, picture, from, to: to ?? Infinity, onTime: (time) => tell(time + zero - from) });
    if (made.shown !== count) throw new Error(`piece ${n} has ${made.shown} of ${count} pictures`);
    picture.close();
    await output.finalize();
    frames = made.frames;
  });
  if (packets.length !== frames || (frames && !packets[0][1])) throw new Error(`piece ${n} came out with ${packets.length} of ${frames}`);
  await putAway(folder, pieceName(key, n), (out) => void out.write(new TextEncoder().encode(JSON.stringify({ name, size: at, frames, config, packets }))));
  return true;
}

async function joinPieces(file, { clip, app, chosen, zero, key, cuts }) {
  const { input, video, audio } = await read(file);
  const folder = await folderOf();
  const { goal } = chosen;
  const picture = new EncodedVideoPacketSource("avc");
  let config;
  const whole = await (await start({ clip, app, goal, audio, picture, zero }))(async () => {
    let frames = 0;
    for (let n = 0; n < cuts.length; n++) {
      const one = await piece(folder, key, n);
      if (!one) throw new Error(`piece ${n} is gone`);
      if (!one.frames) continue;
      if (config && JSON.stringify(config) !== JSON.stringify(one.config)) throw Object.assign(new Error("the pieces don't fit together"), { apart: true });
      config ??= one.config;
      const meta = { decoderConfig: { ...config, description: config.description && new Uint8Array(config.description) } };
      const bytes = new Uint8Array(await one.bytes.arrayBuffer());
      let at = 0;
      for (const [size, first, timestamp, duration] of one.packets) {
        await picture.add(new EncodedPacket(bytes.subarray(at, (at += size)), first ? "key" : "delta", timestamp, duration), meta);
        frames++;
      }
    }
    return frames;
  });
  const done = await checked({ ...whole, clip, goal, video, zero });
  input.dispose?.();
  await dropPieces(folder, key);
  return { ...done, card: onCard(chosen) };
}
async function dropPieces(folder, key) {
  const names = [];
  for await (const name of folder.keys()) if (name.startsWith(`piece ${key} `)) names.push(name);
  for (const name of names) await folder.removeEntry(name).catch(() => {});
}

// The page's canvas calls its colours sRGB, but the numbers in it are the clip's own (BT.709), and an app that goes by
// the name would change the dark parts. So the name is put right, in the file's index and in the encoder's own header:
// there it is three bytes in a row (1, 13, 1), not lined up with the bytes of the file.
function nameColours(config) {
  config.colorSpace = { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false };
  if (!config.description) return;
  const bytes = new Uint8Array(config.description.buffer?.slice(config.description.byteOffset, config.description.byteOffset + config.description.byteLength) ?? config.description.slice(0));
  const bit = (at) => (bytes[at >> 3] >> (7 - (at & 7))) & 1;
  const NAMES = "000000010000110100000001";
  let last = "";
  for (let at = 0; at < bytes.length * 8; at++) {
    last = (last + bit(at)).slice(-24);
    if (last !== NAMES) continue;
    for (const back of [11, 10]) bytes[(at - back) >> 3] &= ~(1 << (7 - ((at - back) & 7))); // 00001101 to 00000001
    break;
  }
  config.description = bytes;
}

// H.264 High, at the lowest level that allows the size, the frame rate and the bitrate.
function level({ w, h, rate, bitrate }) {
  const blocks = Math.ceil(w / 16) * Math.ceil(h / 16);
  const [number] = [[42, 8704, 522240, 62.5], [50, 22080, 589824, 168.75], [51, 36864, 983040, 300], [52, 36864, 2073600, 300]]
    .find(([, frame, second, mbps]) => blocks <= frame && blocks * rate <= second * 1.001 && bitrate <= mbps * 1e6) ?? [52];
  return `avc1.6400${number.toString(16)}`;
}

onmessage = async ({ data }) => {
  try {
    if (data.look) return postMessage({ clip: (await read(data.file)).clip });
    if (data.stop) {
      await going?.output.cancel().catch(() => {});
      await going?.place?.drop();
      return postMessage({ stopped: true });
    }
    if (data.plan) return postMessage({ plan: await planPieces(data.file, data.app, data.how) });
    if (data.piece !== undefined) return postMessage({ made: await makePiece(data.file, data.work, data.piece) });
    if (data.join) return postMessage({ done: await joinPieces(data.file, data.work) });
    postMessage({ done: await fit(data.file, data.app, data.how) });
  } catch (error) {
    if (!error?.plain) console.error(error);
    postMessage({ plain: Boolean(error?.plain || error?.name === "QuotaExceededError"), failed: error?.plain ? error.message : error?.name === "QuotaExceededError" ? "There isn't enough free space on this device for the copy." : `The copy could not be made. ${FIREFOX ? "Open this page in Chrome and try there." : "Close other heavy programs and try again."}`, detail: String(error?.stack ?? error) });
  }
};
