import { useEffect, useState } from "react";
import { usePlayback } from "../player/PlayerContext";
import type { PluginViewData } from "../types/plugin";
import { events } from "./events";
import { onPluginsChanged, onPluginView, type LoadedPlugin } from "./host";
import { PluginView } from "./view/PluginView";
import { SkeletonText } from "../ui/Skeleton";

/** A plugin's own settings screen (manifest `contributes.settingsPanel`): the
 *  view it draws with `ui.setViewData`, whose buttons reach its
 *  `ui.onAction` handlers. Community's sign-in lives here. */
export function PluginSettingsPage({ pluginId }: { pluginId: string }) {
  const plugin = useLoadedPlugin(pluginId);
  return (
    <section>
      <div className="page-head">
        <h1>{plugin?.name ?? pluginId}</h1>
      </div>
      <div className="pad-x">
        <PluginPanel pluginId={pluginId} />
      </div>
    </section>
  );
}

/** One loaded plugin, kept current; null until it has loaded. */
export function useLoadedPlugin(pluginId: string): LoadedPlugin | null {
  const [plugin, setPlugin] = useState<LoadedPlugin | null>(null);
  useEffect(() => onPluginsChanged((all) => setPlugin(all.find((p) => p.id === pluginId) ?? null)), [pluginId]);
  return plugin;
}

/** The plugin's settings panel, drawn as it sends it (also under an
 *  account's header, Settings > Accounts). */
export function PluginPanel({ pluginId }: { pluginId: string }) {
  const playback = usePlayback();
  const plugin = useLoadedPlugin(pluginId);
  const [view, setView] = useState<PluginViewData | undefined>(undefined);
  const panelId = (plugin?.rules.manifest.contributes?.settingsPanel as { id?: string } | undefined)?.id;
  useEffect(() => {
    if (!panelId) return;
    return onPluginView(pluginId, panelId, (data) => setView(data as PluginViewData | undefined));
  }, [pluginId, panelId]);

  if (!plugin) return <SkeletonText lines={4} />;
  if (plugin.status.state !== "active") return <p className="error">This plugin isn't running, so its settings can't be shown.</p>;
  if (!panelId) return null;
  if (!view) return <p className="hint">The plugin hasn't drawn its settings yet.</p>;
  return (
    <PluginView
      node={view}
      onAction={(actionId, data) => {
        events.runAction(pluginId, actionId, data ?? {}).catch((e) => {
          console.error(`[plugin:${pluginId}] action "${actionId}" failed`, e);
          playback.showNotice({ kind: "error", text: `${plugin.name}: ${e instanceof Error ? e.message : String(e)}` });
        });
      }}
    />
  );
}
