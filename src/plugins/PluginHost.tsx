import { useEffect, useMemo, useRef } from "react";
import { onOpenUrl, getCurrent } from "@tauri-apps/plugin-deep-link";
import { usePlayback } from "../player/PlayerContext";
import type { HostSnapshot } from "./api";
import { events } from "./events";
import { startPlugins } from "./host";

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
    startPlugins({
      snapshot: () => snap.current,
      notify: (text, kind) => notify.current({ kind, text }),
    }).catch((e) => {
      console.error("starting the plugins failed", e);
      notify.current({ kind: "error", text: `Plugins couldn't start: ${String(e)}` });
    });
  }, []);

  // A plugin's sign-in comes back as a viboplr:// link (network.onDeepLink).
  useEffect(() => {
    const deliver = (urls: string[] | null) => {
      for (const url of urls ?? []) void events.emit("deepLink", url);
    };
    getCurrent().then(deliver).catch((e) => console.error("reading the launch link failed", e));
    const off = onOpenUrl(deliver);
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten deep links failed", e));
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
