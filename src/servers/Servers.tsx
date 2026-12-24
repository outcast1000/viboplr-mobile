import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { listServers, removeServer, resyncServer, type ServerSummary, type SyncProgress } from "./api";
import { AddServer } from "./AddServer";
import { EditServer } from "./EditServer";
import { SkeletonText } from "../ui/Skeleton";

function lastSynced(s: ServerSummary): string {
  if (!s.last_synced_at) return "Not synced yet";
  return `Synced ${new Date(s.last_synced_at * 1000).toLocaleString()}`;
}

function autoSync(s: ServerSummary): string {
  if (!s.enabled) return "Disabled";
  if (!s.auto_update) return "Syncs only when you ask";
  const m = s.auto_update_interval_mins;
  return `Syncs every ${m < 60 ? `${m} min` : `${m / 60} h`}`;
}

const PROGRESS_REFRESH_MS = 2000;

/** What a server's sync progress counts: Subsonic walks albums, Jellyfin pages tracks. */
function progressUnit(s: ServerSummary): string {
  return s.kind === "jellyfin" ? "tracks" : "albums";
}

export function Servers() {
  const [servers, setServers] = useState<ServerSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<number, SyncProgress>>({});
  const [rowError, setRowError] = useState<Record<number, string>>({});
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ServerSummary | null>(null);
  // Tracks are written album by album during a sync, so the counts are read
  // again as progress arrives, at most this often.
  const lastProgressRefresh = useRef(0);

  const refresh = useCallback(async () => {
    try {
      setServers(await listServers());
      setLoadError(null);
    } catch (e) {
      console.error("list_servers failed", e);
      setLoadError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unlisten = [
      listen<SyncProgress>("sync-progress", (e) => {
        setProgress((p) => ({ ...p, [e.payload.collection_id]: e.payload }));
        const now = Date.now();
        if (now - lastProgressRefresh.current >= PROGRESS_REFRESH_MS) {
          lastProgressRefresh.current = now;
          void refresh();
        }
      }),
      listen<{ collectionId: number }>("sync-complete", (e) => {
        setProgress(({ [e.payload.collectionId]: _, ...rest }) => rest);
        void refresh();
      }),
      listen<{ collectionId: number; error: string }>("sync-error", (e) => {
        setProgress(({ [e.payload.collectionId]: _, ...rest }) => rest);
        void refresh();
      }),
    ];
    // Events sent while the webview was paused in the background are missed:
    // read the state again when it comes back.
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      unlisten.forEach((p) => p.then((off) => off()).catch((e) => console.error("unlisten failed", e)));
    };
  }, [refresh]);

  async function resync(id: number) {
    setRowError(({ [id]: _, ...rest }) => rest);
    try {
      await resyncServer(id);
      await refresh();
    } catch (e) {
      console.error("resync_server failed", id, e);
      setRowError((r) => ({ ...r, [id]: String(e) }));
    }
  }

  async function remove(id: number) {
    setConfirmRemove(null);
    try {
      await removeServer(id);
      await refresh();
    } catch (e) {
      console.error("remove_server failed", id, e);
      setRowError((r) => ({ ...r, [id]: String(e) }));
    }
  }

  if (editing) {
    return (
      <EditServer
        server={editing}
        onSaved={() => {
          setEditing(null);
          void refresh();
        }}
        onCancel={() => setEditing(null)}
      />
    );
  }

  if (adding) {
    return (
      <AddServer
        onAdded={() => {
          setAdding(false);
          void refresh();
        }}
        onCancel={() => setAdding(false)}
      />
    );
  }

  return (
    <section className="servers">
      {loadError && <p className="error">{loadError}</p>}
      {servers === null && !loadError && <SkeletonText lines={4} />}
      {servers?.length === 0 && <p className="hint">No servers yet. Add one to start listening.</p>}
      <ul>
        {servers?.map((s) => {
          const p = progress[s.id];
          const syncing = s.syncing || p !== undefined;
          return (
            <li key={s.id} className="server">
              <div className="server-head">
                <strong>{s.name}</strong>
                <span className="kind">{s.server_flavor ?? s.kind}</span>
              </div>
              <div className="hint">{s.url}</div>
              <div>
                {s.track_count} tracks{s.video_count > 0 ? `, ${s.video_count} videos` : ""}
              </div>
              {syncing ? (
                <div className="sync">
                  <progress max={p?.total || undefined} value={p?.total ? p.synced : undefined} />
                  <span className="hint">
                    {p?.total ? `Syncing ${progressUnit(s)} ${p.synced} of ${p.total}` : "Syncing…"}
                  </span>
                </div>
              ) : (
                <div className="hint">
                  {lastSynced(s)} · {autoSync(s)}
                </div>
              )}
              {!syncing && s.last_sync_error && <p className="error">Last sync failed: {s.last_sync_error}</p>}
              {rowError[s.id] && <p className="error">{rowError[s.id]}</p>}
              {confirmRemove === s.id ? (
                <div className="actions">
                  <span>Remove {s.name} and everything synced from it?</span>
                  <button className="secondary" onClick={() => setConfirmRemove(null)}>
                    Keep
                  </button>
                  <button className="danger" onClick={() => void remove(s.id)}>
                    Remove
                  </button>
                </div>
              ) : (
                <div className="actions">
                  <button className="secondary" disabled={syncing} onClick={() => setConfirmRemove(s.id)}>
                    Remove
                  </button>
                  <button className="secondary" disabled={syncing} onClick={() => setEditing(s)}>
                    Edit
                  </button>
                  <button disabled={syncing} onClick={() => void resync(s.id)}>
                    Sync now
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <button className="add" onClick={() => setAdding(true)}>
        Add a server
      </button>
    </section>
  );
}
