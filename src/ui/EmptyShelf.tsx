import type { ReactNode } from "react";

/** A shelf with nothing to show: a note in a box as tall as its tiles, so the
 *  shelves under it stay where they were drawn (#9). */
export function EmptyShelf({ note, mix = false }: { note: ReactNode; mix?: boolean }) {
  return (
    <div className="shelf shelf-empty">
      {/* An invisible tile gives the box a tile row's exact height. */}
      <span className="tile" aria-hidden="true" style={{ visibility: "hidden" }}>
        <span className="tile-art" />
        {!mix && <span className="tile-title">{"\u00a0"}</span>}
        <span className="hint tile-sub">{"\u00a0"}</span>
      </span>
      <p className="hint shelf-empty-note">{note}</p>
    </div>
  );
}
