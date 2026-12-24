import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useNav, type SettingsSection } from "../nav";
import { Servers } from "../servers/Servers";
import { listServers } from "../servers/api";
import { PluginsSection } from "../plugins/PluginsSection";
import { onPluginsChanged, type LoadedPlugin } from "../plugins/host";
import { UpdateSection } from "../update/UpdateViews";
import { useUpdates } from "../update/UpdateContext";
import { NowPlayingLinesSettings } from "../info/NowPlayingLines";
import { ScrobblingSection } from "../plugins/ScrobblingSection";
import { DownloadsSettings } from "../downloads/DownloadsSettings";
import { downloadsStatus, useDownloadsOverview } from "../downloads/DownloadsPage";
import { useLoad } from "../library/Lists";
import { usePageReturns } from "../ui/PageFrame";
import { ChevronIcon, DownloadIcon, InfoIcon, PersonIcon, PlaybackIcon, PluginIcon, ServerIcon } from "../ui/icons";
import { PlaybackSettings } from "./PlaybackSettings";
import { kbpsLabel } from "./StreamQuality";

/** The plugins whose settings page holds a sign-in (Settings > Accounts). */
export const ACCOUNT_PLUGINS = ["community", "lastfm"] as const;

const TITLES: Record<SettingsSection, string> = {
  servers: "Servers",
  playback: "Playback",
  downloads: "Downloads",
  plugins: "Plugins",
  accounts: "Accounts",
  about: "About",
};

/** Settings, opened from the avatar on Home: a short index of areas, each a
 *  sub-page one tap deeper, the way Android's own Settings app works. A link
 *  straight to one area (Home's "Add a server") opens its sub-page. */
export function Settings({ section }: { section?: SettingsSection }) {
  if (section) {
    return (
      <section>
        <div className="page-head">
          <h1>{TITLES[section]}</h1>
        </div>
        <SettingsSubPage section={section} />
      </section>
    );
  }
  return (
    <section>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <SettingsIndex />
    </section>
  );
}

function SettingsSubPage({ section }: { section: SettingsSection }) {
  switch (section) {
    case "servers":
      return (
        <div className="pad-x">
          <Servers />
        </div>
      );
    case "playback":
      return <PlaybackSettings />;
    case "downloads":
      return <DownloadsSettings />;
    case "plugins":
      return (
        <>
          <PluginsSection />
          <h2 className="section-title">Send plays to plugins</h2>
          <ScrobblingSection />
          <h2 className="section-title">Now Playing lines</h2>
          <NowPlayingLinesSettings />
        </>
      );
    case "accounts":
      return <AccountsSettings />;
    case "about":
      return <UpdateSection />;
  }
}

/** One row of the index: an icon, the area, and a line on its state. A row
 *  that needs the user's attention says so in the warning colour. */
function IndexRow({ icon, title, summary, warn, section }: { icon: ReactNode; title: string; summary: string; warn?: boolean; section: SettingsSection }) {
  const nav = useNav();
  return (
    <li>
      <button className="item settings-row" onClick={() => nav.push({ kind: "settings", section })}>
        <span className="item-art icon-art">{icon}</span>
        <span className="item-text">
          <span className="item-title">{title}</span>
          <span className={warn ? "hint warn" : "hint"}>{summary}</span>
        </span>
        <span className="settings-chevron">
          <ChevronIcon size={18} />
        </span>
      </button>
    </li>
  );
}

function usePlugins(): LoadedPlugin[] | null {
  const [plugins, setPlugins] = useState<LoadedPlugin[] | null>(null);
  useEffect(() => onPluginsChanged(setPlugins), []);
  return plugins;
}

/** The index. Each summary is read again whenever Settings comes back on
 *  screen, so a change made a level deeper shows at once. */
