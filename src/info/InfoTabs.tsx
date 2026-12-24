// Information about an album, artist or song: one tab per information type
// the plugins (and the built-in "Your server" lyrics) provide. Mobile's own,
// after the desktop's components/InformationSections.tsx, on the copied
// hooks/useInformationTypes.ts and utils/infoFetchChain.ts. A type with
// nothing to show is left out; a lookup in flight says who it is asking.

import { useEffect, useMemo, useRef, useState } from "react";
import { useInformationTypes } from "../hooks/useInformationTypes";
import { usePlayback } from "../player/PlayerContext";
import { events } from "../plugins/events";
import { infoTypesVersion, invokeInfoFetch, onInfoTypesSynced, pluginNames, providerPlugin } from "../plugins/information";
import { PluginView } from "../plugins/view/PluginView";
import { recordPluginError } from "../plugins/pluginErrors";
import type { DisplayKind, InfoEntity, InfoSection, LyricsData, TitleLineData } from "../types/informationTypes";
import type { PluginViewData } from "../types/plugin";
import { formatCompactCount } from "../utils/formatCount";
import { SkeletonText } from "../ui/Skeleton";
import { currentSyncedLineIndex, parseLrc } from "../utils/lyrics";

/** Drawn under the title, not as a tab. */
const TITLE_LINE_KINDS: DisplayKind[] = ["title_line"];

/** When the plugins' types are synced again, read the tabs again in place:
 *  what's drawn stays until the new read replaces it, so nothing blinks out
 *  and back (#12). */
function useReloadOnTypesSynced(reload: () => unknown) {
  const [v, setV] = useState(infoTypesVersion);
  useEffect(() => onInfoTypesSynced(() => setV(infoTypesVersion())), []);
  const first = useRef(v);
  useEffect(() => {
    if (v !== first.current) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v]);
}

/** The tree a `plugin_view` value holds: itself, or its `view` (desktop
 *  renderers/PluginViewSection.tsx `pluginViewTree`). Pure — tested. */
export function pluginViewTree(value: unknown): PluginViewData | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const tree = typeof v.type === "string" ? v : v.view;
  return tree && typeof tree === "object" && typeof (tree as { type?: unknown }).type === "string"
    ? (tree as unknown as PluginViewData)
    : undefined;
}

/** A tab's action payload: the node's, plus the page's entity (desktop
 *  `sectionActionPayload`). Pure — tested. */
export function sectionActionPayload(data: unknown, entity: InfoEntity): Record<string, unknown> {
  const base: Record<string, unknown> =
    data && typeof data === "object" && !Array.isArray(data) ? { ...(data as Record<string, unknown>) } : data === undefined ? {} : { value: data };
  base.entity = { kind: entity.kind, name: entity.name, artistName: entity.artistName ?? null, albumTitle: entity.albumTitle ?? null };
  return base;
}

export interface InfoTabsProps {
  entity: InfoEntity | null;
  /** Seconds into the song, when this is the song playing: synced lyrics follow it. */
  livePositionSecs?: number;
}

