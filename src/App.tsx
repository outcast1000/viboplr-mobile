import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface CoreInfo {
  version: string;
  os: string;
  arch: string;
  collections: number;
  tracks: number;
}

interface DetectedServer {
  kind: "subsonic" | "jellyfin";
  product: string;
  version: string | null;
  server_name: string | null;
}

/** Milestone 1 placeholder: proves the webview reaches the Rust core, and the
 *  core reaches a server (the first step of adding one). */
export default function App() {
  const [info, setInfo] = useState<CoreInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<DetectedServer | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);

  useEffect(() => {
    invoke<CoreInfo>("core_info")
      .then(setInfo)
      .catch((e) => {
        console.error("core_info failed", e);
        setError(String(e));
      });
  }, []);

  async function detect() {
    setDetecting(true);
    setDetected(null);
    setDetectError(null);
    try {
      setDetected(await invoke<DetectedServer>("detect_media_server", { url }));
    } catch (e) {
      console.error("detect_media_server failed", url, e);
      setDetectError(String(e));
    } finally {
      setDetecting(false);
    }
  }

  return (
    <main className="app">
      <h1>Vibo</h1>
      {error && <p className="error">Rust core unreachable: {error}</p>}
      {!error && !info && <p>Connecting to the core…</p>}
      {info && (
        <>
          <p>
            Core {info.version} on {info.os}/{info.arch}
          </p>
          <p>
            Database open: {info.collections} servers, {info.tracks} tracks
          </p>
        </>
      )}

      <form
        className="detect"
        onSubmit={(e) => {
          e.preventDefault();
          void detect();
        }}
      >
        <input
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          placeholder="Server address"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button type="submit" disabled={detecting || url.trim() === ""}>
          {detecting ? "Checking…" : "Detect"}
        </button>
      </form>
      {detected && (
        <p>
          Found {detected.product}
          {detected.version ? ` ${detected.version}` : ""}
          {detected.server_name ? ` (“${detected.server_name}”)` : ""}, added as {detected.kind}
        </p>
      )}
      {detectError && <p className="error">{detectError}</p>}
    </main>
  );
}
