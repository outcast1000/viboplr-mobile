import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface CoreInfo {
  version: string;
  os: string;
  arch: string;
  collections: number;
  tracks: number;
}

/** Milestone 1 placeholder: proves the webview reaches the Rust core. */
export default function App() {
  const [info, setInfo] = useState<CoreInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<CoreInfo>("core_info")
      .then(setInfo)
      .catch((e) => {
        console.error("core_info failed", e);
        setError(String(e));
      });
  }, []);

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
    </main>
  );
}