export function InfoTabs({ entity, livePositionSecs }: InfoTabsProps) {
  const exclude = useMemo(() => [] as string[], []);
  const { sections, activate, reloadCache } = useInformationTypes({ entity, exclude, invokeInfoFetch, pluginNames });
  useReloadOnTypesSynced(reloadCache);
  const shown = sections.filter((s) => !TITLE_LINE_KINDS.includes(s.displayKind) && s.state.kind !== "empty");
  const [picked, setPicked] = useState<string | null>(null);
  const current = shown.find((s) => s.typeId === picked) ?? shown[0];

  useEffect(() => {
    if (current) activate(current.typeId);
  }, [current?.typeId, activate]);

  if (!entity || shown.length === 0) return null;
  return (
    <div className="info-tabs">
      {shown.length > 1 && (
        <div className="segmented" role="tablist">
          {shown.map((s) => (
            <button
              key={s.typeId}
              role="tab"
              aria-selected={s === current}
              className={s === current ? "seg on" : "seg"}
              onClick={() => setPicked(s.typeId)}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      {shown.length === 1 && <h2 className="section-title">{current.name}</h2>}
      <div className="info-body" role="tabpanel">
        <SectionBody section={current} entity={entity} livePositionSecs={livePositionSecs} />
      </div>
    </div>
  );
}

function SectionBody({ section, entity, livePositionSecs }: { section: InfoSection; entity: InfoEntity; livePositionSecs?: number }) {
  const playback = usePlayback();
  const st = section.state;
  if (st.kind === "loading") {
    const asking = st.progress?.filter((p) => p.status === "fetching").map((p) => p.provider) ?? [];
    return (
      <>
        {asking.length > 0 && <p className="hint">Asking {asking.join(", ")}…</p>}
        <SkeletonText lines={4} />
      </>
    );
  }
  if (st.kind !== "loaded") return null;
  switch (section.displayKind) {
    case "lyrics":
      return <LyricsView data={st.data as LyricsData} positionSecs={livePositionSecs} />;
    case "plugin_view": {
      const tree = pluginViewTree(st.data);
      const pluginId = providerPlugin(st.providerId);
      if (!tree) return <p className="hint">Nothing to show.</p>;
      return (
        <PluginView
          node={tree}
          onAction={(actionId, data) => {
            if (!pluginId) return;
            events.runAction(pluginId, actionId, sectionActionPayload(data, entity)).catch((e) => {
              recordPluginError(pluginId, `action "${actionId}"`, e);
              playback.showNotice({ kind: "error", text: `${pluginNames.get(pluginId) ?? pluginId}: ${e instanceof Error ? e.message : String(e)}` });
            });
          }}
        />
      );
    }
    default:
      return <p className="hint warn">Vibo Mobile doesn't show “{section.displayKind}” information yet; the desktop app does.</p>;
  }
}

/** The lines the "current line" view shows around the active one: the one
 *  before, the active one, the one after. Before the first line (`active` -1)
 *  it previews the first lines; `focus` is the index drawn bright, or -1.
 *  Pure — tested. */
export function lyricWindow(count: number, active: number): { indices: number[]; focus: number } {
  if (count <= 0) return { indices: [], focus: -1 };
  if (active < 0) return { indices: [0, 1].filter((i) => i < count), focus: -1 };
  return { indices: [active - 1, active, active + 1].filter((i) => i >= 0 && i < count), focus: active };
}

const LYRICS_MODE_KEY = "vibo.lyrics.mode";
type LyricsMode = "line" | "full";

function readLyricsMode(): LyricsMode {
  try {
    return localStorage.getItem(LYRICS_MODE_KEY) === "full" ? "full" : "line";
  } catch (e) {
    console.error("[lyrics] reading the lyrics view choice failed", e);
    return "line";
  }
}

function saveLyricsMode(mode: LyricsMode) {
  try {
    localStorage.setItem(LYRICS_MODE_KEY, mode);
  } catch (e) {
    console.error("[lyrics] saving the lyrics view choice failed", e);
  }
}

/** Lyrics: plain text, or synced lines. While the song plays, synced lyrics
 *  show only the current line (with its neighbours dimmed); "Full lyrics"
 *  shows the whole text with the current line highlighted, never scrolled
 *  for the user. */
function LyricsView({ data, positionSecs }: { data: LyricsData; positionSecs?: number }) {
  const lines = useMemo(() => (data?.kind === "synced" ? parseLrc(data.text) : []), [data]);
  const live = positionSecs != null && lines.length > 0;
  const active = live ? currentSyncedLineIndex(lines, positionSecs) : -1;
  const [mode, setMode] = useState<LyricsMode>(readLyricsMode);
  if (!data?.text) return <p className="hint">No lyrics.</p>;
  const source = (data as { _meta?: { providerName?: string } })._meta?.providerName;
  const pick = (m: LyricsMode) => {
    setMode(m);
    saveLyricsMode(m);
  };

  let body;
  if (lines.length === 0) {
    body = <div className="lyrics">{data.text}</div>;
  } else if (live && mode === "line") {
    const { indices, focus } = lyricWindow(lines.length, active);
    body = (
      <div className="lyrics-now" aria-live="polite">
        {indices.map((i) => (
          <p key={i} className={i === focus ? "lyric on" : "lyric near"}>
            {lines[i].text || "♪"}
          </p>
        ))}
      </div>
    );
  } else {
    body = (
      <div className="lyrics synced">
        {lines.map((l, i) => (
          <p key={i} className={i === active ? "lyric on" : i < active ? "lyric past" : "lyric"}>
            {l.text || "♪"}
          </p>
        ))}
      </div>
    );
  }

  return (
    <>
      {live && (
        <div className="lyrics-mode">
          <button className="small-btn" onClick={() => pick(mode === "line" ? "full" : "line")}>
            {mode === "line" ? "Full lyrics" : "Current line"}
          </button>
        </div>
      )}
      {body}
      {source && <p className="hint">From {source}</p>}
    </>
  );
}

/** The plugins' one-line facts under a title (e.g. "3 shared on Community"). */
export function TitleLine({ entity }: { entity: InfoEntity | null }) {
  const { sections, reloadCache } = useInformationTypes({ entity, includeKinds: TITLE_LINE_KINDS, invokeInfoFetch, pluginNames });
  useReloadOnTypesSynced(reloadCache);
  const lines = sections
    .filter((s) => s.state.kind === "loaded")
    .flatMap((s) => ((s.state.kind === "loaded" ? (s.state.data as TitleLineData | null) : null)?.items ?? []));
  if (lines.length === 0) return null;
  return (
    <p className="hint title-line">
      {lines.map((item, i) => (
        <span key={i}>
          {i > 0 && " · "}
          {typeof item.value === "number" ? formatCompactCount(item.value) : item.value} {item.label}
        </span>
      ))}
    </p>
  );
}
