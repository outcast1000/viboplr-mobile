// Copied from ViboPLR src/__tests__/waveformProviders.test.ts @ b0749ef0; trimmed for mobile.
// Cut: the computing providers (ffmpeg, Web Audio), the engine capture and the
// desktop's audio facts (useNowPlayingInfo): none of them is on mobile.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { analyzeWaveform, shapePeaks, waveformProviders } from "../waveform/providers";
import { PLUGIN_WAVEFORM_TIMEOUT_MS, pluginWaveformProvider, sanitizePluginRms, type WaveformPluginBridge } from "../waveform/pluginProvider";
import type { TrackAudioFacts, WaveformAttempt, WaveformProvider, WaveformRequest } from "../waveform/types";

const FACTS: TrackAudioFacts = {
  title: "Song", artistName: "Artist", albumName: null, albumArtistName: null, durationSecs: 241,
  codec: "flac", sampleRate: 44100, bitDepth: 16, channels: 2, bitrateKbps: 900,
};

function request(signal = new AbortController().signal): WaveformRequest {
  return { path: null, title: "Song", assetUrl: null, signal, facts: async () => FACTS };
}

function provider(id: string, answer: WaveformAttempt | Error): WaveformProvider & { calls: number } {
  const p = {
    id,
    calls: 0,
    async analyze() {
      p.calls++;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return p;
}

beforeEach(() => {
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("analyzeWaveform", () => {
  it("returns the first provider's RMS and never asks the fallback", async () => {
    const first = provider("a", { status: "ok", rms: [0.1, 0.2] });
    const second = provider("b", { status: "ok", rms: [9] });
    expect(await analyzeWaveform([first, second], request())).toEqual({ providerId: "a", rms: [0.1, 0.2] });
    expect(second.calls).toBe(0);
  });

  it("moves on when a provider skips", async () => {
    const first = provider("a", { status: "skipped", reason: "no ffmpeg" });
    const second = provider("b", { status: "ok", rms: [0.5] });
    expect(await analyzeWaveform([first, second], request())).toEqual({ providerId: "b", rms: [0.5] });
  });

  it("moves on when a provider throws, and logs it", async () => {
    const first = provider("a", new Error("decode failed"));
    const second = provider("b", { status: "ok", rms: [0.5] });
    expect(await analyzeWaveform([first, second], request())).toEqual({ providerId: "b", rms: [0.5] });
    expect(console.error).toHaveBeenCalled();
  });

  it("stops the chain on cancel", async () => {
    const first = provider("a", { status: "cancelled" });
    const second = provider("b", { status: "ok", rms: [0.5] });
    expect(await analyzeWaveform([first, second], request())).toBeNull();
    expect(second.calls).toBe(0);
  });

  it("asks nobody once the signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const first = provider("a", { status: "ok", rms: [0.5] });
    expect(await analyzeWaveform([first], request(controller.signal))).toBeNull();
    expect(first.calls).toBe(0);
  });

  it("resolves null when every provider skips", async () => {
    const first = provider("a", { status: "skipped", reason: "x" });
    expect(await analyzeWaveform([first], request())).toBeNull();
  });
});


describe("shapePeaks", () => {
  it("normalizes to the loudest bucket and applies the curve with a floor", () => {
    const shaped = shapePeaks([0, 0.25, 0.5]);
    expect(shaped[0]).toBeCloseTo(0.03);
    expect(shaped[2]).toBeCloseTo(1);
    expect(shaped[1]).toBeCloseTo(0.03 + 0.97 * Math.pow(0.5, 1.8));
  });

  it("gives silence the floor instead of dividing by zero", () => {
    expect(shapePeaks([0, 0])).toEqual([0.03, 0.03]);
  });

  it("is scale-invariant, so providers with different absolute levels look the same", () => {
    const a = shapePeaks([0.1, 0.2, 0.4]);
    const b = shapePeaks([0.3, 0.6, 1.2]);
    a.forEach((v, i) => expect(v).toBeCloseTo(b[i]));
  });

  it("keeps a building capture's unheard seconds unheard, scaled to the loudest heard", () => {
    const shaped = shapePeaks([0.25, null, 0.5, null]);
    expect(shaped[1]).toBeNull();
    expect(shaped[3]).toBeNull();
    expect(shaped[2]).toBeCloseTo(1);
    expect(shaped[0]).toBeCloseTo(0.03 + 0.97 * Math.pow(0.5, 1.8));
  });
});


function bridge(ids: string[], lookup: WaveformPluginBridge["lookup"] = async () => null): WaveformPluginBridge {
  return { lookupProviderIds: () => ids, lookup, share: vi.fn(), hasShareHandlers: () => false };
}

describe("sanitizePluginRms", () => {
  it("keeps an answer that fits the track, silencing junk values", () => {
    expect(sanitizePluginRms([0.5, NaN, -1, Infinity, 1], 5)).toEqual([0.5, 0, 0, 0, 1]);
  });

  it("refuses a waveform for a different length, or an absurd one", () => {
    expect(sanitizePluginRms(new Array(300).fill(0.5), 180)).toBeNull(); // a 5-minute take on a 3-minute track
    expect(sanitizePluginRms(new Array(183).fill(0.5), 180)).toEqual(new Array(183).fill(0.5)); // rounding slack
    expect(sanitizePluginRms(new Array(1_000_000).fill(0.5), 1_000_000)).toBeNull();
    expect(sanitizePluginRms("nope", 180)).toBeNull();
    expect(sanitizePluginRms([], 180)).toBeNull();
  });
});


describe("waveformProviders (the chain for one track)", () => {
  it("is each plugin's lookup, in load order", () => {
    const ids = waveformProviders(bridge(["community", "other"])).map((p) => p.id);
    expect(ids).toEqual(["plugin:community", "plugin:other"]);
  });

  it("is empty before plugins load: the phone computes none", () => {
    expect(waveformProviders(null)).toEqual([]);
  });

  it("a lookup hit is the answer", async () => {
    const chain = waveformProviders(bridge(["community"], async () => [0.2, 1]));
    expect(await analyzeWaveform(chain, request())).toEqual({ providerId: "plugin:community", rms: [0.2, 1] });
  });
});


describe("pluginWaveformProvider", () => {
  it("passes the track's facts to the plugin and returns its RMS", async () => {
    const lookup = vi.fn(async () => [0.5]);
    const p = pluginWaveformProvider("community", bridge([], lookup));
    expect(await p.analyze(request())).toEqual({ status: "ok", rms: [0.5] });
    expect(lookup).toHaveBeenCalledWith("community", FACTS);
  });

  it("skips on a miss or an empty answer", async () => {
    expect((await pluginWaveformProvider("c", bridge([], async () => null)).analyze(request())).status).toBe("skipped");
    expect((await pluginWaveformProvider("c", bridge([], async () => [])).analyze(request())).status).toBe("skipped");
  });

  it("skips without asking when there are no facts to match on", async () => {
    const lookup = vi.fn(async () => [0.5]);
    const p = pluginWaveformProvider("c", bridge([], lookup));
    expect((await p.analyze({ ...request(), facts: async () => null })).status).toBe("skipped");
    expect(lookup).not.toHaveBeenCalled();
  });

  it("gives up on a slow plugin so the chain can compute it instead", async () => {
    vi.useFakeTimers();
    try {
      const p = pluginWaveformProvider("c", bridge([], () => new Promise(() => {})));
      const pending = p.analyze(request());
      await vi.advanceTimersByTimeAsync(PLUGIN_WAVEFORM_TIMEOUT_MS + 1);
      expect((await pending).status).toBe("skipped");
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers cancelled when the track changed meanwhile", async () => {
    const controller = new AbortController();
    const p = pluginWaveformProvider("c", bridge([], async () => { controller.abort(); return [0.5]; }));
    expect(await p.analyze(request(controller.signal))).toEqual({ status: "cancelled" });
  });
});

