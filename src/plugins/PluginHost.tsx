import { useEffect, useMemo, useRef } from "react";
import { onOpenUrl, getCurrent } from "@tauri-apps/plugin-deep-link";
import { usePlayback } from "../player/PlayerContext";
import type { HostSnapshot } from "./api";
import { events } from "./events";
import { listen } from "@tauri-apps/api/event";
import { LIKES_EVENT } from "../likes/api";
import { startPlugins } from "./host";
import { deliverPlays } from "./scrobble";
import { keepPluginsUpdated } from "./selfUpdate";
import { navigateToEntity } from "./navigate";

let pluginsRunning: () => void = () => {};
const running = new Promise<void>((resolve) => {
  pluginsRunning = resolve;
});
/** Resolves once the plugins have started (a link can't reach them before). */
const whenPluginsRun = () => running;

/** The playing entry as plugins receive it: a metadata-only `QueueTrack`. */
function queueTrack(e: { title: string; artist: string | null; album: string | null; durationSecs: number | null }) {
  return { title: e.title, artist_name: e.artist, album_title: e.album, duration_secs: e.durationSecs };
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
    startPlugins({
      snapshot: () => snap.current,
      notify: (text, kind, action) => notify.current({ kind, text, action }),
      navigate: navigateToEntity,
    })
      .then(() => {
        pluginsRunning();
        stopUpdates = keepPluginsUpdated((text, kind) => notify.current({ kind, text }));
        return deliverPlays().catch((e) => {
          console.error("handing plays to the plugins failed", e);
          notify.current({ kind: "error", text: `Couldn't send plays to the plugins: ${String(e)}` });
        });
      })
      .catch((e) => {
        console.error("starting the plugins failed", e);
        notify.current({ kind: "error", text: `Plugins couldn't start: ${String(e)}` });
      });
    return () => stopUpdates?.();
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

  // playback.onTrackStarted: each new item that plays.
  const started = useRef<string | null>(null);
  const key = p.state?.playing ? p.state.mediaId : null;
  useEffect(() => {
    if (!key || key === started.current || !p.current || p.current.key !== key) return;
    started.current = key;
    void events.emit("trackStarted", queueTrack(p.current));
  }, [key, p.current]);

  return null;
}
