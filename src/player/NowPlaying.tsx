import { useState } from "react";
import { formatDuration } from "../library/api";
import { Art } from "./Art";
import { usePlayback } from "./PlayerContext";

const MODE_LABEL = { normal: "Repeat off", "repeat-all": "Repeat all", "repeat-one": "Repeat one" } as const;

/** The full player, opened from the mini player. Back closes it; playback goes on. */
export function NowPlaying({ onOpenQueue }: { onOpenQueue: () => void }) {
  const p = usePlayback();
  // While the thumb is held the bar shows where it is, not where playback is.
  const [dragMs, setDragMs] = useState<number | null>(null);
  if (!p.current) {
    return <p className="hint">Nothing is playing.</p>;
  }
  const shown = dragMs ?? p.positionMs;
  const commit = () => {
    if (dragMs == null) return;
    void p.control("seek", dragMs);
    setDragMs(null);
  };

  return (
    <section className="now">
      <Art trackId={p.current.trackId} px={1024} className="now-art" />
      <div className="now-text">
        <h2>{p.current.title}</h2>
        <p className="hint">{[p.current.artist, p.current.album].filter(Boolean).join(" · ")}</p>
      </div>
      <input
        className="seek"
        type="range"
        min={0}
        max={Math.max(1, p.durationMs)}
        step={1000}
        value={Math.min(shown, Math.max(1, p.durationMs))}
        disabled={p.durationMs <= 0}
        aria-label="Position"
        onChange={(e) => setDragMs(Number(e.currentTarget.value))}
        onPointerUp={commit}
        onKeyUp={commit}
      />
      <div className="now-times hint">
        <span>{formatDuration(shown / 1000) || "0:00"}</span>
        <span>{p.loading ? "Loading…" : formatDuration(p.durationMs / 1000)}</span>
      </div>
      <div className="now-controls">
        <button className="secondary icon" aria-label="Previous" onClick={() => void p.control("previous")}>
          ⏮
        </button>
        <button className="icon big" aria-label={p.playingIntent ? "Pause" : "Play"} onClick={() => void p.control("toggle")}>
          {p.playingIntent ? "⏸" : "▶"}
        </button>
        <button className="secondary icon" aria-label="Next" onClick={() => void p.control("next")}>
          ⏭
        </button>
      </div>
      <div className="now-actions">
        <button
          className={p.queue.mode === "normal" ? "secondary" : ""}
          aria-label={MODE_LABEL[p.queue.mode]}
          onClick={() => void p.cycleMode()}
        >
          {p.queue.mode === "repeat-one" ? "🔂" : "🔁"} {MODE_LABEL[p.queue.mode]}
        </button>
        <button className="secondary" disabled={p.queue.entries.length < 2} onClick={() => void p.shuffle()}>
          🔀 Shuffle
        </button>
        <button className="secondary" onClick={onOpenQueue}>
          Queue · {p.currentIndex + 1}/{p.queue.entries.length}
        </button>
      </div>
    </section>
  );
}
