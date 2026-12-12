import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** The playback service's state (`player-event` of type "state"). */
export interface PlayerState {
  status: "idle" | "buffering" | "ready" | "ended";
  playing: boolean;
  playWhenReady: boolean;
  index: number;
  count: number;
  mediaId: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  positionMs: number;
  durationMs: number | null;
  /** Wall-clock ms when the service read `positionMs`. */
  at: number;
}

interface PlayerError {
  code: string;
  message: string;
  mediaId: string | null;
}

/** The service owns playback; this follows it. On start and whenever the
 *  webview comes back to the foreground it reads the service's state again
 *  (events sent while the webview was paused are missed). */
export function usePlayer() {
  const [state, setState] = useState<PlayerState | null>(null);
  const [error, setError] = useState<PlayerError | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const catchUp = () =>
      invoke<PlayerState & { type: string }>("player_state")
        .then(setState)
        .catch((e) => console.error("player_state failed", e));
    void catchUp();
    const off = listen<(PlayerState & { type: "state" }) | (PlayerError & { type: "error" })>("player-event", (e) => {
      if (e.payload.type === "state") {
        setState(e.payload);
      } else {
        console.error("playback error", e.payload);
        setError(e.payload);
      }
    });
    const onVisible = () => document.visibilityState === "visible" && void catchUp();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      off.then((f) => f()).catch((e) => console.error("unlisten player-event failed", e));
    };
  }, []);

  // Position ticks only while playing and visible; computed from the last report.
  useEffect(() => {
    if (!state?.playing) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [state?.playing]);

  const positionMs = state ? state.positionMs + (state.playing ? Math.max(0, now - state.at) : 0) : 0;
  return { state, positionMs, error, clearError: () => setError(null) };
}

export const playerControl = (action: string, positionMs?: number) =>
  invoke<void>("player_control", { action, positionMs }).catch((e) => {
    console.error("player_control failed", action, e);
    throw e;
  });
