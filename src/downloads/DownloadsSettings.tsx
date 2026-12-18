import { useState } from "react";
import { useNav } from "../nav";
import { setDownloadSettings, type DownloadSettings } from "./api";
import { downloadsStatus, useDownloadsOverview } from "./DownloadsPage";

/** Settings > Downloads: quality, mobile data, and the way to the list. */
export function DownloadsSettings() {
  const nav = useNav();
  const { data, error } = useDownloadsOverview();
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const settings = data?.settings ?? null;

  async function change(next: DownloadSettings) {
    setBusy(true);
    setSaveError(null);
    try {
      await setDownloadSettings(next);
    } catch (e) {
      console.error("saving the download settings failed", e);
      setSaveError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setting">
      <div className="setting-text">
        <span className="item-title">Quality</span>
        <span className="hint">For new downloads. Smaller copies are MP3 at 320 kbps, made by your server. Videos are always the original.</span>
      </div>
      <div className="segmented" role="radiogroup" aria-label="Download quality" style={{ margin: "8px 0 16px" }}>
        {(["original", "smaller"] as const).map((q) => (
          <button
            key={q}
            role="radio"
            aria-checked={settings?.quality === q}
            className={settings?.quality === q ? "seg on" : "seg"}
            disabled={!settings || busy}
            onClick={() => settings && void change({ ...settings, quality: q })}
          >
            {q === "original" ? "Original" : "Smaller"}
          </button>
        ))}
      </div>
      <label className="setting-row">
        <span className="setting-text">
          <span className="item-title">Download on mobile data</span>
          <span className="hint">Off: downloads wait for Wi-Fi.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings?.mobileData ?? false}
          disabled={!settings || busy}
          onChange={(e) => settings && void change({ ...settings, mobileData: e.currentTarget.checked })}
        />
      </label>
      {(error || saveError) && <p className="error">{saveError ?? error}</p>}
      <ul className="list">
        <li>
          <button className="item" onClick={() => nav.push({ kind: "downloads" })}>
            <span className="item-text">
              <span className="item-title">Manage downloads</span>
              <span className="hint">{data ? downloadsStatus(data, null).text : " "}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>
  );
}
