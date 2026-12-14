import { useState } from "react";
import { useUpdates } from "./UpdateContext";
import { formatSize } from "./rules";

/** Download progress, or "Waiting for Android…" once the APK is in hand. */
function Progress() {
  const { progress } = useUpdates();
  const done = progress != null && progress.total > 0 && progress.downloaded >= progress.total;
  return (
    <div className="update-progress">
      <progress value={progress && progress.total > 0 ? progress.downloaded : undefined} max={progress?.total || undefined} />
      <span className="hint">
        {progress == null
          ? "Getting the update…"
          : done
            ? "Waiting for Android's install dialog…"
            : `${formatSize(progress.downloaded)} of ${formatSize(progress.total)}`}
      </span>
    </div>
  );
}

/**
 * "A new version is ready": a strip at the top of the app, as on the desktop.
 * Not a toast (the background check found it while nobody watched) and not a
 * modal (nothing here is urgent enough to interrupt). Closing it hides this
 * version; Settings still offers it.
 */
export function UpdateBanner() {
  const u = useUpdates();
  const [notes, setNotes] = useState(false);
  if (!u.available || u.dismissed) return null;
  const failed = u.error?.stage === "install";
  return (
    <div className={failed ? "update-banner has-error" : "update-banner"} role="status">
      <div className="update-banner-row">
        <span className="update-banner-title">Vibo {u.available.version} is available</span>
        {!u.installing && (
          <button className="secondary icon" aria-label="Dismiss until the next version" onClick={u.dismissBanner}>
            ✕
          </button>
        )}
      </div>
      {u.installing ? (
        <Progress />
      ) : (
        <div className="update-banner-actions">
          <button className="small-btn" onClick={() => void u.install()}>
            {failed ? "Try again" : "Update"}
          </button>
          {u.available.body && (
            <button className="secondary small-btn" aria-expanded={notes} onClick={() => setNotes((n) => !n)}>
              What's new
            </button>
          )}
        </div>
      )}
      {failed && <p className="error">{u.error?.message}</p>}
      {u.info && <p className="hint">{u.info}</p>}
      {notes && <pre className="update-notes">{u.available.body}</pre>}
    </div>
  );
}

/** Settings → About: the version, the check, the beta channel. */
export function UpdateSection() {
  const u = useUpdates();
  const [notes, setNotes] = useState(false);
  return (
    <div className="setting update-section">
      <div className="setting-row">
        <span className="setting-text">
          <span className="item-title">Vibo {u.appVersion || "…"}</span>
          <span className="hint">
            {u.available
              ? `Version ${u.available.version} is available (${formatSize(u.available.size)}). Installing closes Vibo and stops playback.`
              : u.upToDate
                ? "Up to date."
                : "Updates come from Vibo's releases on GitHub. Vibo checks once a day."}
          </span>
        </span>
        {!u.installing &&
          (u.available ? (
            <button className="small-btn" onClick={() => void u.install()}>
              Update
            </button>
          ) : (
            <button className="secondary small-btn" disabled={u.checking} onClick={() => void u.check()}>
              {u.checking ? "Checking…" : "Check now"}
            </button>
          ))}
      </div>
      {u.installing && <Progress />}
      {u.available?.body && !u.installing && (
        <button className="link" aria-expanded={notes} onClick={() => setNotes((n) => !n)}>
          {notes ? "Hide what's new" : "What's new"}
        </button>
      )}
      {notes && u.available?.body && <pre className="update-notes">{u.available.body}</pre>}
      {u.info && <p className="hint">{u.info}</p>}
      {u.error && (
        <div className="update-error" role="alert">
          <p className="error">{u.error.message}</p>
          <p className="hint update-detail">{u.error.detail}</p>
          <div className="update-banner-actions">
            <button
              className="secondary small-btn"
              onClick={() => void (u.error?.stage === "install" && u.available ? u.install() : u.check())}
            >
              Try again
            </button>
            <button className="secondary small-btn" onClick={u.dismissError}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <label className="setting-row update-beta">
        <span className="setting-text">
          <span className="item-title">Beta versions</span>
          <span className="hint">Get test versions before they're released. You also get every regular version.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={u.channel === "beta"}
          disabled={u.installing}
          onChange={(e) => u.setChannel(e.currentTarget.checked ? "beta" : "stable")}
        />
      </label>
    </div>
  );
}
