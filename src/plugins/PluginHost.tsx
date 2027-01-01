import { useEffect, useMemo, useRef } from "react";
import { onOpenUrl, getCurrent } from "@tauri-apps/plugin-deep-link";
import { usePlayback, type HeardTitle } from "../player/PlayerContext";
import { readStreamTitle } from "../utils/liveStream";
import type { HostSnapshot } from "./api";
import { events } from "./events";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LIKES_EVENT } from "../likes/api";
import { onPluginsChanged, startPlugins } from "./host";
import { deliverPlays } from "./scrobble";
import { keepPluginsUpdated } from "./selfUpdate";
import { navigateToEntity } from "./navigate";
import { preloadNowPlayingLines } from "../info/NowPlayingLines";
import { preloadAccounts } from "./accounts";
import { preloadContinue } from "../home/continue";
import { startLiveRadio } from "../liveRadio/LiveRadio";

let pluginsRunning: () => void = () => {};
const running = new Promise<void>((resolve) => {
  pluginsRunning = resolve;
});
/** Resolves once the plugins have started (a link can't reach them before). */
const whenPluginsRun = () => running;

/** The playing entry as plugins receive it: a metadata-only `QueueTrack`. */
function queueTrack(e: { title: string; artist: string | null; album: string | null; durationSecs: number | null; live: boolean }) {
  return { title: e.title, artist_name: e.artist, album_title: e.album, duration_secs: e.durationSecs, ...(e.live ? { is_live: true } : {}) };
}

/** The newest stream title the plugins were given (wall-clock ms). Kept, since
 *  the service's list outlives the webview. (The key's name is from when Live
 *  Radio was a plugin; it stays so nothing is handed over twice.) */
const HEARD_KEY = "vibo.liveRadio.heardUntil";

/** `playback.onStreamTitle`: what stations said since the last time, oldest
 *  first. With the screen off the webview is paused and the service keeps the
 *  titles; `at` is when each was heard (mobile's own field). One call at a
 *  time, and a title counts as given only once it was. A title still waiting
 *  for the radio service's word on it holds back the ones after it (about ten
 *  seconds at most): plugins get them in order, each once, with the final song. */
let delivering: Promise<void> = Promise.resolve();
function deliverStreamTitles(heard: HeardTitle[]): Promise<void> {
  const next = delivering.then(() => deliverNow(heard));
  delivering = next.catch(() => {}); // the caller logs it; the next call goes on
  return next;
}

async function deliverNow(heard: HeardTitle[]) {
  await whenPluginsRun();
  const until = Number(localStorage.getItem(HEARD_KEY)) || 0;
  const fresh = heard.filter((h) => h.at > until);
  for (const h of fresh) {
    // Nobody listens while the plugins restart: these wait for them.
    if (events.listeners("streamTitle").length === 0) return;
    if (h.verdict?.kind === "waiting") return;
    const { text, song } = readStreamTitle(h.title, h.station, h.verdict);
    if (text) await events.emit("streamTitle", {
      station: { title: h.station, artist_name: null, album_title: null, duration_secs: null, is_live: true },
      text,
      song,
      at: h.at,
    });
    localStorage.setItem(HEARD_KEY, String(h.at));
  }
}

/** Ask the service for the titles it kept, and hand on the new ones. */
function catchUpStreamTitles() {
  invoke<{ heard?: HeardTitle[] }>("player_state")
    .then((s) => deliverStreamTitles(s.heard ?? []))
    .catch((e) => console.error("handing the kept stream titles to the plugins failed", e));
}

