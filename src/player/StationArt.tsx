import { useState } from "react";
import type { QueueEntry } from "../queue/types";
import { RadioIcon } from "../ui/icons";
import { Art } from "./Art";

/** A station's logo, from the station's own site; the radio mark when it has
 *  none or it doesn't load (the directory is full of dead logos). */
export function StationArt({ src, className }: { src: string | null | undefined; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src || !/^https?:\/\//i.test(src)) {
    return (
      <span className={`art placeholder station-art ${className ?? ""}`} aria-hidden="true">
        <RadioIcon />
      </span>
    );
  }
  return <img className={`art station-art ${className ?? ""}`} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(src)} />;
}

/** A queue entry's picture: a station's logo, or the track's cover. */
export function EntryArt({ entry, px, className, previewPx }: { entry: QueueEntry; px: 128 | 512 | 1024; className?: string; previewPx?: 128 | 512 }) {
  return entry.live ? <StationArt src={entry.imageUrl} className={className} /> : <Art trackId={entry.trackId} px={px} className={className} previewPx={previewPx} />;
}
