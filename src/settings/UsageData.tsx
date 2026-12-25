import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Settings > About: "Send anonymous usage data" (#13). The core keeps the
 *  switch and enforces it: off clears what is waiting and sends nothing. */
export function UsageDataSetting() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    invoke<boolean>("telemetry_get_enabled")
      .then((v) => live && setOn(v))
      .catch((e) => {
        console.error("reading the usage data switch failed", e);
        if (live) setError(`Couldn't read this setting: ${String(e)}`);
      });
    return () => {
      live = false;
    };
  }, []);

  const set = async (value: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await invoke("telemetry_set_enabled", { enabled: value });
      setOn(value);
    } catch (e) {
      console.error(`turning usage data ${value ? "on" : "off"} failed`, e);
      setError(`Couldn't change this setting: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setting">
      <label className="setting-row">
        <span className="setting-text">
          <span className="item-title">Send anonymous usage data</span>
          <span className="hint">
            Which screens you open, that songs and stations play, and the kind of errors, with the app and Android versions.
            Never what you play, your servers, your accounts or any names. Helps us see what works.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={on ?? false}
          disabled={on === null || busy}
          onChange={(e) => void set(e.currentTarget.checked)}
        />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
