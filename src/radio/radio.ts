import { invoke } from "@tauri-apps/api/core";
import type { Track } from "../library/api";
import { usePlayback } from "../player/PlayerContext";

/** Tracks a station holds, the seed included (the desktop's size). */
export const STATION_SIZE = 30;

interface RadioStation {
  seedInLibrary: boolean;
  tracks: Track[];
}

export const buildRadioStation = (title: string, artist: string | null) =>
  invoke<RadioStation>("build_radio_station", { seedTitle: title, seedArtist: artist, targetCount: STATION_SIZE, options: null });

export const pickRadioSeeds = (count: number, exclude: number[] = []) => invoke<Track[]>("pick_radio_seeds", { count, exclude });

/** The queue a station plays: the library's copy of the seed first, then the
 *  rest; a seed the library lacks can't be streamed, so it is left out. */
export function stationQueue(station: RadioStation): number[] {
  return station.tracks.map((t) => t.id);
}

/** Start a radio station from a song: it replaces the queue and plays. */
export function useRadio() {
  const playback = usePlayback();
  return async function startRadio(seed: { title: string; artist: string | null }): Promise<boolean> {
    try {
      const station = await buildRadioStation(seed.title, seed.artist);
      const ids = stationQueue(station);
      if (ids.length === 0) {
        playback.showNotice({ kind: "error", text: `Couldn't start radio: nothing like "${seed.title}" is in your library.` });
        return false;
      }
      await playback.play(ids, 0);
      playback.showNotice({ kind: "info", text: `Radio from "${seed.title}": ${ids.length} tracks` });
      return true;
    } catch (e) {
      console.error(`starting radio from "${seed.title}" failed`, e);
      playback.showNotice({ kind: "error", text: `Starting radio failed: ${String(e)}` });
      return false;
    }
  };
}
