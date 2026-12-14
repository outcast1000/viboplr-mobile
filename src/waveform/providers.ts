// Copied from ViboPLR src/waveform/providers.ts @ b0749ef0; trimmed for mobile.
// Mobile: the lookups alone. The phone computes no waveform (every track is a
// stream, and computing one would mean downloading it a second time), and it
// has no engine capture: cut WAVEFORM_PROVIDERS (ffmpeg, Web Audio) and the
// capture path.
import { pluginWaveformProvider, type WaveformPluginBridge } from "./pluginProvider";
import type { WaveformProvider, WaveformRequest } from "./types";

/** The chain for one track: each plugin that looks waveforms up, in load order. */
export function waveformProviders(plugins: WaveformPluginBridge | null): WaveformProvider[] {
  return plugins ? plugins.lookupProviderIds().map((id) => pluginWaveformProvider(id, plugins)) : [];
}

export interface WaveformAnalysisResult {
  providerId: string;
  rms: number[];
}

/**
 * Try each provider in order until one produces RMS. A `skipped` answer or a throw
 * moves on to the next provider; `cancelled` (or an aborted signal) stops the chain.
 * Resolves `null` when nothing produced a waveform.
 */
export async function analyzeWaveform(
  providers: readonly WaveformProvider[],
  request: WaveformRequest,
): Promise<WaveformAnalysisResult | null> {
  for (const provider of providers) {
    if (request.signal.aborted) return null;
    try {
      const attempt = await provider.analyze(request);
      if (attempt.status === "ok") return { providerId: provider.id, rms: attempt.rms };
      if (attempt.status === "cancelled") return null;
      console.debug(`[waveform] ${provider.id} skipped "${request.title}": ${attempt.reason}`);
    } catch (e) {
      if (request.signal.aborted) return null;
      console.error(`Waveform analysis via ${provider.id} failed:`, e);
    }
  }
  return null;
}

/** Bars never drop below this, so silent passages still read as a thin line. */
const MIN_HEIGHT = 0.03;
/** >1 widens the gap between loud and quiet passages. */
const CURVE = 1.8;

/**
 * Raw RMS → bar heights in [MIN_HEIGHT, 1]: divide by the loudest bucket, then apply
 * the display curve. Shared by every provider (see types.ts). Changing it changes the
 * look of cached waveforms too — bump the `waveformKey` prefix when it does.
 */
export function shapePeaks(rms: readonly number[]): number[];
/** Unheard seconds (`null`, a capture still building) stay `null`; the rest
 *  are shaped against the loudest second heard so far. */
export function shapePeaks(rms: readonly (number | null)[]): (number | null)[];
export function shapePeaks(rms: readonly (number | null)[]): (number | null)[] {
  let maxRms = 0;
  for (const v of rms) {
    if (v !== null && v > maxRms) maxRms = v;
  }
  if (maxRms === 0) maxRms = 1;
  return rms.map((v) => {
    if (v === null) return null;
    const n = Math.min(Math.max(v, 0) / maxRms, 1);
    return MIN_HEIGHT + (1 - MIN_HEIGHT) * Math.pow(n, CURVE);
  });
}
