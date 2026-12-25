// Numbers for finding out why a clip doesn't play smoothly on some device. Only loaded when the address has "stats",
// as in ?v=<id>&stats. They stay on the screen: nothing is stored or sent.
const megabits = (bytes, seconds) => (seconds > 0 ? `${((bytes * 8) / seconds / 1e6).toFixed(0)} Mbps` : "?");

export function showStats(place, video, facts, signal) {
  const box = document.createElement("div");
  box.id = "stats";
  box.innerHTML = '<pre></pre><button type="button">Copy the numbers</button>';
  place.append(box);
  const out = box.querySelector("pre");
  box.querySelector("button").onclick = (event) =>
    navigator.clipboard.writeText(out.textContent).then(() => (event.target.textContent = "Copied"), () => {});
  signal.addEventListener("abort", () => box.remove());

  const opened = performance.now();
  let firstFrame = 0;
  let stalls = 0;
  let stalledSince = 0;
  let stalledFor = 0;
  const flowing = () => {
    if (stalledSince) stalledFor += performance.now() - stalledSince;
    stalledSince = 0;
  };
  video.addEventListener("waiting", () => {
    if (!firstFrame || video.seeking || stalledSince) return;
    stalls++;
    stalledSince = performance.now();
  }, { signal });
  for (const type of ["playing", "pause", "seeking"]) video.addEventListener(type, flowing, { signal });
  video.addEventListener("playing", () => (firstFrame ||= performance.now()), { signal });

  // Frames that reached the screen against the time they cover. Waiting for data isn't counted, late frames are.
  let shown = 0;
  let covered = 0;
  let late = 0;
  let worst = 0;
  let last;
  const frame = (now, { mediaTime, presentedFrames }) => {
    if (signal.aborted) return;
    if (last && !video.seeking && mediaTime > last.mediaTime && mediaTime - last.mediaTime < 1) {
      const gap = now - last.now;
      shown += presentedFrames - last.presentedFrames;
      covered += mediaTime - last.mediaTime;
      if (gap > 50 && !stalledSince) late++;
      if (!stalledSince) worst = Math.max(worst, gap);
    }
    last = { now, mediaTime, presentedFrames };
    video.requestVideoFrameCallback(frame);
  };
  video.addEventListener("pause", () => (last = undefined), { signal });
  video.addEventListener("seeking", () => (last = undefined), { signal });
  video.requestVideoFrameCallback?.(frame);

  const draw = () => {
    facts.count();
    const quality = video.getVideoPlaybackQuality?.();
    let ahead = 0;
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime + 0.1) ahead = Math.max(ahead, video.buffered.end(i) - video.currentTime);
    }
    const seconds = Number.isFinite(video.duration) ? video.duration : facts.seconds;
    out.textContent = [
      `path        ${facts.path}`,
      `came from   ${facts.from}`,
      `kept here   ${Math.round(facts.kept * 100)}%`,
      `video       ${video.videoWidth} x ${video.videoHeight}, ${(facts.size / 1e6).toFixed(0)} MB, ${megabits(facts.size, seconds)}`,
      `first frame ${firstFrame ? `${((firstFrame - opened) / 1000).toFixed(1)} s` : "not yet"}`,
      `download    ${facts.fetched ? `${megabits(facts.fetched, facts.fetchTime)}, ${(facts.fetched / 1e6).toFixed(0)} MB fetched first` : "by the browser"}`,
      `buffered    ${ahead.toFixed(1)} s ahead`,
      `stalls      ${stalls}, ${((stalledFor + (stalledSince && performance.now() - stalledSince)) / 1000).toFixed(1)} s in all`,
      `shown       ${covered ? `${(shown / covered).toFixed(1)} frames a second` : "?"}`,
      `late        ${late} gaps over 50 ms, longest ${worst.toFixed(0)} ms`,
      `dropped     ${quality ? `${quality.droppedVideoFrames} of ${quality.totalVideoFrames}` : "?"}`,
      `at          ${video.currentTime.toFixed(1)} of ${seconds.toFixed(1)} s`,
      `error       ${video.error ? `${video.error.code} ${video.error.message}` : "none"}`,
      `device      ${screen.width} x ${screen.height} at ${devicePixelRatio}, ${/OS (\d+_\d+)|Version\/([\d.]+)|Chrome\/(\d+)/.exec(navigator.userAgent)?.[0] ?? "?"}`,
    ].join("\n");
  };
  draw();
  const timer = setInterval(draw, 1000);
  signal.addEventListener("abort", () => clearInterval(timer));
}

// The same for the page itself: when the list and the covers came, and how fast Drive answers for each clip.
// probe(file) gives lines about one clip.
export function showPageStats(place, times, clips, probe) {
  const box = document.createElement("div");
  box.id = "stats";
  box.innerHTML = '<pre></pre><button type="button">Copy the numbers</button>';
  place.append(box);
  const out = box.querySelector("pre");
  box.querySelector("button").onclick = (event) =>
    navigator.clipboard.writeText(out.textContent).then(() => (event.target.textContent = "Copied"), () => {});
  const lines = [];
  const draw = () => {
    const page = performance.getEntriesByType("navigation")[0];
    out.textContent = [
      `page came   ${page ? Math.round(page.responseEnd) : "?"} ms`,
      ...Object.entries(times).map(([name, at]) => `${name.padEnd(11)} ${at} ms`),
      ...lines,
    ].join("\n");
  };
  draw();
  const timer = setInterval(draw, 500);
  setTimeout(() => clearInterval(timer), 60000);
  // After the page has had its time, so that these don't slow what is measured above
  setTimeout(async () => {
    for (const file of clips.slice(0, 6)) lines.push(...(await probe(file)));
    draw();
  }, 12000);
}
