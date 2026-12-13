// Edit a server's properties. Follows ViboPLR src/components/EditCollectionModal.tsx @ d0c97b9e
// (server fields only), as a full screen instead of a modal.
import { useState } from "react";
import { testServerConnection, updateServer, updateServerConnection, type ServerSummary } from "./api";

const INTERVAL_OPTIONS = [
  { value: 15, label: "15 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 180, label: "3 hours" },
  { value: 360, label: "6 hours" },
  { value: 720, label: "12 hours" },
  { value: 1440, label: "24 hours" },
];

const stripTrailingSlash = (s: string) => s.replace(/\/+$/, "");

function formatDuration(secs: number): string {
  if (secs < 60) return `${Math.round(secs)} s`;
  if (secs < 3600) return `${Math.round(secs / 60)} min`;
  return `${(secs / 3600).toFixed(1)} h`;
}

export function EditServer({ server, onSaved, onCancel }: { server: ServerSummary; onSaved: () => void; onCancel: () => void }) {
  const [name, setName] = useState(server.name);
  const [enabled, setEnabled] = useState(server.enabled);
  const [autoUpdate, setAutoUpdate] = useState(server.auto_update);
  const [intervalMins, setIntervalMins] = useState(server.auto_update_interval_mins);
  const [url, setUrl] = useState(server.url ?? "");
  const [username, setUsername] = useState(server.username ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"testing" | "saving" | null>(null);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connectionDirty =
    stripTrailingSlash(url.trim()) !== stripTrailingSlash(server.url ?? "") ||
    username.trim() !== (server.username ?? "") ||
    password !== "";
  // An interval saved by the desktop that isn't in the list still shows.
  const intervals = INTERVAL_OPTIONS.some((o) => o.value === intervalMins)
    ? INTERVAL_OPTIONS
    : [...INTERVAL_OPTIONS, { value: intervalMins, label: `${intervalMins} minutes` }].sort((a, b) => a.value - b.value);

  async function test() {
    setBusy("testing");
    setTestStatus(null);
    try {
      const text = await testServerConnection(
        connectionDirty
          ? { collectionId: server.id, url: url.trim(), username: username.trim(), password }
          : { collectionId: server.id },
      );
      setTestStatus({ ok: true, text });
    } catch (e) {
      console.error("test_server_connection failed", server.id, e);
      setTestStatus({ ok: false, text: `Failed: ${e}` });
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!name.trim()) {
      setError("Enter a name");
      return;
    }
    if (connectionDirty && (!url.trim() || !username.trim())) {
      setError("The server address and user name are required");
      return;
    }
    setBusy("saving");
    setError(null);
    try {
      if (connectionDirty) {
        await updateServerConnection({
          collectionId: server.id,
          url: url.trim(),
          username: username.trim(),
          password: password || null,
        });
        setPassword("");
      }
      await updateServer({ collectionId: server.id, name: name.trim(), autoUpdate, autoUpdateIntervalMins: intervalMins, enabled });
      onSaved();
    } catch (e) {
      console.error("saving server failed", server.id, e);
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="add-server">
      <h2>Edit server</h2>
      <p className="hint kind">{server.server_flavor ?? server.kind}</p>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enabled
          <span className="hint">A disabled server's tracks are hidden from the library.</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={autoUpdate} onChange={(e) => setAutoUpdate(e.target.checked)} />
          Sync automatically
        </label>
        {autoUpdate && (
          <label>
            Every
            <select value={intervalMins} onChange={(e) => setIntervalMins(Number(e.target.value))}>
              {intervals.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <p className="hint">
          {server.last_synced_at
            ? `Last synced ${new Date(server.last_synced_at * 1000).toLocaleString()}` +
              (server.last_sync_duration_secs != null ? ` (took ${formatDuration(server.last_sync_duration_secs)})` : "")
            : "Not synced yet"}
        </p>

        <h3>Connection</h3>
        <label>
          Server address
          <input
            type="url"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setTestStatus(null);
            }}
          />
        </label>
        <label>
          User name
          <input
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              setTestStatus(null);
            }}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            placeholder="Unchanged"
            autoComplete="new-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setTestStatus(null);
            }}
          />
        </label>

        {busy === "testing" && <p className="hint">Connecting…</p>}
        {testStatus && <p className={testStatus.ok ? "ok" : "error"}>{testStatus.text}</p>}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="secondary" onClick={onCancel} disabled={busy !== null}>
            Cancel
          </button>
          <button type="button" className="secondary" onClick={() => void test()} disabled={busy !== null}>
            {busy === "testing" ? "Testing…" : "Test connection"}
          </button>
          <button type="submit" disabled={busy !== null}>
            {busy === "saving" ? (connectionDirty ? "Connecting…" : "Saving…") : "Save"}
          </button>
        </div>
      </form>
    </section>
  );
}
