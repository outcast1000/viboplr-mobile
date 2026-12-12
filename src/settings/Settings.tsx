import { Servers } from "../servers/Servers";

/** Settings, opened from the avatar on Home. Servers for now; accounts
 *  (Last.fm, Community), playback and data use join it later. */
export function Settings() {
  return (
    <section>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <h2 className="section-title">Servers</h2>
      <div className="pad-x">
        <Servers />
      </div>
    </section>
  );
}
