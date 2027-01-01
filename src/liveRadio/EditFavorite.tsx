import { useEffect, useState } from "react";
import { usePlayback } from "../player/PlayerContext";
import { radio, type Station } from "./api";
import { radioChanged } from "./hooks";

/** As the core counts them (`live_radio::favorites`). */
const MAX_NAME = 120;
const MAX_NOTE = 500;

let show: ((s: Station) => void) | null = null;

/** Open "Edit name and note" for a favorite (the user's copy of it). */
export function editFavorite(s: Station) {
  if (show) show(s);
  else console.error(`editing "${s.name}" failed: the dialog isn't on screen`);
}

/** Draws the dialog over whatever page asked for it. Mounted once, by the
 *  shell, anew for each page: back closes the page with its dialog. */
export function EditFavoriteHost() {
  const [station, setStation] = useState<Station | null>(null);
  useEffect(() => {
    show = setStation;
    return () => {
      show = null;
    };
  }, []);
  return station && <EditFavorite key={station.id} station={station} onClose={() => setStation(null)} />;
}

/** A favorite's name and note. Closed only by its own buttons (CLAUDE.md, modals). */
function EditFavorite({ station, onClose }: { station: Station; onClose: () => void }) {
  const [name, setName] = useState(station.name);
  const [note, setNote] = useState(station.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { showNotice } = usePlayback();
  async function save() {
    setBusy(true);
    setError(null);
    try {
      // Only what the user changed: a refresh or a sync may have brought a
      // newer name or note since the dialog opened.
      const changed = (typed: string, had: string) => (typed === had ? null : typed);
      const nameKept = await radio.editFavorite(station.id, changed(name, station.name), changed(note, station.note ?? ""));
      radioChanged();
      if (nameKept) showNotice({ kind: "info", text: nameKept });
      onClose();
    } catch (e) {
      console.error(`editing the favorite "${station.name}" failed`, e);
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <div className="modal-overlay typing">
      <form
        className="modal"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2>Edit name and note</h2>
        <label>
          Name
          <input maxLength={MAX_NAME} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <p className="hint">{station.uuid ? "Leave it empty for the name in the station directory." : "Leave it empty to name it after its address."}</p>
        <label>
          Note
          <textarea rows={4} maxLength={MAX_NOTE} placeholder="What it plays when, why you keep it…" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
