import { useCallback, useEffect, useState } from "react";
import { usePlayback } from "../player/PlayerContext";
import { Art } from "../player/Art";
import { usePageReturns } from "../ui/PageFrame";
import { onPluginsChanged } from "../plugins/host";
import { continueSubtitle, dismiss, loadContinue, type ContinuePlan, type ContinuitySession } from "./continue";

/** "Continue from Vibo on Mac": what another of your devices left playing,
 *  with as much of it as your servers have. Asked when Home opens or is back on screen, when a
 *  plugin starts (the Community plugin may still be loading) and when the
 *  app comes back to the foreground. Nothing shows while it's asked, or when
 *  there is nothing to continue; a failure is logged, since nobody asked for
 *  the card. */
export function ContinueCard() {
  const playback = usePlayback();
  const [found, setFound] = useState<{ session: ContinuitySession; plan: ContinuePlan | null } | null>(null);

  const refresh = useCallback(() => {
    loadContinue()
      .then(setFound)
      .catch((e) => console.error("loading the session to continue failed", e));
  }, []);

  useEffect(() => {
    const off = onPluginsChanged(() => refresh());
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      off();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const returns = usePageReturns();
  useEffect(() => {
    if (returns > 0) refresh();
  }, [returns, refresh]);

  if (!found) return null;
  const { session, plan } = found;
  const close = () => {
    dismiss(session);
    setFound(null);
  };
  const subtitle = continueSubtitle(session, plan, Date.now() / 1000);
  const song = plan?.startEntry ?? session.entries[session.index];

  return (
    <div className="continue-card">
      <button
        className="continue-main"
        disabled={!plan}
        onClick={() => {
          if (!plan) return;
          close();
          void playback.play(plan.ids, plan.startIndex, plan.startMs);
        }}
      >
        {plan ? <Art trackId={plan.startTrackId} px={128} className="continue-art" /> : <span className="continue-art" />}
        <span className="continue-text">
          <span className="continue-label">Continue from {session.deviceName}</span>
          <span className="continue-song">
            {song.title}
            {song.artistName ? ` · ${song.artistName}` : ""}
          </span>
          <span className="hint continue-sub">{subtitle}</span>
        </span>
      </button>
      <button className="continue-close" aria-label="Not now" onClick={close}>
        ×
      </button>
    </div>
  );
}
