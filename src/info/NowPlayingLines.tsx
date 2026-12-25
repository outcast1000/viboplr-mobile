// The plugins' Now Playing lines (`api.nowPlayingInfo`): short facts about
// the playing song under its title, each one switched on or off in Settings.
// Mobile's own, after the desktop's hooks/useNowPlayingInfo.ts and
// components/NowPlayingInfoCycler.tsx: a phone has room to show the lines the
// user chose one under another, so they don't cycle.

import { useEffect, useRef, useState } from "react";
import { getAnswers, isFresh, putAnswer } from "../plugins/answers";
import { events } from "../plugins/events";
import { onPluginsChanged, pluginsHaveStarted, pluginsStarted } from "../plugins/host";
import { recordPluginError } from "../plugins/pluginErrors";
import { expiredAccounts } from "../plugins/accounts";
import { useAccounts } from "../settings/Accounts";
import { useNav } from "../nav";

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

/** The lines registered last run (kept by the core), so Now Playing reserves
 *  their space, and shows their kept answers, before the plugins have
 *  started. Read once, at app start (`preloadNowPlayingLines`). */
let keptLines: NowPlayingLine[] = [];
let keptLinesRead: Promise<void> | null = null;
const keptLinesListeners = new Set<() => void>();

/** Start reading the lines registered last run. PluginHost calls it as the app
 *  starts, so the list is there before anyone opens Now Playing. */
export function preloadNowPlayingLines(): Promise<void> {
  keptLinesRead ??= getAnswers<NowPlayingLine[]>("np_lines", ["registered"])
    .then((rows) => {
      const list = rows[0]?.value;
      keptLines = Array.isArray(list) ? list.filter((l) => l && typeof l.key === "string" && typeof l.label === "string") : [];
      for (const fn of keptLinesListeners) fn();
    })
    .catch((e) => console.error("reading the Now Playing lines kept from last run failed", e));
  // Once every plugin has started, what they registered is the list to keep.
  void pluginsStarted().then(() => {
    const lines = registeredLines();
    keptLines = lines;
    putAnswer("np_lines", "registered", lines);
  });
  return keptLinesRead;
}

/** The lines to draw: those registered, and, while the plugins are still
 *  starting, last run's lines that haven't registered yet. By priority.
 *  Pure — tested. */
export function mergeLines(live: NowPlayingLine[], kept: NowPlayingLine[], started: boolean): NowPlayingLine[] {
  if (started) return live;
  const have = new Set(live.map((l) => l.key));
  return [...live, ...kept.filter((l) => !have.has(l.key))].sort((a, b) => a.priority - b.priority);
}

function currentLines(): NowPlayingLine[] {
  return mergeLines(registeredLines(), keptLines, pluginsHaveStarted());
}

/** The lines, by priority, kept current as plugins start and stop; `live` is
 *  the keys of those registered now (they can be asked). */
