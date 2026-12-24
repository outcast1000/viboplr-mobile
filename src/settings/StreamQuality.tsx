import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Streaming qualities on mobile data, kbps; 0 is the original (queue.rs `MOBILE_KBPS`). */
export const MOBILE_KBPS = [0, 320, 192, 128] as const;

export function kbpsLabel(kbps: number): string {
  return kbps === 0 ? "Original" : `${kbps}`;
}

/** Settings > Listening: what songs stream at on mobile data. Wi-Fi always
 *  streams the original; the playback service chooses as each song starts. */
export function StreamQuality() {
  const [kbps, setKbps] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<number>("stream_quality_get")
      .then(setKbps)
      .catch((e) => {
        console.error("reading the streaming quality failed", e);
        setError(String(e));
      });
  }, []);

  async function change(next: number) {
    setBusy(true);
    setError(null);
    try {
      await invoke("stream_quality_set", { kbps: next });
      setKbps(next);
    } catch (e) {
      console.error(`setting the streaming quality to ${next} kbps failed`, e);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setting">
      <div className="setting-text">
        <span className="item-title">Streaming on mobile data</span>
        <span className="hint">
          Songs stream as MP3 at this bitrate (kbps), made by your server, when you're not on Wi-Fi. Wi-Fi always streams the
          original. Applies from the next song. Downloaded songs, videos and radio are not affected.
        </span>
      </div>
      <div className="segmented" role="radiogroup" aria-label="Streaming quality on mobile data" style={{ margin: "8px 0 16px" }}>
        {MOBILE_KBPS.map((k) => (
          <button
            key={k}
            role="radio"
            aria-checked={kbps === k}
            className={kbps === k ? "seg on" : "seg"}
            disabled={kbps == null || busy}
            onClick={() => void change(k)}
          >
            {kbpsLabel(k)}
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
