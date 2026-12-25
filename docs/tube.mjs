// The YouTube version of a clip, in YouTube's own player. Nothing of YouTube is loaded before somebody asks for it.
// Its rules: nothing over the player, no change to it that its documentation doesn't name. Hiding its buttons is named.
let library;
const load = () => (library ??= new Promise((resolve, reject) => {
  if (globalThis.YT?.Player) return resolve();
  const script = document.createElement("script");
  script.src = "https://www.youtube.com/iframe_api";
  globalThis.onYouTubeIframeAPIReady = () => resolve();
  script.onerror = () => {
    library = undefined;
    reject(new Error("YouTube's player did not load"));
  };
  document.head.append(script);
}));

// The id in an address of a YouTube video, or in an id by itself. "" when there is none.
export const videoIn = (text) => /^(?:(?:https?:\/\/)?(?:www\.|m\.)?(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|embed\/|live\/)))?([\w-]{11})(?:[?&#/].*)?$/.exec(text.trim())?.[1] ?? "";

// What YouTube calls the quality it plays. The page can't choose it: YouTube goes by the size of the player and the
// connection, and has ignored every wish of a page since 2019. It does tell what it picked.
export const sharpness = (name) => ({ tiny: "144p", small: "240p", medium: "360p", large: "480p", hd720: "720p", hd1080: "1080p", hd1440: "1440p", hd2160: "4K", hd2880: "5K", highres: "8K" })[name] ?? "";

// Whether its 4K version is there, from the list the player gives. null: it hasn't said yet.
export const hasSharp = (levels) => (levels?.length ? levels.some((name) => ["hd2160", "hd2880", "highres"].includes(name)) : null);

// YouTube's player behind the same names as a <video>, so the page's own buttons work it.
// They stay beside the player: nothing may lie over it.
export function tubeDeck(place) {
  const deck = new EventTarget();
  const tell = (...types) => types.forEach((type) => deck.dispatchEvent(new Event(type)));
  let player; // once it answers
  let run = 0; // which opening this is: a late answer for an earlier one is dropped
  let playing = false;
  let over = false;
  let quiet = false;
  let quietAt = 0;
  let rate = 1;
  let from = 0;
  let asked = false; // to play, before it could
  let aim = null; // where it was sent, until it gets there: it tells the old place for a moment
  let sent = 0;
  let later;
  let clock;
  let beat = 0;
  const seek = () => {
    clearTimeout(later);
    if (!player || !aim) return;
    const rest = sent + 150 - Date.now(); // a finger on the scrubber asks far more often than YouTube likes
    if (rest > 0) return void (later = setTimeout(seek, rest));
    sent = Date.now();
    player.seekTo(aim.to, true);
  };
  const turned = (state) => {
    if (state === 3) return; // it loads, and goes on as it was
    const was = [playing, over].join();
    playing = state === 1;
    over = state === 0;
    if (was !== [playing, over].join()) tell(...(playing ? ["play", "playing"] : over ? ["pause", "ended"] : ["pause"]));
  };
  const tick = () => {
    const state = player.getPlayerState();
    if (state === 0 || state === 2) turned(state); // in case its word about the end got lost
    if (Date.now() - quietAt > 1000 && player.isMuted() !== quiet) {
      quiet = !quiet; // with YouTube's own buttons
      tell("volumechange");
    }
    tell("tick");
    if (++beat % 2 === 0) tell("timeupdate");
  };
  return Object.assign(Object.defineProperties(deck, {
    currentTime: {
      get() {
        const now = player?.getCurrentTime() ?? from;
        if (aim && (Math.abs(now - aim.to) < 0.7 || Date.now() - aim.at > 2000)) aim = null;
        return aim?.to ?? now;
      },
      set(to) {
        aim = { to, at: Date.now() };
        over = false;
        seek();
      },
    },
    duration: { get: () => player?.getDuration() || NaN },
    paused: { get: () => !playing },
    ended: { get: () => over },
    readyState: { get: () => (player ? 4 : 0) },
    muted: {
      get: () => quiet,
      set(value) {
        quiet = value;
        quietAt = Date.now();
        value ? player?.mute() : player?.unMute();
        tell("volumechange");
      },
    },
    playbackRate: {
      get: () => rate,
      set(value) {
        rate = value;
        player?.setPlaybackRate(value);
      },
    },
  }), {
    seeking: false,
    buffered: { length: 0 },
    classList: { add() {}, remove() {}, contains: () => false },
    getAttribute: () => "youtube",
    async play() {
      if (player) player.playVideo();
      else asked = true;
    },
    pause: () => player?.pauseVideo(),
    sharpThere: () => hasSharp(player?.getAvailableQualityLevels?.()),
    // own: with YouTube's own buttons in the picture. wide: its full screen button is needed as well. fail: it can't play. blocked: the browser wants a tap first.
    open(id, { at = 0, captions = false, own = false, wide = false, fail, blocked, sharp }) {
      deck.stop();
      const mine = run;
      from = at;
      asked = true;
      deck.failed = fail;
      const spot = place.appendChild(document.createElement("div"));
      load().then(() => {
        if (mine !== run) return;
        const mineOnly = (act) => (event) => mine === run && act(event);
        const made = new YT.Player(spot, {
          host: "https://www.youtube-nocookie.com",
          width: "100%",
          height: "100%",
          videoId: id,
          playerVars: { autoplay: 1, playsinline: 1, rel: 0, iv_load_policy: 3, controls: own ? 1 : 0, fs: wide ? 1 : 0, start: Math.floor(at), origin: location.origin, ...(captions && { cc_load_policy: 1 }) },
          events: {
            onReady: mineOnly(() => {
              player = made;
              place.classList.add("here"); // until now the clip's own still is there, not a black box
              if (quiet) player.mute();
              if (rate !== 1) player.setPlaybackRate(rate);
              clock = setInterval(tick, 125);
              tell("loadedmetadata");
              seek();
            }),
            onStateChange: mineOnly(({ data }) => turned(data)),
            onPlaybackQualityChange: mineOnly(({ data }) => sharp(sharpness(data))),
            onAutoplayBlocked: mineOnly(blocked),
            onError: mineOnly(({ data }) => fail(data)),
          },
        });
        deck.made = made;
      }).catch(() => mine === run && fail());
    },
    stop() {
      run++;
      place.classList.remove("here");
      clearInterval(clock);
      clearTimeout(later);
      try {
        deck.made?.destroy();
      } catch { /* it never got ready */ }
      deck.made = player = undefined;
      playing = over = false;
      aim = null;
      place.replaceChildren();
    },
  });
}
