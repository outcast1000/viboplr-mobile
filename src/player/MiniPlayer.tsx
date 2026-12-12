import { useState } from "react";
import { formatDuration } from "../library/api";
import { playerControl, usePlayer } from "./usePlayer";

export function MiniPlayer() {
  const { state, positionMs, error, clearError } = usePlayer();
  const [controlError, setControlError] = useState<string | null>(null);
  if (!state || state.count === 0) return null;

  const act = (action: string) => {
    setControlError(null);
    clearError();
    playerControl(action).catch((e) => setControlError(String(e)));
  };
  const duration = state.durationMs ?? 0;
  const pct = duration > 0 ? Math.min(100, (positionMs / duration) * 100) : 0;
  const loading = state.status === "buffering" && state.playWhenReady;
  // After the last track the service keeps playWhenReady; offer Play (it starts over).
  const showPause = state.playWhenReady && state.status !== "ended";

  return (
    <footer className="mini">
      <div className="mini-bar" style={{ width: `${pct}%` }} />
      <div className="mini-body">
        <div className="mini-text">
          <strong>{state.title ?? "Unknown track"}</strong>
          <span className="hint">
            {loading ? "Loading…" : [state.artist, `${formatDuration(positionMs / 1000) || "0:00"} / ${formatDuration(duration / 1000)}`].filter(Boolean).join(" · ")}
          </span>
        </div>
        <button className="secondary icon" aria-label="Previous" onClick={() => act("previous")}>
          ⏮
        </button>
        <button className="icon" aria-label={showPause ? "Pause" : "Play"} onClick={() => act("toggle")}>
          {showPause ? "⏸" : "▶"}
        </button>
        <button className="secondary icon" aria-label="Next" onClick={() => act("next")}>
          ⏭
        </button>
      </div>
      {(error || controlError) && (
        <p className="error mini-error">{controlError ?? `Couldn't play a track (${error?.message}); skipped it.`}</p>
      )}
    </footer>
  );
}
