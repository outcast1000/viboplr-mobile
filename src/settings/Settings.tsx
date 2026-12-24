import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Servers } from "../servers/Servers";
import { PluginsSection } from "../plugins/PluginsSection";
import { UpdateSection } from "../update/UpdateViews";
import { NowPlayingLinesSettings } from "../info/NowPlayingLines";
import { ScrobblingSection } from "../plugins/ScrobblingSection";
import { DownloadsSettings } from "../downloads/DownloadsSettings";
import { usePlayback } from "../player/PlayerContext";
import { StreamQuality } from "./StreamQuality";

/** Settings, opened from the avatar on Home. Accounts (Last.fm, Community)
 *  and data use join it later. About holds the version and app updates. */
export function Settings() {
  return (
    <section>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <h2 className="section-title">Servers</h2>
      <div className="pad-x">
        <Servers />
      </div>
      <h2 className="section-title">Listening</h2>
      <StreamQuality />
      <ReportPlays />
      <RadioHost />
      <h2 className="section-title">Downloads</h2>
      <DownloadsSettings />
      <h2 className="section-title">Send plays to plugins</h2>
      <ScrobblingSection />
      <h2 className="section-title">Now Playing lines</h2>
      <NowPlayingLinesSettings />
      <h2 className="section-title">Plugins</h2>
      <PluginsSection />
      <h2 className="section-title">About</h2>
      <UpdateSection />
    </section>
  );
}

/** "Tell me about this song" by itself, for each song (also on Now Playing). */
function RadioHost() {
  const p = usePlayback();
  return (
    <div className="setting">
      <label className="setting-row">
        <span className="setting-text">
          <span className="item-title">Radio host</span>
          <span className="hint">
            A few seconds into each song, a voice says what it is and what Genius or Last.fm knows about it, over the music, also with
            the screen off. A song you heard about in the last week plays without it.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={p.state?.radioHost ?? false}
          disabled={!p.state}
          onChange={(e) => void p.setRadioHost(e.currentTarget.checked)}
        />
      </label>
    </div>
  );
}

/** Whether the playback service tells the server a play counted. Off by default. */
function ReportPlays() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<boolean>("plays_report_get")
      .then(setEnabled)
      .catch((e) => {
        console.error("reading the play-report setting failed", e);
        setError(String(e));
      });
  }, []);

  async function change(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await invoke("plays_report_set", { enabled: next });
      setEnabled(next);
    } catch (e) {
      console.error(`turning play reports ${next ? "on" : "off"} failed`, e);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setting">
      <label className="setting-row">
        <span className="setting-text">
          <span className="item-title">Report plays to your servers</span>
          <span className="hint">
            When a play counts (half the track or 4 minutes), tell the server it was played, so its play counts and recently
            played stay up to date. Plays that can't be sent wait until the phone is back online.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={enabled ?? false}
          disabled={enabled == null || busy}
          onChange={(e) => void change(e.currentTarget.checked)}
        />
      </label>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
