import { useState } from "react";
import { artUrl } from "../queue/api";

/** A track's cover, or a plain placeholder when it has none or it fails to load. */
export function Art({ trackId, px, className }: { trackId: number | null | undefined; px: 128 | 512 | 1024; className?: string }) {
  const [failed, setFailed] = useState<number | null>(null);
  if (trackId == null || failed === trackId) {
    return <div className={`art placeholder ${className ?? ""}`} aria-hidden="true">♪</div>;
  }
  return (
    <img
      className={`art ${className ?? ""}`}
      src={artUrl(trackId, px)}
      alt=""
      loading="lazy"
      // A 404 is "no cover" (the placeholder); a failed fetch is logged by the core.
      onError={() => setFailed(trackId)}
    />
  );
}
