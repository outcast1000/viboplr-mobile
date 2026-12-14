// Copied from ViboPLR src/hooks/useWaveform.ts @ b0749ef0; trimmed for mobile.
// Cut: the computing providers and the engine capture (the phone computes no
// waveform), and the share back. What is left: the cache, then the plugins'
// lookups (a waveform another listener shared, e.g. through Community).
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { pluginsStarted } from "../plugins/host";
import { waveformBridge } from "./bridge";
import { analyzeWaveform, shapePeaks, waveformProviders } from "./providers";
import type { TrackAudioFacts, WaveformPeaks } from "./types";

interface WaveformCache {
  name: string;
  duration: number;
  peaks: number[];
}

/** Cache key for a track's peaks: the desktop's format, so the two read alike. */
export function waveformKey(artistName: string | null, title: string, durationSecs: number | null): string {
  const artist = (artistName ?? "unknown").toLowerCase().trim();
  const t = title.toLowerCase().trim();
  const d = Math.round(durationSecs ?? 0);
  return `v3::${artist}::${t}::${d}`;
}

export interface WaveformSong {
  trackId: number;
  title: string;
  artist: string | null;
  album: string | null;
  /** The track's length; a lookup matches on it. */
  durationSecs: number | null;
  isVideo: boolean;
}

/** The facts a lookup matches on (desktop `buildTrackAudioFacts`). The phone
 *  knows the library's codec (the file's format) and nothing of the decode. */
async function trackFacts(song: WaveformSong, durationSecs: number): Promise<TrackAudioFacts> {
  let extras: { albumArtistName: string | null; codec: string | null } = { albumArtistName: null, codec: null };
  try {
    extras = await invoke("track_audio_extras", { trackId: song.trackId });
  } catch (e) {
    console.error(`Reading the audio facts of "${song.title}" failed; looking it up by name alone:`, e);
  }
  return {
    title: song.title,
    artistName: song.artist,
    albumName: song.album,
    albumArtistName: extras.albumArtistName,
    durationSecs,
    codec: extras.codec,
    sampleRate: null,
    bitDepth: null,
    channels: null,
    bitrateKbps: null,
  };
}

/** The seek bar's waveform for a song, or null while there is none. */
export function useWaveform(song: WaveformSong | null): WaveformPeaks | null {
  const [shown, setShown] = useState<{ key: string; peaks: WaveformPeaks } | null>(null);
  const title = song?.title ?? null;
  const artist = song?.artist ?? null;
  const durationSecs = song?.durationSecs ?? null;
  const showable = !!song && !!title && !song.isVideo && (durationSecs ?? 0) > 0;
  const cacheKey = showable ? waveformKey(artist, title!, durationSecs) : null;
  const songRef = song;

  useEffect(() => {
    if (!cacheKey || !songRef || !durationSecs) return;
    const s = songRef;
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      try {
        const cached = await invoke<WaveformCache | null>("get_cached_waveform", { key: cacheKey });
        if (cancelled) return;
        if (cached?.peaks?.length) {
          setShown({ key: cacheKey, peaks: cached.peaks });
          return;
        }
      } catch (e) {
        // A miss is null, not a throw; still worth asking after a read error.
        console.error("Failed to read the cached waveform:", e);
      }
      // The lookups need the plugins running.
      await pluginsStarted();
      if (cancelled) return;
      const result = await analyzeWaveform(waveformProviders(waveformBridge), {
        path: null,
        title: s.title,
        assetUrl: null,
        signal: controller.signal,
        facts: () => trackFacts(s, durationSecs),
      });
      if (cancelled || !result) return;
      const peaks = shapePeaks(result.rms);
      console.debug(`[waveform] via ${result.providerId}: "${s.title}" (${peaks.length} buckets)`);
      setShown({ key: cacheKey, peaks });
      const waveform: WaveformCache = { name: s.title, duration: durationSecs, peaks };
      // Drawn from memory already; a failed write only costs a lookup next play.
      invoke("cache_waveform", { key: cacheKey, waveform }).catch((e) => console.error("Caching the waveform failed:", e));
    })().catch((e) => console.error(`Loading the waveform of "${s.title}" failed:`, e));
    return () => {
      cancelled = true;
      controller.abort();
    };
    // songRef is read once per key: the key names the song and its length.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  return shown && shown.key === cacheKey ? shown.peaks : null;
}
