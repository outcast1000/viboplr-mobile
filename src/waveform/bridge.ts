// The waveform chain's plugin half (`api.waveforms.onLookup`), as the desktop
// builds it in usePlugins.ts (`waveformBridge`). Handlers are read from the
// running plugins at call time, so a plugin restarting mid-session is picked
// up. Mobile shares nothing back: `waveforms.onShare` is denied (the phone
// computes no waveform to share).

import { events } from "../plugins/events";
import { sanitizePluginRms, type WaveformPluginBridge } from "./pluginProvider";

export const waveformBridge: WaveformPluginBridge = {
  lookupProviderIds: () => events.listeners("waveformLookup"),
  async lookup(pluginId, facts) {
    const answers = await events.callEach("waveformLookup", (id) => id === pluginId, facts);
    for (const a of answers) {
      if (a.error) {
        console.error(`Waveform lookup via ${pluginId} failed:`, a.error);
        continue;
      }
      const answer = a.value as { rms?: unknown } | null | undefined;
      if (!answer?.rms) continue;
      const rms = sanitizePluginRms(answer.rms, facts.durationSecs);
      if (rms) return rms;
      console.warn(`[waveform] ${pluginId} answered a waveform that doesn't fit "${facts.title}" (${facts.durationSecs}s); ignored`);
    }
    return null;
  },
  share() {
    // Never called: nothing on the phone computes a waveform.
  },
  hasShareHandlers: () => false,
};
