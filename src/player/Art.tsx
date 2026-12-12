import { useState } from "react";
import { artUrl, type ArtSubject } from "../queue/api";

/** A cover, or a plain placeholder when there is none or it fails to load.
 *  Albums and artists show their first track's cover (art.rs). */
export function Art({
  trackId,
  px,
  className,
  subject = "track",
}: {
  trackId: number | null | undefined;
  px: 128 | 512 | 1024;
  className?: string;
  subject?: ArtSubject;
}) {
  const key = trackId == null ? null : `${subject}/${trackId}`;
  const [failed, setFailed] = useState<string | null>(null);
  if (trackId == null || failed === key) {
    return <div className={`art placeholder ${className ?? ""}`} aria-hidden="true" />;
  }
  return (
    <img
      className={`art ${className ?? ""}`}
      src={artUrl(trackId, px, subject)}
      alt=""
      loading="lazy"
      // A 404 is "no cover" (the placeholder); a failed fetch is logged by the core.
      onError={() => setFailed(key)}
    />
  );
}
