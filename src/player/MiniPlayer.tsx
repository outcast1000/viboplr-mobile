import { useRef } from "react";
import { formatDuration } from "../library/api";
import { EntryArt } from "./StationArt";
import { usePlayback } from "./PlayerContext";
import { NextIcon, PauseIcon, PlayIcon } from "../ui/icons";

/** Above the tabs while there is a queue. Tap opens Now Playing; a swipe left
 *  or right skips (design doc, Touch rules). */
export function MiniPlayer({ onOpen }: { onOpen: () => void }) {
  const p = usePlayback();
  const start = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  if (!p.current || !p.onAir) return null;

  const pct = p.durationMs > 0 ? Math.min(100, (p.positionMs / p.durationMs) * 100) : 0;
  const detail = p.loading
    ? p.current.live
      ? "Connecting…"
      : "Loading…"
    : p.current.live
      ? p.onAir.subtitle
    : [p.current.artist, `${formatDuration(p.positionMs / 1000) || "0:00"} / ${formatDuration(p.durationMs / 1000)}`]
        .filter(Boolean)
        .join(" · ");

  return (
    <footer className="mini">
      <div className="mini-bar" style={{ width: `${pct}%` }} />
      <div className="mini-body">
        <button
          className="mini-open"
          onClick={() => {
            // A swipe isn't a tap.
            if (swiped.current) swiped.current = false;
            else onOpen();
          }}
          onPointerDown={(e) => (start.current = { x: e.clientX, y: e.clientY })}
          onPointerUp={(e) => {
            const s = start.current;
            start.current = null;
            if (!s) return;
            const dx = e.clientX - s.x;
            if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(e.clientY - s.y)) {
              swiped.current = true;
              void p.control(dx < 0 ? "next" : "previous");
            }
          }}
        >
          <EntryArt entry={p.current} px={128} className="mini-art" />
          <span className="mini-text">
            <strong>{p.onAir.title}</strong>
            <span className="hint">{detail}</span>
          </span>
        </button>
        <button className="icon ghost" aria-label={p.playingIntent ? "Pause" : "Play"} onClick={() => void p.control("toggle")}>
          {p.playingIntent ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button className="icon ghost" aria-label="Next" onClick={() => void p.control("next")}>
          <NextIcon />
        </button>
      </div>
    </footer>
  );
}
