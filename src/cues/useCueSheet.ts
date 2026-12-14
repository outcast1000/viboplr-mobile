// Copied from ViboPLR src/hooks/useCueSheet.ts @ b0749ef0; trimmed for mobile.
// Any `cue-sheet-changed` reloads the sheet, rather than comparing the
// event's names with the song's in JS (track matching stays in the core).
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CueSheetRow } from "../utils/cueSheet";

/**
 * The cue sheet for a song (`cue_sheets.rs`), or null. Reads once per song
 * and again whenever any sheet is saved or deleted, which is how a sheet a
 * plugin installs mid-song lands on screen without a replay.
 */
export function useCueSheet(song: { title: string; artist: string | null } | null): CueSheetRow | null {
  const title = song?.title ?? "";
  const artistName = song?.artist ?? null;
  // Stamped with the song it describes, so the render after a track change
  // can't show the previous song's cues.
  const [loaded, setLoaded] = useState<{ song: string; row: CueSheetRow | null } | null>(null);
  const [revision, setRevision] = useState(0);
  const songKey = title ? `${artistName ?? ""}\u0000${title}` : "";

  useEffect(() => {
    const off = listen("cue-sheet-changed", () => setRevision((r) => r + 1));
    return () => {
      off.then((f) => f()).catch((e) => console.error("unlisten cue-sheet-changed failed", e));
    };
  }, []);

  useEffect(() => {
    if (!title) return;
    let cancelled = false;
    invoke<CueSheetRow | null>("cue_sheet_get", { title, artistName })
      .then((row) => {
        if (!cancelled) setLoaded({ song: songKey, row });
      })
      .catch((e) => console.error(`Failed to load the cue sheet of "${title}":`, e));
    return () => {
      cancelled = true;
    };
  }, [title, artistName, songKey, revision]);

  return loaded && loaded.song === songKey ? loaded.row : null;
}