/** Starts the plugins once and keeps them told what plays and which links arrive. */
export function PluginHost() {
  const p = usePlayback();
  const snap = useRef<HostSnapshot>({ currentTrack: null, isPlaying: false, positionSecs: 0, queue: { tracks: [], index: 0 } });
  const tracks = useMemo(() => p.queue.entries.map(queueTrack), [p.queue.entries]);
  snap.current = {
    currentTrack: p.current ? queueTrack(p.current) : null,
    isPlaying: p.playingIntent,
    positionSecs: p.positionMs / 1000,
    queue: { tracks, index: Math.max(0, p.currentIndex) },
  };
  const notify = useRef(p.showNotice);
  notify.current = p.showNotice;

  useEffect(() => {
    let stopUpdates: (() => void) | null = null;
    let stopRadio: (() => void) | null = null;
    // What the plugins answered last run, read while they start (#12).
    void preloadNowPlayingLines();
    void preloadAccounts();
    void preloadContinue();
    startPlugins({
      snapshot: () => snap.current,
      notify: (text, kind, action) => notify.current({ kind, text, action }),
      navigate: navigateToEntity,
    })
      .then(() => {
        pluginsRunning();
        stopUpdates = keepPluginsUpdated((text, kind) => notify.current({ kind, text }));
        // The sync providers run now: live radio's favorites can reach them.
        stopRadio = startLiveRadio((n) => notify.current(n));
        return deliverPlays().catch((e) => {
          console.error("handing plays to the plugins failed", e);
          notify.current({ kind: "error", text: `Couldn't send plays to the plugins: ${String(e)}` });
        });
      })
      .catch((e) => {
        console.error("starting the plugins failed", e);
        notify.current({ kind: "error", text: `Plugins couldn't start: ${String(e)}` });
      });
    return () => {
      stopUpdates?.();
      stopRadio?.();
    };
  }, []);

  // A plugin's sign-in comes back as a viboplr:// link (network.onDeepLink).
  // One that opened the app arrives before the plugins run: it waits for them.
  useEffect(() => {
    const deliver = (urls: string[] | null) => {
      for (const url of urls ?? []) {
        // The path only: the query can carry a sign-in code.
        console.info(`deep link: ${url.split("?")[0]}`);
        void whenPluginsRun().then(() => events.emit("deepLink", url));
      }
    };
    getCurrent().then(deliver).catch((e) => console.error("reading the launch link failed", e));
    const off = onOpenUrl(deliver);
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten deep links failed", e));
    };
  }, []);

  // Counted plays reach the scrobbler plugins: when one counts while the app
  // is awake (after the core has filed it), and when the app comes back.
  useEffect(() => {
    const send = () => deliverPlays().catch((e) => console.error("handing plays to the plugins failed", e));
    let timer: number | undefined;
    const off = listen<{ type?: string }>("player-event", (e) => {
      if (e.payload?.type !== "played") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(send, 2000);
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") void send();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      off.then((f) => f()).catch((e) => console.error("unlisten player events failed", e));
    };
  }, []);

  // library.onLikeChanged: every like the user makes (desktop LikeChange).
  useEffect(() => {
    const off = listen<{
      kind: string;
      liked: number;
      previous: number;
      name: string;
      artistName: string | null;
      albumTitle: string | null;
    }>(LIKES_EVENT, (e) => {
      const c = e.payload;
      // A bulk change (likes another device made, applied by a plugin) is no
      // like the user made here: plugins aren't told of it.
      if (c.kind === "bulk" || !c.name) return;
      void events.emit("likeChanged", {
        kind: c.kind,
        name: c.name,
        artistName: c.artistName ?? null,
        albumTitle: c.kind === "track" ? (c.albumTitle ?? null) : null,
        albumArtistName: null,
        liked: c.liked,
        previous: c.previous,
      });
    });
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten likes failed", e));
    };
  }, []);

  // The app came back from the background: player_state carries the titles the
  // service kept. And when the verdict on a station's title is in: ask for them.
  const { state } = p;
  useEffect(() => {
    if (state?.heard) deliverStreamTitles(state.heard).catch((e) => console.error("handing stream titles to the plugins failed", e));
  }, [state?.heard]);
  useEffect(() => {
    const off = listen<{ type: string }>("player-event", (e) => {
      if (e.payload.type === "heard") catchUpStreamTitles();
    });
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten player-event failed", e));
    };
  }, []);
  // And when the plugins (re)start: what was named meanwhile.
  useEffect(() => {
    let wasUp = false;
    return onPluginsChanged((all) => {
      const up = all.some((x) => x.status.state === "active");
      if (up && !wasUp) catchUpStreamTitles();
      wasUp = up;
    });
  }, []);

  // playback.onTrackStarted: each new item that plays.
  const started = useRef<string | null>(null);
  const key = p.state?.playing ? p.state.mediaId : null;
  useEffect(() => {
    if (!key || key === started.current || !p.current || p.current.key !== key) return;
    started.current = key;
    // Never for a station: it isn't a song (onStreamTitle says what it plays).
    if (p.current.live) return;
    void events.emit("trackStarted", queueTrack(p.current));
  }, [key, p.current]);

  return null;
}
