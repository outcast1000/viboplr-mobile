// The plugins' Now Playing lines (`api.nowPlayingInfo`): short facts about
// the playing song under its title, each one switched on or off in Settings.
// Mobile's own, after the desktop's hooks/useNowPlayingInfo.ts and
// components/NowPlayingInfoCycler.tsx: a phone has room to show the lines the
// user chose one under another, so they don't cycle.

import { useEffect, useState } from "react";
import { events } from "../plugins/events";
import { onPluginsChanged } from "../plugins/host";

const STORE_KEY = "vibo.nowPlayingLines";

export interface NowPlayingLine {
  key: string;
  pluginId: string;
  itemId: string;
  label: string;
  priority: number;
  defaultEnabled: boolean;
}

function readChoices(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch (e) {
    console.error("reading the Now Playing line choices failed", e);
    return {};
  }
}

/** Whether a line shows: the user's choice, else the plugin's default. Pure — tested. */
export function lineEnabled(line: Pick<NowPlayingLine, "key" | "defaultEnabled">, choices: Record<string, boolean>): boolean {
  return choices[line.key] ?? line.defaultEnabled;
}

export function setLineEnabled(key: string, enabled: boolean) {
  const choices = { ...readChoices(), [key]: enabled };
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(choices));
  } catch (e) {
    console.error("saving the Now Playing line choices failed", e);
  }
  for (const fn of choiceListeners) fn();
}

const choiceListeners = new Set<() => void>();

function registeredLines(): NowPlayingLine[] {
  return events
    .nowPlayingLines()
    .map(({ pluginId, itemId, descriptor }) => ({
      key: `${pluginId}:${itemId}`,
      pluginId,
      itemId,
      label: typeof descriptor.label === "string" ? descriptor.label : itemId,
      priority: typeof descriptor.priority === "number" ? descriptor.priority : 500,
      defaultEnabled: descriptor.defaultEnabled === true,
    }))
    .sort((a, b) => a.priority - b.priority);
}

/** The registered lines, by priority, kept current as plugins start and stop. */
export function useNowPlayingLines(): { lines: NowPlayingLine[]; choices: Record<string, boolean> } {
  const [lines, setLines] = useState(registeredLines);
  const [choices, setChoices] = useState(readChoices);
  useEffect(() => onPluginsChanged(() => setLines(registeredLines())), []);
  useEffect(() => {
    const fn = () => setChoices(readChoices());
    choiceListeners.add(fn);
    return () => {
      choiceListeners.delete(fn);
    };
  }, []);
  return { lines, choices };
}

type LineState = { kind: "ok"; text: string } | { kind: "error"; label: string };

/** The lines for the playing song, fetched once per song. */
export function NowPlayingLines({ track }: { track: Record<string, unknown> | null }) {
  const { lines, choices } = useNowPlayingLines();
  const on = lines.filter((l) => lineEnabled(l, choices));
  const [states, setStates] = useState<Record<string, LineState>>({});
  const songKey = track ? `${String(track.artist_name ?? "")}\u0000${String(track.title ?? "")}` : "";
  const onKey = on.map((l) => l.key).join(",");

  useEffect(() => {
    setStates({});
    if (!track) return;
    let live = true;
    for (const line of on) {
      const fetch = events.nowPlayingLines().find((l) => l.pluginId === line.pluginId && l.itemId === line.itemId)?.fetch;
      if (!fetch) continue;
      Promise.resolve(fetch(track))
        .then((r) => {
          const res = (r ?? {}) as { status?: string; text?: unknown };
          if (!live) return;
          if (res.status === "ok" && typeof res.text === "string" && res.text) {
            setStates((s) => ({ ...s, [line.key]: { kind: "ok", text: res.text as string } }));
          } else if (res.status === "error") {
            setStates((s) => ({ ...s, [line.key]: { kind: "error", label: line.label } }));
          }
        })
        .catch((e) => {
          console.error(`[plugin:${line.pluginId}] Now Playing line "${line.itemId}" failed`, e);
          if (live) setStates((s) => ({ ...s, [line.key]: { kind: "error", label: line.label } }));
        });
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songKey, onKey]);

  const shown = on.map((l) => states[l.key]).filter((s): s is LineState => s != null);
  if (!track || on.length === 0) return null;
  // Room for every line switched on, answered or not: the answers take a
  // second or so, and the controls below must not jump when they land.
  return (
    <div className="np-lines" style={{ minHeight: `calc(${on.length} * (var(--np-line) + 2px))` }}>
      {shown.map((s, i) =>
        s.kind === "ok" ? (
          <p key={i} className="hint">
            {s.text}
          </p>
        ) : (
          <p key={i} className="hint warn">
            Couldn't load “{s.label}”
          </p>
        ),
      )}
    </div>
  );
}

/** Settings → Now Playing: one switch per line the plugins offer. */
export function NowPlayingLinesSettings() {
  const { lines, choices } = useNowPlayingLines();
  if (lines.length === 0) return <p className="hint pad-x">No plugin offers a Now Playing line.</p>;
  return (
    <div className="setting">
      {lines.map((l) => (
        <label key={l.key} className="setting-row np-line-setting">
          <span className="setting-text">
            <span className="item-title">{l.label}</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={lineEnabled(l, choices)}
            onChange={(e) => setLineEnabled(l.key, e.currentTarget.checked)}
          />
        </label>
      ))}
    </div>
  );
}
