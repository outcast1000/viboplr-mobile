import { useEffect, useState } from "react";
import { onPluginsChanged, type LoadedPlugin } from "./host";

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
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  useEffect(() => onPluginsChanged(setPlugins), []);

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
          </li>
        );
      })}
    </ul>
  );
}
