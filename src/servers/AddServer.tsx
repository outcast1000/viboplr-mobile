import { useState } from "react";
import { addServer, detectServer, type DetectedServer } from "./api";

/** Address → detect the server type → sign in. Nothing is saved until the
 *  sign-in succeeds; the first sync then starts on its own. */
export function AddServer({ onAdded, onCancel }: { onAdded: () => void; onCancel: () => void }) {
  const [url, setUrl] = useState("");
  const [detected, setDetected] = useState<DetectedServer | null>(null);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"detecting" | "signing-in" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function detect() {
    setBusy("detecting");
    setError(null);
    setDetected(null);
    try {
      const found = await detectServer(url.trim());
      setDetected(found);
      setName(found.server_name ?? found.product);
    } catch (e) {
      console.error("detect_media_server failed", url, e);
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function signIn() {
    if (!detected) return;
    setBusy("signing-in");
    setError(null);
    try {
      await addServer({ kind: detected.kind, name, url: url.trim(), username, password });
      setPassword("");
      onAdded();
    } catch (e) {
      console.error("add_server failed", url, detected.kind, e);
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="add-server">
      <h2>Add a server</h2>
      <p className="hint">Navidrome, Gonic, Airsonic or another Subsonic server, or Jellyfin.</p>

      {/* noValidate: the core fills in a missing http(s):// itself
          (user_url::resolve_server_url), so "music.local:4533" is fine. */}
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void detect();
        }}
      >
        <label>
          Server address
          <input
            type="url"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            placeholder="https://music.example.com"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setDetected(null);
            }}
          />
        </label>
        {!detected && (
          <div className="actions">
            <button type="button" className="secondary" onClick={onCancel} disabled={busy !== null}>
              Cancel
            </button>
            <button type="submit" disabled={busy !== null || url.trim() === ""}>
              {busy === "detecting" ? "Looking for the server…" : "Continue"}
            </button>
          </div>
        )}
      </form>

      {detected && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void signIn();
          }}
        >
          <p className="found">
            {detected.product}
            {detected.version ? ` ${detected.version}` : ""}
          </p>
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            User name
            <input
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="button" className="secondary" onClick={onCancel} disabled={busy !== null}>
              Cancel
            </button>
            <button type="submit" disabled={busy !== null || username.trim() === ""}>
              {busy === "signing-in" ? "Signing in…" : "Sign in"}
            </button>
          </div>
        </form>
      )}

      {error && <p className="error">{error}</p>}
    </section>
  );
}
