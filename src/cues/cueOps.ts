// Copied from ViboPLR src/utils/cueOps.ts @ b0749ef0; trimmed for mobile.
// The cue-sheet save behind a plugin's `api.cues.set`. Cut: the control API
// caller, and the playing-entry and queue shortcuts for the song's facts
// (they matched names in JS); the facts come from the library through the
// core's folded match.

import { invoke } from "@tauri-apps/api/core";
import { cuePastEndError, splitSheetMeta, type CueSheetRow } from "../utils/cueSheet";

export interface CueSong {
  title: string;
  artistName: string | null;
}

export interface CueSaveMeta {
  author?: string | null;
  /** The length the cues were timed to, declared by the caller: wins over
   *  the app's own facts (a shared sheet was timed to its author's copy). */
  durationSecs?: number | null;
  albumName?: string | null;
}

interface LibraryTrack {
  duration_secs: number | null;
  album_title: string | null;
}

/** What the library knows about the song: its length and album. */
export async function cueSongFacts(song: CueSong): Promise<{ durationSecs: number | null; albumName: string | null }> {
  try {
    const rows = await invoke<LibraryTrack[]>("find_tracks_by_metadata", {
      title: song.title,
      artistName: song.artistName,
      albumName: null,
    });
    const row = rows[0];
    return { durationSecs: row?.duration_secs ?? null, albumName: row?.album_title ?? null };
  } catch (e) {
    console.error("Failed to look up the cue sheet song:", e);
    return { durationSecs: null, albumName: null };
  }
}

/**
 * Save a cue sheet for `song`. `rawSheet` may carry its own `track` / `author`
 * block; that block only fills a gap `meta` and the library leave. Throws,
 * with a message a caller can show verbatim, for a malformed block or a cue
 * past the song's end.
 */
export async function saveCueSheet<Row = CueSheetRow>(song: CueSong, rawSheet: unknown, meta: CueSaveMeta = {}): Promise<Row> {
  const { sheet, track: sheetTrack, author: sheetAuthor } = splitSheetMeta(rawSheet);
  const facts = await cueSongFacts(song);
  const durationSecs = meta.durationSecs ?? facts.durationSecs ?? sheetTrack?.durationSecs ?? null;
  const pastEnd = cuePastEndError(sheet, durationSecs);
  if (pastEnd) throw new Error(pastEnd);
  return invoke<Row>("cue_sheet_set", {
    ...song,
    sheet,
    author: meta.author ?? sheetAuthor,
    albumName: meta.albumName ?? facts.albumName ?? sheetTrack?.albumName ?? null,
    durationSecs,
  });
}
