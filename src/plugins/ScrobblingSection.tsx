import { useEffect, useState } from "react";
import { describeScrobblerStatus, scrobblerAccepts, scrobblerStatusFor } from "../utils/scrobblers";
import { events } from "./events";
import { onPluginsChanged, type LoadedPlugin } from "./host";
import { onScrobbleChanged, scrobbleDefaults, scrobbleSettings, scrobblerStatuses, setScrobblerOn } from "./scrobble";

/** "3 min ago" for the status lines. */
function ago(thenMs: number): string {
  const mins = Math.round((Date.now() - thenMs) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** Settings → Send plays to plugins: one switch per scrobbler plugin, and what
 *  happened to its last play (desktop components/ScrobblingSettings.tsx, the
 *  plugin rows; mobile's history always records every play). */
export function ScrobblingSection() {
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  const [, setTick] = useState(0);
  useEffect(() => onPluginsChanged(setPlugins), []);
  useEffect(() => onScrobbleChanged(() => setTick((t) => t + 1)), []);

  const listening = new Set(events.listeners("trackScrobbled"));
  const scrobblers = plugins.filter((p) => listening.has(p.id) || p.rules.manifest.contributes?.scrobbler);
  if (scrobblers.length === 0) return <p className="hint pad-x">No plugin takes plays.</p>;

  const settings = scrobbleSettings();
  const defaults = scrobbleDefaults();
  const statuses = scrobblerStatuses();
  return (
    <div className="setting">
      {scrobblers.map((p) => {
        const on = scrobblerAccepts(settings, p.id, false, defaults);
        const line = describeScrobblerStatus(scrobblerStatusFor(statuses, p.id), ago);
        const running = listening.has(p.id);
        return (
          <div key={p.id} className="scrobbler">
            <label className="setting-row">
              <span className="setting-text">
                <span className="item-title">{p.name}</span>
                <span className={line.tone === "error" ? "hint error" : line.tone === "warning" ? "hint warn" : "hint"}>
                  {running ? line.text : "Not running, so it gets no plays. See Plugins below."}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={on}
                onChange={(e) => setScrobblerOn(p.id, e.currentTarget.checked)}
              />
            </label>
          </div>
        );
      })}
      <p className="hint">Plays counted while the app was in the background are sent when you next open it.</p>
    </div>
  );
}
