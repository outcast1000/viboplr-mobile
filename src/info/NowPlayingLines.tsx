// The plugins' Now Playing lines (`api.nowPlayingInfo`): short facts about
// the playing song under its title, each one switched on or off in Settings.
// Mobile's own, after the desktop's hooks/useNowPlayingInfo.ts and
// components/NowPlayingInfoCycler.tsx: a phone has room to show the lines the
// user chose one under another, so they don't cycle.

import { useEffect, useRef, useState } from "react";
import { events } from "../plugins/events";
import { onPluginsChanged } from "../plugins/host";
import { recordPluginError } from "../plugins/pluginErrors";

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

/** A line's answer for the playing song: its text, or none yet (asking, or
 *  failed: a failure leaves the line's reserved space blank). */
type LineState = { text: string } | { failed: true; attempts: number };

/** After a failure, ask again this long after each try; then stop until the
 *  connection comes back or the song changes. */
export const RETRY_MS = [5_000, 20_000, 60_000];

/** How long to wait before try number `attempts + 1`, or null to stop. Pure — tested. */
export function retryDelay(attempts: number): number | null {
  return RETRY_MS[attempts - 1] ?? null;
}

/** What the lines area shows: each answered line in order, and, when the
 *  phone is offline and some line has no answer, one line that says so in
 *  place of an error per line. A line that failed otherwise shows nothing
 *  (the plugin's list in Settings has the error). Pure — tested. */
export function linesToShow(
  keys: string[],
  states: Record<string, { text: string } | { failed: true } | undefined>,
  offline: boolean,
): ({ kind: "text"; text: string } | { kind: "offline" })[] {
  const out: ({ kind: "text"; text: string } | { kind: "offline" })[] = [];
  let missing = false;
  for (const k of keys) {
    const st = states[k];
    if (st && "text" in st) out.push({ kind: "text", text: st.text });
    else missing = true;
  }
  if (offline && missing) out.push({ kind: "offline" });
  return out;
}

/** The answers given this run, per line and song: a song played again shows
 *  its lines at once, and a failed ask falls back to the earlier answer. */
const REMEMBER = 300;
const remembered = new Map<string, string>();
function remember(key: string, text: string) {
  remembered.delete(key);
  remembered.set(key, text);
  if (remembered.size > REMEMBER) remembered.delete(remembered.keys().next().value as string);
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

/** The lines for the playing song, asked once per song. A failure is the
 *  plugin's, not the user's: it's logged and listed under Settings >
 *  Plugins, the line keeps an earlier answer or stays blank, and it's asked
 *  again a few times, and when the connection comes back (#12). */
export function NowPlayingLines({ track }: { track: Record<string, unknown> | null }) {
  const { lines, choices } = useNowPlayingLines();
  const on = lines.filter((l) => lineEnabled(l, choices));
  const [states, setStates] = useState<Record<string, LineState>>({});
  const statesRef = useRef(states);
  statesRef.current = states;
  const online = useOnline();
  const songKey = track ? `${String(track.artist_name ?? "")}\u0000${String(track.title ?? "")}` : "";
  const onKey = on.map((l) => l.key).join(",");

  useEffect(() => {
    const first: Record<string, LineState> = {};
    for (const line of on) {
      const known = remembered.get(`${line.key}\u0000${songKey}`);
      if (known) first[line.key] = { text: known };
    }
    setStates(first);
    if (!track) return;
    let live = true;
    const timers: number[] = [];

    const ask = (line: NowPlayingLine, attempts: number) => {
      const fetch = events.nowPlayingLines().find((l) => l.pluginId === line.pluginId && l.itemId === line.itemId)?.fetch;
      if (!fetch) return;
      const failed = (error: unknown) => {
        if (!live) return;
        recordPluginError(line.pluginId, `Now Playing line "${line.label}" for "${String(track.title ?? "")}"`, error);
        const tries = attempts + 1;
        // An earlier answer stays on screen; a blank line stays blank.
        setStates((s) => (s[line.key] && "text" in s[line.key] ? s : { ...s, [line.key]: { failed: true, attempts: tries } }));
        const wait = retryDelay(tries);
        if (wait != null) timers.push(window.setTimeout(() => live && ask(line, tries), wait));
      };
      Promise.resolve(fetch(track))
        .then((r) => {
          const res = (r ?? {}) as { status?: string; text?: unknown; message?: unknown };
          if (!live) return;
          if (res.status === "ok" && typeof res.text === "string" && res.text) {
            remember(`${line.key}\u0000${songKey}`, res.text);
            setStates((s) => ({ ...s, [line.key]: { text: res.text as string } }));
          } else if (res.status === "error") {
            failed(typeof res.message === "string" && res.message ? res.message : "the plugin answered with an error");
          }
        })
        .catch(failed);
    };

    for (const line of on) ask(line, 0);
    // Back online: ask again whatever has no answer yet.
    const again = () => {
      for (const line of on) {
        const st = statesRef.current[line.key];
        if (!st || !("text" in st)) ask(line, 0);
      }
    };
    window.addEventListener("online", again);
    return () => {
      live = false;
      timers.forEach((t) => window.clearTimeout(t));
      window.removeEventListener("online", again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songKey, onKey]);

  if (!track || on.length === 0) return null;
  const shown = linesToShow(
    on.map((l) => l.key),
    states,
    !online,
  );
  // Room for every line switched on, answered or not: the answers take a
  // second or so, and the controls below must not jump when they land.
  return (
    <div className="np-lines" style={{ minHeight: `calc(${on.length} * (var(--np-line) + 2px))` }}>
      {shown.map((s, i) =>
        s.kind === "text" ? (
          <p key={i} className="hint">
            {s.text}
          </p>
        ) : (
          <p key={i} className="hint">
            You're offline. These come back with the connection.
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
