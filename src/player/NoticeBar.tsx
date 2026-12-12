import { usePlayback } from "./PlayerContext";

/** Playback and queue messages, above the mini player. Errors stay until dismissed. */
export function NoticeBar() {
  const { notice, clearNotice } = usePlayback();
  if (!notice) return null;
  return (
    <div className={notice.kind === "error" ? "notice error" : "notice"} role="status">
      <span>{notice.text}</span>
      <button className="secondary icon" aria-label="Dismiss" onClick={clearNotice}>
        ✕
      </button>
    </div>
  );
}
