// The desktop's queue rules (ViboPLR src/hooks/useQueue.ts @ d0c97b9e), as
// pure functions over the mirror the core keeps. The service applies them.
import type { QueueEntry, QueueMode, QueueView } from "./types";
import { randomizeOrder } from "./queueNav";

/** Repeat button: normal → repeat-all → repeat-one → normal (desktop `toggleQueueMode`). */
export function nextMode(mode: QueueMode): QueueMode {
  return mode === "normal" ? "repeat-all" : mode === "repeat-all" ? "repeat-one" : "normal";
}

/** Where "Play next" inserts: right after the playing entry (desktop
 *  `playNextInQueue`); an empty queue takes it at the start. */
export function playNextPosition(currentIndex: number): number {
  return currentIndex < 0 ? 0 : currentIndex + 1;
}

/** The order "Shuffle" puts the queue in: the playing entry first, the rest
 *  shuffled (desktop `randomizeQueue`). Null when there is nothing to shuffle. */
export function shuffledOrder(length: number, currentIndex: number, rng: () => number = Math.random): number[] | null {
  if (length < 2) return null;
  return randomizeOrder(length, Math.max(0, currentIndex), rng);
}

/** The entry that is current: the one the service reports playing when it
 *  holds the queue, else the restored one. -1 when none. */
export function currentIndexOf(view: QueueView, service: { count: number; mediaId: string | null } | null): number {
  if (view.inService && service && service.count > 0 && service.mediaId) {
    const i = view.entries.findIndex((e: QueueEntry) => e.key === service.mediaId);
    if (i >= 0) return i;
  }
  return view.entries.length === 0 ? -1 : Math.min(Math.max(view.index, 0), view.entries.length - 1);
}

/** Where a play counts, in seconds of listening: the desktop's `shouldScrobble`
 *  rule (half the track or 4 minutes, whichever comes first; never under 30 s).
 *  The service does the counting; this places Now Playing's mark. */
export function countThresholdSecs(durationSecs: number | null | undefined): number | null {
  if (durationSecs == null || !(durationSecs >= 30)) return null;
  return Math.min(durationSecs * 0.5, 240);
}
