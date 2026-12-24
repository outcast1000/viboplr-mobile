import { useCallback, useEffect, useState } from "react";
import { usePlayback } from "../player/PlayerContext";
import { Art } from "../player/Art";
import { usePageReturns } from "../ui/PageFrame";
import { onPluginsChanged } from "../plugins/host";
import { cardAfterAsk, continueSubtitle, dismiss, keptContinue, refreshContinue, type Found } from "./continue";

/** "Continue from Vibo on Mac": what another of your devices left playing,
 *  with as much of it as your servers have. It draws the session kept from
 *  the last ask on Home's first frame (`initial`, which Home waits for), and
 *  asks the plugins again in the background: when Home opens or is back on
 *  screen, when a plugin starts and when the app comes back to the
 *  foreground. A newer answer changes a card already on screen in place; a
 *  card that wasn't there waits for the next time Home opens, so nothing
 *  below it is pushed down (#9, #12). A failure is logged, since nobody asked
 *  for the card. */
export function ContinueCard({ initial }: { initial: Found | null }) {
  const playback = usePlayback();
  const [found, setFound] = useState<Found | null>(initial);

  const ask = useCallback(() => {
    refreshContinue()
      .then((answer) => setFound((shown) => cardAfterAsk(shown, answer)))
      .catch((e) => console.error("loading the session to continue failed", e));
  }, []);

  /** Home is opening: show what's kept now, then ask. */
  const open = useCallback(() => {
    setFound(keptContinue() ?? null);
    ask();
  }, [ask]);

  useEffect(() => {
    const off = onPluginsChanged(() => ask());
    const onVisible = () => document.visibilityState === "visible" && open();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      off();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ask, open]);

  const returns = usePageReturns();
  useEffect(() => {
    if (returns > 0) open();
  }, [returns, open]);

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