export function useNowPlayingLines(): { lines: NowPlayingLine[]; live: string; choices: Record<string, boolean> } {
  const [lines, setLines] = useState(currentLines);
  const [live, setLive] = useState(() => registeredLines().map((l) => l.key).join(","));
  const [choices, setChoices] = useState(readChoices);
  useEffect(() => {
    const update = () => {
      setLines(currentLines());
      setLive(registeredLines().map((l) => l.key).join(","));
    };
    keptLinesListeners.add(update);
    const off = onPluginsChanged(update);
    // The last plugin's start doesn't change the list, but ends the wait for
    // last run's lines.
    void pluginsStarted().then(update);
    return () => {
      keptLinesListeners.delete(update);
      off();
    };
  }, []);
  useEffect(() => {
    const fn = () => setChoices(readChoices());
    choiceListeners.add(fn);
    return () => {
      choiceListeners.delete(fn);
    };
  }, []);
  return { lines, live, choices };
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

/** One entry of the lines area. */
export type ShownLine = { kind: "text"; text: string } | { kind: "offline" } | { kind: "signIn"; pluginId: string; label: string };

/** What the lines area shows: each answered line in order, and, when the
 *  phone is offline and some line has no answer, one line that says so in
 *  place of an error per line. A line that failed otherwise shows nothing
 *  (the plugin's list in Settings has the error). A plugin whose sign-in
 *  expired (`expired`: plugin id to its account's label) shows one "Sign in
 *  again" line in place of all its lines (#12). Pure — tested. */
export function linesToShow(
  lines: Pick<NowPlayingLine, "key" | "pluginId">[],
  states: Record<string, { text: string } | { failed: true } | undefined>,
  offline: boolean,
  expired: Record<string, string> = {},
): ShownLine[] {
  const out: ShownLine[] = [];
  const prompted = new Set<string>();
  let missing = false;
  for (const line of lines) {
    const label = expired[line.pluginId];
    if (label != null) {
      if (!prompted.has(line.pluginId)) out.push({ kind: "signIn", pluginId: line.pluginId, label });
      prompted.add(line.pluginId);
      continue;
    }
    const st = states[line.key];
    if (st && "text" in st) out.push({ kind: "text", text: st.text });
    else missing = true;
  }
  if (offline && missing) out.push({ kind: "offline" });
  return out;
}

/** A kept answer younger than this is drawn and not asked again. */
export const LINE_FRESH_MS = 10 * 60_000;

/** The answers in hand, per line and song (`answerKey`), with when they were
 *  fetched: given this run, or read back from the core's store, where every
 *  answer is kept. A song played again shows its lines at once, and a failed
 *  ask falls back to the earlier answer. */
const REMEMBER = 300;
const remembered = new Map<string, { text: string; at: number }>();
function remember(key: string, text: string, at: number) {
  remembered.delete(key);
  remembered.set(key, { text, at });
  if (remembered.size > REMEMBER) remembered.delete(remembered.keys().next().value as string);
}

/** Where a line's answer for a song is kept. Pure — tested. */
export function answerKey(lineKey: string, songKey: string): string {
  return `${lineKey}\u0000${songKey}`;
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
  const { lines, live: liveKey, choices } = useNowPlayingLines();
  const on = lines.filter((l) => lineEnabled(l, choices));
  const [states, setStates] = useState<Record<string, LineState>>({});
  const statesRef = useRef(states);
  statesRef.current = states;
  const online = useOnline();
  const accounts = useAccounts();
  const expired = expiredAccounts(accounts.accounts, accounts.started);
  const nav = useNav();
  const songKey = track ? `${String(track.artist_name ?? "")}\u0000${String(track.title ?? "")}` : "";
  const onKey = on.map((l) => l.key).join(",");
  /** Asks the lines whose plugin has registered since this song's asks went
   *  out (set by the song's effect). */
  const askNewRef = useRef<() => void>(() => {});
  /** Asks one plugin's lines again (its sign-in came back; set by the song's effect). */
  const askPluginRef = useRef<(pluginId: string) => void>(() => {});

  useEffect(() => {
    const first: Record<string, LineState> = {};
    for (const line of on) {
      const known = remembered.get(answerKey(line.key, songKey));
      if (known) first[line.key] = { text: known.text };
    }
    setStates(first);
    if (!track) return;
    let live = true;
    const timers: number[] = [];
    // The lines asked for this song: a plugin registering later is asked
    // then, without asking again the ones already on their way.
    const asked = new Set<string>();
    let read = false;

    const ask = (line: NowPlayingLine, attempts: number) => {
      const fetch = events.nowPlayingLines().find((l) => l.pluginId === line.pluginId && l.itemId === line.itemId)?.fetch;
      if (!fetch) return;
      asked.add(line.key);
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
            const key = answerKey(line.key, songKey);
            remember(key, res.text, Date.now());
            putAnswer("np_line", key, res.text);
            setStates((s) => ({ ...s, [line.key]: { text: res.text as string } }));
          } else if (res.status === "error") {
            failed(typeof res.message === "string" && res.message ? res.message : "the plugin answered with an error");
          }
        })
        .catch(failed);
    };

    // What memory doesn't have comes from the store first; then each line
    // without a fresh answer is asked.
    const askStale = () => {
      const now = Date.now();
      for (const line of on) {
        if (asked.has(line.key)) continue;
        const known = remembered.get(answerKey(line.key, songKey));
        if (!known || !isFresh(known.at / 1000, LINE_FRESH_MS, now)) ask(line, 0);
      }
    };
    const unread = on.map((l) => answerKey(l.key, songKey)).filter((k) => !remembered.has(k));
    getAnswers<string>("np_line", unread)
      .then((rows) => {
        if (!live) return;
        const found: Record<string, LineState> = {};
        for (const row of rows) {
          const line = on.find((l) => answerKey(l.key, songKey) === row.key);
          if (!line || typeof row.value !== "string" || !row.value) continue;
          remember(row.key, row.value, row.fetchedAt * 1000);
          found[line.key] = { text: row.value };
        }
        // An answer that came in meanwhile is newer than the kept one.
        setStates((s) => ({ ...found, ...Object.fromEntries(Object.entries(s).filter(([, v]) => "text" in v)) }));
      })
      .catch((e) => console.error("reading the kept Now Playing lines failed", e))
      .finally(() => {
        read = true;
        if (live) askStale();
      });
    askNewRef.current = () => {
      if (live && read) askStale();
    };
    askPluginRef.current = (pluginId) => {
      if (!live) return;
      for (const line of on) if (line.pluginId === pluginId) ask(line, 0);
    };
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

  // A plugin registered its lines: ask those, and only those.
  useEffect(() => askNewRef.current(), [liveKey]);

  // A sign-in that came back: its plugin's lines may have stopped retrying
  // while it was expired, so ask them again.
  const expiredKey = Object.keys(expired).sort().join(",");
  const expiredBefore = useRef(expiredKey);
  useEffect(() => {
    const now = new Set(expiredKey ? expiredKey.split(",") : []);
    for (const id of expiredBefore.current ? expiredBefore.current.split(",") : []) if (!now.has(id)) askPluginRef.current(id);
    expiredBefore.current = expiredKey;
  }, [expiredKey]);

  if (!track || on.length === 0) return null;
  const shown = linesToShow(on, states, !online, expired);
  // Room for every line switched on, answered or not: the answers take a
  // second or so, and the controls below must not jump when they land.
  return (
    <div className="np-lines" style={{ minHeight: `calc(${on.length} * (var(--np-line) + 2px))` }}>
      {shown.map((s, i) =>
        s.kind === "text" ? (
          <p key={i} className="hint">
            {s.text}
          </p>
        ) : s.kind === "signIn" ? (
          <button key={i} className="hint np-sign-in" onClick={() => nav.push({ kind: "account", pluginId: s.pluginId })}>
            Sign in to {s.label} again
          </button>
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
