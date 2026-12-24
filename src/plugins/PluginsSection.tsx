import { useEffect, useState } from "react";
import { useNav } from "../nav";
import { usePlayback } from "../player/PlayerContext";
import { onPluginsChanged, type LoadedPlugin } from "./host";
import { onPluginUpdates, pluginUpdateState, updatePlugin } from "./selfUpdate";
import { onPluginErrors, pluginErrors } from "./pluginErrors";

function statusText(p: LoadedPlugin): string {
  switch (p.status.state) {
    case "active":
      return `Running · started in ${p.status.activateMs} ms`;
    case "failed":
      return `Couldn't start: ${p.status.error}`;
    case "desktop-only":
      return "Desktop only: nothing it does works on a phone";
    case "not-a-worker-plugin":
      return "Not supported on mobile (it doesn't use the worker runtime)";
  }
}

/** Settings → Plugins: each plugin, whether it runs, and what mobile denied it
 *  (design doc: a plugin's Settings page lists what was denied). */
export function PluginsSection() {
  const nav = useNav();
  const playback = usePlayback();
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  const [, setTick] = useState(0);
  useEffect(() => onPluginsChanged(setPlugins), []);
  useEffect(() => onPluginUpdates(() => setTick((t) => t + 1)), []);
  useEffect(() => onPluginErrors(() => setTick((t) => t + 1)), []);

  if (plugins.length === 0) return <p className="hint pad-x">Loading plugins…</p>;
  return (
    <ul className="pad-x">
      {plugins.map((p) => {
        const denied = [...p.rules.deniedContributes, ...p.rules.deniedPermissions];
        return (
          <li key={p.id} className="server">
            <div className="server-head">
              <strong>{p.name}</strong>
              <span className="hint">{[p.version && `v${p.version}`, p.builtin ? "built in" : "updated"].filter(Boolean).join(" · ")}</span>
            </div>
            <div className={p.status.state === "failed" ? "error" : "hint"}>{statusText(p)}</div>
            {denied.length > 0 && <div className="hint">Not available on mobile: {denied.join(", ")}</div>}
            {(() => {
              const u = pluginUpdateState(p.id);
              return u.line && <div className={u.error ? "error" : "hint"}>{u.line}</div>;
            })()}
            <RecentErrors pluginId={p.id} />
            <div className="actions">
              {p.rules.manifest.contributes?.settingsPanel != null && p.status.state === "active" && (
                <button className="secondary small-btn" onClick={() => nav.push({ kind: "pluginSettings", pluginId: p.id })}>
                  Settings
                </button>
              )}
              {typeof p.rules.manifest.updateUrl === "string" && (
                <button
                  className="secondary small-btn"
                  disabled={pluginUpdateState(p.id).busy}
                  onClick={() => void updatePlugin(p.id, (text, kind) => playback.showNotice({ kind, text }), true)}
                >
                  {pluginUpdateState(p.id).busy ? "Checking…" : "Check for update"}
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** What failed in the plugin lately (#12): the screens leave out information
 *  that couldn't load, so its errors are listed here instead. */
function RecentErrors({ pluginId }: { pluginId: string }) {
  const [open, setOpen] = useState(false);
  const list = pluginErrors(pluginId);
  if (list.length === 0) return null;
  return (
    <div className="plugin-errors">
      <button className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide" : "Show"} {list.length} recent {list.length === 1 ? "error" : "errors"}
      </button>
      {open && (
        <ul className="plugin-error-list">
          {list.map((e, i) => (
            <li key={i}>
              <span className="hint">
                {new Date(e.at).toLocaleTimeString()} · {e.what}
              </span>
              <span className="error">{e.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
