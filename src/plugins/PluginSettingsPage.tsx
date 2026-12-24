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
  const playback = usePlayback();
  const [plugin, setPlugin] = useState<LoadedPlugin | null>(null);
  const [view, setView] = useState<PluginViewData | undefined>(undefined);
  useEffect(() => onPluginsChanged((all) => setPlugin(all.find((p) => p.id === pluginId) ?? null)), [pluginId]);
  const panelId = (plugin?.rules.manifest.contributes?.settingsPanel as { id?: string } | undefined)?.id;
  useEffect(() => {
    if (!panelId) return;
    return onPluginView(pluginId, panelId, (data) => setView(data as PluginViewData | undefined));
  }, [pluginId, panelId]);

  return (
    <section>
      <div className="page-head">
        <h1>{plugin?.name ?? pluginId}</h1>
      </div>
      <div className="pad-x">
        {!plugin ? (
          <SkeletonText lines={4} />
        ) : plugin.status.state !== "active" ? (
          <p className="error">This plugin isn't running, so its settings can't be shown.</p>
        ) : !view ? (
          <p className="hint">The plugin hasn't drawn its settings yet.</p>
        ) : (
          <PluginView
            node={view}
            onAction={(actionId, data) => {
              events.runAction(pluginId, actionId, data ?? {}).catch((e) => {
                console.error(`[plugin:${pluginId}] action "${actionId}" failed`, e);
                playback.showNotice({ kind: "error", text: `${plugin.name}: ${e instanceof Error ? e.message : String(e)}` });
              });
            }}
          />
        )}
      </div>
    </section>
  );
}
