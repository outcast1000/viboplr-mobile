import { useEffect, useState } from "react";
import { usePlayback } from "../player/PlayerContext";
import type { PluginViewData } from "../types/plugin";
import { events } from "./events";
import { onPluginsChanged, onPluginView, type LoadedPlugin } from "./host";
import { PluginView } from "./view/PluginView";
import { SkeletonText } from "../ui/Skeleton";

/** A plugin's own screen (manifest `contributes.sidebarItems`; only Live Radio
 *  has one on mobile): the view it draws with `ui.setViewData`. */
export function PluginViewPage({ pluginId, viewId, title }: { pluginId: string; viewId: string; title: string }) {
  const playback = usePlayback();
  const [plugin, setPlugin] = useState<LoadedPlugin | null>(null);
  const [view, setView] = useState<PluginViewData | undefined>(undefined);
  useEffect(() => onPluginsChanged((all) => setPlugin(all.find((p) => p.id === pluginId) ?? null)), [pluginId]);
  useEffect(() => onPluginView(pluginId, viewId, (data) => setView(data as PluginViewData | undefined)), [pluginId, viewId]);
  return (
    <section>
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <div className="pad-x">
        {plugin && plugin.status.state !== "active" ? (
          <p className="error">
            {title} isn't running{plugin.status.state === "failed" ? `: ${plugin.status.error}` : ""}.
          </p>
        ) : !plugin || !view ? (
          <SkeletonText lines={6} />
        ) : (
          <PluginView
            node={view}
            onAction={(actionId, data) => {
              events.runAction(pluginId, actionId, data ?? {}).catch((e) => {
                console.error(`[plugin:${pluginId}] action "${actionId}" failed`, e);
                playback.showNotice({ kind: "error", text: `${title}: ${e instanceof Error ? e.message : String(e)}` });
              });
            }}
          />
        )}
      </div>
    </section>
  );
}
