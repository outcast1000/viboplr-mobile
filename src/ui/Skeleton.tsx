// Placeholders of the final size, drawn while something loads, so what
// arrives takes their place instead of pushing the page about (#9). Each
// mirrors the element it stands in for: a list row (`.item`), a shelf of
// tiles (`.tile`), lines of text.

/** List rows, as tall as `.item` with its 48 px art. */
export function SkeletonRows({ count = 8, art = "square" }: { count?: number; art?: "square" | "round" | "none" }) {
  return (
    <ul className="list skel-list" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="item skel-item">
          {art !== "none" && <span className={art === "round" ? "skel item-art round" : "skel item-art"} />}
          <span className="skel-text">
            <span className="skel skel-line" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
            <span className="skel skel-line short" style={{ width: `${30 + ((i * 23) % 30)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A Home shelf's tiles: art and two lines each, or one for a mix tile
 *  (`mix`: its name is on the art, so only the line under it). */
export function SkeletonShelf({ count = 4, round = false, mix = false }: { count?: number; round?: boolean; mix?: boolean }) {
  return (
    <div className="shelf" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className="tile skel-tile">
          <span className={round ? "skel tile-art round" : "skel tile-art"} />
          {/* Lines of real text with a bar over them, so they're exactly as tall as the titles coming. */}
          {!mix && (
            <span className="tile-title">
              <span className="skel skel-bar" style={{ width: "80%" }}>{"\u00a0"}</span>
            </span>
          )}
          <span className="hint tile-sub">
            <span className="skel skel-bar" style={{ width: "55%" }}>{"\u00a0"}</span>
          </span>
        </span>
      ))}
    </div>
  );
}

/** Lines of text, for a block of prose or a plugin's panel. */
export function SkeletonText({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skel-text-block" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skel skel-line" style={{ width: i === lines - 1 ? "60%" : `${88 - ((i * 13) % 20)}%` }} />
      ))}
    </div>
  );
}
