// Feeds the playback position store (positionStore.ts) for what plays in
// time with the song: cue cards and clips. Mobile's own: the desktop's engine
// ticks the store itself; here the service reports a position and when it
// read it, and this extrapolates at ~4 Hz while it plays. Only while a
// surface that needs it is mounted, and never while the webview is hidden.
import { useEffect } from "react";
import { setPlaybackPosition } from "./positionStore";

const TICK_MS = 250;

export function usePositionFeed(clock: { positionMs: number; at: number; playing: boolean } | null, enabled: boolean): void {
  const positionMs = clock?.positionMs ?? 0;
  const at = clock?.at ?? 0;
  const playing = clock?.playing ?? false;
  useEffect(() => {
    if (!enabled) return;
    const feed = () => setPlaybackPosition((positionMs + (playing ? Math.max(0, Date.now() - at) : 0)) / 1000);
    feed();
    if (!playing) return;
    const id = window.setInterval(() => {
      if (!document.hidden) feed();
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [enabled, positionMs, at, playing]);
}