function SettingsIndex() {
  const returns = usePageReturns();
  const servers = useLoad(listServers, "servers", [returns], true);
  const playback = useLoad(
    () => Promise.all([invoke<number>("stream_quality_get"), invoke<boolean>("plays_report_get")]),
    "playback settings",
    [returns],
    true,
  );
  const downloads = useDownloadsOverview();
  const plugins = usePlugins();
  const updates = useUpdates();

  const serverSummary = (): { text: string; warn: boolean } => {
    if (servers.error) return { text: "Couldn't read the servers", warn: true };
    if (!servers.data) return { text: " ", warn: false };
    if (servers.data.length === 0) return { text: "Add a server", warn: false };
    const failed = servers.data.filter((s) => s.last_sync_error);
    if (failed.length > 0) return { text: `Last sync failed: ${failed.map((s) => s.name).join(", ")}`, warn: true };
    const n = servers.data.length;
    return { text: `${n} ${n === 1 ? "server" : "servers"} · ${servers.data.map((s) => s.name).join(", ")}`, warn: false };
  };

  const playbackSummary = (): { text: string; warn: boolean } => {
    if (playback.error) return { text: "Couldn't read the playback settings", warn: true };
    if (!playback.data) return { text: " ", warn: false };
    const [kbps, reports] = playback.data;
    return { text: `Mobile data: ${kbps === 0 ? "original" : `${kbpsLabel(kbps)} kbps`} · Play reports ${reports ? "on" : "off"}`, warn: false };
  };

  const downloadsSummary = (): { text: string; warn: boolean } => {
    if (downloads.error) return { text: "Couldn't read the downloads", warn: true };
    if (!downloads.data) return { text: " ", warn: false };
    const status = downloadsStatus(downloads.data, null);
    const network = downloads.data.settings.mobileData ? "Wi-Fi and mobile data" : "Wi-Fi only";
    return { text: `${network} · ${status.text}`, warn: status.warn };
  };

  const pluginsSummary = (): { text: string; warn: boolean } => {
    if (!plugins) return { text: " ", warn: false };
    const failed = plugins.filter((p) => p.status.state === "failed");
    if (failed.length > 0) return { text: `Couldn't start: ${failed.map((p) => p.name).join(", ")}`, warn: true };
    return { text: `${plugins.length} installed · Send plays, Now Playing lines`, warn: false };
  };

  const accountsSummary = (): string => {
    const names = (plugins ?? []).filter((p) => (ACCOUNT_PLUGINS as readonly string[]).includes(p.id)).map((p) => p.name);
    return names.length > 0 ? names.join(", ") : " ";
  };

  const aboutSummary = (): { text: string; warn: boolean } => {
    if (updates.available) return { text: `Update available: Vibo ${updates.available.version}`, warn: true };
    if (updates.error) return { text: updates.error.message, warn: true };
    return { text: updates.appVersion ? `Vibo ${updates.appVersion}` : " ", warn: false };
  };

  const s = serverSummary();
  const p = playbackSummary();
  const d = downloadsSummary();
  const g = pluginsSummary();
  const a = aboutSummary();
  return (
    <ul className="list">
      <IndexRow section="servers" icon={<ServerIcon />} title="Servers" summary={s.text} warn={s.warn} />
      <IndexRow section="playback" icon={<PlaybackIcon />} title="Playback" summary={p.text} warn={p.warn} />
      <IndexRow section="downloads" icon={<DownloadIcon />} title="Downloads" summary={d.text} warn={d.warn} />
      <IndexRow section="plugins" icon={<PluginIcon />} title="Plugins" summary={g.text} warn={g.warn} />
      <IndexRow section="accounts" icon={<PersonIcon />} title="Accounts" summary={accountsSummary()} />
      <IndexRow section="about" icon={<InfoIcon />} title="About" summary={a.text} warn={a.warn} />
    </ul>
  );
}

/** Settings > Accounts: the plugins with a sign-in, each opening its own
 *  settings page, where the sign-in is. */
function AccountsSettings() {
  const nav = useNav();
  const plugins = usePlugins();
  if (!plugins) return <p className="hint pad-x">Loading plugins…</p>;
  const accounts = ACCOUNT_PLUGINS.map((id) => plugins.find((p) => p.id === id)).filter((p): p is LoadedPlugin => p != null);
  if (accounts.length === 0) return <p className="hint pad-x">No plugin with an account is installed.</p>;
  return (
    <>
      <p className="hint settings-note">Sign in and out on each one's own page.</p>
      <ul className="list">
        {accounts.map((p) => {
          const ready = p.status.state === "active";
          return (
            <li key={p.id}>
              <button
                className="item settings-row"
                disabled={!ready}
                onClick={() => nav.push({ kind: "pluginSettings", pluginId: p.id })}
              >
                <span className="item-art icon-art">
                  <PersonIcon />
                </span>
                <span className="item-text">
                  <span className="item-title">{p.name}</span>
                  <span className={ready ? "hint" : "hint warn"}>
                    {ready ? (p.id === "community" ? "GitHub sign-in, for publishing and likes" : "Your Last.fm account, for scrobbling") : "Not running. See Plugins"}
                  </span>
                </span>
                <span className="settings-chevron">
                  <ChevronIcon size={18} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
