import { useEffect, useState } from "react";
import { EntityArtFallback } from "../art/EntityArtFallback";
import { entityImageKey, onEntityImageFound, resolveEntityImage } from "../art/entityImages";
import { artUrl, type ArtSubject } from "../queue/api";

/** A cover, or the desktop's placeholder art (a record; a band for an artist)
 *  when there is none or it fails to load. An album shows its server cover;
 *  an artist, or an album the server has no cover for, the picture an
 *  information plugin found (art.rs, entityImages.ts), asked for here when
 *  the core has none yet. */
export function Art({
  trackId,
  px,
  className,
  subject = "track",
  previewPx,
  albumFallback,
}: {
  trackId: number | null | undefined;
  px: 128 | 512 | 1024;
  className?: string;
  subject?: ArtSubject;
  /** A size already on screen elsewhere, drawn until `px` has loaded. */
  previewPx?: 128 | 512;
  /** For a track: its album, whose cover (the server's, else a plugin's) is
   *  drawn when the track's own fails. */
  albumFallback?: number | null;
}) {
  const key = trackId == null ? null : `${subject}/${trackId}`;
  const [failed, setFailed] = useState<string | null>(null);
  // Bumped when a plugin's picture lands, so the image is asked for again;
  // it belongs to the subject it was bumped for (a reused Art starts over).
  const [bumped, setBumped] = useState<{ key: string | null; n: number }>({ key: null, n: 0 });
  const reload = bumped.key === key ? bumped.n : 0;

  // A picture found for this artist or album (here or in another Art) reloads it.
  useEffect(() => {
    if (trackId == null || subject === "track") return;
    const mine = entityImageKey(subject, trackId);
    return onEntityImageFound((found) => {
      if (found !== mine) return;
      setBumped((b) => ({ key: mine, n: b.key === mine ? b.n + 1 : 1 }));
      setFailed(null);
    });
  }, [subject, trackId]);

  const onError = () => {
    // A 404 is "no picture" (the placeholder); a failed fetch is logged by the core.
    setFailed(key);
    if (trackId == null || subject === "track" || reload > 0) return;
    void resolveEntityImage(subject, trackId);
  };

  if (subject === "track" && albumFallback != null && (trackId == null || failed === key)) {
    return <Art trackId={albumFallback} subject="album" px={px} className={className} />;
  }
  if (trackId == null || failed === key) {
    return (
      <div className={`art placeholder ${className ?? ""}`} aria-hidden="true">
        <EntityArtFallback kind={subject === "artist" ? "artist" : "album"} />
      </div>
    );
  }
  return (
    <img
      // With a preview each subject gets its own element: a reused one would
      // keep the last picture over the preview while the new one loads.
      key={previewPx ? key : undefined}
      className={`art ${className ?? ""}`}
      style={previewPx ? { background: `center / cover no-repeat url("${artUrl(trackId, previewPx, subject, reload)}") var(--line)` } : undefined}
      src={artUrl(trackId, px, subject, reload)}
      alt=""
      loading={previewPx ? "eager" : "lazy"}
      onError={onError}
    />
  );
}
